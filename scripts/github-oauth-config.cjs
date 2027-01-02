#!/usr/bin/env node
/**
 * Enable GitHub OAuth for Chat on Supabase via Management API.
 *
 * Prerequisites (all passed via env, NEVER hardcoded):
 *   - GitHub OAuth App: https://github.com/settings/developers → New OAuth App
 *       Homepage URL: https://stone2010.github.io/chat/
 *       Authorization callback URL: https://bbfxexlojtsnbzlidnvg.supabase.co/auth/v1/callback
 *   - SUPABASE_ACCESS_TOKEN: fresh Supabase Personal Access Token (sbp_...)
 *   - GITHUB_CLIENT_ID / GITHUB_SECRET: from that GitHub OAuth App
 *
 * Usage:
 *   SUPABASE_ACCESS_TOKEN=sbp_xxx GITHUB_CLIENT_ID=Iv1.xxx GITHUB_SECRET=xxx \
 *     node scripts/github-oauth-config.cjs
 */
const REF = process.env.SUPABASE_PROJECT_REF || 'bbfxexlojtsnbzlidnvg';

async function main() {
  const pat = (process.env.SUPABASE_ACCESS_TOKEN || '').trim();
  const clientId = (process.env.GITHUB_CLIENT_ID || '').trim();
  const secret = (process.env.GITHUB_SECRET || '').trim();
  if (!pat || !clientId || !secret) {
    console.error('Missing env: SUPABASE_ACCESS_TOKEN, GITHUB_CLIENT_ID, GITHUB_SECRET');
    process.exit(1);
  }

  const base = `https://api.supabase.com/v1/projects/${REF}/config/auth`;
  const headers = { Authorization: `Bearer ${pat}`, 'Content-Type': 'application/json' };

  const curRes = await fetch(base, { headers });
  if (!curRes.ok) {
    console.error(`GET config/auth failed: ${curRes.status}`, (await curRes.text()).slice(0, 400));
    process.exit(1);
  }
  const cur = await curRes.json();

  // 保留现有重定向白名单，补充网页版与本地开发回调
  const allow = Array.from(new Set([
    ...(Array.isArray(cur.uri_allow_list) ? cur.uri_allow_list : []),
    'https://stone2010.github.io/chat/**',
    'http://localhost:5173/**',
    'http://127.0.0.1:5173/**',
  ]));

  const patch = {
    external_github_enabled: true,
    external_github_client_id: clientId,
    external_github_secret: secret,
    uri_allow_list: allow,
  };
  const res = await fetch(base, { method: 'PATCH', headers, body: JSON.stringify(patch) });
  const text = await res.text();
  if (!res.ok) {
    console.error(`PATCH config/auth failed: ${res.status}`, text.slice(0, 500));
    process.exit(1);
  }
  console.log('GitHub OAuth enabled. Settings now:');
  try {
    const j = JSON.parse(text);
    console.log(JSON.stringify({
      external_github_enabled: j.external_github_enabled,
      external_github_client_id: j.external_github_client_id,
      uri_allow_list: j.uri_allow_list,
    }, null, 2));
  } catch {
    console.log(text.slice(0, 500));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
