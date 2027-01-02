import { APP_VERSION } from './version';

export interface AppUpdateInfo {
  version: string;
  currentVersion: string;
  notes: string;
  apkUrl: string;
  releaseUrl?: string;
}

const VERSION_JSON_URL = 'https://stone2010.github.io/chat/version.json';
const DEFAULT_APK_URL = 'https://stone2010.github.io/chat/Chat.apk';
const RELEASES_API = 'https://api.github.com/repos/stone2010/chat/releases/latest';
const IGNORE_KEY = 'chat_update_ignored_v1';
const LAST_CHECK_KEY = 'chat_update_last_check_at';

export const UPDATE_CHECK_EVENT = 'chat:check-update';

/** 语义化版本号比较：a > b 返回 1，相等 0，a < b 返回 -1 */
export function compareVersions(a: string, b: string): number {
  const clean = (s: string) => s.replace(/^v/i, '').split('-')[0].split('.').map((x) => parseInt(x, 10) || 0);
  const pa = clean(a);
  const pb = clean(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

async function fetchWithTimeout(url: string, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const t = window.setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
  } finally {
    window.clearTimeout(t);
  }
}

export function shouldIgnoreVersion(version: string): boolean {
  try {
    const raw = localStorage.getItem(IGNORE_KEY);
    if (!raw) return false;
    const obj = JSON.parse(raw) as { version?: string; at?: number };
    return obj.version === version && Date.now() - (obj.at || 0) < 24 * 3600 * 1000;
  } catch {
    return false;
  }
}

export function ignoreVersionFor24h(version: string) {
  try {
    localStorage.setItem(IGNORE_KEY, JSON.stringify({ version, at: Date.now() }));
  } catch {
    // ignore
  }
}

export function getLastAutoCheckAt(): number {
  return Number(localStorage.getItem(LAST_CHECK_KEY) || 0);
}

export function markAutoChecked() {
  try {
    localStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
  } catch {
    // ignore
  }
}

/**
 * 检查应用更新：
 * - 主源：官网 gh-pages 上的 version.json（与官方下载 Chat.apk 同步更新）；
 * - 辅助源：GitHub 最新 Release（获取更新日志与更高版本号兜底）。
 */
export async function checkForAppUpdate(): Promise<AppUpdateInfo | null> {
  let version: string | null = null;
  let notes = '';
  let apkUrl = DEFAULT_APK_URL;
  let releaseUrl: string | undefined;

  // 源 1：官网 version.json（网页部署产物自带）
  try {
    const versionRes = await fetchWithTimeout(`${VERSION_JSON_URL}?t=${Date.now()}`, 9000);
    if (versionRes.ok) {
      const data = await versionRes.json();
      if (typeof data?.version === 'string' && data.version.trim()) {
        version = data.version.trim();
        if (typeof data?.apkUrl === 'string' && /^https?:\/\//.test(data.apkUrl)) apkUrl = data.apkUrl;
      }
    }
  } catch {
    // 官网拉取失败继续尝试 GitHub Release 源
  }

  // 源 2：GitHub 最新 Release（作者发布 APK 的主要渠道，含更新日志与对应 APK 直链）
  try {
    const relRes = await fetchWithTimeout(RELEASES_API, 8000);
    if (relRes.ok) {
      const rel = await relRes.json();
      const tagVer = String(rel?.tag_name || '').replace(/^v/i, '').trim();
      if (tagVer) {
        const assets: Array<{ name?: string; browser_download_url?: string }> = Array.isArray(rel?.assets) ? rel.assets : [];
        const apkAsset = assets.find((a) => typeof a?.browser_download_url === 'string' && a.name === 'Chat.apk')
          || assets.find((a) => typeof a?.browser_download_url === 'string' && /\.apk$/i.test(a?.name || ''));
        // 若 Release 版本不低于官网版本，优先采用 Release 对应的 APK 链接与说明，保证下载到的是新版本
        if (!version || compareVersions(tagVer, version) >= 0) {
          version = tagVer;
          if (apkAsset?.browser_download_url) apkUrl = apkAsset.browser_download_url;
          if (typeof rel?.body === 'string' && rel.body.trim()) notes = rel.body.trim().slice(0, 600);
          if (rel?.html_url) releaseUrl = String(rel.html_url);
        }
      }
    }
  } catch {
    // Release 接口失败忽略
  }

  if (!version || compareVersions(version, APP_VERSION) <= 0) return null;

  if (!notes) {
    notes =
      '• 原生后台实时消息连接，锁屏/切后台也能收到系统横幅通知\n' +
      '• 桌面图标红点与未读角标实时同步\n' +
      '• 支持应用内检查更新与一键下载安装';
  }

  return {
    version,
    currentVersion: APP_VERSION,
    notes,
    apkUrl,
    releaseUrl,
  };
}
