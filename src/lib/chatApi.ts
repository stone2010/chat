import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getSupabaseClient, saveSupabaseConfig } from './supabaseClient';
import type { ConversationItem, MessageItem, SupabaseConfig, UserProfile } from './types';

export interface AuthResult {
  ok: boolean;
  message?: string;
  needEmailConfirm?: boolean;
}

export interface BackendCallbacks {
  onMessage: (msg: MessageItem) => void;
  onDirectoryChange: () => void;
  onPresenceChange: (onlineIds: Set<string>) => void;
}

export interface ChatBackend {
  mode: 'supabase' | 'demo';
  getCurrentUserId(): string | null;
  getCurrentUserEmail(): string | null;
  authSignIn(email: string, password: string): Promise<AuthResult>;
  authSignUp(email: string, password: string, username: string): Promise<AuthResult>;
  authSignInAnonymous(): Promise<AuthResult>;
  signOut(): Promise<void>;
  getMyProfile(): Promise<UserProfile | null>;
  updateMyProfile(patch: Partial<Pick<UserProfile, 'username' | 'bio'>>): Promise<UserProfile>;
  loadConversations(): Promise<ConversationItem[]>;
  loadMessages(conversationId: string): Promise<MessageItem[]>;
  sendMessage(conversationId: string, content: string): Promise<MessageItem>;
  markRead(conversationId: string): Promise<void>;
  openDirectChat(peerId: string): Promise<string>;
  listProfiles(): Promise<UserProfile[]>;
  ensureLobbyJoined?(): Promise<void>;
  listConversationMembers?(conversationId: string): Promise<UserProfile[]>;
  subscribe(cb: BackendCallbacks): () => void;
}

// ---------------------------------------------------------------------------
// Supabase Backend
// ---------------------------------------------------------------------------
export class SupabaseBackend implements ChatBackend {
  mode: 'supabase' | 'demo' = 'supabase';
  client: SupabaseClient;
  private userId: string | null = null;
  private email: string | null = null;
  private profilesCache = new Map<string, UserProfile>();

  constructor(cfg: SupabaseConfig) {
    this.client = getSupabaseClient(cfg);
  }

  private async ensureUser(): Promise<string> {
    const { data } = await this.client.auth.getSession();
    const u = data.session?.user;
    if (!u) throw new Error('登录状态已失效，请重新登录');
    this.userId = u.id;
    this.email = u.email || null;
    return u.id;
  }

  async restoreSession(): Promise<User | null> {
    const { data } = await this.client.auth.getSession();
    const u = data.session?.user || null;
    this.userId = u?.id || null;
    this.email = u?.email || null;
    return u;
  }

  getCurrentUserId() {
    return this.userId;
  }

  getCurrentUserEmail() {
    return this.email;
  }

  async authSignIn(email: string, password: string): Promise<AuthResult> {
    const { data, error } = await this.client.auth.signInWithPassword({ email, password });
    if (error) return { ok: false, message: translateAuthError(error.message) };
    this.userId = data.user.id;
    this.email = data.user.email || null;
    await this.ensureMyProfileExists(data.user);
    return { ok: true };
  }

  async authSignUp(email: string, password: string, username: string): Promise<AuthResult> {
    const { data, error } = await this.client.auth.signUp({
      email,
      password,
      options: { data: { username: username.trim() || email.split('@')[0] } },
    });
    if (error) return { ok: false, message: translateAuthError(error.message) };
    if (!data.session) {
      return {
        ok: false,
        needEmailConfirm: true,
        message: '注册成功！请前往邮箱点击确认链接后登录。\n（如需注册后直接登录，可在 Supabase 后台 Authentication 中关闭 Confirm email）',
      };
    }
    this.userId = data.user!.id;
    this.email = data.user?.email || email;
    await this.ensureMyProfileExists(data.user!);
    return { ok: true };
  }

  async authSignInAnonymous(): Promise<AuthResult> {
    const { data, error } = await this.client.auth.signInAnonymously();
    if (error) return { ok: false, message: translateAuthError(error.message) };
    this.userId = data.user!.id;
    await this.ensureMyProfileExists(data.user!);
    return { ok: true };
  }

  private async ensureMyProfileExists(user: User) {
    const metaName = (user.user_metadata?.username as string | undefined) || user.email?.split('@')[0] || `用户_${user.id.slice(0, 4)}`;
    const { error } = await this.client.from('chat_profiles').upsert(
      { id: user.id, username: metaName },
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (error) console.warn('ensureMyProfileExists', error.message);
    await this.client.rpc('chat_join_lobby').then(() => undefined, () => undefined);
  }

  async signOut(): Promise<void> {
    await this.client.auth.signOut();
    this.userId = null;
    this.email = null;
  }

  async getMyProfile(): Promise<UserProfile | null> {
    const uid = await this.ensureUser();
    const { data, error } = await this.client.from('chat_profiles').select('*').eq('id', uid).maybeSingle();
    if (!error && data) return data as UserProfile;
    const fallback: UserProfile = {
      id: uid,
      username: this.email?.split('@')[0] || `用户_${uid.slice(0, 4)}`,
      bio: '',
      avatar_color: '#2E52FF',
    };
    await this.client.from('chat_profiles').upsert(fallback, { onConflict: 'id' });
    return fallback;
  }

  async updateMyProfile(patch: Partial<Pick<UserProfile, 'username' | 'bio'>>): Promise<UserProfile> {
    const uid = await this.ensureUser();
    const { data, error } = await this.client.from('chat_profiles').update(patch).eq('id', uid).select().single();
    if (error) throw new Error(error.message);
    return data as UserProfile;
  }

  private async refreshProfiles(): Promise<Map<string, UserProfile>> {
    const { data } = await this.client.from('chat_profiles').select('id, username, bio, avatar_color');
    if (data) {
      this.profilesCache = new Map((data as UserProfile[]).map((p) => [p.id, p]));
    }
    return this.profilesCache;
  }

  async listProfiles(): Promise<UserProfile[]> {
    const map = await this.refreshProfiles();
    return Array.from(map.values()).sort((a, b) => a.username.localeCompare(b.username, 'zh-CN'));
  }

  async ensureLobbyJoined(): Promise<void> {
    try {
      await this.client.rpc('chat_join_lobby');
    } catch {
      // best-effort idempotent join
    }
  }

  async listConversationMembers(conversationId: string): Promise<UserProfile[]> {
    const { data, error } = await this.client
      .from('chat_conversation_members')
      .select('user_id')
      .eq('conversation_id', conversationId);
    if (error || !data || data.length === 0) return [];
    const ids = data.map((r: { user_id: string }) => r.user_id);
    const { data: profs } = await this.client.from('chat_profiles').select('*').in('id', ids);
    return (profs as UserProfile[]) || [];
  }

  async loadConversations(): Promise<ConversationItem[]> {
    const uid = await this.ensureUser();
    const profileMap = await this.refreshProfiles();

    const { data: myMemberships, error: mErr } = await this.client
      .from('chat_conversation_members')
      .select('conversation_id, last_read_at')
      .eq('user_id', uid);
    if (mErr) throw new Error(mErr.message);

    const myMap = new Map<string, string>();
    const convIds: string[] = [];
    for (const row of myMemberships || []) {
      myMap.set(row.conversation_id, row.last_read_at);
      convIds.push(row.conversation_id);
    }
    if (convIds.length === 0) {
      // Self-heal: make sure this user belongs to the public lobby, then retry once.
      await this.ensureLobbyJoined();
      const { data: retried } = await this.client
        .from('chat_conversation_members')
        .select('conversation_id, last_read_at')
        .eq('user_id', uid);
      for (const row of retried || []) {
        myMap.set(row.conversation_id, row.last_read_at);
        convIds.push(row.conversation_id);
      }
    }
    if (convIds.length === 0) return [];

    const { data: convs } = await this.client.from('chat_conversations').select('id, type, name, created_at').in('id', convIds);
    const { data: allMembers } = await this.client
      .from('chat_conversation_members')
      .select('conversation_id, user_id')
      .in('conversation_id', convIds);
    const { data: recentMsgs } = await this.client
      .from('chat_messages')
      .select('id, conversation_id, sender_id, content, created_at')
      .in('conversation_id', convIds)
      .order('created_at', { ascending: false })
      .limit(400);

    const lastMsgMap = new Map<string, MessageItem>();
    const unreadMap = new Map<string, number>();
    for (const m of (recentMsgs || []) as MessageItem[]) {
      if (!lastMsgMap.has(m.conversation_id)) lastMsgMap.set(m.conversation_id, m);
      const lastRead = new Date(myMap.get(m.conversation_id) || 0).getTime();
      if (m.sender_id !== uid && new Date(m.created_at).getTime() > lastRead) {
        unreadMap.set(m.conversation_id, (unreadMap.get(m.conversation_id) || 0) + 1);
      }
    }

    const membersByConv = new Map<string, string[]>();
    for (const m of allMembers || []) {
      const arr = membersByConv.get(m.conversation_id) || [];
      arr.push(m.user_id);
      membersByConv.set(m.conversation_id, arr);
    }

    const items: ConversationItem[] = (convs || []).map((c) => {
      const last = lastMsgMap.get(c.id);
      const lastReadAt = myMap.get(c.id) || new Date(0).toISOString();
      if (c.type === 'direct') {
        const peerId = (membersByConv.get(c.id) || []).find((id) => id !== uid);
        const peer = peerId ? profileMap.get(peerId) : undefined;
        return {
          id: c.id,
          type: 'direct',
          name: peer?.username || '私聊好友',
          avatarColor: peer?.avatar_color || '#2E52FF',
          peerId,
          lastMessage: last
            ? {
                content: last.content,
                sender_id: last.sender_id,
                sender_name: profileMap.get(last.sender_id)?.username,
                created_at: last.created_at,
              }
            : undefined,
          unreadCount: unreadMap.get(c.id) || 0,
          lastReadAt,
          updatedAt: last?.created_at || c.created_at,
        };
      }
      return {
        id: c.id,
        type: 'group',
        name: c.name || '群聊',
        avatarColor: '#18181B',
        memberCount: (membersByConv.get(c.id) || []).length,
        lastMessage: last
          ? {
              content: last.content,
              sender_id: last.sender_id,
              sender_name: profileMap.get(last.sender_id)?.username,
              created_at: last.created_at,
            }
          : undefined,
        unreadCount: unreadMap.get(c.id) || 0,
        lastReadAt,
        updatedAt: last?.created_at || c.created_at,
      };
    });

    items.sort((a, b) => {
      if (a.unreadCount > 0 && b.unreadCount === 0) return -1;
      if (b.unreadCount > 0 && a.unreadCount === 0) return 1;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return items;
  }

  async loadMessages(conversationId: string): Promise<MessageItem[]> {
    await this.ensureUser();
    const profileMap = await this.refreshProfiles();
    const { data, error } = await this.client
      .from('chat_messages')
      .select('id, conversation_id, sender_id, content, created_at')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: true })
      .limit(200);
    if (error) throw new Error(error.message);
    return ((data || []) as MessageItem[]).map((m) => ({
      ...m,
      sender_name: profileMap.get(m.sender_id)?.username || '好友',
      sender_color: profileMap.get(m.sender_id)?.avatar_color || '#2E52FF',
    }));
  }

  async sendMessage(conversationId: string, content: string): Promise<MessageItem> {
    const uid = await this.ensureUser();
    const { data, error } = await this.client
      .from('chat_messages')
      .insert({ conversation_id: conversationId, sender_id: uid, content: content.trim() })
      .select()
      .single();
    if (error) throw new Error(error.message);
    const profileMap = await this.refreshProfiles();
    const me = profileMap.get(uid);
    await this.markRead(conversationId);
    return { ...(data as MessageItem), sender_name: me?.username, sender_color: me?.avatar_color };
  }

  async markRead(conversationId: string): Promise<void> {
    const uid = await this.ensureUser();
    await this.client
      .from('chat_conversation_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('user_id', uid);
  }

  async openDirectChat(peerId: string): Promise<string> {
    await this.ensureUser();
    const { data, error } = await this.client.rpc('chat_open_direct_chat', { peer_id: peerId });
    if (error) throw new Error(error.message);
    return data as string;
  }

  subscribe(cb: BackendCallbacks): () => void {
    const uid = this.userId;
    let disposed = false;
    let channel: ReturnType<SupabaseClient['channel']> | null = null;

    const start = async () => {
      // Important: pass the user's JWT to Realtime before joining so that RLS policies
      // using auth.uid() are evaluated as the signed-in user (not the public anon role).
      try {
        const { data } = await this.client.auth.getSession();
        const token = data.session?.access_token;
        if (token) await this.client.realtime.setAuth(token);
      } catch (e) {
        console.warn('realtime.setAuth failed', e);
      }
      if (disposed) return;

      channel = this.client
        .channel('chat-realtime-hub', {
          config: { presence: { key: uid || 'anon' } },
        })
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, async (payload) => {
          const raw = payload.new as MessageItem;
          await this.refreshProfiles();
          const sender = this.profilesCache.get(raw.sender_id);
          cb.onMessage({
            ...raw,
            sender_name: sender?.username || '好友',
            sender_color: sender?.avatar_color || '#2E52FF',
          });
          cb.onDirectoryChange();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_profiles' }, () => {
          this.refreshProfiles().then(() => cb.onDirectoryChange());
        })
        .on('presence', { event: 'sync' }, () => {
          if (!channel) return;
          const state = channel.presenceState();
          cb.onPresenceChange(new Set(Object.keys(state).filter((k) => k !== 'anon')));
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED' && uid && channel) {
            channel.track({ online_at: new Date().toISOString() }).catch(() => undefined);
          }
        });
    };

    start();

    const { data: authSub } = this.client.auth.onAuthStateChange((event, session) => {
      if ((event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN') && session?.access_token) {
        this.client.realtime.setAuth(session.access_token).catch(() => undefined);
      }
    });

    return () => {
      disposed = true;
      authSub.subscription.unsubscribe();
      if (channel) this.client.removeChannel(channel);
    };
  }
}

export async function testSupabaseConnection(cfg: SupabaseConfig): Promise<{ ok: boolean; schemaReady: boolean; message: string }> {
  try {
    saveSupabaseConfig(cfg);
    const client = getSupabaseClient(cfg);
    const { error } = await client.from('chat_profiles').select('id', { count: 'exact', head: true });
    if (!error) {
      return { ok: true, schemaReady: true, message: '连接成功，数据库表已就绪！' };
    }
    const msg = error.message || '';
    if (msg.includes('Invalid API key') || msg.includes('JWT') || error.code === '401') {
      return { ok: false, schemaReady: false, message: 'anon key 无效，请核对 Supabase 项目设置中的 anon public key。' };
    }
    if (msg.includes('Could not find the table') || error.code === 'PGRST205' || msg.includes('42P01') || msg.includes('schema cache')) {
      return {
        ok: true,
        schemaReady: false,
        message: 'URL 与 Key 连接成功，但还没找到数据表。请先点击下方「复制建表 SQL」，到 Supabase SQL Editor 中运行一次。',
      };
    }
    return { ok: true, schemaReady: false, message: `连接成功，但返回提示：${msg}` };
  } catch (e: any) {
    return { ok: false, schemaReady: false, message: `无法连接到该 URL，请检查网络或地址是否正确：${e?.message || e}` };
  }
}

function translateAuthError(msg: string): string {
  if (msg.includes('Invalid login credentials')) return '邮箱或密码不正确';
  if (msg.includes('User already registered')) return '该邮箱已注册，请直接登录';
  if (msg.includes('Password should be at least')) return '密码长度至少需要 6 位';
  if (msg.includes('Anonymous sign-ins are disabled')) {
    return '匿名登录未开启。请在 Supabase 后台 Authentication -> Providers 中开启 Anonymous Sign-Ins，或直接使用邮箱注册。';
  }
  if (msg.includes('Email not confirmed')) return '邮箱尚未确认，请先点击邮件中的验证链接，或在后台关闭 Confirm email。';
  return msg;
}

// ---------------------------------------------------------------------------
// Demo Backend (离线演示，无需配置即可体验全部界面与通知流程)
// ---------------------------------------------------------------------------
interface DemoState {
  me: UserProfile;
  profiles: UserProfile[];
  conversations: Array<{ id: string; type: 'group' | 'direct'; name: string; avatarColor: string; peerId?: string; memberIds: string[] }>;
  messages: MessageItem[];
  lastRead: Record<string, string>;
}

const DEMO_KEY = 'chat_demo_state_v3';

export class DemoBackend implements ChatBackend {
  mode: 'supabase' | 'demo' = 'demo';
  private state: DemoState;
  private onlineIds = new Set<string>(['demo-lin', 'demo-chen']);
  private listeners = new Set<BackendCallbacks>();
  private timers: number[] = [];

  constructor() {
    const saved = localStorage.getItem(DEMO_KEY);
    if (saved) {
      try {
        this.state = JSON.parse(saved);
      } catch {
        this.state = this.seed();
      }
    } else {
      this.state = this.seed();
    }
  }

  private seed(): DemoState {
    const now = Date.now();
    const me: UserProfile = { id: 'demo-me', username: '我', bio: '在忙，留言看到会回', avatar_color: '#2E52FF' };
    const profiles: UserProfile[] = [
      me,
      { id: 'demo-lin', username: '林知夏', bio: '产品设计师', avatar_color: '#7C3AED' },
      { id: 'demo-chen', username: '陈默', bio: 'Android 工程师', avatar_color: '#059669' },
      { id: 'demo-su', username: '苏黎', bio: '周末爬山去了', avatar_color: '#D97706' },
    ];
    const mkMsg = (cid: string, sid: string, content: string, minsAgo: number): MessageItem => {
      const p = profiles.find((x) => x.id === sid)!;
      return {
        id: `seed-${cid}-${minsAgo}-${Math.random().toString(36).slice(2, 6)}`,
        conversation_id: cid,
        sender_id: sid,
        content,
        created_at: new Date(now - minsAgo * 60000).toISOString(),
        sender_name: p.username,
        sender_color: p.avatar_color,
      };
    };
    return {
      me,
      profiles,
      conversations: [
        { id: 'demo-lobby', type: 'group', name: '公共大厅', avatarColor: '#18181B', memberIds: profiles.map((p) => p.id) },
        { id: 'demo-direct-lin', type: 'direct', name: '林知夏', avatarColor: '#7C3AED', peerId: 'demo-lin', memberIds: ['demo-me', 'demo-lin'] },
        { id: 'demo-direct-chen', type: 'direct', name: '陈默', avatarColor: '#059669', peerId: 'demo-chen', memberIds: ['demo-me', 'demo-chen'] },
      ],
      messages: [
        mkMsg('demo-lobby', 'demo-lin', '欢迎来到公共大厅，这里可以和大家一起聊。', 65),
        mkMsg('demo-lobby', 'demo-chen', '消息走的是 Supabase 实时同步，网页和安卓端都能用。', 58),
        mkMsg('demo-lobby', 'demo-lin', '安卓端第一次打开记得把自启动和电池白名单开一下。', 52),
        mkMsg('demo-direct-lin', 'demo-lin', '晚上好，新的界面稿我整理好了，你有空看看。', 30),
        mkMsg('demo-direct-chen', 'demo-chen', '保活引导页可以一键跳自启动设置，还挺方便。', 120),
      ],
      lastRead: { 'demo-lobby': new Date(now - 50 * 60000).toISOString(), 'demo-direct-chen': new Date(now - 180 * 60000).toISOString() },
    };
  }

  private save() {
    localStorage.setItem(DEMO_KEY, JSON.stringify(this.state));
  }

  getCurrentUserId() {
    return this.state.me.id;
  }
  getCurrentUserEmail() {
    return 'demo@local';
  }
  async authSignIn() {
    return { ok: true };
  }
  async authSignUp() {
    return { ok: true };
  }
  async authSignInAnonymous() {
    return { ok: true };
  }
  async signOut() {}

  async getMyProfile(): Promise<UserProfile> {
    return this.state.me;
  }
  async updateMyProfile(patch: Partial<Pick<UserProfile, 'username' | 'bio'>>): Promise<UserProfile> {
    this.state.me = { ...this.state.me, ...patch };
    const idx = this.state.profiles.findIndex((p) => p.id === this.state.me.id);
    if (idx >= 0) this.state.profiles[idx] = this.state.me;
    this.save();
    return this.state.me;
  }

  async listProfiles(): Promise<UserProfile[]> {
    return this.state.profiles;
  }

  async ensureLobbyJoined(): Promise<void> {
    return;
  }

  async listConversationMembers(conversationId: string): Promise<UserProfile[]> {
    const conv = this.state.conversations.find((c) => c.id === conversationId);
    const ids = conv?.memberIds || [];
    return this.state.profiles.filter((p) => ids.includes(p.id));
  }

  async loadConversations(): Promise<ConversationItem[]> {
    return this.state.conversations
      .map((c) => {
        const msgs = this.state.messages.filter((m) => m.conversation_id === c.id);
        const last = msgs[msgs.length - 1];
        const lastRead = this.state.lastRead[c.id] || new Date(0).toISOString();
        const lastReadTs = new Date(lastRead).getTime();
        const unreadCount = msgs.filter((m) => m.sender_id !== this.state.me.id && new Date(m.created_at).getTime() > lastReadTs).length;
        return {
          id: c.id,
          type: c.type,
          name: c.name,
          avatarColor: c.avatarColor,
          peerId: c.peerId,
          memberCount: c.memberIds.length,
          lastMessage: last ? { content: last.content, sender_id: last.sender_id, sender_name: last.sender_name, created_at: last.created_at } : undefined,
          unreadCount,
          lastReadAt: lastRead,
          updatedAt: last?.created_at || new Date(0).toISOString(),
        };
      })
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  async loadMessages(conversationId: string): Promise<MessageItem[]> {
    return this.state.messages.filter((m) => m.conversation_id === conversationId);
  }

  async sendMessage(conversationId: string, content: string): Promise<MessageItem> {
    const msg: MessageItem = {
      id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      conversation_id: conversationId,
      sender_id: this.state.me.id,
      content,
      created_at: new Date().toISOString(),
      sender_name: this.state.me.username,
      sender_color: this.state.me.avatar_color,
    };
    this.state.messages.push(msg);
    this.state.lastRead[conversationId] = new Date().toISOString();
    this.save();
    this.scheduleReply(conversationId, content);
    return msg;
  }

  private scheduleReply(conversationId: string, userText: string) {
    const conv = this.state.conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    const pool = this.state.profiles.filter((p) => p.id !== this.state.me.id && (conv.type === 'direct' ? p.id === conv.peerId : this.onlineIds.has(p.id)));
    const sender = pool[0] || this.state.profiles[1];
    const text = userText.trim();
    let reply = '收到（演示模式的自动回复）。';
    if (/你好|hi|hello|在吗/i.test(text)) reply = `你好，我是${sender.username}。`;
    else if (/保活|自启动|权限|QQ/.test(text)) reply = '在我的页面里可以随时检查自启动和电池白名单状态。';
    else if (/supabase|后端|数据库/i.test(text)) reply = 'Supabase 自带数据库和实时推送，填上连接信息就能直接用。';
    else if (/谢谢|感谢/.test(text)) reply = '不客气，有事随时说。';
    else if (conv.type === 'group' && sender.id !== 'demo-lin') reply = '同意，简单好用最重要。';

    const t1 = window.setTimeout(() => {
      this.listeners.forEach((l) => l.onPresenceChange(new Set(this.onlineIds)));
    }, 500);
    const t2 = window.setTimeout(() => {
      const msg: MessageItem = {
        id: `r-${Date.now()}`,
        conversation_id: conversationId,
        sender_id: sender.id,
        content: reply,
        created_at: new Date().toISOString(),
        sender_name: sender.username,
        sender_color: sender.avatar_color,
      };
      this.state.messages.push(msg);
      this.save();
      this.listeners.forEach((l) => l.onMessage(msg));
      this.listeners.forEach((l) => l.onDirectoryChange());
    }, 1800 + Math.random() * 1200);
    this.timers.push(t1, t2);
  }

  async markRead(conversationId: string): Promise<void> {
    this.state.lastRead[conversationId] = new Date().toISOString();
    this.save();
  }

  async openDirectChat(peerId: string): Promise<string> {
    const existing = this.state.conversations.find((c) => c.type === 'direct' && c.peerId === peerId);
    if (existing) return existing.id;
    const peer = this.state.profiles.find((p) => p.id === peerId);
    if (!peer) throw new Error('用户不存在');
    const id = `demo-direct-${peerId}`;
    this.state.conversations.push({ id, type: 'direct', name: peer.username, avatarColor: peer.avatar_color, peerId, memberIds: [this.state.me.id, peerId] });
    this.save();
    return id;
  }

  subscribe(cb: BackendCallbacks): () => void {
    this.listeners.add(cb);
    const t = window.setTimeout(() => cb.onPresenceChange(new Set(this.onlineIds)), 200);
    return () => {
      this.listeners.delete(cb);
      window.clearTimeout(t);
    };
  }
}
