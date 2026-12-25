import { createClient, SupabaseClient } from '@supabase/supabase-js';
import type { SupabaseConfig } from './types';

const CONFIG_KEY = 'chat_supabase_config_v1';
const DEMO_KEY = 'chat_demo_mode_v1';

export function getStoredConfig(): SupabaseConfig | null {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as SupabaseConfig;
      if (parsed.url && parsed.anonKey) return normalizeConfig(parsed);
    }
  } catch {
    // ignore malformed storage
  }
  const envUrl = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim();
  const envKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim();
  if (envUrl && envKey && !envUrl.includes('your-project')) {
    return normalizeConfig({ url: envUrl, anonKey: envKey });
  }
  // Default project pre-configured for out-of-the-box usage.
  // This is a public publishable key (equivalent to anon key) intended for browser clients.
  return {
    url: 'https://bbfxexlojtsnbzlidnvg.supabase.co',
    anonKey: 'sb_publishable_QeK3aWjo-8xWJkb52_Izqw_GnZABhLp',
  };
}

export function normalizeConfig(cfg: SupabaseConfig): SupabaseConfig {
  return {
    url: cfg.url.trim().replace(/\/+$/, ''),
    anonKey: cfg.anonKey.trim(),
  };
}

export function saveSupabaseConfig(cfg: SupabaseConfig) {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(normalizeConfig(cfg)));
}

export function clearSupabaseConfig() {
  localStorage.removeItem(CONFIG_KEY);
}

export function isDemoMode(): boolean {
  return localStorage.getItem(DEMO_KEY) === '1';
}

export function setDemoMode(enabled: boolean) {
  localStorage.setItem(DEMO_KEY, enabled ? '1' : '0');
}

let cachedClient: { key: string; client: SupabaseClient } | null = null;

export function getSupabaseClient(cfg: SupabaseConfig): SupabaseClient {
  const norm = normalizeConfig(cfg);
  const key = `${norm.url}|${norm.anonKey}`;
  if (cachedClient && cachedClient.key === key) return cachedClient.client;
  const client = createClient(norm.url, norm.anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: 'chat_auth_token',
    },
    realtime: {
      params: {
        eventsPerSecond: 20,
      },
    },
  });
  cachedClient = { key, client };
  return client;
}
