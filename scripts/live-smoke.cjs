/* Live 聊天入口冒烟测试：
 * 1) 连接本机真实虚拟设备服务（http://127.0.0.1:8767）：入口可进入、OLED/主按钮/状态正常，点击开始→停止语音；
 * 2) 连接模拟的「未配对」设备服务：展示 6 位配对码、禁用语音按钮、引导用户去 xiaozhi.me 配对，并可重新检测。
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

async function stubSupabase(ctx) {
  await ctx.route('https://bbfxexlojtsnbzlidnvg.supabase.co/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    if (p.startsWith('/auth/v1/user')) return json(FAKE_USER);
    if (p.startsWith('/auth/v1/token')) return json(FAKE_SESSION);
    if (p.startsWith('/auth/v1/logout')) return json({});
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

function startMockDevice() {
  const calls = [];
  let broadcastOn = false;
  const server = http.createServer((req, res) => {
    const url = req.url.split('?')[0];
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
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(
        JSON.stringify({
          instance: 'mock-device-1',
          events: [
            { seq: 1, kind: 'activation', code: '482913', paired: false },
            { seq: 2, kind: 'status', text: '等待用户在 xiaozhi.me 输入配对码' },
            { seq: 3, kind: 'conn', ok: false },
            { seq: 4, kind: 'face', face: 'idle' },
          ],
        }),
      );
      return;
    }
    if (url === '/broadcast' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      res.end(JSON.stringify({ on: broadcastOn, interval: 25, last_unread: 0 }));
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ path: url, body });
      res.writeHead(200, { 'Content-Type': 'application/json', ...cors });
      if (url === '/broadcast/on') {
        broadcastOn = true;
        res.end(JSON.stringify({ ok: true, on: true }));
      } else if (url === '/broadcast/off') {
        broadcastOn = false;
        res.end(JSON.stringify({ ok: true, on: false }));
      } else {
        res.end(JSON.stringify({ ok: true }));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, calls }));
  });
}

(async () => {
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-sandbox', '--proxy-bypass-list=*.supabase.co;127.0.0.1;localhost'],
  });

  // ---------- 1) 真实本地设备服务 ----------
  console.log('[1] Live 聊天入口连接真实本地设备服务');
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await stubSupabase(ctx);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.addInitScript(({ session }) => {
      try {
        localStorage.setItem('chat_auth_token', JSON.stringify(session));
        localStorage.removeItem('chat_live_device_url');
        localStorage.removeItem('chat_live_api_key');
        localStorage.setItem('chat_onboarding_v1', '1');
      } catch {}
    }, { session: FAKE_SESSION });
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('nav[aria-label="主导航"]', { timeout: 20000 });
    const entry = page.locator('[data-testid="desktop-live-entry"]');
    await entry.waitFor({ state: 'visible', timeout: 10000 });
    assert((await entry.textContent()).includes('Live 聊天'), '左侧导航出现「Live 聊天」入口');
    await entry.click();
    const micBtn = page.locator('[data-testid="live-mic-btn"]');
    await micBtn.waitFor({ state: 'visible', timeout: 10000 });
    await page.waitForTimeout(1500);
    assert(await page.getByRole('heading', { name: 'Live 聊天' }).isVisible(), '主区域标题为 Live 聊天');
    const bodyText = await page.locator('main').innerText();
    assert(!bodyText.includes('未检测到本地语音设备服务'), '已连接本地设备服务（非离线引导页）');
    assert(bodyText.includes('待机中') || bodyText.includes('聆听中') || bodyText.includes('说话中') || bodyText.includes('思考中'), 'OLED 表情面板已渲染');
    const label0 = (await micBtn.innerText()).trim();
    assert(
      label0.includes('开始语音') || label0.includes('停止语音'),
      '已配对且已连接：主按钮可用，实际=' + JSON.stringify(label0),
    );
    assert((await page.locator('.sub, #subs').count()) === 0, '页面没有任何文字聊天记录区');
    assert((await page.locator('[data-testid="live-broadcast-toggle"]').count()) === 1, '显示「消息自动朗读」开关');
    if (label0.includes('开始语音')) {
      // 当前没有进行中的语音会话时才做 开始→停止 切换，避免打断正在使用中的语音
      await micBtn.click();
      await page.waitForFunction(
        () => document.querySelector('[data-testid="live-mic-btn"]')?.textContent?.includes('停止语音'),
        { timeout: 5000 },
      );
      assert(true, '点击主按钮后切换为「停止语音」');
      await micBtn.click();
      await page.waitForFunction(
        () => document.querySelector('[data-testid="live-mic-btn"]')?.textContent?.includes('开始语音'),
        { timeout: 5000 },
      );
      assert(true, '再次点击恢复「开始语音」');
    } else {
      console.log('  ok - 检测到设备正在语音会话中，跳过主按钮切换以免打断');
    }
    await page.screenshot({ path: path.join(__dirname, '..', '..', 'live-chat-smoke.png') });
    assert(errors.length === 0, '无 JS 运行时报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await ctx.close();
  }

  // ---------- 2) 未配对（模拟设备服务） ----------
  console.log('[2] 未配对时要求用户自己在 xiaozhi.me 配置配对码');
  const mock = await startMockDevice();
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await stubSupabase(ctx);
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const mockBase = `http://127.0.0.1:${mock.port}`;
    await page.addInitScript(({ session, base }) => {
      try {
        localStorage.setItem('chat_auth_token', JSON.stringify(session));
        localStorage.removeItem('chat_live_device_url');
        localStorage.removeItem('chat_live_api_key');
        // 仅测试用的静默覆盖：把设备服务指向本次模拟端口
        window.__CHAT_LIVE_BASE__ = base;
      } catch {}
    }, { session: FAKE_SESSION, base: mockBase });
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('nav[aria-label="主导航"]', { timeout: 20000 });
    await page.locator('[data-testid="desktop-live-entry"]').click();
    await page.waitForSelector('[data-testid="live-mic-btn"]', { timeout: 10000 });
    await page.waitForTimeout(1200);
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
    assert(mock.calls.some((c) => c.path === '/pair/check'), '点击重新检测会请求 /pair/check');
    // 消息自动朗读开关
    const toggle = page.locator('[data-testid="live-broadcast-toggle"]');
    assert((await toggle.count()) === 1, '显示「消息自动朗读」开关');
    assert((await page.locator('main').innerText()).includes('消息自动朗读'), '页面有「消息自动朗读」标签与说明');
    assert((await toggle.getAttribute('aria-checked')) === 'false', '开关默认关闭');
    await toggle.click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="live-broadcast-toggle"]')?.getAttribute('aria-checked') === 'true',
      { timeout: 5000 },
    );
    assert(mock.calls.some((c) => c.path === '/broadcast/on'), '打开开关会请求 /broadcast/on');
    await toggle.click();
    await page.waitForFunction(
      () => document.querySelector('[data-testid="live-broadcast-toggle"]')?.getAttribute('aria-checked') === 'false',
      { timeout: 5000 },
    );
    assert(mock.calls.some((c) => c.path === '/broadcast/off'), '关闭开关会请求 /broadcast/off');
    assert(errors.length === 0, '无 JS 运行时报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
    await page.screenshot({ path: path.join(__dirname, '..', '..', 'live-chat-pairing-smoke.png') });
    await ctx.close();
  } finally {
    mock.server.close();
  }

  await browser.close();
  console.log('ALL LIVE SMOKE CHECKS PASSED');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
