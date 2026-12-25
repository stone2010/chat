import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bell,
  BellRing,
  BatteryCharging,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  Loader2,
  RefreshCw,
  Rocket,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import type { KeepAliveStatus } from '../lib/types';
import {
  getKeepAliveStatus,
  isNativeAndroid,
  notifyNewMessage,
  openAppDetailsSettings,
  openAutoStartSettings,
  openBatteryOptimizationSettings,
  openNotificationSettings,
  requestBatteryOptimizationExemption,
  requestNotificationPermission,
  setKeepAliveEnabled,
} from '../lib/keepAlive';

interface Props {
  sections?: Array<'notification' | 'autostart' | 'battery' | 'service'>;
  onStatusChange?: (s: KeepAliveStatus) => void;
  onToast?: (msg: string) => void;
}

function manufacturerGuide(manufacturer: string, brand: string): { title: string; detail: string } {
  const m = `${manufacturer} ${brand}`.toLowerCase();
  if (m.includes('xiaomi') || m.includes('redmi') || m.includes('poco')) {
    return {
      title: '小米 / Redmi（MIUI · 澎湃OS）',
      detail: '在自启动列表中找到「Chat」并打开右侧开关；建议随后点击「应用详情页」，将省电策略设为「无限制」。',
    };
  }
  if (m.includes('huawei') || m.includes('honor')) {
    return {
      title: '华为 / 荣耀（HarmonyOS · EMUI）',
      detail: '将 Chat 设为「手动管理」，并同时勾选「允许自启动」「允许关联启动」「允许后台活动」三项。',
    };
  }
  if (m.includes('oppo') || m.includes('oneplus') || m.includes('realme')) {
    return {
      title: 'OPPO / 一加 / realme（ColorOS）',
      detail: '开启 Chat 的「自启动」开关。若手机有「后台冻结 / 深度清理」选项，请将 Chat 设为不清理。',
    };
  }
  if (m.includes('vivo') || m.includes('iqoo')) {
    return {
      title: 'vivo / iQOO（OriginOS · Funtouch）',
      detail: '打开 Chat 的「自启动」开关；部分机型还可在「后台耗电管理」中选择「允许后台高耗电」。',
    };
  }
  if (m.includes('samsung')) {
    return {
      title: '三星（One UI）',
      detail: '点击「去设置」后，进入电池设置将 Chat 设为「不受限制」，并在自启动/后台列表中允许运行。',
    };
  }
  if (m.includes('meizu')) {
    return {
      title: '魅族（Flyme）',
      detail: '在「自启动管理」中允许 Chat 自启动，并关闭对 Chat 的后台清理。',
    };
  }
  return {
    title: '自启动 / 后台启动权限',
    detail: '点击「去设置」打开系统的自启动管理页面，找到 Chat 并允许自启动（部分原生系统默认允许自启动）。',
  };
}

export const PermissionCenter: React.FC<Props> = ({ sections, onStatusChange, onToast }) => {
  const [status, setStatus] = useState<KeepAliveStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [localTip, setLocalTip] = useState<string | null>(null);
  const visibleRef = useRef(true);

  const showTip = useCallback(
    (msg: string) => {
      setLocalTip(msg);
      onToast?.(msg);
      window.setTimeout(() => setLocalTip((cur) => (cur === msg ? null : cur)), 4500);
    },
    [onToast],
  );

  const refresh = useCallback(async () => {
    try {
      const s = await getKeepAliveStatus();
      setStatus(s);
      onStatusChange?.(s);
    } catch {
      // ignore transient bridge errors
    }
  }, [onStatusChange]);

  useEffect(() => {
    refresh();
    const onVis = () => {
      visibleRef.current = !document.hidden;
      if (!document.hidden) refresh();
    };
    const interval = window.setInterval(() => {
      if (visibleRef.current) refresh();
    }, 2000);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', refresh);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', refresh);
    };
  }, [refresh]);

  const showAll = !sections || sections.length === 0;
  const has = (k: 'notification' | 'autostart' | 'battery' | 'service') => showAll || sections!.includes(k);
  const guide = manufacturerGuide(status?.manufacturer || '', status?.brand || '');

  return (
    <div className="space-y-3">
      {!isNativeAndroid && (
        <div className="rounded-2xl border border-brand-500/20 bg-brand-500/5 p-4 text-xs leading-relaxed text-secondary">
          网页版支持浏览器桌面通知（授权后在切到其他标签页时可收到消息提醒）。自启动、电池白名单与常驻保活服务为 Android APK 专属能力，安装 APK 后可完整使用。
        </div>
      )}

      {localTip && (
        <div className="animate-fadeUp rounded-2xl bg-[#18181B] px-4 py-3 text-xs leading-relaxed text-white shadow-soft dark:bg-white dark:text-black">
          {localTip}
        </div>
      )}

      {has('notification') && (
        <div className="rounded-3xl border border-hairline bg-surface p-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-brand-500/10 text-brand-500">
              <BellRing size={21} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-primary">消息通知权限</h3>
                <StatusBadge ok={status?.notificationsEnabled} okText="已开启" badText="未开启" />
              </div>
              <p className="mt-1 text-xs leading-relaxed text-secondary">
                像 QQ 一样，在锁屏或切换到其他应用时收到新消息横幅提醒与提示音。
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {!status?.notificationsEnabled && (
                  <button
                    disabled={busy === 'notif'}
                    onClick={async () => {
                      setBusy('notif');
                      const ok = await requestNotificationPermission();
                      if (ok) {
                        await notifyNewMessage('Chat', '通知已开启，你将收到新消息提醒');
                      }
                      await refresh();
                      setBusy(null);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full bg-brand-500 px-4 py-2 text-xs font-medium text-white transition active:scale-[0.97] disabled:opacity-60"
                  >
                    {busy === 'notif' ? <Loader2 size={13} className="animate-spin" /> : <Bell size={13} />}
                    允许消息通知
                  </button>
                )}
                {isNativeAndroid && (
                  <button
                    onClick={async () => {
                      await openNotificationSettings();
                    }}
                    className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-2 px-3.5 py-2 text-xs font-medium text-secondary transition hover:text-primary active:scale-[0.97]"
                  >
                    通知设置
                    <ExternalLink size={11} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {has('autostart') && isNativeAndroid && (
        <div className="rounded-3xl border border-hairline bg-surface p-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <Rocket size={21} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-primary">自启动权限</h3>
                <span className="rounded-full bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                  需在系统确认
                </span>
              </div>
              <div className="mt-1.5 flex items-center gap-1.5 text-xs font-medium text-primary">
                <Smartphone size={12} className="text-brand-500" />
                已识别设备：{guide.title}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-secondary">{guide.detail}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  onClick={async () => {
                    try {
                      const res = await openAutoStartSettings();
                      showTip(
                        res.fallback
                          ? '未找到直达自启动页，已为你打开应用详情页。请在详情页或手机管家中找到「自启动」选项开启。'
                          : res.message || '请在打开的页面中允许 Chat 自启动。',
                      );
                    } catch (e: any) {
                      showTip(e?.message || '无法打开自启动设置，请前往手机管家手动开启');
                    }
                    setTimeout(refresh, 800);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#18181B] px-4 py-2 text-xs font-medium text-white transition active:scale-[0.97] dark:bg-white dark:text-black"
                >
                  去开启自启动
                  <ChevronRight size={13} />
                </button>
                <button
                  onClick={openAppDetailsSettings}
                  className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-2 px-3.5 py-2 text-xs font-medium text-secondary transition hover:text-primary active:scale-[0.97]"
                >
                  应用详情页
                  <ExternalLink size={11} />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {has('battery') && isNativeAndroid && (
        <div className="rounded-3xl border border-hairline bg-surface p-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-violet-500/10 text-violet-600 dark:text-violet-400">
              <BatteryCharging size={21} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-primary">忽略电池优化（保活白名单）</h3>
                <StatusBadge ok={status?.batteryOptimizationIgnored} okText="已加白名单" badText="未加入" />
              </div>
              <p className="mt-1 text-xs leading-relaxed text-secondary">
                防止系统休眠或「一键清理后台」时断开连接。加入白名单后，锁屏也能持续接收消息。
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <button
                  disabled={busy === 'battery' || status?.batteryOptimizationIgnored}
                  onClick={async () => {
                    setBusy('battery');
                    try {
                      const s = await requestBatteryOptimizationExemption();
                      if (s) {
                        setStatus(s);
                        onStatusChange?.(s);
                        if (s.batteryOptimizationIgnored) showTip('已成功加入电池优化白名单');
                      }
                    } catch {
                      await openBatteryOptimizationSettings();
                    }
                    setTimeout(refresh, 1200);
                    setBusy(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[#18181B] px-4 py-2 text-xs font-medium text-white transition active:scale-[0.97] disabled:opacity-50 dark:bg-white dark:text-black"
                >
                  {busy === 'battery' ? <Loader2 size={13} className="animate-spin" /> : <ShieldCheck size={13} />}
                  {status?.batteryOptimizationIgnored ? '已在白名单中' : '一键加入白名单'}
                </button>
                <button
                  onClick={openBatteryOptimizationSettings}
                  className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-2 px-3.5 py-2 text-xs font-medium text-secondary transition hover:text-primary active:scale-[0.97]"
                >
                  系统列表
                  <ExternalLink size={11} />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {has('service') && isNativeAndroid && (
        <div className="rounded-3xl border border-hairline bg-surface p-4">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-sky-500/10 text-sky-600 dark:text-sky-400">
              <RefreshCw size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-primary">后台常驻连接服务</h3>
                <StatusBadge ok={status?.serviceRunning && status?.keepAliveEnabled} okText="保活运行中" badText="未开启" />
              </div>
              <p className="mt-1 text-xs leading-relaxed text-secondary">
                通过系统前台服务与唤醒锁保持实时连接不断线，并支持开机后自动恢复后台连接。通知栏会显示一条低存在感常驻提示。
              </p>
              <div className="mt-3 flex items-center justify-between">
                <span className="text-xs font-medium text-secondary">
                  {status?.keepAliveEnabled ? '已启用（关机重启后自动恢复）' : '开启以获得类 QQ 持续在线体验'}
                </span>
                <ToggleSwitch
                  checked={!!status?.keepAliveEnabled}
                  onChange={async (val) => {
                    const s = await setKeepAliveEnabled(val);
                    if (s) {
                      setStatus(s);
                      onStatusChange?.(s);
                    }
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export const StatusBadge: React.FC<{ ok?: boolean; okText: string; badText: string }> = ({ ok, okText, badText }) => {
  if (ok) {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
        <CheckCircle2 size={11} />
        {okText}
      </span>
    );
  }
  return (
    <span className="shrink-0 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">{badText}</span>
  );
};

const ToggleSwitch: React.FC<{ checked: boolean; onChange: (v: boolean) => void }> = ({ checked, onChange }) => (
  <button
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`relative h-7 w-12 rounded-full transition-colors duration-200 ${checked ? 'bg-brand-500' : 'bg-zinc-300 dark:bg-zinc-700'}`}
  >
    <span
      className={`absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-transform duration-200 ${
        checked ? 'translate-x-[22px]' : 'translate-x-0.5'
      }`}
    />
  </button>
);
