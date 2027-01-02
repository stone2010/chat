import React, { useCallback, useEffect, useRef, useState } from 'react';
import { APP_VERSION } from '../lib/version';
import { isNativeAndroid } from '../lib/keepAlive';
import {
  getAppUpdateDownloadState,
  openUpdateInBrowser,
  prefetchAppUpdate,
  startSeamlessAppUpdate,
  type UpdateDownloadState,
} from '../lib/keepAlive';
import {
  UPDATE_CHECK_EVENT,
  checkForAppUpdate,
  getLastAutoCheckAt,
  markAutoChecked,
  type AppUpdateInfo,
} from '../lib/update';
import { Icon } from './Icon';

const AUTO_UPDATE_STORAGE_KEY = 'chat_auto_update_enabled_v184';

export function getAutoUpdateEnabled(): boolean {
  try {
    return localStorage.getItem(AUTO_UPDATE_STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

/**
 * 自动更新 + 黄色新版本提示管理（默认开启自动更新）：
 * - 每次冷启动自动检查新版本，发现新版本立即弹出醒目的黄色悬浮提示卡；
 * - 默认「自动更新」开启：无需点击任何按钮，立即开始下载并在下载完成后自动调起系统安装界面；
 * - 下载包下载完成前即可继续使用 App（悬浮卡片不遮挡全屏操作）；
 * - 首次缺少「安装未知应用」权限时自动跳授权页，授权返回后自动接着下载/安装。
 */
export const UpdateManager: React.FC = () => {
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [autoUpdate, setAutoUpdate] = useState<boolean>(getAutoUpdateEnabled);
  const [dl, setDl] = useState<UpdateDownloadState | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const tipTimer = useRef<number | undefined>(undefined);
  const startedForVersionRef = useRef<string>('');
  const autoUpdateRef = useRef<boolean>(autoUpdate);
  autoUpdateRef.current = autoUpdate;

  const showTip = useCallback((msg: string, ms = 3500) => {
    setTip(msg);
    window.clearTimeout(tipTimer.current);
    tipTimer.current = window.setTimeout(() => setTip((cur) => (cur === msg ? null : cur)), ms);
  }, []);

  const startUpdateNow = useCallback(
    async (target: AppUpdateInfo, force = false) => {
      if (!isNativeAndroid) {
        window.open(target.apkUrl, '_blank', 'noopener,noreferrer');
        setInfo(null);
        return;
      }
      if (!force && !autoUpdateRef.current) return;
      if (!force && startedForVersionRef.current === target.version) return;
      startedForVersionRef.current = target.version;
      setUpdating(true);
      try {
        const st = await startSeamlessAppUpdate(target.apkUrl, target.version);
        setDl(st);
      } catch {
        setUpdating(false);
        showTip('自动下载更新包失败，可点击立即更新重试', 3500);
      }
    },
    [showTip],
  );

  const startUpdateRef = useRef(startUpdateNow);
  startUpdateRef.current = startUpdateNow;

  const runCheck = useCallback(
    async (manual: boolean) => {
      if (checking) return;
      setChecking(true);
      try {
        const found = await checkForAppUpdate();
        markAutoChecked();
        if (!found) {
          if (manual) showTip(`已是最新版本（v${APP_VERSION}）`, 2500);
          return;
        }
        setInfo(found);
        setUpdating(false);
        // 默认行为：检测到新版本直接自动开始下载更新（不预下载空等点击）
        if (isNativeAndroid) {
          if (autoUpdateRef.current) {
            startUpdateRef.current(found);
          } else {
            prefetchAppUpdate(found.apkUrl, found.version).then((st) => {
              if (st) setDl(st);
            });
          }
        }
      } catch {
        if (manual) showTip('检查更新失败，请检查网络后重试', 3000);
      } finally {
        setChecking(false);
      }
    },
    [checking, showTip],
  );

  const runCheckRef = useRef(runCheck);
  runCheckRef.current = runCheck;

  useEffect(() => {
    if (!isNativeAndroid) return;
    const initial = window.setTimeout(() => runCheckRef.current(false), 1800);
    const onVis = () => {
      if (document.hidden) return;
      if (Date.now() - getLastAutoCheckAtMs() > 2 * 3600 * 1000) {
        runCheckRef.current(false);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    const onManual = () => runCheckRef.current(true);
    window.addEventListener(UPDATE_CHECK_EVENT, onManual);
    return () => {
      window.clearTimeout(initial);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener(UPDATE_CHECK_EVENT, onManual);
    };
  }, []);

  useEffect(() => {
    if (!info || !isNativeAndroid) return;
    let cancelled = false;
    const poll = async () => {
      const st = await getAppUpdateDownloadState();
      if (!cancelled && st) setDl(st);
    };
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [!!info]);

  function getLastAutoCheckAtMs(): number {
    return getLastAutoCheckAt();
  }

  const handleManualUpdateClick = () => {
    if (!info) return;
    if (updating && dl?.state !== 'ready') {
      // 已经在自动更新中，重新调起安装（若已下完）或提示稍候
      startUpdateNow(info).catch(() => undefined);
      return;
    }
    startUpdateNow(info, true).catch(() => undefined);
  };

  const handleBrowserDownload = () => {
    if (!info) return;
    openUpdateInBrowser(info.apkUrl).catch(() => undefined);
  };

  const toggleAutoUpdate = () => {
    const next = !autoUpdate;
    setAutoUpdate(next);
    try { localStorage.setItem(AUTO_UPDATE_STORAGE_KEY, next ? '1' : '0'); } catch {}
    if (next && info) startUpdateNow(info, true).catch(() => undefined);
  };

  const progress = dl?.state === 'ready' ? 100 : Math.max(0, Math.min(100, dl?.progress ?? 0));
  const isReady = dl?.state === 'ready';
  const isDownloading = dl?.state === 'downloading';

  let statusLabel = '发现新版本，建议更新';
  if (isReady) statusLabel = '已下载完成，正在打开系统安装界面…';
  else if (isDownloading || updating) statusLabel = `正在自动下载更新包… ${progress}%`;
  else if (autoUpdate) statusLabel = '准备自动下载更新…';

  return (
    <>
      {tip && (
        <div className="pointer-events-none fixed left-1/2 top-16 z-[95] w-[88%] max-w-sm -translate-x-1/2 rounded-2xl bg-black/85 px-4 py-3 text-center text-[13px] leading-relaxed text-white shadow-lg">
          {tip}
        </div>
      )}

      {info && (
        <div className="pointer-events-none fixed inset-x-0 top-0 z-[90] flex justify-center p-3 pt-safe" style={{ paddingTop: 'max(env(safe-area-inset-top, 0px), 12px)' }}>
          <div className="pointer-events-auto w-full max-w-md overflow-hidden rounded-3xl border-[3px] border-[#eab308] bg-[#fffbeb] shadow-2xl">
            <div className="bg-[#facc15] px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/70 text-[#713f12]">
                    <Icon name="refresh" size={22} />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[15px] font-bold text-[#422006] truncate">发现新版本 v{info.version}</div>
                    <div className="text-[12px] font-medium text-[#854d0e] truncate">{statusLabel}</div>
                  </div>
                </div>
                <button
                  onClick={() => { setInfo(null); setUpdating(false); }}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white/40 text-[#713f12]"
                  aria-label="本次收起更新提示"
                  title="收起提示（下次仍会自动检查更新）"
                >
                  <Icon name="close" size={18} />
                </button>
              </div>
            </div>

            <div className="px-4 pb-3.5 pt-3">
              {isNativeAndroid && (
                <div className="mb-3">
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-[#fde68a]">
                    <div className="h-full rounded-full bg-[#ca8a04] transition-all duration-300" style={{ width: `${progress}%` }} />
                  </div>
                  {dl?.needPermission && updating && (
                    <p className="mt-2 text-[12px] leading-snug text-[#b45309]">
                      首次安装需在刚打开的页面开启「允许安装未知应用」，返回后自动继续安装。
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center gap-2">
                <button
                  onClick={handleManualUpdateClick}
                  className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-full bg-[#eab308] px-4 text-[14px] font-bold text-[#422006] active:scale-[0.99]"
                >
                  <Icon name="check_circle" size={18} />
                  {isReady ? '立即安装' : isDownloading || updating ? '立即下载/安装' : '立即更新'}
                </button>
                <button
                  onClick={handleBrowserDownload}
                  className="h-10 rounded-full border border-[#eab308] px-3.5 text-[12px] font-medium text-[#854d0e]"
                >
                  浏览器
                </button>
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-[#854d0e]">
                <button onClick={toggleAutoUpdate} className="flex items-center gap-1 py-1">
                  <span className={`inline-flex h-4 w-7 items-center rounded-full px-0.5 ${autoUpdate ? 'bg-[#ca8a04]' : 'bg-[#d6d3d1]'}`}>
                    <span className={`h-3 w-3 rounded-full bg-white transition-transform ${autoUpdate ? 'translate-x-3' : 'translate-x-0'}`} />
                  </span>
                  默认自动更新（有新版本直接更新）{autoUpdate ? '已开' : '已关'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
