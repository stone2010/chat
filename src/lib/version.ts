export const APP_VERSION = '1.9.3';

/**
 * 版本自检：部署新版本后，仍停留在旧页面的标签页会自动刷新到最新构建，
 * 避免继续看到旧缓存页面（例如旧版 Live 页面里的配置界面）。
 * 仅在网页环境生效（原生 App 资源内置，不需要检查）。
 */
export function startVersionAutoUpdate(): void {
  if (typeof window === 'undefined') return;
  const isNative = !!(window as any).Capacitor?.isNativePlatform?.();
  if (isNative) return;
  const proto = window.location.protocol;
  if (proto !== 'https:' && proto !== 'http:') return;

  let checking = false;
  const check = async () => {
    if (checking) return;
    checking = true;
    try {
      const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const next = typeof data?.version === 'string' ? data.version : '';
      if (!next || next === APP_VERSION) return;
      const key = 'chat_version_reload_at';
      const last = Number(sessionStorage.getItem(key) || 0);
      if (Date.now() - last < 20000) return;
      sessionStorage.setItem(key, String(Date.now()));
      window.location.reload();
    } catch {
      // 离线或版本文件不存在时忽略
    } finally {
      checking = false;
    }
  };

  window.setTimeout(check, 1200);
  window.setInterval(() => {
    if (document.visibilityState === 'visible') check();
  }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') check();
  });
  window.addEventListener('online', check);
  window.addEventListener('focus', check);
}

/** 注册 Service Worker：页面导航走网络优先，避免 GitHub Pages 缓存旧 index.html */
export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  const isNative = !!(window as any).Capacitor?.isNativePlatform?.();
  if (isNative) return;
  const proto = window.location.protocol;
  if (proto !== 'https:' && proto !== 'http:') return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).catch(() => undefined);
  });
}
