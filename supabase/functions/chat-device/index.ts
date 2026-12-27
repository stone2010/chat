// Chat 桌面机器人桥接 Edge Function (v1.6.0)
// 面向 赛博太白 / 小智 2.0.1 桌面机器人（无键盘/触屏，语音 ASR 发消息到手机）。
// 同时提供：
//   1) MCP JSON-RPC 2.0（Streamable HTTP POST + SSE GET），供 xiaozhi.me 云端 MCP 接入点调用
//   2) 极简 REST 动作（status / conversations / messages / send），供自托管 xiaozhi-server 或自定义固件调用
// 认证：Authorization: Bearer <device_token> 或 X-Device-Token；服务端只存 SHA-256 哈希，token 不落明文日志。
// 轻量红线：少字段、短文本、限量（消息≤8、会话≤12、正文≤200字）、无富媒体依赖。

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-device-token',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || 'https://bbfxexlojtsnbzlidnvg.supabase.co';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('XZ_SECRET_KEY') || '';
const REST = `${SUPABASE_URL}/rest/v1`;
const LOBBY_ID = '10000000-0000-0000-0000-000000000001';

const MAX_TEXT = 200;
const MAX_CONVS = 12;
const MAX_MSGS = 8;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function db(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${REST}${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
    signal: AbortSignal.timeout(12000),
  });
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

type Device = { id: string; owner_id: string; label: string; status: string };

async function authDevice(req: Request): Promise<Device | null> {
  const auth = req.headers.get('authorization') || '';
  const token = auth.toLowerCase().startsWith('bearer ')
    ? auth.slice(7).trim()
    : (req.headers.get('x-device-token') || '').trim();
  if (!token) return null;
  const hash = await sha256Hex(token);
  const res = await db(`/chat_devices?token_hash=eq.${encodeURIComponent(hash)}&status=eq.active&select=id,owner_id,label,status&limit=1`);
  if (!res.ok) return null;
  const rows = await res.json();
  const dev = Array.isArray(rows) ? rows[0] : null;
  if (!dev) return null;
  // 心跳（best-effort）
  fetch(`${REST}/rpc/chat_device_touch`, {
    method: 'POST',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_id: dev.id }),
  }).catch(() => undefined);
  return dev as Device;
}

async function memberConversationIds(ownerId: string): Promise<string[]> {
  const res = await db(`/chat_conversation_members?user_id=eq.${ownerId}&select=conversation_id`);
  if (!res.ok) return [];
  const rows = await res.json();
  return Array.isArray(rows) ? rows.map((r: { conversation_id: string }) => r.conversation_id) : [];
}

async function unreadCount(ownerId: string, convIds: string[]): Promise<number> {
  if (!convIds.length) return 0;
  const mres = await db(`/chat_conversation_members?user_id=eq.${ownerId}&select=conversation_id,last_read_at,muted`);
  const muted = new Set<string>();
  const readAt = new Map<string, string>();
  if (mres.ok) {
    for (const r of await mres.json()) {
      if (r.muted) muted.add(r.conversation_id);
      readAt.set(r.conversation_id, r.last_read_at);
    }
  }
  const list = convIds.filter((id) => !muted.has(id));
  if (!list.length) return 0;
  const inList = list.map((id) => `"${id}"`).join(',');
  const q = `/chat_messages?conversation_id=in.(${inList})&sender_id=neq.${ownerId}&recalled=eq.false&select=conversation_id,created_at&limit=200&order=created_at.desc`;
  const res = await db(q);
  if (!res.ok) return 0;
  const rows = await res.json();
  let count = 0;
  for (const m of rows) {
    const since = readAt.get(m.conversation_id);
    if (!since || m.created_at > since) count++;
  }
  return count;
}

// ---------- 轻量业务动作 ----------

async function actionStatus(dev: Device) {
  const ids = await memberConversationIds(dev.owner_id);
  const unread = await unreadCount(dev.owner_id, ids);
  return { ok: true, label: dev.label, conversations: ids.length, unread };
}

async function actionConversations(dev: Device) {
  const ids = await memberConversationIds(dev.owner_id);
  if (!ids.length) return { ok: true, conversations: [] };
  const inList = ids.map((id) => `"${id}"`).join(',');
  const [cRes, mRes] = await Promise.all([
    db(`/chat_conversations?id=in.(${inList})&select=id,type,name&limit=${MAX_CONVS}&order=created_at.desc`),
    db(`/chat_messages?conversation_id=in.(${inList})&recalled=eq.false&select=conversation_id,content,created_at&limit=100&order=created_at.desc`),
  ]);
  const convs = cRes.ok ? await cRes.json() : [];
  const msgs = mRes.ok ? await mRes.json() : [];
  const latest = new Map<string, string>();
  for (const m of msgs) if (!latest.has(m.conversation_id)) latest.set(m.conversation_id, String(m.content || '').slice(0, 60));
  return {
    ok: true,
    conversations: (Array.isArray(convs) ? convs : []).slice(0, MAX_CONVS).map((c: { id: string; type: string; name: string | null }) => ({
      id: c.id,
      name: c.name || (c.type === 'group' ? '群聊' : '私聊'),
      type: c.type,
      preview: latest.get(c.id) || '',
    })),
  };
}

async function resolveConversation(dev: Device, target?: string): Promise<{ id: string; name: string } | null> {
  const ids = await memberConversationIds(dev.owner_id);
  if (!ids.length) return null;
  const inList = ids.map((id) => `"${id}"`).join(',');
  const res = await db(`/chat_conversations?id=in.(${inList})&select=id,type,name&limit=100`);
  if (!res.ok) return null;
  const convs = await res.json();
  const list = Array.isArray(convs) ? convs : [];
  const q = (target || '公共大厅').trim().toLowerCase();
  if (!q) return null;
  const hit = list.find((c: { id: string; name: string | null }) =>
    c.id === target || (c.name || '').toLowerCase() === q || (c.name || '').toLowerCase().includes(q));
  if (hit) return { id: hit.id, name: hit.name || '会话' };
  // 默认回退公共大厅（若在该会话内）
  const lobby = list.find((c: { id: string }) => c.id === LOBBY_ID);
  return lobby ? { id: lobby.id, name: lobby.name || '公共大厅' } : null;
}

async function actionMessages(dev: Device, args: Record<string, unknown>) {
  const conv = await resolveConversation(dev, String(args.conversation || args.conversation_id || '公共大厅'));
  if (!conv) return { ok: false, error: '找不到会话或未加入该会话' };
  const limit = Math.min(MAX_MSGS, Math.max(1, Number(args.limit) || MAX_MSGS));
  const res = await db(`/chat_messages?conversation_id=eq.${conv.id}&recalled=eq.false&select=sender_id,sender_name,content,created_at&limit=${limit}&order=created_at.desc`);
  const rows = res.ok ? await res.json() : [];
  const list = (Array.isArray(rows) ? rows : []).reverse().map((m: { sender_id: string; content: string; created_at: string }) => ({
    from: m.sender_id === dev.owner_id ? '我' : '对方',
    text: String(m.content || '').slice(0, 120),
    at: m.created_at,
  }));
  return { ok: true, conversation: conv.name, messages: list };
}

async function actionSend(dev: Device, args: Record<string, unknown>) {
  const text = String(args.text || '').trim().slice(0, MAX_TEXT);
  if (!text) return { ok: false, error: '消息内容为空' };
  const conv = await resolveConversation(dev, String(args.conversation || args.conversation_id || '公共大厅'));
  if (!conv) return { ok: false, error: '找不到会话或未加入该会话' };
  const res = await db('/chat_messages', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ conversation_id: conv.id, sender_id: dev.owner_id, content: text, msg_type: 'text' }),
  });
  if (!res.ok) return { ok: false, error: `发送失败 (${res.status})` };
  const rows = await res.json();
  return { ok: true, conversation: conv.name, message_id: rows?.[0]?.id || null, text };
}

// ---------- MCP JSON-RPC 2.0 ----------

const TOOLS = [
  {
    name: 'chat_status',
    description: '查询当前 Chat 账号的未读消息数与会话数（简短播报用）',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'chat_list_conversations',
    description: '列出最近最多 12 个会话及截断预览，用于选择要朗读或发送的会话',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'chat_latest_messages',
    description: '读取指定会话最近最多 8 条短消息，供机器人语音播报；不指定则读公共大厅',
    inputSchema: {
      type: 'object',
      properties: {
        conversation: { type: 'string', description: '会话名称或 ID，默认「公共大厅」' },
        limit: { type: 'integer', description: '最多返回条数（1-8）' },
      },
    },
  },
  {
    name: 'chat_send_message',
    description: '把语音识别出的短文本发到指定 Chat 会话；不指定则发到公共大厅',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '要发送的消息（最多 200 字）' },
        conversation: { type: 'string', description: '会话名称或 ID，默认「公共大厅」' },
      },
      required: ['text'],
    },
  },
];

async function mcpCall(dev: Device, name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'chat_status': return actionStatus(dev);
    case 'chat_list_conversations': return actionConversations(dev);
    case 'chat_latest_messages': return actionMessages(dev, args);
    case 'chat_send_message': return actionSend(dev, args);
    default: return { ok: false, error: `未知工具: ${name}` };
  }
}

function rpcResult(id: unknown, result: unknown) {
  return json({ jsonrpc: '2.0', id, result });
}
function rpcError(id: unknown, code: number, message: string) {
  return json({ jsonrpc: '2.0', id, error: { code, message } });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  const dev = await authDevice(req);
  if (!dev) return json({ ok: false, error: '设备未绑定或已撤销，请在 Chat 账号与设置中重新配对' }, 401);

  // SSE GET：向 xiaozhi.me 云端 MCP 声明 POST 接入点（Streamable HTTP 主通道）
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const endpoint = `${url.origin}${url.pathname}`;
    const body =
      `event: endpoint\ndata: ${endpoint}\n\n` +
      `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 0, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'chat-robot-mcp', version: '1.6.0' } } })}\n\n` +
      `: keepalive\n\n`;
    return new Response(body, { status: 200, headers: { ...CORS, 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' } });
  }

  if (req.method !== 'POST') return json({ ok: false, error: 'method not allowed' }, 405);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: 'invalid json' }, 400);
  }

  // JSON-RPC 2.0（MCP Streamable HTTP）
  if (body && body.jsonrpc === '2.0') {
    const id = body.id ?? null;
    const method = String(body.method || '');
    if (method === 'initialize') {
      return rpcResult(id, {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'chat-robot-mcp', version: '1.6.0' },
      });
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return new Response(null, { status: 202, headers: CORS });
    }
    if (method === 'ping') return rpcResult(id, {});
    if (method === 'tools/list') return rpcResult(id, { tools: TOOLS });
    if (method === 'tools/call') {
      const params = (body.params || {}) as Record<string, unknown>;
      const name = String(params.name || '');
      const args = (params.arguments || {}) as Record<string, unknown>;
      const result = await mcpCall(dev, name, args);
      return rpcResult(id, {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        isError: result.ok === false,
      });
    }
    return rpcError(id, -32601, `Method not found: ${method}`);
  }

  // 极简 REST 桥（自托管 / 自定义固件）
  const action = String(body.action || 'status');
  const args = (body.args || body) as Record<string, unknown>;
  switch (action) {
    case 'status': return json(await actionStatus(dev));
    case 'conversations': return json(await actionConversations(dev));
    case 'messages': return json(await actionMessages(dev, args));
    case 'send': return json(await actionSend(dev, args));
    default: return json({ ok: false, error: `未知动作: ${action}` }, 400);
  }
});
