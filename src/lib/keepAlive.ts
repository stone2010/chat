import { registerPlugin, Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { KeepAliveStatus } from './types';
import { getStoredConfig } from './supabaseClient';

export const MESSAGE_CHANNEL_ID = 'chat_messages_v3';

export interface KeepAlivePluginApi {
  getStatus(): Promise<KeepAliveStatus>;
  setAutostartConfirmed(options: { confirmed: boolean }): Promise<KeepAliveStatus>;
  openAutoStartSettings(): Promise<{ opened: boolean; fallback: boolean; message: string }>;
  openAppDetailsSettings(): Promise<void>;
  requestBatteryOptimizationExemption(): Promise<KeepAliveStatus>;
  openBatteryOptimizationSettings(): Promise<void>;
  openNotificationSettings(): Promise<void>;
  openNotificationChannelSettings(options?: { channelId?: string }): Promise<void>;
  startKeepAliveService(): Promise<KeepAliveStatus>;
  stopKeepAliveService(): Promise<KeepAliveStatus>;
  showMessageNotification(options: {
    title: string;
    body: string;
    conversationId?: string;
    createdAt?: number;
    createdAtIso?: string;
    unreadCount?: number;
    totalUnread?: number;
    silent?: boolean;
  }): Promise<void>;
  syncAuth(options: {
    url: string;
    anonKey: string;
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    userId: string;
  }): Promise<KeepAliveStatus>;
  getLatestAuth(): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    updatedAt: number;
    userId: string;
  }>;
  clearAuth(): Promise<void>;
  setBadgeCount(options: { count: number }): Promise<void>;
  setActiveConversation(options: { conversationId: string }): Promise<void>;
  sendTestNotification(): Promise<void>;
  testNotificationOnHomeScreen(): Promise<KeepAliveStatus>;
  requestOverlayPermission(): Promise<{ granted: boolean; opened: boolean; status: KeepAliveStatus }>;
  setOverlayPopupEnabled(options: { enabled: boolean }): Promise<KeepAliveStatus>;
  setMiuiSetupConfirmed(options: { confirmed: boolean }): Promise<KeepAliveStatus>;
  setHuaweiSetupConfirmed(options: { confirmed: boolean }): Promise<KeepAliveStatus>;
  openGlobalNotificationSettings(): Promise<void>;
  openMiuiPermissionEditor(): Promise<void>;
  markConversationRead(options: { conversationId: string; remainingUnread: number }): Promise<void>;
  getLaunchConversation(): Promise<{ conversationId: string }>;
  downloadAndInstall(options: { url: string }): Promise<{ started: boolean; needPermission: boolean; downloadId?: number }>;
  prefetchUpdate(options: { url: string; version: string }): Promise<{ ok: boolean; state: UpdateDownloadState }>;
  startSeamlessUpdate(options: { url: string; version: string }): Promise<UpdateDownloadState>;
  getUpdateDownloadState(): Promise<UpdateDownloadState>;
  openDownloadInBrowser(options: { url: string }): Promise<void>;
  addListener(eventName: string, listenerFunc: (data: any) => void): Promise<PluginListenerHandle>;
}

const KeepAliveNative = registerPlugin<KeepAlivePluginApi>('KeepAlive');

export const isNativeAndroid = Capacitor.getPlatform() === 'android' && Capacitor.isNativePlatform();
export const isNative = Capacitor.isNativePlatform();

export async function getKeepAliveStatus(): Promise<KeepAliveStatus> {
  if (isNativeAndroid) {
    try {
      return await KeepAliveNative.getStatus();
    } catch (e) {
      console.warn('getKeepAliveStatus failed', e);
    }
  }
  const granted = await checkNotificationPermission();
  return {
    notificationsEnabled: granted,
    batteryOptimizationIgnored: false,
    serviceRunning: false,
    keepAliveEnabled: false,
    manufacturer: 'Web',
    brand: 'Web',
    sdkInt: 0,
    autostartSupported: false,
    autostartRequired: false,
    autostartConfirmed: true,
  };
}

export async function checkNotificationPermission(): Promise<boolean> {
  try {
    const res = await LocalNotifications.checkPermissions();
    return res.display === 'granted';
  } catch {
    if (typeof Notification !== 'undefined') return Notification.permission === 'granted';
    return false;
  }
}

export async function requestNotificationPermission(): Promise<boolean> {
  try {
    const res = await LocalNotifications.requestPermissions();
    return res.display === 'granted';
  } catch {
    if (typeof Notification !== 'undefined') {
      return (await Notification.requestPermission()) === 'granted';
    }
    return false;
  }
}

export async function openAutoStartSettings() {
  if (!isNativeAndroid) return { opened: false, fallback: false, message: '' };
  return KeepAliveNative.openAutoStartSettings();
}

export async function setAutostartConfirmed(confirmed: boolean): Promise<KeepAliveStatus | null> {
  if (!isNativeAndroid) return null;
  return KeepAliveNative.setAutostartConfirmed({ confirmed });
}

export async function openAppDetailsSettings() {
  if (isNativeAndroid) await KeepAliveNative.openAppDetailsSettings();
}

export async function requestBatteryOptimizationExemption(): Promise<KeepAliveStatus | null> {
  if (!isNativeAndroid) return null;
  return KeepAliveNative.requestBatteryOptimizationExemption();
}

export async function openBatteryOptimizationSettings() {
  if (isNativeAndroid) await KeepAliveNative.openBatteryOptimizationSettings();
}

export async function openNotificationSettings() {
  if (isNativeAndroid) await KeepAliveNative.openNotificationSettings();
}

export async function openMessageChannelSettings() {
  if (isNativeAndroid) await KeepAliveNative.openNotificationChannelSettings({ channelId: MESSAGE_CHANNEL_ID });
}

export async function setKeepAliveEnabled(enabled: boolean): Promise<KeepAliveStatus | null> {
  if (!isNativeAndroid) return null;
  return enabled
    ? KeepAliveNative.startKeepAliveService()
    : KeepAliveNative.stopKeepAliveService();
}

export async function ensureNotificationChannels() {
  // 安卓端渠道统一由原生 ChatKeepAliveService.createNotificationChannels 创建（带完整铃声/震动/角标参数），
  // 避免 Capacitor JS createChannel 未设 sound 抢先创建同名渠道导致静音。
  if (isNativeAndroid) return;
  try {
    const channels = await LocalNotifications.listChannels();
    const ids = new Set(channels.channels.map((c) => c.id));
    if (!ids.has(MESSAGE_CHANNEL_ID)) {
      await LocalNotifications.createChannel({
        id: MESSAGE_CHANNEL_ID,
        name: '新消息提醒（横幅·铃声）',
        description: '收到好友或群聊新消息时的横幅、声音与红点提醒',
        importance: 5, // IMPORTANCE_HIGH
        visibility: 1, // public on lock screen
        vibration: true,
        lights: true,
      });
    }
  } catch (e) {
    console.warn('ensureNotificationChannels', e);
  }
}

let lastNotifyAt = 0;
export async function notifyNewMessage(
  title: string,
  body: string,
  conversationId?: string,
  extra?: { createdAtIso?: string; unreadCount?: number; totalUnread?: number; silent?: boolean },
) {
  const now = Date.now();
  if (now - lastNotifyAt < 300) return; // avoid burst spam
  lastNotifyAt = now;
  try {
    if (isNativeAndroid) {
      // App 在前台且不在看该会话时，额外弹一条应用内顶部横幅，确保即使系统「浮動通知」关闭也一定能看到
      if (!document.hidden && !extra?.silent && typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('chat:inapp-banner', {
            detail: { title, body: body.slice(0, 100), conversationId },
          }),
        );
      }
      // 走原生统一通知：新渠道横幅 + 声音震动 + 点击直达会话 + 桌面角标 + 前后台去重
      await KeepAliveNative.showMessageNotification({
        title,
        body: body.slice(0, 120),
        conversationId,
        createdAtIso: extra?.createdAtIso,
        unreadCount: extra?.unreadCount ?? 1,
        totalUnread: extra?.totalUnread,
        silent: extra?.silent,
      });
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const n = new Notification(title, { body, tag: conversationId });
      n.onclick = () => {
        window.focus();
        if (conversationId) window.dispatchEvent(new CustomEvent('chat:open-conversation', { detail: conversationId }));
        n.close();
      };
    }
  } catch (e) {
    console.warn('notifyNewMessage failed', e);
  }
}

export function addNotificationTapListener(cb: (conversationId: string) => void): Promise<PluginListenerHandle> | null {
  if (!isNative) return null;
  return (async () => {
    const handles: Array<{ remove: () => Promise<void> }> = [];
    try {
      handles.push(
        await LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
          const convId = event.notification.extra?.conversationId;
          if (convId) cb(String(convId));
        }),
      );
    } catch {
      // ignore
    }
    if (isNativeAndroid) {
      try {
        handles.push(
          await KeepAliveNative.addListener('notificationTap', (data: { conversationId?: string }) => {
            if (data?.conversationId) cb(String(data.conversationId));
          }),
        );
        // 冷启动时插件监听可能尚未注册，主动拉取一次点击携带的会话 ID
        const launch = await KeepAliveNative.getLaunchConversation().catch(() => ({ conversationId: '' }));
        if (launch?.conversationId) {
          window.setTimeout(() => cb(launch.conversationId), 600);
        }
      } catch {
        // ignore
      }
    }
    return {
      remove: async () => {
        await Promise.all(handles.map((h) => h.remove().catch(() => undefined)));
      },
    };
  })();
}

/** 把当前 Supabase 登录凭证同步给原生后台服务，使其脱离 WebView 独立拉取新消息 */
export async function syncNativeAuthFromBackend(backend: unknown): Promise<void> {
  if (!isNativeAndroid || !backend) return;
  const b = backend as { mode?: string; client?: SupabaseClient };
  if (b.mode !== 'supabase' || !b.client) return;
  const cfg = getStoredConfig();
  if (!cfg) return;
  try {
    const { data } = await b.client.auth.getSession();
    const s = data.session;
    if (!s || !s.access_token || !s.user?.id) return;
    await KeepAliveNative.syncAuth({
      url: cfg.url,
      anonKey: cfg.anonKey,
      accessToken: s.access_token,
      refreshToken: s.refresh_token || '',
      expiresAt: (s.expires_at || 0) * 1000,
      userId: s.user.id,
    });
  } catch (e) {
    console.warn('syncNativeAuth failed', e);
  }
}

/** 原生后台服务若自行刷新过 token，同步回 WebView 的 supabase-js，避免 refresh_token 轮换冲突 */
export async function restoreAuthFromNative(client: SupabaseClient): Promise<void> {
  if (!isNativeAndroid) return;
  try {
    const nativeAuth = await KeepAliveNative.getLatestAuth();
    if (!nativeAuth || !nativeAuth.accessToken || !nativeAuth.refreshToken) return;
    const { data } = await client.auth.getSession();
    const local = data.session;
    const localExpMs = (local?.expires_at || 0) * 1000;
    if (!local || nativeAuth.expiresAt > localExpMs + 60_000) {
      await client.auth.setSession({
        access_token: nativeAuth.accessToken,
        refresh_token: nativeAuth.refreshToken,
      });
    }
  } catch (e) {
    console.warn('restoreAuthFromNative failed', e);
  }
}

export async function clearNativeAuthAndNotifications(): Promise<void> {
  if (!isNativeAndroid) return;
  try {
    await KeepAliveNative.clearAuth();
  } catch {
    // ignore
  }
}

export function setNativeActiveConversation(conversationId: string): void {
  if (!isNativeAndroid) return;
  KeepAliveNative.setActiveConversation({ conversationId }).catch(() => undefined);
}

export async function sendNativeTestNotification(): Promise<void> {
  if (!isNativeAndroid) return notifyNewMessage('测试好友', '这是一条测试消息：横幅、铃声与红点角标已触发！');
  if (!document.hidden && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('chat:inapp-banner', {
        detail: { title: '测试好友', body: '这是新消息弹出测试（顶部横幅样式预览）', conversationId: '' },
      }),
    );
  }
  await KeepAliveNative.sendTestNotification();
}

export async function testNotificationOnHomeScreen(): Promise<KeepAliveStatus | null> {
  if (!isNativeAndroid) return null;
  return KeepAliveNative.testNotificationOnHomeScreen();
}

export async function requestOverlayPermission() {
  if (!isNativeAndroid) return null;
  return KeepAliveNative.requestOverlayPermission();
}

export async function setOverlayPopupEnabled(enabled: boolean): Promise<KeepAliveStatus | null> {
  if (!isNativeAndroid) return null;
  return KeepAliveNative.setOverlayPopupEnabled({ enabled });
}

export async function setMiuiSetupConfirmed(confirmed: boolean): Promise<KeepAliveStatus | null> {
  if (!isNativeAndroid) return null;
  return KeepAliveNative.setMiuiSetupConfirmed({ confirmed });
}

export async function setHuaweiSetupConfirmed(confirmed: boolean): Promise<KeepAliveStatus | null> {
  if (!isNativeAndroid) return null;
  return KeepAliveNative.setHuaweiSetupConfirmed({ confirmed });
}

export async function openGlobalNotificationSettings(): Promise<void> {
  if (isNativeAndroid) await KeepAliveNative.openGlobalNotificationSettings();
}

export async function openMiuiPermissionEditor(): Promise<void> {
  if (isNativeAndroid) await KeepAliveNative.openMiuiPermissionEditor();
}

export function setNativeBadgeCount(count: number): void {
  if (!isNativeAndroid) return;
  KeepAliveNative.setBadgeCount({ count: Math.max(0, Math.round(count)) }).catch(() => undefined);
}

export function markNativeConversationRead(conversationId: string, remainingUnread: number): void {
  if (!isNativeAndroid) return;
  KeepAliveNative.markConversationRead({ conversationId, remainingUnread: Math.max(0, remainingUnread) }).catch(
    () => undefined,
  );
}

export interface UpdateDownloadState {
  state: 'idle' | 'downloading' | 'ready' | 'error' | string;
  progress: number;
  needPermission: boolean;
  autoInstall: boolean;
  version: string;
}

export async function prefetchAppUpdate(url: string, version: string): Promise<UpdateDownloadState | null> {
  if (!isNativeAndroid) return null;
  try {
    const r = await KeepAliveNative.prefetchUpdate({ url, version });
    return r.state;
  } catch {
    return null;
  }
}

export async function startSeamlessAppUpdate(url: string, version: string): Promise<UpdateDownloadState> {
  return KeepAliveNative.startSeamlessUpdate({ url, version });
}

export async function getAppUpdateDownloadState(): Promise<UpdateDownloadState | null> {
  if (!isNativeAndroid) return null;
  try {
    return await KeepAliveNative.getUpdateDownloadState();
  } catch {
    return null;
  }
}

export async function downloadAndInstallUpdate(url: string) {
  if (!isNativeAndroid) throw new Error('仅安卓客户端支持应用内下载');
  return KeepAliveNative.downloadAndInstall({ url });
}

export async function openUpdateInBrowser(url: string) {
  if (isNativeAndroid) {
    await KeepAliveNative.openDownloadInBrowser({ url });
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}
