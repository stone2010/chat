/* Live 聊天入口冒烟测试：
 * 1) 已配对设备（模拟服务）：入口可进入、OLED 表情/滚动字幕、开始→停止语音、消息自动朗读开关、默认回复人保存；
 * 2) 未配对设备（模拟服务）：展示 6 位配对码、禁用语音按钮、引导去 xiaozhi.me 配对、开关与重新检测；
 * 3) 本地服务不可达 + 云端配对码：仍能看到 6 位配对码，无任何地址/API Key 配置。
 * 运行：node scripts/live-smoke.cjs   （需先 npm run build 与 npx vite preview --port 4173）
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

// 不依赖真实登录态：注入一个永不过期的本地 session，并把 Supabase 请求全部桩掉
const FAKE_UID = '00000000-0000-4000-8000-000000000001';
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
const FAKE_PROFILE = {
  id: FAKE_UID,
  username: '冒烟测试',
  bio: '',
  avatar_color: '#4D6BFE',
  avatar_url: null,
  created_at: '2026-01-01T00:00:00Z',
};

async function stubSupabase(ctx, cloudCode = '') {
  await ctx.route('https://bbfxexlojtsnbzlidnvg.supabase.co/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    if (p.startsWith('/auth/v1/user')) return json(FAKE_USER);
    if (p.startsWith('/auth/v1/token')) return json(FAKE_SESSION);
    if (p.startsWith('/auth/v1/logout')) return json({});
    if (p.includes('/rest/v1/rpc/chat_live_pairing_code')) {
      return json(cloudCode
        ? { code: cloudCode, label: 'AI', updated_at: new Date().toISOString() }
        : { code: null, label: null, updated_at: null });
    }
    if (p.includes('/rest/v1/rpc/chat_sync_conversations')) return json([]);
    if (p.includes('/rest/v1/rpc/')) return json(null);
    if (p.includes('/rest/v1/chat_profiles')) {
      if (req.method() === 'GET') return json([FAKE_PROFILE]);
      return json([]);
    }
    if (p.startsWith('/rest/v1/')) return json([]);
    return json({});
  });
  await ctx.route('wss://bbfxexlojtsnbzlidnvg.supabase.co/**', (route) => route.abort());
}

function startMockDevice(opts = {}) {
  const paired = opts.paired !== false;
  const calls = [];
  const events = [];
  let seq = 0;
  let broadcastOn = false;
  let defaultReply = '';
  let connected = paired;
  const push = (kind, data = {}) => {
    seq += 1;
    events.push({ seq, kind, ...data });
  };
  if (paired) {
    push('activation', { code: '', paired: true });
    push('conn', { ok: true, sid: 'mock-sid' });
    push('face', { face: 'idle' });
    push('broadcast', { on: false });
  } else {
    push('activation', { code: '482913', paired: false });
    push('status', { text: '等待用户在 xiaozhi.me 输入配对码' });
    push('conn', { ok: false });
    push('face', { face: 'idle' });
  }
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    const url = u.pathname;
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
    if (url === '/events') {
      const since = Number(u.searchParams.get('since') || 0);
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ instance: 'mock-device-1', events: events.filter((e) => e.seq > since) }));
      return;
    }
    if (url === '/broadcast' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ on: broadcastOn, interval: 25, last_unread: 0 }));
      return;
    }
    if (url === '/settings' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ default_reply: defaultReply, auto_broadcast: broadcastOn }));
      return;
    }
    if (url === '/__push') {
      const kind = u.searchParams.get('kind') || 'status';
      const data = {};
      for (const [k, v] of u.searchParams.entries()) if (k !== 'kind') data[k] = v;
      push(kind, data);
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ ok: true, seq }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ path: url, body });
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      if (url === '/broadcast/on') {
        broadcastOn = true;
        push('broadcast', { on: true });
        res.end(JSON.stringify({ ok: true, on: true }));
      } else if (url === '/broadcast/off') {
        broadcastOn = false;
        push('broadcast', { on: false });
        res.end(JSON.stringify({ ok: true, on: false }));
      } else if (url === '/settings' && req.method === 'POST') {
        try {
          defaultReply = String(JSON.parse(body || '{}').default_reply || '').trim();
        } catch {
          defaultReply = '';
        }
        res.end(JSON.stringify({ ok: true, default_reply: defaultReply }));
      } else if (url === '/call/start') {
        push('call', { on: true });
        push('face', { face: 'listen' });
        res.end(JSON.stringify({ ok: true }));
      } else if (url === '/call/end') {
        push('call', { on: false });
        push('face', { face: 'idle' });
        res.end(JSON.stringify({ ok: true }));
      } else if (url === '/reconnect') {
        connected = true;
        push('conn', { ok: true, sid: 'mock-sid' });
        res.end(JSON.stringify({ ok: true }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, calls, push }));
  });
}

async function openLiveWithMock(browser, mock, extraInit = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await stubSupabase(ctx, extraInit.cloudCode || '');
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const mockBase = `http://127.0.0.1:${mock.port}`;
  await page.addInitScript(({ session, base, cloudCode }) => {
    try {
      localStorage.setItem('chat_auth_token', JSON.stringify(session));
      localStorage.removeItem('chat_live_device_url');
      localStorage.removeItem('chat_live_api_key');
      localStorage.setItem('chat_onboarding_v1', '1');
      // 仅测试用的静默覆盖：把设备服务指向本次模拟端口
      window.__CHAT_LIVE_BASE__ = base;
    } catch {}
  }, { session: FAKE_SESSION, base: mockBase, cloudCode: extraInit.cloudCode || '' });
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('nav[aria-label="主导航"]', { timeout: 20000 });
  const entry = page.locator('[data-testid="desktop-live-entry"]');
  await entry.waitFor({ state: 'visible', timeout: 10000 });
  await entry.click();
  await page.waitForSelector('[data-testid="live-mic-btn"]', { timeout: 10000 });
  await page.waitForTimeout(900);
  return { ctx, page, errors };
}

(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--proxy-bypass-list=*.supabase.co;127.0.0.1;localhost'],
  });

  // ---------- 1) 已配对设备：OLED 字幕 / 语音开关 / 自动朗读 / 默认回复人 ----------
  console.log('[1] Live 聊天：已配对设备完整交互（模拟设备服务）');
  {
    const mock = await startMockDevice({ paired: true });
    try {
      const { ctx, page, errors } = await openLiveWithMock(browser, mock);
      const entryText = await page.locator('[data-testid="desktop-live-entry"]').innerText();
      assert(entryText.includes('Live 聊天'), '左侧导航出现「Live 聊天」入口');
      const sideText = await page.locator('aside').innerText();
      assert(/v1\.7\.1/.test(sideText), '侧栏版本号为 v1.7.1（便于确认不是旧缓存页面）');
      assert(await page.getByRole('heading', { name: 'Live 聊天' }).isVisible(), '主区域标题为 Live 聊天');
      const bodyText = await page.locator('main').innerText();
      assert(!bodyText.includes('未检测到本地语音设备服务'), '已连接设备服务（非离线引导页）');
      assert(bodyText.includes('待机中'), 'OLED 表情面板已渲染');
      assert((await page.locator('.sub, #subs').count()) === 0, '页面没有任何文字聊天记录区');
      assert(!bodyText.includes('本地设备服务地址') && !bodyText.includes('API Key'), '页面不出现本地地址/API Key 配置');
      const micBtn = page.locator('[data-testid="live-mic-btn"]');
      assert((await micBtn.innerText()).includes('开始语音'), '主按钮初始为「开始语音」');
      await micBtn.click();
      await page.waitForFunction(
        () => document.querySelector('[data-testid="live-mic-btn"]')?.textContent?.includes('停止语音'),
        { timeout: 5000 },
      );
      assert(mock.calls.some((c) => c.path === '/call/start'), '点击主按钮请求 /call/start 并切换为「停止语音」');
      await micBtn.click();
      await page.waitForFunction(
        () => document.querySelector('[data-testid="live-mic-btn"]')?.textContent?.includes('开始语音'),
        { timeout: 5000 },
      );
      assert(mock.calls.some((c) => c.path === '/call/end'), '再次点击请求 /call/end 并恢复「开始语音」');

      // OLED 滚动字幕：语音输入识别内容 & AI 输出内容
      await page.evaluate(() => fetch(`${window.__CHAT_LIVE_BASE__}/__push?kind=transcript&text=${encodeURIComponent('帮我给同学发条消息说我到家了')}`));
      await page.waitForSelector('[data-testid="live-oled-ticker"]', { timeout: 5000 });
      const t1 = (await page.locator('[data-testid="live-oled-ticker"]').innerText()).trim();
      assert(t1.includes('帮我给同学发条消息说我到家了'), 'OLED 滚动显示语音识别内容，实际=' + JSON.stringify(t1));
      await page.evaluate(() => fetch(`${window.__CHAT_LIVE_BASE__}/__push?kind=chat&who=AI&text=${encodeURIComponent('好的，已经帮你发给 Stone 了')}`));
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="live-oled-ticker"]')?.textContent || '').includes('已经帮你发给 Stone'),
        { timeout: 5000 },
      );
      assert(true, 'OLED 滚动显示 AI 输出内容');

      // 消息自动朗读开关
      const toggle = page.locator('[data-testid="live-broadcast-toggle"]');
      assert((await toggle.getAttribute('aria-checked')) === 'false', '「消息自动朗读」开关默认关闭');
      await toggle.click();
      await page.waitForFunction(
        () => document.querySelector('[data-testid="live-broadcast-toggle"]')?.getAttribute('aria-checked') === 'true',
        { timeout: 5000 },
      );
      assert(mock.calls.some((c) => c.path === '/broadcast/on'), '打开开关请求 /broadcast/on');
      await toggle.click();
      await page.waitForFunction(
        () => document.querySelector('[data-testid="live-broadcast-toggle"]')?.getAttribute('aria-checked') === 'false',
        { timeout: 5000 },
      );
      assert(mock.calls.some((c) => c.path === '/broadcast/off'), '关闭开关请求 /broadcast/off');

      // 默认回复人
      const input = page.locator('[data-testid="live-default-reply-input"]');
      assert((await input.count()) === 1, '显示「默认回复人」设置');
      await input.fill('Stone');
      await page.locator('[data-testid="live-default-reply-save"]').click();
      await page.waitForFunction(
        () => (document.querySelector('main')?.innerText || '').includes('默认回复人已设为「Stone」'),
        { timeout: 5000 },
      );
      const saved = mock.calls.find((c) => c.path === '/settings' && c.body.includes('Stone'));
      assert(!!saved, '保存默认回复人请求 /settings 并带上好友昵称');

      assert(errors.length === 0, '无 JS 运行时报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
      await page.screenshot({ path: path.join(__dirname, '..', '..', 'live-chat-smoke.png') });
      await ctx.close();
    } finally {
      mock.server.close();
    }
  }

  // ---------- 2) 未配对（模拟设备服务） ----------
  console.log('[2] 未配对时要求用户自己在 xiaozhi.me 配置配对码');
  const mock2 = await startMockDevice({ paired: false });
  try {
    const { ctx, page, errors } = await openLiveWithMock(browser, mock2);
    const mainText = await page.locator('main').innerText();
    assert(mainText.includes('在 xiaozhi.me 输入这个 6 位配对码'), '展示配对引导卡片');
    assert(mainText.includes('482913'), '展示 6 位配对码 482913');
    assert((await page.locator('[data-testid="live-pair-code"]').innerText()).trim() === '482913', '配对码单独展示');
    assert(mainText.includes('添加设备') && mainText.includes('输入上面的 6 位配对码'), '给出 xiaozhi.me 操作步骤');
    assert(!mainText.includes('本地设备服务地址') && !mainText.includes('API Key'), '页面不再出现本地地址/API Key 配置');
    assert((await page.getByRole('button', { name: '连接设置' }).count()) === 0, '不再提供连接设置入口');
    const micBtn = page.locator('[data-testid="live-mic-btn"]');
    assert(await micBtn.isDisabled(), '未配对时语音主按钮禁用');
    assert((await micBtn.innerText()).includes('等待配对'), '按钮文案为「等待配对」');
    const link = page.locator('a[href="https://xiaozhi.me/console/agents"]');
    assert((await link.count()) === 1, '提供 xiaozhi.me 官网配对链接');
    assert((await link.innerText()).includes('去 xiaozhi.me 配对'), '官网链接文案清晰');
    await page.getByRole('button', { name: '我已配对，重新检测' }).click();
    await page.waitForTimeout(600);
    assert(mock2.calls.some((c) => c.path === '/pair/check'), '点击重新检测会请求 /pair/check');
    const toggle = page.locator('[data-testid="live-broadcast-toggle"]');
    assert((await toggle.count()) === 1, '显示「消息自动朗读」开关');
    assert(mainText.includes('消息自动朗读'), '页面有「消息自动朗读」标签与说明');
    assert((await toggle.getAttribute('aria-checked')) === 'false', '开关默认关闭');
    await toggle.click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="live-broadcast-toggle"]')?.getAttribute('aria-checked') === 'true',
      { timeout: 5000 },
    );
    assert(mock2.calls.some((c) => c.path === '/broadcast/on'), '打开开关会请求 /broadcast/on');
    await toggle.click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="live-broadcast-toggle"]')?.getAttribute('aria-checked') === 'false',
      { timeout: 5000 },
    );
    assert(mock2.calls.some((c) => c.path === '/broadcast/off'), '关闭开关会请求 /broadcast/off');
    assert(errors.length === 0, '无 JS 运行时报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await page.screenshot({ path: path.join(__dirname, '..', '..', 'live-chat-pairing-smoke.png') });
    await ctx.close();
  } finally {
    mock2.server.close();
  }

  // ---------- 3) 本地服务不可达 + 云端配对码 ----------
  console.log('[3] 本地服务离线时从云端展示 6 位配对码（无需任何地址配置）');
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await stubSupabase(ctx, '654321');
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(({ session }) => {
      try {
        localStorage.setItem('chat_auth_token', JSON.stringify(session));
        // 指向一个必然拒绝连接的端口，模拟本地设备服务未运行
        window.__CHAT_LIVE_BASE__ = 'http://127.0.0.1:9';
      } catch {}
    }, { session: FAKE_SESSION });
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('nav[aria-label="主导航"]', { timeout: 20000 });
    await page.locator('[data-testid="desktop-live-entry"]').click();
    await page.waitForSelector('[data-testid="live-pair-code"]', { timeout: 15000 });
    await page.waitForTimeout(1200);
    const mainText = await page.locator('main').innerText();
    assert(mainText.includes('654321'), '本地服务离线时展示云端配对码 654321');
    assert(mainText.includes('在 xiaozhi.me 输入这个 6 位配对码'), '仍展示配对引导卡片');
    assert(mainText.includes('配对码已从云端同步'), '标注配对码来自云端');
    assert(mainText.includes('语音服务未连接'), '离线时提示「语音服务未连接」（紧凑说明卡片）');
    assert(!mainText.includes('语音对话暂时不可用'), '离线时不再出现大号「语音对话暂时不可用」卡片');
    const placeholders = await page.locator('main input').evaluateAll((els) => els.map((e) => e.getAttribute('placeholder') || ''));
    assert(!placeholders.some((t) => /地址|API|8767|http/i.test(t)), '页面上没有任何本地地址 / API Key 输入框，实际=' + JSON.stringify(placeholders));
    const pairBox = await page.locator('[data-testid="live-pair-code"]').boundingBox();
    const hintBox = await page.getByText('语音对话需要电脑上的语音服务在运行').boundingBox();
    assert(!!pairBox && !!hintBox && pairBox.y < hintBox.y, '6 位配对码卡片排在离线说明之前（页面第一眼就是配对码）');
    assert(!mainText.includes('本地设备服务地址') && !mainText.includes('API Key'), '离线页也没有任何地址/API Key 配置');
    const recheck = page.getByRole('button', { name: '我已配对，重新检测' });
    assert(await recheck.isDisabled(), '离线时重新检测按钮禁用（服务未运行）');
    const link = page.locator('a[href="https://xiaozhi.me/console/agents"]');
    assert((await link.count()) === 1, '仍提供唯一的 xiaozhi.me 官网链接');
    assert(errors.length === 0, '无 JS 运行时报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await page.screenshot({ path: path.join(__dirname, '..', '..', 'live-chat-cloud-code-smoke.png') });
    await ctx.close();
  }

  await browser.close();
  console.log('ALL LIVE SMOKE CHECKS PASSED');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
