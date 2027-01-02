import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { KeepAliveStatus } from '../lib/types';
import {
  getKeepAliveStatus,
  isNativeAndroid,
  openAutoStartSettings,
  openNotificationSettings,
  requestNotificationPermission,
  requestOverlayPermission,
  setAutostartConfirmed,
  setHuaweiSetupConfirmed,
  setMiuiSetupConfirmed,
} from '../lib/keepAlive';
import { Icon } from './Icon';

function isAutostartOk(s: KeepAliveStatus): boolean {
  const required = s.autostartRequired ?? s.autostartSupported ?? false;
  if (!required) return true;
  return !!s.autostartConfirmed;
}

function isAllGranted(s: KeepAliveStatus): boolean {
  return s.notificationsEnabled && isAutostartOk(s);
}

function isOnboardingVisible(): boolean {
  return !!document.querySelector('[data-onboarding-page]');
}

export const PermissionGuard: React.FC = () => {
  const [status, setStatus] = useState<KeepAliveStatus | null>(null);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [xiaomiTipDismissed, setXiaomiTipDismissed] = useState(false);
  const [huaweiTipDismissed, setHuaweiTipDismissed] = useState(false);
  const awaitingSettingsRef = useRef<'notif' | 'autostart' | null>(null);
  const visibleModalRef = useRef(false);

  useEffect(() => {
    visibleModalRef.current = visible;
  }, [visible]);

  const refresh = useCallback(async (opts?: { autoShow?: boolean; autoClose?: boolean }) => {
    if (!isNativeAndroid) return null;
    try {
      const s = await getKeepAliveStatus();
      setStatus(s);
      const missing = !isAllGranted(s);
      if (missing && opts?.autoShow && !isOnboardingVisible()) {
        setVisible(true);
      } else if (!missing && opts?.autoClose) {
        setVisible(false);
        setHint(null);
      }
      return s;
    } catch {
      return null;
    }
  }, []);

  // 每次冷启动（App 挂载）检测：缺通知或自启动权限立即弹红色警告
  useEffect(() => {
    if (!isNativeAndroid) return;
    const t = window.setTimeout(() => {
      refresh({ autoShow: true, autoClose: true });
    }, 450);

    const recheck = () => {
      if (document.hidden) return;
      const cameBackFromSettings = awaitingSettingsRef.current !== null;
      awaitingSettingsRef.current = null;
      refresh({
        autoShow: cameBackFromSettings || visibleModalRef.current,
        autoClose: true,
      });
    };

    const onVis = () => {
      if (!document.hidden) recheck();
    };

    // 首次引导页（Onboarding）本身在逐项引导权限，引导结束关闭后再立即弹红窗兜底
    const mo = new MutationObserver(() => {
      if (!isOnboardingVisible() && !visibleModalRef.current) {
        refresh({ autoShow: true, autoClose: true });
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', recheck);
    return () => {
      window.clearTimeout(t);
      mo.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', recheck);
    };
  }, [refresh]);

  if (!isNativeAndroid || !status) return null;

  // 小米 / 澎湃：通知和自启动都开了，但「浮動通知/图标角标」默认关闭时，每次打开 App 顶部弹出黄色引导卡（可临时关闭）
  const popupReady = !!status.overlayEnabled && status.overlayPopupEnabled !== false;
  if (
    isAllGranted(status) &&
    status.isXiaomi &&
    !popupReady &&
    !status.miuiSetupConfirmed &&
    !xiaomiTipDismissed &&
    !isOnboardingVisible()
  ) {
    return (
      <div className="fixed inset-x-3 z-[80] mx-auto max-w-md rounded-3xl border-2 border-[#f59e0b] bg-[#fffbeb] p-4 shadow-2xl" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 10px)' }}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <Icon name="warning" size={20} />
            <span className="text-[15px] font-bold text-[#92400e]">小米系统默认关掉了你的消息弹窗和红点</span>
          </div>
          <button
            onClick={() => setXiaomiTipDismissed(true)}
            aria-label="本次关闭提示"
            className="px-1 text-[18px] leading-none text-amber-700/60"
          >
            ×
          </button>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-[#78350f]">
          小米对第三方应用默认关闭「浮動通知」和「应用图标角标」，所以消息只进通知栏、不弹出、桌面没红点。任选一种方式一次解决：
        </p>
        <div className="mt-3 space-y-2">
          <button
            onClick={async () => {
              setBusy('overlay');
              await requestOverlayPermission().catch(() => undefined);
              setTimeout(() => {
                refresh({ autoClose: true });
                setBusy(null);
              }, 1200);
            }}
            className="h-10 w-full rounded-xl bg-[#2E52FF] text-[13.5px] font-semibold text-white active:opacity-90"
          >
            方式 A：一键开启顶部悬浮窗弹窗（只需开1个开关）
          </button>
          <div className="flex gap-2">
            <button
              onClick={() => openNotificationSettings().catch(() => undefined)}
              className="h-10 flex-1 rounded-xl border border-[#f59e0b] bg-white text-[12.5px] font-semibold text-[#92400e]"
            >
              方式 B：去开「浮動通知」+「图标角标」
            </button>
            <button
              onClick={async () => {
                const s = await setMiuiSetupConfirmed(true);
                if (s) setStatus(s);
              }}
              className="h-10 rounded-xl bg-amber-100 px-3 text-[12px] font-semibold text-[#92400e]"
            >
              我已开启
            </button>
          </div>
        </div>
        {busy === 'overlay' && <div className="mt-2 text-[11.5px] text-amber-800">请在系统页面打开「在其他应用上层显示」后返回…</div>}
      </div>
    );
  }

  // 华为 / 荣耀 / 鸿蒙：通知和自启动开了，但「横幅通知/桌面角标」默认关闭时，弹出专修卡引导开启悬浮窗或跳通知总页
  if (
    isAllGranted(status) &&
    status.isHuawei &&
    !popupReady &&
    !status.huaweiSetupConfirmed &&
    !huaweiTipDismissed &&
    !isOnboardingVisible()
  ) {
    return (
      <div className="fixed inset-x-3 z-[80] mx-auto max-w-md rounded-3xl border-2 border-[#2563eb] bg-[#eff6ff] p-4 shadow-2xl" style={{ top: 'calc(env(safe-area-inset-top, 0px) + 10px)' }}>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            <Icon name="warning" size={20} />
            <span className="text-[15px] font-bold text-[#1e3a8a]">华为/鸿蒙消息不弹横幅、没红点？</span>
          </div>
          <button
            onClick={() => setHuaweiTipDismissed(true)}
            aria-label="本次关闭提示"
            className="px-1 text-[18px] leading-none text-blue-700/60"
          >
            ×
          </button>
        </div>
        <p className="mt-2 text-[12.5px] leading-relaxed text-[#1e40af]">
          鸿蒙 4 对普通应用默认关闭「横幅通知」，且「实况窗」仅对商店审核应用开放。推荐直接开悬浮窗弹窗（绕开系统限制）；或去通知总页手动开横幅和角标：
        </p>
        <div className="mt-3 space-y-2">
          <button
            onClick={async () => {
              setBusy('hw-overlay');
              await requestOverlayPermission().catch(() => undefined);
              setTimeout(() => {
                refresh({ autoClose: true });
                setBusy(null);
              }, 1200);
            }}
            className="h-10 w-full rounded-xl bg-[#2E52FF] text-[13.5px] font-semibold text-white active:opacity-90"
          >
            方式 A：一键开启顶部悬浮窗弹窗（推荐，1个开关）
          </button>
          <div className="flex gap-2">
            <button
              onClick={() => openNotificationSettings().catch(() => undefined)}
              className="h-10 flex-1 rounded-xl border border-[#2563eb] bg-white text-[12.5px] font-semibold text-[#1d4ed8]"
            >
              方式 B：开横幅+角标
            </button>
            <button
              onClick={async () => {
                const s = await setHuaweiSetupConfirmed(true);
                if (s) setStatus(s);
              }}
              className="h-10 rounded-xl bg-blue-100 px-3 text-[12px] font-semibold text-[#1d4ed8]"
            >
              我已开启
            </button>
          </div>
        </div>
        {busy === 'hw-overlay' && <div className="mt-2 text-[11.5px] text-blue-800">请在系统页面打开「悬浮窗 / 在其他应用上层显示」后返回…</div>}
      </div>
    );
  }

  if (!visible || isAllGranted(status)) return null;

  const notifOk = status.notificationsEnabled;
  const autoOk = isAutostartOk(status);
  const brand = `${status.manufacturer || ''} ${status.brand || ''}`.toLowerCase();

  let autoStepText = '在列表中找到「Chat」，打开右侧自启动开关';
  if (brand.includes('huawei') || brand.includes('honor')) {
    autoStepText = '找到「Chat」→ 选「手动管理」→ 勾选「允许自启动」和「允许后台活动」';
  } else if (brand.includes('xiaomi') || brand.includes('redmi') || brand.includes('poco')) {
    autoStepText = '在「自启动管理」列表中找到「Chat」并打开开关';
  } else if (brand.includes('oppo') || brand.includes('oneplus') || brand.includes('realme')) {
    autoStepText = '找到「Chat」，开启「允许自启动」';
  } else if (brand.includes('vivo') || brand.includes('iqoo')) {
    autoStepText = '在自启动列表中找到「Chat」并开启开关';
  } else if (brand.includes('samsung')) {
    autoStepText = '将 Chat 从「睡眠应用/深度睡眠」移除，并允许后台活动';
  }

  const handleEnableNotif = async () => {
    setBusy('notif');
    try {
      await requestNotificationPermission();
    } catch {
      // ignore
    }
    const s = await refresh({ autoClose: true });
    setBusy(null);
    if (s && !s.notificationsEnabled) {
      awaitingSettingsRef.current = 'notif';
      setHint('请在系统通知设置页打开「Chat」的通知权限及「新消息提醒」渠道，完成后返回本应用。');
      await openNotificationSettings();
    } else if (s && isAllGranted(s)) {
      setVisible(false);
    }
  };

  const handleOpenAutoStart = async () => {
    setBusy('autostart');
    awaitingSettingsRef.current = 'autostart';
    setHint('跳转后请开启 Chat 的自启动开关，返回本页面后点击「我已开启自启动」。');
    try {
      await openAutoStartSettings();
    } catch {
      // ignore
    }
    setBusy(null);
  };

  const handleConfirmAutostart = async () => {
    setBusy('confirm');
    try {
      await setAutostartConfirmed(true);
      const s = await refresh({ autoClose: true });
      if (s && !isAutostartOk(s)) {
        setHint('仍检测到自启动未确认，请确认已在系统设置中开启。');
      } else if (s && !s.notificationsEnabled) {
        setHint('自启动已确认，还需要开启系统通知权限才能收到横幅提醒。');
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[85] flex items-center justify-center bg-black/55 p-4 backdrop-blur-[2px]">
      <div className="w-full max-w-md overflow-hidden rounded-3xl border-[3px] border-[#dc2626] bg-[#fff5f5] shadow-2xl">
        {/* 红色警告头部 */}
        <div className="bg-[#dc2626] px-5 py-4 text-white">
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-white/20">
              <Icon name="warning" size={26} />
            </span>
            <div>
              <div className="text-[19px] font-bold leading-tight">⚠ 重要权限未开启警告</div>
              <div className="mt-1 text-[13px] leading-snug text-red-100">
                缺少以下权限，锁屏/后台将无法收到消息横幅和桌面红点
              </div>
            </div>
          </div>
        </div>

        <div className="max-h-[72vh] overflow-y-auto px-5 py-4">
          {/* 通知权限卡片 */}
          <div
            className={`rounded-2xl border-2 p-4 ${
              notifOk ? 'border-green-500/60 bg-green-50' : 'border-[#ef4444] bg-white'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-[16px] font-bold text-[#7f1d1d]">1. 系统通知权限</span>
              {notifOk ? (
                <span className="rounded-full bg-green-600 px-2.5 py-0.5 text-[12px] font-semibold text-white">已开启</span>
              ) : (
                <span className="rounded-full bg-[#dc2626] px-2.5 py-0.5 text-[12px] font-semibold text-white">未开启</span>
              )}
            </div>
            <p className="mt-1.5 text-[13px] leading-relaxed text-[#991b1b]">
              {notifOk
                ? '通知权限正常，新消息可弹出系统提醒。'
                : '未开启通知时，新消息不会弹横幅、不响铃、不显示桌面角标。'}
            </p>
            {!notifOk && (
              <button
                onClick={handleEnableNotif}
                disabled={busy === 'notif'}
                className="mt-3 flex h-11 w-full items-center justify-center rounded-xl bg-[#dc2626] text-[15px] font-semibold text-white transition active:bg-[#b91c1c] disabled:opacity-60"
              >
                {busy === 'notif' ? '正在处理…' : '立即开启通知权限'}
              </button>
            )}
          </div>

          {/* 自启动权限卡片 */}
          {(status.autostartRequired ?? status.autostartSupported ?? false) && (
            <div
              className={`mt-3 rounded-2xl border-2 p-4 ${
                autoOk ? 'border-green-500/60 bg-green-50' : 'border-[#ef4444] bg-white'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[16px] font-bold text-[#7f1d1d]">2. 自启动权限</span>
                {autoOk ? (
                  <span className="rounded-full bg-green-600 px-2.5 py-0.5 text-[12px] font-semibold text-white">已开启</span>
                ) : (
                  <span className="rounded-full bg-[#dc2626] px-2.5 py-0.5 text-[12px] font-semibold text-white">未开启</span>
                )}
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-[#991b1b]">
                不开启自启动，App 被清理或手机重启后后台连接会被系统拦截，收不到消息。
              </p>
              <div className="mt-2 rounded-xl bg-red-50 px-3 py-2 text-[12px] leading-relaxed text-[#7f1d1d]">
                操作指引：{autoStepText}
              </div>
              {!autoOk && (
                <div className="mt-3 space-y-2">
                  <button
                    onClick={handleOpenAutoStart}
                    disabled={busy === 'autostart'}
                    className="flex h-11 w-full items-center justify-center rounded-xl bg-[#dc2626] text-[15px] font-semibold text-white transition active:bg-[#b91c1c] disabled:opacity-60"
                  >
                    {busy === 'autostart' ? '正在跳转…' : '一键去开启自启动'}
                  </button>
                  <button
                    onClick={handleConfirmAutostart}
                    disabled={busy === 'confirm'}
                    className="flex h-10 w-full items-center justify-center rounded-xl border-2 border-[#dc2626] bg-white text-[14px] font-semibold text-[#dc2626] transition active:bg-red-50 disabled:opacity-60"
                  >
                    {busy === 'confirm' ? '正在检测…' : '我已开启自启动，确认并重新检测'}
                  </button>
                </div>
              )}
            </div>
          )}

          {hint && (
            <div className="mt-3 rounded-xl border border-red-300 bg-red-100 px-3.5 py-2.5 text-[12px] leading-relaxed text-[#7f1d1d]">
              {hint}
            </div>
          )}

          <div className="mt-4 flex flex-col items-center gap-2 pb-1">
            <p className="text-center text-[12px] text-[#b91c1c]">
              若未全部开启，每次打开应用都会弹出此红色警告
            </p>
            <button
              onClick={() => {
                setVisible(false);
                setHint(null);
              }}
              className="py-1.5 text-[13px] font-medium text-[#9ca3af] underline underline-offset-4 active:text-[#6b7280]"
            >
              暂时跳过（可能收不到新消息）
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
