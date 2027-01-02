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

/**
 * 黄色新版本更新提示管理：
 * - 原生 App 每次冷启动自动检查并弹出黄色「发现新版本」提示，回前台间隔 4 小时补查；
 * - 检测到新版本后自动在后台预下载安装包；
 * - 用户只需点击一次「一键无感更新」：已预下载完成直接秒弹安装，未下完自动下载并在下完后自动拉起安装；
 * - 首次缺少「安装未知应用」权限时引导授权一次，返回 App 后自动继续安装。
 */
export const UpdateManager: React.FC = () => {
  const [info, setInfo] = useState<AppUpdateInfo | null>(null);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [dl, setDl] = useState<UpdateDownloadState | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const tipTimer = useRef<number | undefined>(undefined);

  const showTip = useCallback((msg: string, ms = 3500) => {
    setTip(msg);
    window.clearTimeout(tipTimer.current);
    tipTimer.current = window.setTimeout(() => setTip((cur) => (cur === msg ? null : cur)), ms);
  }, []);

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
        // 检测到新版本即自动后台预下载，点「一键无感更新」时可立即安装
        if (isNativeAndroid) {
          prefetchAppUpdate(found.apkUrl, found.version).then((st) => {
            if (st) setDl(st);
          });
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
    // 每次冷启动都检查新版本并弹出黄色提示
    const initial = window.setTimeout(() => runCheckRef.current(false), 2000);

    const onVis = () => {
      if (document.hidden) return;
      if (Date.now() - getLastAutoCheckAt() > 4 * 3600 * 1000) {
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

  // 弹窗打开期间轮询预下载/更新进度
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
  }, [info]);

  const handleOneClickUpdate = async () => {
    if (!info || updating) return;
    if (!isNativeAndroid) {
      window.open(info.apkUrl, '_blank', 'noopener,noreferrer');
      setInfo(null);
      return;
    }
    setUpdating(true);
    try {
      const st = await startSeamlessAppUpdate(info.apkUrl, info.version);
      setDl(st);
    } catch (e: any) {
      setUpdating(false);
      showTip(e?.message || '启动更新失败，正在改用浏览器下载', 3500);
      try {
        await openUpdateInBrowser(info.apkUrl);
        setInfo(null);
      } catch {
        // ignore
      }
    }
  };

  const handleBrowserDownload = () => {
    if (!info) return;
    openUpdateInBrowser(info.apkUrl).catch(() => undefined);
    setInfo(null);
  };

  const progress = dl?.state === 'ready' ? 100 : Math.max(0, Math.min(100, dl?.progress ?? 0));
  const isReady = dl?.state === 'ready';
  const isDownloading = dl?.state === 'downloading';

  let mainBtnText = '前往下载新版本';
  if (isNativeAndroid) {
    if (updating) {
      mainBtnText = isReady ? '正在打开安装界面…' : `无感更新中 ${progress}%`;
    } else if (isReady) {
      mainBtnText = '一键无感更新（已预下载）';
    } else {
      mainBtnText = '一键无感更新';
    }
  }

  let progressLabel = '正在后台为你预下载更新包…';
  if (isReady) {
    progressLabel = updating ? '安装包已就绪，正在打开系统安装界面…' : '更新包已预下载完成，点下方按钮秒装';
  } else if (updating) {
    progressLabel = '正在后台自动下载更新包…';
  }

  return (
    <>
      {tip && (
        <div className="pointer-events-none fixed left-1/2 top-16 z-[95] w-[88%] max-w-sm -translate-x-1/2 rounded-2xl bg-black/85 px-4 py-3 text-center text-[13px] leading-relaxed text-white shadow-lg">
          {tip}
        </div>
      )}

      {info && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/45 p-5 backdrop-blur-[2px]">
          <div className="w-full max-w-sm overflow-hidden rounded-3xl border-[3px] border-[#eab308] bg-[#fffbeb] shadow-2xl">
            {/* 黄色提示头部 */}
            <div className="bg-[#facc15] px-6 pb-4 pt-5">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-white/60 text-[#713f12]">
                  <Icon name="warning" size={28} />
                </div>
                <div>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-[#854d0e]">新版本提醒</div>
                  <h3 className="text-[20px] font-bold leading-tight text-[#422006]">发现新版本 v{info.version}</h3>
                  <p className="mt-0.5 text-[12px] text-[#854d0e]">当前版本 v{info.currentVersion}，建议立即更新</p>
                </div>
              </div>
            </div>

            <div className="px-6 pb-6 pt-4">
              <div className="max-h-44 overflow-y-auto whitespace-pre-line rounded-2xl border border-[#fde047] bg-[#fef9c3] px-4 py-3 text-[13px] leading-relaxed text-[#713f12]">
                {info.notes}
              </div>

              {/* 预下载 / 下载进度条 */}
              {isNativeAndroid && (isDownloading || isReady || updating) && (
                <div className="mt-4 rounded-2xl bg-[#fef3c7] px-4 py-3">
                  <div className="flex items-center justify-between text-[12px] font-semibold text-[#854d0e]">
                    <span>{progressLabel}</span>
                    <span>{progress}%</span>
                  </div>
                  <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#fde68a]">
                    <div
                      className="h-full rounded-full bg-[#eab308] transition-all duration-300"
                      style={{ width: `${isReady ? 100 : progress}%` }}
                    />
                  </div>
                  {updating && dl?.needPermission && (
                    <p className="mt-2 text-[12px] leading-snug text-[#b45309]">
                      首次安装需要允许「安装未知应用」：在刚打开的系统页面里允许 Chat，返回本应用后会自动继续安装。
                    </p>
                  )}
                </div>
              )}

              <div className="mt-5 flex flex-col gap-2.5">
                <button
                  onClick={handleOneClickUpdate}
                  disabled={updating}
                  className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-[#eab308] text-[16px] font-bold text-[#422006] shadow-sm transition hover:bg-[#ca8a04] active:scale-[0.99] disabled:opacity-80"
                >
                  <Icon name={updating ? 'refresh' : 'check_circle'} size={20} />
                  {mainBtnText}
                </button>
                <div className="flex items-center justify-between gap-2">
                  <button
                    onClick={() => {
                      setInfo(null);
                      setUpdating(false);
                    }}
                    className="h-10 rounded-full px-4 text-[14px] font-medium text-[#854d0e] hover:bg-[#fde68a]"
                  >
                    稍后再说
                  </button>
                  <button
                    onClick={handleBrowserDownload}
                    className="h-10 rounded-full px-4 text-[14px] font-medium text-[#a16207] hover:bg-[#fde68a]"
                  >
                    浏览器下载
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
