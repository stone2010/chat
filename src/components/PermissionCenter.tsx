import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { KeepAliveStatus } from '../lib/types';
import {
  getKeepAliveStatus,
  isNativeAndroid,
  openAppDetailsSettings,
  openAutoStartSettings,
  openBatteryOptimizationSettings,
  openGlobalNotificationSettings,
  openMessageChannelSettings,
  openMiuiPermissionEditor,
  openNotificationSettings,
  requestBatteryOptimizationExemption,
  requestNotificationPermission,
  requestOverlayPermission,
  sendNativeTestNotification,
  setAutostartConfirmed,
  setHuaweiSetupConfirmed,
  setKeepAliveEnabled,
  setMiuiSetupConfirmed,
  setOverlayPopupEnabled,
  testNotificationOnHomeScreen,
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

  const popupReady = !!status?.overlayEnabled && status?.overlayPopupEnabled !== false;
  const xiaomiBannerOk = popupReady || !!status?.miuiSetupConfirmed;
  const huaweiBannerOk = popupReady || !!status?.huaweiSetupConfirmed;

  return (
    <div>
      {has('notification') && status?.isXiaomi && (
        <div className="mb-4 overflow-hidden rounded-3xl border-2 border-[#f59e0b] bg-[#fffbeb] shadow-sm">
          <div className="bg-[#f59e0b] px-4 py-3 text-white">
            <div className="text-[16px] font-bold">小米 / 澎湃 弹出与桌面红点专修</div>
            <div className="mt-0.5 text-[12px] leading-snug text-amber-50">
              系统默认关闭第三方应用的「浮動通知」和「应用图标角标」，且不能用代码强开。按下面两步开一次即可永久生效。
            </div>
          </div>
          <div className="space-y-4 px-4 py-4">
            {/* 方式一：悬浮窗兜底 */}
            <div className="rounded-2xl border border-amber-200 bg-white p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-bold text-slate-900">① 顶部悬浮窗弹窗（最省事，推荐）</span>
                {popupReady && (
                  <span className="rounded-full bg-green-600 px-2 py-0.5 text-[11px] font-semibold text-white">已生效</span>
                )}
              </div>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600">
                {popupReady
                  ? '已在屏幕顶层开启消息卡片弹窗：即使不开系统浮動通知，后台来消息也会直接从屏幕顶部弹出。'
                  : '小米不让普通应用默认弹系统横幅。开启这个只需在系统弹窗里打开 1 个开关，后台来消息就能直接在你屏幕上弹出卡片。'}
              </p>
              {!popupReady ? (
                <button
                  onClick={async () => {
                    setBusy('overlay');
                    try {
                      const r = await requestOverlayPermission();
                      if (r) {
                        setStatus(r.status);
                        onStatusChange?.(r.status);
                      }
                      showTip('请在打开的页面里把「允许显示在其他应用上层」开关打开，然后返回本应用');
                    } catch {
                      showTip('无法打开悬浮窗设置页，请前往应用详情 → 权限 → 悬浮窗开启');
                    }
                    setTimeout(refresh, 1500);
                    setBusy(null);
                  }}
                  className="mt-3 h-11 w-full rounded-xl bg-[#2E52FF] text-[14px] font-semibold text-white active:opacity-90"
                >
                  {busy === 'overlay' ? '正在打开…' : '一键开启悬浮窗弹窗（1 个开关搞定）'}
                </button>
              ) : (
                <div className="mt-3 flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                  <span className="text-[12.5px] font-medium text-slate-700">启用顶部悬浮卡片弹窗</span>
                  <ToggleSwitch
                    checked={status?.overlayPopupEnabled !== false}
                    onChange={async (v) => {
                      const s = await setOverlayPopupEnabled(v);
                      if (s) setStatus(s);
                    }}
                  />
                </div>
              )}
            </div>

            {/* 方式二：系统原生浮動通知 + 应用图标角标 */}
            <div className="rounded-2xl border border-amber-200 bg-white p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-bold text-slate-900">② 系统浮動通知 + 应用图标角标（红点必开）</span>
                {status?.miuiSetupConfirmed && (
                  <span className="rounded-full bg-green-600 px-2 py-0.5 text-[11px] font-semibold text-white">已确认</span>
                )}
              </div>
              <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[12.5px] leading-relaxed text-slate-700">
                <li>
                  点下方「去系统通知页」进入 Chat 通知设置（<b>注意是应用通知页，不是单个渠道页</b>）
                </li>
                <li>
                  打开 <b className="text-[#b45309]">「浮動通知」</b>（部分版本叫「悬浮通知」）→ 负责屏幕顶部弹出横幅
                </li>
                <li>
                  打开 <b className="text-[#b45309]">「应用图标角标」</b>（或「显示桌面图标角标」）→ 负责桌面红点
                </li>
                <li>
                  点进 <b className="text-[#b45309]">「已分组通知规则」</b>，把「推荐」改成 <b className="text-[#b91c1c]">「重要」</b>（否则 MIUI 会把消息塞进「不重要通知」，不响铃、不弹出、不出红点！）
                </li>
              </ol>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  onClick={() => openNotificationSettings().catch(() => undefined)}
                  className="h-10 flex-1 rounded-xl bg-[#2E52FF] px-3 text-[13px] font-semibold text-white active:opacity-90"
                >
                  去系统通知页开启这3项
                </button>
                <button
                  onClick={async () => {
                    const s = await setMiuiSetupConfirmed(true);
                    if (s) setStatus(s);
                    showTip('已记录确认。可点击下方「回桌面实测」验证弹窗与红点');
                  }}
                  className="h-10 rounded-xl border border-[#2E52FF] bg-white px-3 text-[13px] font-semibold text-[#2E52FF]"
                >
                  我已开启这3项
                </button>
              </div>
              <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1.5 text-[12px] font-medium text-md-primary">
                <button className="underline underline-offset-2" onClick={() => openGlobalNotificationSettings().catch(() => undefined)}>
                  全局桌面图标角标总开关 →
                </button>
                <button className="underline underline-offset-2" onClick={() => openMiuiPermissionEditor().catch(() => undefined)}>
                  后台弹出界面/悬浮窗权限页 →
                </button>
              </div>
            </div>

            {/* 桌面实测 */}
            <button
              onClick={async () => {
                setBusy('hometest');
                try {
                  await testNotificationOnHomeScreen();
                  showTip('已退回桌面！请盯着 Chat 图标：现在和第 4 秒会各弹一条消息并点亮角标');
                } catch {
                  showTip('实测发送失败，请检查通知权限');
                }
                setBusy(null);
              }}
              className="h-11 w-full rounded-xl bg-[#16a34a] text-[14px] font-semibold text-white active:bg-green-700"
            >
              {busy === 'hometest' ? '正在退回桌面…' : '实测：退回桌面连发 2 条，亲眼看弹出和红点'}
            </button>

            <p className="text-[11.5px] leading-relaxed text-slate-500">
              关于「焦点通知 / 超级岛」：小米官方仅向通过企业认证、上架小米应用商店并完成签名白名单审核的应用（且走 MiPush 通道）开放，个人侧载安装包系统直接返回无权限，无法强制显示。上方「悬浮窗卡片 + 铃声震动 + 桌面角标」可完整替代其提醒效果。
            </p>
          </div>
        </div>
      )}

      {has('notification') && status?.isHuawei && (
        <div className="mb-4 overflow-hidden rounded-3xl border-2 border-[#2563eb] bg-[#eff6ff] shadow-sm">
          <div className="bg-[#2563eb] px-4 py-3 text-white">
            <div className="text-[16px] font-bold">华为 / 鸿蒙 横幅弹出、桌面红点与后台适配</div>
            <div className="mt-0.5 text-[12px] leading-snug text-blue-50">
              鸿蒙 4 对非白名单应用默认关闭「横幅通知」且不支持代码强开。按下面三步设置一次即可稳定弹出、亮红点。
            </div>
          </div>
          <div className="space-y-4 px-4 py-4">
            {/* ① 悬浮窗顶层卡片 */}
            <div className="rounded-2xl border border-blue-200 bg-white p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-bold text-slate-900">① 顶部悬浮窗弹窗（不受鸿蒙横幅开关限制，推荐）</span>
                {popupReady && (
                  <span className="rounded-full bg-green-600 px-2 py-0.5 text-[11px] font-semibold text-white">已生效</span>
                )}
              </div>
              <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600">
                {popupReady
                  ? '已在屏幕顶层开启消息卡片弹窗：即使系统「横幅通知」没开，后台来消息也会直接从屏幕顶部弹出，点卡片直达聊天。'
                  : '开启「在其他应用上层显示」这一个权限后，Chat 来消息直接在屏幕最上方画出卡片，无需等系统横幅白名单。'}
              </p>
              {!popupReady ? (
                <button
                  onClick={async () => {
                    setBusy('hw-overlay');
                    try {
                      const r = await requestOverlayPermission();
                      if (r) {
                        setStatus(r.status);
                        onStatusChange?.(r.status);
                      }
                      showTip('请在打开的页面里打开「允许显示在其他应用上层 / 悬浮窗」开关，然后返回本应用');
                    } catch {
                      showTip('无法打开悬浮窗设置页，请在系统设置中搜索「悬浮窗」为 Chat 开启');
                    }
                    setTimeout(refresh, 1500);
                    setBusy(null);
                  }}
                  className="mt-3 h-11 w-full rounded-xl bg-[#2E52FF] text-[14px] font-semibold text-white active:opacity-90"
                >
                  {busy === 'hw-overlay' ? '正在打开…' : '一键开启悬浮窗弹窗（只需开 1 个开关）'}
                </button>
              ) : (
                <div className="mt-3 flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2">
                  <span className="text-[12.5px] font-medium text-slate-700">启用顶部悬浮卡片弹窗</span>
                  <ToggleSwitch
                    checked={status?.overlayPopupEnabled !== false}
                    onChange={async (v) => {
                      const s = await setOverlayPopupEnabled(v);
                      if (s) setStatus(s);
                    }}
                  />
                </div>
              )}
            </div>

            {/* ② 系统横幅与角标 */}
            <div className="rounded-2xl border border-blue-200 bg-white p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-bold text-slate-900">② 系统「横幅通知」+「桌面图标角标」</span>
                {status?.huaweiSetupConfirmed && (
                  <span className="rounded-full bg-green-600 px-2 py-0.5 text-[11px] font-semibold text-white">已确认</span>
                )}
              </div>
              <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[12.5px] leading-relaxed text-slate-700">
                <li>
                  点下方按钮进入 <b>Chat 应用通知总页</b>（注意不是单个渠道页，开关就在这个总页里）
                </li>
                <li>
                  打开 <b className="text-[#1d4ed8]">「横幅通知」</b>（鸿蒙 4 默认关闭）和 <b className="text-[#1d4ed8]">「允许通知」</b>
                </li>
                <li>
                  打开 <b className="text-[#1d4ed8]">「桌面图标角标」</b>；若页面里有「锁屏通知」也一并打开
                </li>
                <li>
                  若开关开了仍没角标：去系统「设置 → 桌面和壁纸 → 桌面设置 → 桌面图标角标」确认桌面总开关已开启
                </li>
              </ol>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  onClick={() => openNotificationSettings().catch(() => undefined)}
                  className="h-10 flex-1 rounded-xl bg-[#2E52FF] px-3 text-[13px] font-semibold text-white active:opacity-90"
                >
                  去 Chat 通知页开启横幅/角标
                </button>
                <button
                  onClick={async () => {
                    const s = await setHuaweiSetupConfirmed(true);
                    if (s) setStatus(s);
                    showTip('已记录确认。可点击下方「实测」退回桌面验证');
                  }}
                  className="h-10 rounded-xl border border-[#2E52FF] bg-white px-3 text-[13px] font-semibold text-[#2E52FF]"
                >
                  我已开启这2项
                </button>
              </div>
              {status?.huaweiBadgeLastResult ? (
                <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-500">
                  角标接口状态：{status.huaweiBadgeLastResult}
                </p>
              ) : null}
              <button
                className="mt-2 text-[12px] font-medium text-md-primary underline underline-offset-2"
                onClick={() => openGlobalNotificationSettings().catch(() => undefined)}
              >
                检查系统通知与角标总设置 →
              </button>
            </div>

            {/* ③ 鸿蒙后台保活 */}
            <div className="rounded-2xl border border-blue-200 bg-white p-3.5">
              <div className="text-[14px] font-bold text-slate-900">③ 防止鸿蒙杀后台收不到消息</div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-slate-600">
                鸿蒙对后台限制很严，请把 Chat 设为「手动管理」并勾满 3 项，同时允许忽略电池优化：
                <br />· 自启动　· 关联启动　· 后台活动
              </p>
              <div className="mt-2.5 flex flex-wrap gap-2">
                <button
                  onClick={openAutoStart}
                  className="h-10 flex-1 rounded-xl bg-[#0f172a] px-3 text-[13px] font-semibold text-white"
                >
                  去启动管理勾 3 项
                </button>
                <button
                  onClick={async () => {
                    await requestBatteryOptimizationExemption().catch(() => undefined);
                    setTimeout(refresh, 1000);
                  }}
                  className="h-10 rounded-xl border border-slate-300 bg-white px-3 text-[12.5px] font-semibold text-slate-700"
                >
                  允许后台运行(电池)
                </button>
              </div>
              <p className="mt-2 text-[11.5px] text-slate-500">小提示：上滑进入多任务卡片界面，按住 Chat 卡片往下拉一下加锁，后台更不容易被清理。</p>
            </div>

            <button
              onClick={async () => {
                setBusy('hw-hometest');
                try {
                  await testNotificationOnHomeScreen();
                  showTip('已退回桌面！请盯着 Chat 图标：现在和第 4.5 秒会各弹一条消息并点亮角标');
                } catch {
                  showTip('实测发送失败，请检查通知权限');
                }
                setBusy(null);
              }}
              className="h-11 w-full rounded-xl bg-[#16a34a] text-[14px] font-semibold text-white active:bg-green-700"
            >
              {busy === 'hw-hometest' ? '正在退回桌面…' : '实测：退回桌面连发 2 条，亲眼看弹出和红点'}
            </button>

            <p className="text-[11.5px] leading-relaxed text-slate-500">
              关于华为「实况窗 / 灵动胶囊」：鸿蒙官方仅向通过华为应用市场上架审核、属于特定服务场景（出行、外卖、航班等）的应用通过 Push Kit 开放，个人侧载 APK 无系统接口。上方「悬浮窗卡片 + 系统横幅铃声 + 桌面角标」可替代实现消息实时弹出提醒。
            </p>
          </div>
        </div>
      )}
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
                  : status?.isXiaomi
                    ? popupReady
                      ? '顶部悬浮窗弹窗已生效（不受系统浮動通知开关影响）'
                      : status?.miuiSetupConfirmed
                        ? '已确认开启系统浮動通知与图标角标'
                        : '系统通知已开，但小米「浮動通知」/「图标角标」需按上方专修卡单独开启'
                    : status?.isHuawei
                      ? popupReady
                        ? '顶部悬浮窗弹窗已生效（不受鸿蒙横幅开关限制）'
                        : status?.huaweiSetupConfirmed
                          ? '已确认开启系统横幅通知与桌面图标角标'
                          : status?.bannerEnabled !== false
                            ? '系统横幅渠道重要级正常（若桌面无红点请按上方专修卡检查角标开关）'
                            : '鸿蒙 4 默认关闭「横幅通知」，请按上方专修卡开启或开启悬浮窗弹窗'
                      : status?.bannerEnabled === false
                        ? '通知已开启，但「悬浮/横幅提醒」未开启（不会有横幅弹出）'
                        : '通知与横幅提醒均已开启'
              }
              right={
                status?.notificationsEnabled && (status?.isXiaomi ? xiaomiBannerOk : status?.isHuawei ? huaweiBannerOk : status?.bannerEnabled !== false) ? (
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
                          if (ok && isNativeAndroid) {
                            (status?.isHuawei ? openNotificationSettings() : openMessageChannelSettings()).catch(() => undefined);
                          }
                        } else if (isNativeAndroid) {
                          (status?.isHuawei ? openNotificationSettings() : openMessageChannelSettings()).catch(() => undefined);
                        }
                        await refresh();
                        setBusy(null);
                      }}
                  />
                )
              }
              onClick={isNativeAndroid && status?.notificationsEnabled ? (status?.isHuawei ? openNotificationSettings : openMessageChannelSettings) : undefined}
            />

            {isNativeAndroid && (
              <>
                <Row
                  title="悬浮通知 / 提示音 / 焦点通知"
                  desc={
                    status?.isXiaomi
                      ? '在应用通知总页打开「浮動通知」，并把「已分组通知规则」设为「重要」'
                      : status?.isHuawei
                        ? '鸿蒙 4 默认关闭「横幅通知」且不能由应用代码强开，请在应用通知总页开启「横幅通知」（非单个渠道页）'
                        : '打开消息渠道的悬浮横幅、声音与震动开关'
                  }
                  right={
                    <ActionButton
                      label={status?.isXiaomi ? '去开浮動通知' : status?.isHuawei ? '去开横幅通知' : '去开启横幅'}
                      outlined
                      onClick={() =>
                        (status?.isXiaomi || status?.isHuawei ? openNotificationSettings() : openMessageChannelSettings()).catch(() => undefined)
                      }
                    />
                  }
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
