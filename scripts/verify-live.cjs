/* 线上验收：真实打开 https://stone2010.github.io/chat/ 检查 Live 页面
 * 1) 页面版本 = version.json = 1.7.1，线上 bundle 与本地 dist 一致
 * 2) 离线场景（模拟语音服务未运行）：第一眼就是 6 位配对码，没有任何地址/API Key 输入，无 8767/http 文案
 * 3) 真实本地语音服务在线场景：能连上、无任何地址配置项
 * 4) 手机视口同样检查
 * 运行：node scripts/verify-live.cjs
 */
const fs = require('fs');
const path = require('path');

const PW = process.env.PLAYWRIGHT_CORE || 'playwright-core';
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const LIVE = process.env.LIVE_URL || 'https://stone2010.github.io/chat/';
const { chromium } = require(PW);

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('  ok -', msg);
}

const FAKE_UID = '00000000-0000-4000-8000-000000000001';
const FAKE_USER = {
  id: FAKE_UID, aud: 'authenticated', role: 'authenticated', email: 'smoke@example.test',
  email_confirmed_at: '2026-01-01T00:00:00Z', user_metadata: { username: '冒烟测试' },
  app_metadata: { provider: 'email', providers: ['email'] }, created_at: '2026-01-01T00:00:00Z',
};
const FAKE_SESSION = {
  access_token: 'fake-access-token', token_type: 'bearer', expires_in: 31536000,
  expires_at: Math.floor(Date.now() / 1000) + 31536000, refresh_token: 'fake-refresh-token', user: FAKE_USER,
};
const FAKE_PROFILE = { id: FAKE_UID, username: '冒烟测试', bio: '', avatar_color: '#4D6BFE', avatar_url: null, created_at: '2026-01-01T00:00:00Z' };

async function stubSupabase(ctx, cloudCode) {
  await ctx.route('https://bbfxexlojtsnbzlidnvg.supabase.co/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
    if (p.startsWith('/auth/v1/user')) return json(FAKE_USER);
    if (p.startsWith('/auth/v1/token')) return json(FAKE_SESSION);
    if (p.startsWith('/auth/v1/logout')) return json({});
    if (p.includes('/rest/v1/rpc/chat_live_pairing_code')) return json(cloudCode ? { code: cloudCode, label: 'AI', updated_at: new Date().toISOString() } : { code: null, label: null, updated_at: null });
    if (p.includes('/rest/v1/rpc/chat_sync_conversations')) return json([]);
    if (p.includes('/rest/v1/rpc/')) return json(null);
    if (p.includes('/rest/v1/chat_profiles')) return json(req.method() === 'GET' ? [FAKE_PROFILE] : []);
    if (p.startsWith('/rest/v1/')) return json([]);
    return json({});
  });
  await ctx.route('wss://bbfxexlojtsnbzlidnvg.supabase.co/**', (route) => route.abort());
}

function checkNoAddress(mainText, placeholders, label) {
  const bad = ['本地设备服务地址', '本地地址', 'API Key', 'api key', '设备地址', '8767', 'ws://', '连接设置', '地址'];
  for (const b of bad) assert(!mainText.includes(b), `${label}：页面不出现「${b}」`);
  assert(!placeholders.some((t) => /地址|API|8767|http|ws/i.test(t)), `${label}：没有任何地址类输入框，实际=${JSON.stringify(placeholders)}`);
}

async function openLive(browser, { viewport, offlineBase, cloudCode }) {
  const ctx = await browser.newContext({ viewport });
  await stubSupabase(ctx, cloudCode);
  const page = await ctx.newPage();
  const errors = [];
  const requests = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('request', (r) => requests.push(r.url()));
  await page.addInitScript(({ session, base }) => {
    try {
      localStorage.setItem('chat_auth_token', JSON.stringify(session));
      if (base) window.__CHAT_LIVE_BASE__ = base;
    } catch {}
  }, { session: FAKE_SESSION, base: offlineBase || '' });
  await page.goto(LIVE + '?app=1', { waitUntil: 'domcontentloaded' });
  if (viewport.width >= 960) {
    await page.waitForSelector('nav[aria-label="主导航"]', { timeout: 30000 });
    await page.locator('[data-testid="desktop-live-entry"]').click();
  } else {
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.innerText.trim() === 'Live'), { timeout: 30000 });
    await page.locator('button').filter({ hasText: /^Live$/ }).first().click();
  }
  const navText = '';
  await page.waitForTimeout(2500);
  return { ctx, page, errors, requests, navText };
}

(async () => {
  // 0) 线上版本与 bundle 校验
  console.log('[0] 线上文件校验');
  const verRes = await fetch(LIVE + 'version.json?t=' + Date.now());
  const verJson = await verRes.json();
  assert(verJson.version === '1.7.1', '线上 version.json = 1.7.1，实际=' + JSON.stringify(verJson));
  const html = await (await fetch(LIVE + '?t=' + Date.now())).text();
  const distHtml = fs.readFileSync(path.join(__dirname, '..', 'dist', 'index.html'), 'utf8');
  const m = html.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
  const dm = distHtml.match(/assets\/index-[A-Za-z0-9_-]+\.js/);
  assert(!!m && !!dm && m[0] === dm[0], '线上 bundle 与本地 dist 一致：' + (m && m[0]));
  const swRes = await fetch(LIVE + 'sw.js?t=' + Date.now());
  assert(swRes.status === 200 && (await swRes.text()).includes('chat-static-v1'), '线上 sw.js 可用');
  const liveJs = await (await fetch(LIVE + m[0])).text();
  // 注意：SupabaseSetupPage（部署向导页）里仍有「公开 API Key」字样，不属于 Live
  assert(!/本地设备服务地址|chat_live_device_url|chat_live_api_key|连接设置|语音对话暂时不可用/.test(liveJs), '线上 JS 中已无 Live 地址/API Key 配置代码（旧连接设置与旧不可用卡片均已移除）');
  assert(/1\.7\.1/.test(liveJs), '线上 JS 含 1.7.1 版本号');
  assert(/version\.json/.test(liveJs), '线上 JS 含版本自刷新逻辑');

  const browser = await chromium.launch({
    executablePath: CHROME, headless: true,
    args: ['--no-sandbox', '--proxy-server=http://127.0.0.1:7897', '--proxy-bypass-list=*.supabase.co;127.0.0.1;localhost'],
  });
  try {
    // 1) 离线（模拟服务未运行）+ 云端配对码
    console.log('[1] 线上 Live · 语音服务未运行');
    {
      const { ctx, page, errors } = await openLive(browser, { viewport: { width: 1440, height: 900 }, offlineBase: 'http://127.0.0.1:9', cloudCode: '654321' });
      const sideText = await page.locator('aside').first().innerText();
      assert(/LAB · v1\.7\.1/.test(sideText), '侧栏版本号显示 LAB · v1.7.1，实际=' + JSON.stringify(sideText.replace(/\s+/g, ' ').slice(-60)));
      await page.waitForSelector('[data-testid="live-pair-code"]', { timeout: 15000 });
      const mainText = await page.locator('main').innerText();
      assert((await page.locator('[data-testid="live-pair-code"]').innerText()).trim() === '654321', '展示 6 位配对码 654321');
      assert(mainText.includes('在 xiaozhi.me 输入这个 6 位配对码'), '展示配对引导');
      const placeholders = await page.locator('main input').evaluateAll((els) => els.map((e) => e.getAttribute('placeholder') || ''));
      checkNoAddress(mainText, placeholders, '离线');
      const pairBox = await page.locator('[data-testid="live-pair-code"]').boundingBox();
      const hint = page.getByText('语音对话需要电脑上的语音服务在运行');
      const hintBox = (await hint.count()) ? await hint.boundingBox() : null;
      assert(!!pairBox && !!hintBox && pairBox.y < hintBox.y, '配对码卡片在离线提示之上（首屏第一眼是配对码）');
      assert(await page.locator('a[href="https://xiaozhi.me/console/agents"]').count() === 1, '有且仅有一个去 xiaozhi.me 配对的链接');
      assert(errors.length === 0, '无 JS 报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
      await page.screenshot({ path: path.join(__dirname, '..', '..', 'live-verify-offline.png') });
      await ctx.close();
    }

    // 2) 真实本地语音服务在线
    console.log('[2] 线上 Live · 本地语音服务在线（真实常驻服务）');
    {
      const { ctx, page, errors } = await openLive(browser, { viewport: { width: 1440, height: 900 }, cloudCode: '654321' });
      await page.waitForTimeout(2000);
      const mainText = await page.locator('main').innerText();
      const placeholders = await page.locator('main input').evaluateAll((els) => els.map((e) => e.getAttribute('placeholder') || ''));
      checkNoAddress(mainText, placeholders, '在线');
      const connected = /已连接|开始语音|停止语音|消息自动朗读/.test(mainText);
      console.log('  info - 在线页面文本片段：', mainText.replace(/\s+/g, ' ').slice(0, 160));
      assert(connected, '真实语音服务在线时页面进入可用状态（未显示离线提示）');
      assert(errors.length === 0, '无 JS 报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
      await page.screenshot({ path: path.join(__dirname, '..', '..', 'live-verify-online.png') });
      await ctx.close();
    }

    // 3) 手机视口离线
    console.log('[3] 线上 Live · 手机视口（390×844）');
    {
      const { ctx, page, errors } = await openLive(browser, { viewport: { width: 390, height: 844 }, offlineBase: 'http://127.0.0.1:9', cloudCode: '654321' });
      await page.waitForSelector('[data-testid="live-pair-code"]', { timeout: 15000 });
      // 移动端没有 <main> 外壳，直接读整页文本与全部可见输入框
      const mainText = await page.locator('body').innerText();
      const placeholders = await page.locator('input:visible').evaluateAll((els) => els.map((e) => e.getAttribute('placeholder') || ''));
      checkNoAddress(mainText, placeholders, '手机离线');
      assert(mainText.includes('654321'), '手机端同样展示 6 位配对码');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(overflow <= 1, '手机端无横向溢出，overflow=' + overflow);
      assert(errors.length === 0, '无 JS 报错' + (errors.length ? ': ' + errors.join(' | ') : ''));
      await page.screenshot({ path: path.join(__dirname, '..', '..', 'live-verify-mobile.png') });
      await ctx.close();
    }
  } finally {
    await browser.close();
  }
  console.log('ALL LIVE DEPLOYED VERIFY CHECKS PASSED');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
