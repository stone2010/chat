import { registerPlugin, Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { KeepAliveStatus } from './types';

export interface KeepAlivePluginApi {
  getStatus(): Promise<KeepAliveStatus>;
  openAutoStartSettings(): Promise<{ opened: boolean; fallback: boolean; message: string }>;
  openAppDetailsSettings(): Promise<void>;
  requestBatteryOptimizationExemption(): Promise<KeepAliveStatus>;
  openBatteryOptimizationSettings(): Promise<void>;
  openNotificationSettings(): Promise<void>;
  startKeepAliveService(): Promise<KeepAliveStatus>;
  stopKeepAliveService(): Promise<KeepAliveStatus>;
  showMessageNotification(options: { title: string; body: string; tag?: string }): Promise<void>;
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

export async function setKeepAliveEnabled(enabled: boolean): Promise<KeepAliveStatus | null> {
  if (!isNativeAndroid) return null;
  return enabled
    ? KeepAliveNative.startKeepAliveService()
    : KeepAliveNative.stopKeepAliveService();
}

export async function ensureNotificationChannels() {
  try {
    const channels = await LocalNotifications.listChannels();
    const ids = new Set(channels.channels.map((c) => c.id));
    if (!ids.has('chat_messages')) {
      await LocalNotifications.createChannel({
        id: 'chat_messages',
        name: '新消息提醒',
        description: '收到好友或群聊新消息时的高优先级通知',
        importance: 5, // IMPORTANCE_HIGH
        visibility: 1, // public on lock screen
        sound: 'default',
        vibration: true,
        lights: true,
      });
    }
  } catch (e) {
    console.warn('ensureNotificationChannels', e);
  }
}

let lastNotifyAt = 0;
export async function notifyNewMessage(title: string, body: string, conversationId?: string) {
  const now = Date.now();
  if (now - lastNotifyAt < 350) return; // avoid burst spam
  lastNotifyAt = now;
  try {
    await ensureNotificationChannels();
    if (isNativeAndroid) {
      await LocalNotifications.schedule({
        notifications: [
          {
            id: Math.floor(Math.random() * 2000000000),
            title,
            body: body.slice(0, 120),
            channelId: 'chat_messages',
            extra: { conversationId },
            autoCancel: true,
            threadIdentifier: conversationId || 'general',
          },
        ],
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
  return LocalNotifications.addListener('localNotificationActionPerformed', (event) => {
    const convId = event.notification.extra?.conversationId;
    if (convId) cb(String(convId));
  });
}
