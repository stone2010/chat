// Chat GitHub integration Edge Function (v1.4.0)
// - Token is used ONLY in-memory for this request to verify identity and fetch public data. NEVER persisted or logged.
// - Caller is authenticated via their Supabase JWT (gateway verify_jwt=true + /auth/v1/user check).
// - DB writes for github_* columns go through service_role so clients cannot forge bindings (guarded by DB trigger).

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || 'https://bbfxexlojtsnbzlidnvg.supabase.co';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('XZ_SECRET_KEY') || '';
const REST = `${SUPABASE_URL}/rest/v1`;

const LANG_COLORS: Record<string, string> = {
  TypeScript: '#3178c6', JavaScript: '#f1e05a', Python: '#3572A5', Java: '#b07219',
  Go: '#00ADD8', Rust: '#dea584', 'C++': '#f34b7d', C: '#555555', 'C#': '#178600',
  HTML: '#e34c26', CSS: '#563d7c', Shell: '#89e051', Vue: '#41b883', PHP: '#4F5D95',
  Dart: '#00B4AB', Kotlin: '#A97BFF', Swift: '#F05138', Dockerfile: '#384d54',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function ghFetch(path: string, token?: string): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Chat-Profile-Sync',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return fetch(`https://api.github.com${path}`, { headers, signal: AbortSignal.timeout(12000) });
}

async function buildSnapshot(login: string, token?: string) {
  const [userRes, reposRes, eventsRes] = await Promise.all([
    ghFetch(`/users/${encodeURIComponent(login)}`, token),
    ghFetch(`/users/${encodeURIComponent(login)}/repos?per_page=100&type=owner`, token),
    ghFetch(`/users/${encodeURIComponent(login)}/events/public?per_page=50`, token),
  ]);

  if (!userRes.ok) throw new Error('无法读取该 GitHub 用户的公开资料');
  const u = await userRes.json();
  const repos: any[] = reposRes.ok ? await reposRes.json() : [];
  const events: any[] = eventsRes.ok ? await eventsRes.json() : [];

  const nonFork = repos.filter((r) => !r.fork);
  const repoSource = nonFork.length > 0 ? nonFork : repos;
  const totalStars = repos.reduce((acc, r) => acc + (Number(r.stargazers_count) || 0), 0);

  const topRepos = [...repoSource]
    .sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0) || new Date(b.pushed_at || 0).getTime() - new Date(a.pushed_at || 0).getTime())
    .slice(0, 5)
    .map((r) => ({
      name: String(r.name || '').slice(0, 60),
      description: r.description ? String(r.description).slice(0, 100) : '',
      stars: Number(r.stargazers_count) || 0,
      language: r.language || null,
      url: r.html_url || `https://github.com/${login}/${r.name}`,
    }));

  const langCount = new Map<string, number>();
  for (const r of repoSource) {
    if (r.language) langCount.set(r.language, (langCount.get(r.language) || 0) + 1);
  }
  const totalLang = Array.from(langCount.values()).reduce((a, b) => a + b, 0) || 1;
  const languages = Array.from(langCount.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, count]) => ({
      name,
      percent: Math.max(1, Math.round((count / totalLang) * 100)),
      color: LANG_COLORS[name] || '#8b949e',
    }));

  // 14-day activity squares from public events (PushEvent weighted by size)
  const activity: number[] = new Array(14).fill(0);
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  for (const ev of events) {
    const t = new Date(ev.created_at || 0).getTime();
    if (!Number.isFinite(t)) continue;
    const dayIdx = 13 - Math.floor((todayStart.getTime() - Math.floor(t / 86400000) * 86400000) / 86400000);
    if (dayIdx >= 0 && dayIdx < 14) {
      const weight = ev.type === 'PushEvent' ? Math.max(1, Number(ev.payload?.size) || 1) : 1;
      activity[dayIdx] += weight;
    }
  }

  return {
    login: u.login || login,
    avatar_url: u.avatar_url || null,
    name: u.name || null,
    bio: u.bio ? String(u.bio).slice(0, 160) : '',
    location: u.location ? String(u.location).slice(0, 60) : '',
    html_url: u.html_url || `https://github.com/${login}`,
    public_repos: Number(u.public_repos) || 0,
    public_gists: Number(u.public_gists) || 0,
    followers: Number(u.followers) || 0,
    following: Number(u.following) || 0,
    total_stars: totalStars,
    created_at: u.created_at || null,
    top_repos: topRepos,
    languages,
    activity,
    synced_at: new Date().toISOString(),
  };
}

async function getCaller(req: Request): Promise<{ id: string } | null> {
  const auth = req.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: ANON_KEY, Authorization: auth },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const u = await res.json();
    return u?.id ? { id: String(u.id) } : null;
  } catch {
    return null;
  }
}

async function patchMyProfile(userId: string, patch: Record<string, unknown>) {
  const res = await fetch(`${REST}/chat_profiles?id=eq.${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(patch),
  });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 409 || text.includes('23505')) {
      throw Object.assign(new Error('该 GitHub 账号已绑定到其他 Chat 用户'), { status: 409 });
    }
    throw new Error('保存 GitHub 绑定信息失败');
  }
  const rows = JSON.parse(text || '[]');
  return rows[0] || null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const caller = await getCaller(req);
  if (!caller) return json({ error: '登录状态无效，请重新登录后再试' }, 401);
  if (!SERVICE_KEY) return json({ error: '服务端密钥未配置' }, 500);

  let body: any = {};
  try {
    body = await req.json();
  } catch {
    return json({ error: '请求格式错误' }, 400);
  }

  const action = String(body.action || '');
  const token = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : undefined;
  if (token && token.length > 255) return json({ error: 'Token 格式不正确' }, 400);

  try {
    if (action === 'bind') {
      if (!token) return json({ error: '请粘贴 GitHub Personal Access Token 用于验证' }, 400);
      const meRes = await ghFetch('/user', token);
      if (meRes.status === 401 || meRes.status === 403) {
        return json({ error: 'GitHub Token 无效、已过期或权限不足' }, 400);
      }
      if (!meRes.ok) return json({ error: 'GitHub 服务暂时无法访问，请稍后重试' }, 502);
      const me = await meRes.json();
      if (!me?.login || !me?.id) return json({ error: '未能从 GitHub 获取有效账号信息' }, 400);

      const snapshot = await buildSnapshot(me.login, token);
      const updated = await patchMyProfile(caller.id, {
        github_id: Number(me.id),
        github_login: String(me.login).toLowerCase(),
        github_data: snapshot,
        github_bound_at: new Date().toISOString(),
      });
      return json({ ok: true, profile: updated });
    }

    if (action === 'refresh') {
      const curRes = await fetch(`${REST}/chat_profiles?id=eq.${encodeURIComponent(caller.id)}&select=github_login`, {
        headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
      });
      const cur = (await curRes.json())?.[0];
      const login = cur?.github_login;
      if (!login) return json({ error: '尚未绑定 GitHub 账号' }, 400);
      if (token) {
        const meRes = await ghFetch('/user', token);
        if (!meRes.ok) return json({ error: 'GitHub Token 无效或已过期' }, 400);
      }
      const snapshot = await buildSnapshot(login, token);
      const updated = await patchMyProfile(caller.id, { github_data: snapshot });
      return json({ ok: true, profile: updated });
    }

    if (action === 'unbind') {
      await patchMyProfile(caller.id, {
        github_id: null,
        github_login: null,
        github_data: null,
        github_bound_at: null,
      });
      return json({ ok: true });
    }

    if (action === 'friends') {
      let login: string | null = null;
      if (token) {
        const meRes = await ghFetch('/user', token);
        if (!meRes.ok) return json({ error: 'GitHub Token 无效或已过期' }, 400);
        login = (await meRes.json())?.login || null;
      } else {
        const curRes = await fetch(`${REST}/chat_profiles?id=eq.${encodeURIComponent(caller.id)}&select=github_login`, {
          headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
        });
        login = (await curRes.json())?.[0]?.github_login || null;
      }
      if (!login) return json({ error: '请先绑定 GitHub 账号，或在下方输入 Token 查询' }, 400);

      const [followersRes, followingRes] = await Promise.all([
        ghFetch(`/users/${encodeURIComponent(login)}/followers?per_page=100`, token),
        ghFetch(`/users/${encodeURIComponent(login)}/following?per_page=100`, token),
      ]);
      if (!followersRes.ok && !followingRes.ok) {
        const msg = followersRes.status === 403 ? 'GitHub 接口访问频率已达上限，可输入 Token 后重试（额度更高）' : '暂时无法拉取 GitHub 好友列表';
        return json({ error: msg }, 502);
      }
      const rawList = [
        ...(followersRes.ok ? await followersRes.json() : []),
        ...(followingRes.ok ? await followingRes.json() : []),
      ];
      const seen = new Set<number>();
      const all: Array<{ github_id: number; login: string; avatar_url: string; html_url: string }> = [];
      for (const u of rawList) {
        if (!u?.login || seen.has(Number(u.id))) continue;
        seen.add(Number(u.id));
        all.push({
          github_id: Number(u.id),
          login: String(u.login).toLowerCase(),
          avatar_url: u.avatar_url || '',
          html_url: u.html_url || `https://github.com/${u.login}`,
        });
        if (all.length >= 200) break;
      }

      // Match against Chat profiles by github_login (lowercase stored)
      const lowerLogins = all.map((u) => u.login);
      const profiles: any[] = [];
      for (let i = 0; i < lowerLogins.length; i += 40) {
        const chunk = lowerLogins.slice(i, i + 40);
        const inList = chunk.map((s) => `"${s}"`).join(',');
        const r = await fetch(`${REST}/chat_profiles?github_login=in.(${encodeURIComponent(inList)})&select=id,username,bio,avatar_url,avatar_color,github_login,github_data,email_verified`, {
          headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
        });
        if (r.ok) profiles.push(...(await r.json()));
      }
      const byLogin = new Map<string, any>();
      for (const p of profiles) {
        if (p.id === caller.id) continue;
        byLogin.set(String(p.github_login || '').toLowerCase(), p);
      }

      const matched: any[] = [];
      const unmatched: typeof all = [];
      for (const item of all) {
        const p = byLogin.get(item.login);
        if (p) matched.push({ github: item, profile: p });
        else unmatched.push(item);
      }

      return json({
        ok: true,
        github_login: login,
        total_count: all.length,
        matched,
        unmatched: unmatched.slice(0, 60),
      });
    }

    return json({ error: '不支持的操作类型' }, 400);
  } catch (err: any) {
    return json({ error: err?.message || 'GitHub 服务请求失败' }, err?.status || 500);
  }
});
