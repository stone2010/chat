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
  requestBatteryOptimizationExemption,
  requestNotificationPermission,
  setKeepAliveEnabled,
} from '../lib/keepAlive';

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

  return (
    <div>
      <div className={bare ? "border-t border-b border-hairline bg-surface" : "overflow-hidden rounded-[10px] bg-surface"}>
        {has('notification') && (
          <Row
            title="消息通知"
            desc="锁屏或切到其他应用时提醒新消息"
            right={
              status?.notificationsEnabled ? (
                <span className="text-[13px] text-secondary">已开启</span>
              ) : (
                <ActionButton
                  label={busy === 'notif' ? '…' : '去开启'}
                  onClick={async () => {
                    setBusy('notif');
                    const ok = await requestNotificationPermission();
                    if (ok) await notifyNewMessage('Chat', '通知已开启');
                    await refresh();
                    setBusy(null);
                  }}
                />
              )
            }
            onPress={isNativeAndroid && status?.notificationsEnabled ? openNotificationSettings : undefined}
            last={!isNativeAndroid || !has('autostart')}
          />
        )}

        {has('autostart') && isNativeAndroid && (
          <>
            <Row
              title="自启动权限"
              desc={autostartHint(status?.manufacturer || '', status?.brand || '')}
              right={<ActionButton label="去设置" secondary />}
              onClick={async () => {
                setShowAutoGuide(true);
                try {
                  const res = await openAutoStartSettings();
                  if (res.fallback) showTip('已打开应用详情页，请在页面内找到自启动选项');
                } catch {
                  showTip('请前往系统设置的应用管理中开启自启动');
                }
                setTimeout(refresh, 800);
              }}
            />
            {showAutoGuide && (
              <div className="border-t border-hairline bg-surface-2 px-4 py-3 text-[12px] leading-relaxed text-secondary">
                已为你打开系统页面，手动打开开关后返回这里即可。部分机型还需点下方「应用详情」将省电策略设为「无限制」。
                <button onClick={openAppDetailsSettings} className="ml-2 font-medium text-brand-500">
                  应用详情 ›
                </button>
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
                <span className="text-[13px] text-secondary">已开启</span>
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
            title="后台保活能力"
            desc="自启动、电池白名单和常驻服务仅 Android 客户端支持"
            right={<span className="text-[12px] text-tertiary">仅 App</span>}
            last
          />
        )}
      </div>

      {tip && (
        <div className="mt-2.5 rounded-[8px] bg-surface-2 px-3.5 py-2.5 text-[12px] leading-relaxed text-secondary">
          {tip}
        </div>
      )}
    </div>
  );
};

const Row: React.FC<{
  title: string;
  desc?: string;
  right?: React.ReactNode;
  onClick?: () => void;
  onPress?: () => void;
  last?: boolean;
}> = ({ title, desc, right, onClick, last }) => {
  const handleClick = onClick;
  return (
    <div
      onClick={handleClick}
      className={`flex items-center justify-between gap-3 px-4 py-3 ${last ? '' : 'border-b border-hairline'} ${
        handleClick ? 'cursor-pointer active:bg-surface-2' : ''
      }`}
    >
      <div className="min-w-0">
        <div className="text-[15px] text-primary">{title}</div>
        {desc && <div className="mt-0.5 text-[12px] leading-snug text-secondary">{desc}</div>}
      </div>
      {right && <div className="shrink-0">{right}</div>}
    </div>
  );
};

const ActionButton: React.FC<{ label: string; onClick?: (e: React.MouseEvent) => void; secondary?: boolean }> = ({
  label,
  onClick,
  secondary,
}) => (
  <button
    onClick={(e) => {
      e.stopPropagation();
      onClick?.(e);
    }}
    className={`rounded-[7px] px-3 py-1.5 text-[12px] font-medium transition active:opacity-80 ${
      secondary
        ? 'border border-strong text-primary'
        : 'bg-brand-500 text-white'
    }`}
  >
    {label}
  </button>
);

const ToggleSwitch: React.FC<{ checked: boolean; onChange: (v: boolean) => void }> = ({ checked, onChange }) => (
  <button
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`relative h-[26px] w-[44px] rounded-full transition-colors duration-200 ${checked ? 'bg-brand-500' : 'bg-[#D6D6DA] dark:bg-[#3A3A40]'}`}
  >
    <span
      className={`absolute top-[2px] h-[22px] w-[22px] rounded-full bg-white transition-transform duration-200 ${
        checked ? 'translate-x-[20px]' : 'translate-x-[2px]'
      }`}
    />
  </button>
);
