/* 聊天主界面冒烟测试（v1.7.0）：
 * 1) 桌面端：会话列表无「全部/未读」标签、无公共大厅；语音消息气泡可播放、转文字并写回；
 * 2) 联系人搜索新朋友：调用 chat_search_users，展示「加好友」并能发送好友申请；
 * 3) 修改用户名：账号菜单 → 修改用户名 → 保存后更新 chat_profiles 并提示；
 * 4) 手机端：会话列表无「全部/未读」标签、无公共大厅入口，语音消息正常渲染。
 * 运行：node scripts/chat-smoke.cjs   （需先 npm run build 与 npx vite preview --port 4173）
 */
const http = require('http');
const path = require('path');

const PW = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const APP_URL = process.env.APP_URL || 'http://localhost:4173/?app=1';
const { chromium } = require(PW);

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('  ok -', msg);
}

const FAKE_UID = '00000000-0000-4000-8000-000000000001';
const FRIEND_UID = '00000000-0000-4000-8000-000000000002';
const STRANGER_UID = '00000000-0000-4000-8000-000000000003';
const CONV_ID = 'conv-smoke-1';

const FAKE_USER = {
  id: FAKE_UID,
  aud: 'authenticated',
  role: 'authenticated',
  email: 'smoke@example.test',
  email_confirmed_at: '2026-01-01T00:00:00Z',
  user_metadata: { username: '冒烟测试' },
  app_metadata: { provider: 'email', providers: ['email'] },
  created_at: '2026-01-01T00:00:00Z',
};
const FAKE_SESSION = {
  access_token: 'fake-access-token',
  token_type: 'bearer',
  expires_in: 31536000,
  expires_at: Math.floor(Date.now() / 1000) + 31536000,
  refresh_token: 'fake-refresh-token',
  user: FAKE_USER,
};

const MY_PROFILE = { id: FAKE_UID, username: '冒烟测试', bio: '', avatar_color: '#4D6BFE', avatar_url: null, created_at: '2026-01-01T00:00:00Z' };
const FRIEND_PROFILE = { id: FRIEND_UID, username: '林知夏', bio: '同班同学', avatar_color: '#0B57D0', avatar_url: null, created_at: '2026-01-01T00:00:00Z' };
const STRANGER_PROFILE = { id: STRANGER_UID, username: '陈默', bio: '隔壁班', avatar_color: '#0B57D0', avatar_url: null, email_verified: true, created_at: '2026-01-01T00:00:00Z' };

const CONV_ROW = {
  id: CONV_ID,
  type: 'direct',
  name: null,
  created_at: '2026-01-02T09:00:00Z',
  owner_id: null,
  announcement: null,
  last_read_at: '2026-01-02T09:00:00Z',
  pinned: false,
  muted: false,
  cleared_at: null,
  peer_id: FRIEND_UID,
  member_count: 2,
  unread_count: 1,
  last_message: {
    content: '在吗',
    sender_id: FRIEND_UID,
    created_at: '2026-01-02T10:01:00Z',
    recalled: false,
    msg_type: 'text',
    attachment_name: null,
  },
};

const AUDIO_URL = 'https://bbfxexlojtsnbzlidnvg.supabase.co/storage/v1/object/public/chat-uploads/smoke/voice.webm';
const MESSAGES = [
  {
    id: 'm2',
    conversation_id: CONV_ID,
    sender_id: FRIEND_UID,
    content: '',
    created_at: '2026-01-02T10:01:00Z',
    msg_type: 'audio',
    attachment_url: AUDIO_URL,
    attachment_name: 'voice.webm',
    attachment_size: 1234,
    reply_to_id: null,
    recalled: false,
  },
  {
    id: 'm1',
    conversation_id: CONV_ID,
    sender_id: FRIEND_UID,
    content: '在吗',
    created_at: '2026-01-02T10:00:00Z',
    msg_type: 'text',
    attachment_url: null,
    attachment_name: null,
    attachment_size: null,
    reply_to_id: null,
    recalled: false,
  },
];

function makeState() {
  return {
    myProfile: { ...MY_PROFILE },
    profiles: [{ ...MY_PROFILE }, { ...FRIEND_PROFILE }],
    searchPool: [{ ...STRANGER_PROFILE }],
    messages: MESSAGES.map((m) => ({ ...m })),
    rpcs: [],
    profilePatches: [],
    friendReqInserts: [],
    transcript: null,
  };
}

async function stubSupabase(ctx, state) {
  await ctx.route('https://bbfxexlojtsnbzlidnvg.supabase.co/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const method = req.method();
    const cors = { 'access-control-allow-origin': '*' };
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(body) });

    if (p.startsWith('/auth/v1/user')) return json(FAKE_USER);
    if (p.startsWith('/auth/v1/token')) return json(FAKE_SESSION);
    if (p.startsWith('/auth/v1/logout')) return json({});
    if (p.startsWith('/storage/v1/')) return route.fulfill({ status: 200, headers: cors, body: '' });

    if (p.startsWith('/rest/v1/rpc/')) {
      const name = p.split('/').pop();
      let body = {};
      try {
        body = req.postData() ? JSON.parse(req.postData()) : {};
      } catch {
        body = {};
      }
      state.rpcs.push({ name, body });
      if (name === 'chat_sync_conversations') return json([CONV_ROW]);
      if (name === 'chat_search_users') return json(state.searchPool);
      if (name === 'chat_set_audio_transcript') {
        state.transcript = body;
        return json({ ok: true });
      }
      if (name === 'chat_live_pairing_code') return json({ code: null, label: null, updated_at: null });
      return json(null);
    }

    if (p === '/rest/v1/chat_profiles') {
      if (method === 'GET') {
        if (url.search.includes(`id=eq.${FAKE_UID}`)) return json(state.myProfile);
        const m = url.search.match(/id=eq\.([0-9a-f-]+)/i);
        if (m) return json(state.profiles.find((x) => x.id === m[1]) || null);
        return json(state.profiles);
      }
      if (method === 'PATCH') {
        let patch = {};
        try {
          patch = JSON.parse(req.postData() || '{}');
        } catch {
          patch = {};
        }
        state.profilePatches.push(patch);
        state.myProfile = { ...state.myProfile, ...patch };
        state.profiles = state.profiles.map((x) => (x.id === FAKE_UID ? state.myProfile : x));
        return json(state.myProfile);
      }
      return json([]);
    }

    if (p === '/rest/v1/chat_friend_requests') {
      if (method === 'GET') {
        // 反向待处理申请查询（requester_id=eq.陌生人）应为空；其余返回一条已接受的好友关系
        if (url.search.includes(`requester_id=eq.${STRANGER_UID}`)) return json([]);
        return json([
          {
            id: 'fr-accepted-1',
            requester_id: FRIEND_UID,
            addressee_id: FAKE_UID,
            status: 'accepted',
            verify_msg: '',
            created_at: '2026-01-01T12:00:00Z',
            updated_at: '2026-01-01T12:05:00Z',
          },
        ]);
      }
      if (method === 'POST') {
        try {
          state.friendReqInserts.push(JSON.parse(req.postData() || '{}'));
        } catch {
          state.friendReqInserts.push({});
        }
        return json([], 201);
      }
      return json([]);
    }

    if (p === '/rest/v1/chat_contact_remarks') return json([]);

    if (p === '/rest/v1/chat_messages') {
      if (method === 'GET') {
        const m = url.search.match(/(?:^|[?&])id=eq\.([^&]+)/);
        if (m) return json(state.messages.find((x) => x.id === m[1]) || null);
        return json(state.messages);
      }
      return json([]);
    }

    if (p === '/rest/v1/chat_message_reactions') return json([]);
    if (p === '/rest/v1/chat_conversation_members') return json([{ user_id: FAKE_UID }, { user_id: FRIEND_UID }]);

    return json(method === 'GET' ? [] : {});
  });
  await ctx.route('wss://bbfxexlojtsnbzlidnvg.supabase.co/**', (route) => route.abort());
}

// 本地语音服务桩：只实现 POST /asr（语音转文字）
function startAsrMock() {
  const calls = [];
  const server = http.createServer((req, res) => {
    const cors = {
      'Access-Control-Allow-Origin': req.headers.origin || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Private-Network': 'true',
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ path: req.url, body });
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ ok: true, text: '我晚点到家' }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, calls }));
  });
}

async function openApp(browser, state, asrPort, opts = {}) {
  const ctx = await browser.newContext({ viewport: opts.viewport || { width: 1440, height: 900 }, isMobile: !!opts.mobile, hasTouch: !!opts.mobile });
  await stubSupabase(ctx, state);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(({ session, asrBase }) => {
    try {
      localStorage.setItem('chat_auth_token', JSON.stringify(session));
      localStorage.setItem('chat_onboarding_v1', '1');
      window.__CHAT_LIVE_BASE__ = asrBase;
    } catch {}
  }, { session: FAKE_SESSION, asrBase: `http://127.0.0.1:${asrPort}` });
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  return { ctx, page, errors };
}

(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--proxy-bypass-list=*.supabase.co;127.0.0.1;localhost'],
  });
  const asr = await startAsrMock();
  try {
    // ---------- 1) 桌面端：会话列表 + 语音气泡转文字 ----------
    console.log('[1] 桌面端会话列表与语音消息（无全部/未读、无公共大厅、语音转文字）');
    {
      const state = makeState();
      const { ctx, page, errors } = await openApp(browser, state, asr.port);
      await page.waitForSelector('nav[aria-label="主导航"]', { timeout: 20000 });
      const convRow = page.locator(`[data-conv-id="${CONV_ID}"]`);
      await convRow.waitFor({ state: 'visible', timeout: 15000 });
      const convText = await convRow.innerText();
      assert(convText.includes('林知夏'), '会话列表显示好友昵称 林知夏');
      assert(convText.includes('在吗'), '会话列表显示最后一条消息预览');

      const asideBtnTexts = await page.locator('aside button').evaluateAll((els) => els.map((e) => (e.textContent || '').trim()));
      assert(!asideBtnTexts.includes('全部') && !asideBtnTexts.includes('未读'), '会话列表不再出现「全部/未读」标签');
      const bodyText = await page.locator('body').innerText();
      assert(!bodyText.includes('公共大厅'), '界面没有任何「公共大厅」入口或文案');

      await convRow.click();
      await page.waitForFunction(
        () => (document.querySelector('main')?.innerText || '').includes('在吗'),
        { timeout: 10000 },
      );
      const audio = page.locator('main audio').first();
      await audio.waitFor({ state: 'visible', timeout: 10000 });
      const src = (await audio.getAttribute('src')) || '';
      assert(src.includes('voice.webm'), '语音消息渲染 <audio> 播放器，src=' + src.slice(-40));
      const transcribeBtn = page.locator('main').getByRole('button', { name: '转文字' });
      assert((await transcribeBtn.count()) === 1, '未转写的语音气泡提供「转文字」按钮');
      await transcribeBtn.click();
      await page.waitForFunction(
        () => (document.querySelector('main')?.innerText || '').includes('我晚点到家'),
        { timeout: 10000 },
      );
      assert(asr.calls.some((c) => c.path === '/asr' && c.body.includes('voice.webm')), '转文字请求本地语音服务 /asr 并带上语音地址');
      assert(state.transcript && state.transcript.p_message_id === 'm2' && state.transcript.p_text === '我晚点到家', '转写结果写回 chat_set_audio_transcript');

      // ---------- 2) 联系人搜索新朋友 ----------
      console.log('[2] 联系人搜索新朋友并发送好友申请');
      await page.locator('nav[aria-label="主导航"] button[aria-label="联系人"]').click();
      const contactInput = page.locator('input[placeholder="搜索昵称 / 个性签名，添加新朋友"]');
      await contactInput.waitFor({ state: 'visible', timeout: 10000 });
      await contactInput.fill('陈默');
      const addBtn = page.locator('aside').getByRole('button', { name: '加好友' }).first();
      await addBtn.waitFor({ state: 'visible', timeout: 8000 });
      assert(state.rpcs.some((r) => r.name === 'chat_search_users' && r.body.search_q === '陈默'), '搜索输入触发 chat_search_users RPC');
      const asideText = await page.locator('aside').innerText();
      assert(asideText.includes('陈默') && asideText.includes('隔壁班'), '搜索结果展示陌生用户昵称与签名');
      await addBtn.click();
      await page.waitForFunction(
        () => (document.body.innerText || '').includes('好友申请已发送'),
        { timeout: 8000 },
      );
      assert(state.friendReqInserts.length === 1 && state.friendReqInserts[0].addressee_id === STRANGER_UID, '点击「加好友」向对方发送好友申请');

      // ---------- 3) 修改个人用户名 ----------
      console.log('[3] 修改个人用户名');
      await page.locator('button[aria-label="账号菜单"]').click();
      await page.getByRole('button', { name: '修改用户名' }).click();
      const nameInput = page.locator('input[placeholder="输入新的用户名"]');
      await nameInput.waitFor({ state: 'visible', timeout: 5000 });
      await nameInput.fill('石头');
      await page.getByRole('button', { name: '保存', exact: true }).click();
      await page.waitForFunction(
        () => (document.body.innerText || '').includes('用户名已修改'),
        { timeout: 8000 },
      );
      assert(state.profilePatches.some((p) => p.username === '石头'), '保存后更新 chat_profiles.username');
      await page.waitForFunction(
        () => (document.querySelector('aside')?.innerText || '').includes('石头'),
        { timeout: 8000 },
      );
      assert(true, '侧栏资料条显示新用户名「石头」');
      assert(errors.length === 0, '桌面端无 JS 运行时报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
      await page.screenshot({ path: path.join(__dirname, '..', '..', 'chat-smoke-desktop.png') });
      await ctx.close();
    }

    // ---------- 4) 手机端布局 ----------
    console.log('[4] 手机端会话列表与语音消息');
    {
      const state = makeState();
      const { ctx, page, errors } = await openApp(browser, state, asr.port, { viewport: { width: 390, height: 844 }, mobile: true });
      await page.getByText('林知夏').first().waitFor({ state: 'visible', timeout: 20000 });
      const btnTexts = await page.locator('button').evaluateAll((els) => els.map((e) => (e.textContent || '').trim()));
      assert(!btnTexts.includes('全部') && !btnTexts.includes('未读'), '手机端会话列表没有「全部/未读」标签');
      const listText = await page.locator('body').innerText();
      assert(!listText.includes('公共大厅'), '手机端界面没有「公共大厅」');
      await page.getByRole('button').filter({ hasText: '林知夏' }).first().click();
      const audio = page.locator('audio').first();
      await audio.waitFor({ state: 'visible', timeout: 10000 });
      assert(((await audio.getAttribute('src')) || '').includes('voice.webm'), '手机端语音消息渲染播放器');
      const roomText = await page.locator('body').innerText();
      assert(roomText.includes('在吗'), '手机端聊天室显示消息内容');
      assert(!roomText.includes('进入公共大厅'), '手机端聊天室没有「进入公共大厅」按钮');
      assert(errors.length === 0, '手机端无 JS 运行时报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
      await page.screenshot({ path: path.join(__dirname, '..', '..', 'chat-smoke-mobile.png') });
      await ctx.close();
    }

    await browser.close();
    console.log('ALL CHAT SMOKE CHECKS PASSED');
  } finally {
    asr.server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
