import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { KeepAliveStatus } from '../lib/types';
import {
  getKeepAliveStatus,
  isNativeAndroid,
  notifyNewMessage,
  openAppDetailsSettings,
  openAutoStartSettings,
  openBatteryOptimizationSettings,
  openNotificationSettings,
  openMessageChannelSettings,
  sendNativeTestNotification,
  requestBatteryOptimizationExemption,
  requestNotificationPermission,
  setAutostartConfirmed,
  setKeepAliveEnabled,
} from '../lib/keepAlive';
import { Icon } from './Icon';

interface Props {
  sections?: Array<'notification' | 'autostart' | 'battery' | 'service'>;
  onStatusChange?: (s: KeepAliveStatus) => void;
  onToast?: (msg: string) => void;
  bare?: boolean;
}

function autostartHint(manufacturer: string, brand: string): string {
  const m = `${manufacturer} ${brand}`.toLowerCase();
  if (m.includes('xiaomi') || m.includes('redmi') || m.includes('poco')) return '在列表里找到 Chat，打开右侧开关';
  if (m.includes('huawei') || m.includes('honor')) return '选「手动管理」，勾选自启动和后台活动';
  if (m.includes('oppo') || m.includes('oneplus') || m.includes('realme')) return '打开 Chat 的「自启动」开关';
  if (m.includes('vivo') || m.includes('iqoo')) return '打开 Chat 的「自启动」开关';
  if (m.includes('samsung')) return '允许 Chat 后台活动，电池设为不受限制';
  if (m.includes('meizu')) return '允许 Chat 自启动并后台运行';
  return '在系统自启动列表中允许 Chat';
}

export const PermissionCenter: React.FC<Props> = ({ sections, onStatusChange, onToast, bare }) => {
  const [status, setStatus] = useState<KeepAliveStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [tip, setTip] = useState<string | null>(null);
  const [showAutoGuide, setShowAutoGuide] = useState(false);
  const visibleRef = useRef(true);

  const showTip = useCallback(
    (msg: string) => {
      setTip(msg);
      onToast?.(msg);
      window.clearTimeout((showTip as any)._t);
      (showTip as any)._t = window.setTimeout(() => setTip((cur) => (cur === msg ? null : cur)), 3500);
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

  const openAutoStart = async () => {
    setShowAutoGuide(true);
    try {
      const res = await openAutoStartSettings();
      if (res.fallback) showTip('已打开应用详情页，请在页面内找到自启动选项');
    } catch {
      showTip('请前往系统设置的应用管理中开启自启动');
    }
    setTimeout(refresh, 800);
  };

  return (
    <div>
      <div
        className={
          bare
            ? 'overflow-hidden'
            : 'overflow-hidden rounded-3xl border border-md-outline-variant bg-md-card'
        }
      >
        {has('notification') && (
          <>
            <Row
              title="消息通知与悬浮横幅"
              desc={
                !status?.notificationsEnabled
                  ? '通知权限未开启，收不到任何系统提醒'
                  : status?.bannerEnabled === false
                    ? '通知已开启，但「悬浮/横幅提醒」未开启（不会有横幅弹出）'
                    : status?.focusSupported
                      ? '横幅提醒已开启，已适配澎湃焦点通知/超级岛参数'
                      : '通知与横幅提醒均已开启'
              }
              right={
                status?.notificationsEnabled && status?.bannerEnabled !== false ? (
                  <div className="flex items-center gap-2">
                    <span className="flex items-center gap-1 text-[13px] font-medium text-md-primary">
                      <Icon name="check_circle" size={17} filled />
                      已开启
                    </span>
                    <ActionButton
                      label={busy === 'test' ? '…' : '测试'}
                      outlined
                      onClick={async () => {
                        setBusy('test');
                        try {
                          await sendNativeTestNotification();
                          showTip('已发送测试通知：请观察是否弹出横幅、听到铃声并看到桌面角标');
                        } catch {
                          showTip('测试通知发送失败，请检查通知渠道设置');
                        }
                        setBusy(null);
                      }}
                    />
                  </div>
                ) : (
                  <ActionButton
                    label={busy === 'notif' ? '…' : status?.notificationsEnabled ? '开横幅' : '去开启'}
                    onClick={async () => {
                      setBusy('notif');
                      if (!status?.notificationsEnabled) {
                        const ok = await requestNotificationPermission();
                        if (ok && isNativeAndroid) openMessageChannelSettings().catch(() => undefined);
                      } else if (isNativeAndroid) {
                        openMessageChannelSettings().catch(() => undefined);
                      }
                      await refresh();
                      setBusy(null);
                    }}
                  />
                )
              }
              onClick={isNativeAndroid && status?.notificationsEnabled ? openMessageChannelSettings : undefined}
            />

            {isNativeAndroid && (
              <>
                <Row
                  title="悬浮通知 / 提示音 / 焦点通知"
                  desc={
                    status?.isXiaomi
                      ? '在渠道设置里打开「悬浮通知」；若系统提供「焦点通知」开关请一并打开（未开焦点权限时自动降级横幅）'
                      : status?.isHuawei
                        ? '鸿蒙 4 默认关闭「横幅通知」且不能由应用代码强开，请在页面里开启「横幅通知」与「锁屏通知」'
                        : '打开消息渠道的悬浮横幅、声音与震动开关'
                  }
                  right={<ActionButton label="去开启横幅" outlined onClick={() => openMessageChannelSettings().catch(() => undefined)} />}
                />
                <Row
                  title="桌面图标红点/角标"
                  desc={
                    status?.isXiaomi
                      ? '小米/澎湃「显示桌面图标角标」默认关闭！点此进入开启它（桌面显示圆点或数字可在桌面设置里切换）'
                      : status?.isHuawei
                        ? '点此进入「桌面图标角标」开关页开启；开启后新消息会在桌面图标右上角显示红点/数字'
                        : '点此检查系统「桌面图标角标」开关是否已允许 Chat'
                  }
                  right={<ActionButton label="开启桌面角标" onClick={() => openNotificationSettings().catch(() => undefined)} />}
                  onClick={() => openNotificationSettings().catch(() => undefined)}
                />
              </>
            )}
          </>
        )}

        {has('autostart') && isNativeAndroid && (
          <>
            <Row
              title="自启动权限"
              desc={
                status?.autostartConfirmed
                  ? '已确认开启（如需修改可点右侧重新设置）'
                  : autostartHint(status?.manufacturer || '', status?.brand || '')
              }
              right={
                status?.autostartConfirmed ? (
                  <div className="flex items-center gap-2">
                    <span className="flex items-center gap-1 text-[13px] font-medium text-md-primary">
                      <Icon name="check_circle" size={17} filled />
                      已开启
                    </span>
                    <ActionButton label="重设" outlined onClick={openAutoStart} />
                  </div>
                ) : (
                  <ActionButton label="去开启" onClick={openAutoStart} />
                )
              }
              onClick={openAutoStart}
            />
            {showAutoGuide && !status?.autostartConfirmed && (
              <div className="mx-4 mb-3 rounded-2xl bg-md-sel px-4 py-3 text-[12px] leading-relaxed text-md-on-sel">
                <div>已在系统页面中打开「Chat」的自启动开关后，点击下方确认（未开启则每次打开 App 都会红色警告）：</div>
                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  <button
                    onClick={async () => {
                      const s = await setAutostartConfirmed(true);
                      if (s) {
                        setStatus(s);
                        onStatusChange?.(s);
                      }
                      showTip('已记录自启动权限为已开启');
                    }}
                    className="rounded-full bg-md-primary-bg px-4 py-1.5 text-[12px] font-medium text-md-on-primary"
                  >
                    我已开启自启动
                  </button>
                  <button onClick={openAutoStart} className="font-medium underline underline-offset-2">
                    再去设置一次
                  </button>
                  <button onClick={openAppDetailsSettings} className="font-medium underline underline-offset-2">
                    应用详情
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {has('battery') && isNativeAndroid && (
          <Row
            title="忽略电池优化"
            desc="避免系统清理后台或休眠时断开连接"
            right={
              status?.batteryOptimizationIgnored ? (
                <span className="flex items-center gap-1.5 text-[13px] font-medium text-md-primary">
                  <Icon name="check_circle" size={17} filled />
                  已开启
                </span>
              ) : (
                <ActionButton
                  label={busy === 'battery' ? '…' : '去开启'}
                  onClick={async () => {
                    setBusy('battery');
                    try {
                      const s = await requestBatteryOptimizationExemption();
                      if (s) {
                        setStatus(s);
                        onStatusChange?.(s);
                      }
                    } catch {
                      await openBatteryOptimizationSettings();
                    }
                    setTimeout(refresh, 1200);
                    setBusy(null);
                  }}
                />
              )
            }
          />
        )}

        {has('service') && isNativeAndroid && (
          <Row
            title="后台常驻连接"
            desc="保持消息长连接在线（通知栏保留一条常驻提示）"
            right={
              <ToggleSwitch
                checked={!!status?.keepAliveEnabled && status?.serviceRunning}
                onChange={async (val) => {
                  const s = await setKeepAliveEnabled(val);
                  if (s) {
                    setStatus(s);
                    onStatusChange?.(s);
                  }
                }}
              />
            }
          />
        )}

        {!isNativeAndroid && has('notification') && (has('autostart') || has('battery') || has('service')) && (
          <Row
            title="后台保活与自启动"
            desc="自启动、电池白名单和常驻服务在 Android 客户端中提供"
            right={
              <span className="rounded-full bg-md-container px-3 py-1 text-[12px] font-medium text-md-secondary">仅 App</span>
            }
          />
        )}
      </div>

      {tip && (
        <div className="mt-3 rounded-2xl bg-md-sel px-4 py-2.5 text-[12px] leading-relaxed text-md-on-sel">{tip}</div>
      )}
    </div>
  );
};

const Row: React.FC<{
  title: string;
  desc?: string;
  right?: React.ReactNode;
  onClick?: () => void;
}> = ({ title, desc, right, onClick }) => {
  return (
    <div
      onClick={onClick}
      className={`flex items-center justify-between gap-3 border-b border-md-outline-variant px-5 py-4 last:border-b-0 ${
        onClick ? 'cursor-pointer transition-colors hover:bg-md-container/60' : ''
      }`}
    >
      <div className="min-w-0">
        <div className="text-[15px] font-medium text-md-on-surface">{title}</div>
        {desc && <div className="mt-0.5 text-[13px] leading-snug text-md-secondary">{desc}</div>}
      </div>
      {right && <div className="shrink-0" onClick={(e) => onClick && e.stopPropagation()}>{right}</div>}
    </div>
  );
};

const ActionButton: React.FC<{ label: string; onClick?: (e: React.MouseEvent) => void; outlined?: boolean }> = ({
  label,
  onClick,
  outlined,
}) => (
  <button
    onClick={(e) => {
      e.stopPropagation();
      onClick?.(e);
    }}
    className={`md-btn-transition h-9 rounded-full px-4 text-[13px] font-medium ${
      outlined
        ? 'border border-md-outline text-md-primary hover:bg-md-sel/30'
        : 'bg-md-primary-bg text-md-on-primary hover:opacity-90'
    }`}
  >
    {label}
  </button>
);

const ToggleSwitch: React.FC<{ checked: boolean; onChange: (v: boolean) => void }> = ({ checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`relative flex h-[32px] w-[52px] shrink-0 items-center rounded-full transition-colors duration-200 ${
      checked
        ? 'bg-md-primary-bg'
        : 'border-2 border-md-outline bg-md-container-high'
    }`}
  >
    <span
      className={`absolute flex items-center justify-center rounded-full transition-all duration-200 ${
        checked ? 'left-[24px] h-[24px] w-[24px] bg-white text-[#0b57d0]' : 'left-[6px] h-[16px] w-[16px] bg-md-secondary'
      }`}
    >
      {checked && <Icon name="check" size={16} />}
    </span>
  </button>
);
