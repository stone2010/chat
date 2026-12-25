import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getSupabaseClient, saveSupabaseConfig } from './supabaseClient';
import type {
  ConversationItem,
  FriendData,
  FriendRequestItem,
  MessageItem,
  MessageReactionSummary,
  MessageType,
  ReplyPreview,
  SupabaseConfig,
  UserProfile,
} from './types';

const LOBBY_ID = '10000000-0000-0000-0000-000000000001';

export interface AuthResult {
  ok: boolean;
  message?: string;
  needEmailConfirm?: boolean;
}

export interface BackendCallbacks {
  onMessage: (msg: MessageItem) => void;
  onMessageUpdate?: (msg: MessageItem) => void;
  onReactionChange?: () => void;
  onFriendEvent?: () => void;
  onGroupEvent?: () => void;
  onDirectoryChange: () => void;
  onPresenceChange: (onlineIds: Set<string>) => void;
  onSubscribed?: () => void;
}

export interface ConversationSettingsPatch {
  pinned?: boolean;
  muted?: boolean;
  lastReadAt?: string;
  clearedAt?: string | null;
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
  updateMyProfile(patch: Partial<Pick<UserProfile, 'username' | 'bio' | 'avatar_url'>>): Promise<UserProfile>;
  loadConversations(): Promise<ConversationItem[]>;
  loadMessages(conversationId: string): Promise<MessageItem[]>;
  sendMessage(conversationId: string, content: string, replyToId?: string | null): Promise<MessageItem>;
  markRead(conversationId: string): Promise<void>;
  openDirectChat(peerId: string): Promise<string>;
  listProfiles(): Promise<UserProfile[]>;
  ensureLobbyJoined?(): Promise<void>;
  listConversationMembers?(conversationId: string): Promise<UserProfile[]>;

  // 备注与好友
  loadRemarks(): Promise<Record<string, string>>;
  setRemark(peerId: string, remark: string): Promise<void>;
  loadFriends(): Promise<FriendData>;
  sendFriendRequest(peerId: string, verifyMsg?: string): Promise<void>;
  respondFriendRequest(reqId: string, accept: boolean): Promise<void>;
  deleteFriend(peerId: string): Promise<void>;

  // 消息操作、表情回应与附件
  recallMessage(messageId: string): Promise<void>;
  toggleReaction(messageId: string, emoji: string): Promise<void>;
  loadReactions(conversationId: string): Promise<Array<{ message_id: string; user_id: string; emoji: string }>>;
  sendAttachment(conversationId: string, file: File, kind: 'image' | 'file', replyToId?: string | null): Promise<MessageItem>;
  uploadAvatar(file: File): Promise<string>;
  changePassword(newPassword: string): Promise<void>;
  searchMessages(query: string): Promise<MessageItem[]>;

  // 会话设置与群聊管理
  updateConversationSettings(conversationId: string, patch: ConversationSettingsPatch): Promise<void>;
  createGroup(name: string, memberIds: string[]): Promise<string>;
  inviteGroupMembers(conversationId: string, memberIds: string[]): Promise<void>;
  updateGroupInfo(conversationId: string, patch: { name?: string; announcement?: string }): Promise<void>;
  leaveGroup(conversationId: string): Promise<void>;

  subscribe(cb: BackendCallbacks): () => void;
}

function safeStorageName(name: string): string {
  const cleaned = name.replace(/[^a-zA-Z0-9._-]/g, '_');
  return cleaned.slice(-80) || 'file';
}

function summarizeReactions(rows: Array<{ message_id: string; user_id: string; emoji: string }>, messageId: string): MessageReactionSummary[] {
  const map = new Map<string, string[]>();
  for (const r of rows) {
    if (r.message_id !== messageId) continue;
    const arr = map.get(r.emoji) || [];
    if (!arr.includes(r.user_id)) arr.push(r.user_id);
    map.set(r.emoji, arr);
  }
  return Array.from(map.entries()).map(([emoji, userIds]) => ({ emoji, userIds }));
}

function toReplyPreview(row: any, displayName: (uid: string) => string): ReplyPreview {
  return {
    id: row.id,
    sender_name: displayName(row.sender_id),
    content: row.recalled ? '' : row.content || '',
    msg_type: (row.msg_type as MessageType) || 'text',
    recalled: !!row.recalled,
  };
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
  private remarksCache: Record<string, string> = {};
  private lastBgProfileSync = 0;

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
    this.remarksCache = {};
  }

  async getMyProfile(): Promise<UserProfile | null> {
    const uid = await this.ensureUser();
    const { data, error } = await this.client.from('chat_profiles').select('*').eq('id', uid).maybeSingle();
    if (!error && data) return data as UserProfile;
    const fallback: UserProfile = {
      id: uid,
      username: this.email?.split('@')[0] || `用户_${uid.slice(0, 4)}`,
      bio: '',
      avatar_color: '#0B57D0',
    };
    await this.client.from('chat_profiles').upsert(fallback, { onConflict: 'id' });
    return fallback;
  }

  async updateMyProfile(patch: Partial<Pick<UserProfile, 'username' | 'bio' | 'avatar_url'>>): Promise<UserProfile> {
    const uid = await this.ensureUser();
    const { data, error } = await this.client.from('chat_profiles').update(patch).eq('id', uid).select().single();
    if (error) throw new Error(error.message);
    this.profilesCache.set(uid, data as UserProfile);
    return data as UserProfile;
  }

  private displayNameOf(uid: string): string {
    const p = this.profilesCache.get(uid);
    return this.remarksCache[uid] || p?.username || '好友';
  }

  private async refreshRemarks(): Promise<Record<string, string>> {
    if (!this.userId) return this.remarksCache;
    const { data, error } = await this.client.from('chat_contact_remarks').select('peer_id, remark');
    if (!error && data) {
      this.remarksCache = Object.fromEntries(data.map((r: { peer_id: string; remark: string }) => [r.peer_id, r.remark]));
    }
    return this.remarksCache;
  }

  private async refreshProfiles(): Promise<Map<string, UserProfile>> {
    const [{ data }] = await Promise.all([
      this.client.from('chat_profiles').select('*'),
      this.refreshRemarks(),
    ]);
    if (data) {
      this.profilesCache = new Map((data as UserProfile[]).map((p) => [p.id, p]));
    }
    return this.profilesCache;
  }

  async listProfiles(): Promise<UserProfile[]> {
    const map = await this.refreshProfiles();
    return Array.from(map.values())
      .map((p) => ({ ...p, remark: this.remarksCache[p.id] || null }))
      .sort((a, b) => (a.remark || a.username).localeCompare(b.remark || b.username, 'zh-CN'));
  }

  async loadRemarks(): Promise<Record<string, string>> {
    return this.refreshRemarks();
  }

  async setRemark(peerId: string, remark: string): Promise<void> {
    const uid = await this.ensureUser();
    const text = remark.trim().slice(0, 24);
    if (!text) {
      await this.client.from('chat_contact_remarks').delete().eq('owner_id', uid).eq('peer_id', peerId);
      delete this.remarksCache[peerId];
    } else {
      const { error } = await this.client
        .from('chat_contact_remarks')
        .upsert({ owner_id: uid, peer_id: peerId, remark: text, updated_at: new Date().toISOString() }, { onConflict: 'owner_id,peer_id' });
      if (error) throw new Error(error.message);
      this.remarksCache[peerId] = text;
    }
  }

  async loadFriends(): Promise<FriendData> {
    const uid = await this.ensureUser();
    await this.refreshProfiles();
    const { data, error } = await this.client
      .from('chat_friend_requests')
      .select('*')
      .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    const friendSet = new Set<string>();
    const incoming: FriendRequestItem[] = [];
    const outgoing: FriendRequestItem[] = [];
    for (const raw of (data || []) as FriendRequestItem[]) {
      const isIncoming = raw.addressee_id === uid;
      const otherId = isIncoming ? raw.requester_id : raw.addressee_id;
      const item: FriendRequestItem = { ...raw, profile: this.profilesCache.get(otherId) };
      if (raw.status === 'accepted') friendSet.add(otherId);
      if (isIncoming) incoming.push(item);
      else outgoing.push(item);
    }
    const sortReq = (a: FriendRequestItem, b: FriendRequestItem) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (b.status === 'pending' && a.status !== 'pending') return 1;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    };
    incoming.sort(sortReq);
    outgoing.sort(sortReq);
    return { incoming, outgoing, friendIds: Array.from(friendSet) };
  }

  async sendFriendRequest(peerId: string, verifyMsg = ''): Promise<void> {
    const uid = await this.ensureUser();
    // 如果对方已经向我发过待处理申请，直接同意，双方自动成为好友
    const { data: reverse } = await this.client
      .from('chat_friend_requests')
      .select('id')
      .eq('requester_id', peerId)
      .eq('addressee_id', uid)
      .eq('status', 'pending')
      .limit(1);
    if (reverse && reverse.length > 0) {
      const { error } = await this.client.rpc('chat_respond_friend_request', { req_id: reverse[0].id, accept: true });
      if (error) throw new Error(error.message);
      return;
    }
    const { error } = await this.client.from('chat_friend_requests').insert({
      requester_id: uid,
      addressee_id: peerId,
      verify_msg: verifyMsg.trim().slice(0, 80),
    });
    if (error) {
      if (error.code === '23505') throw new Error('好友申请已发送，请等待对方确认');
      throw new Error(error.message);
    }
  }

  async respondFriendRequest(reqId: string, accept: boolean): Promise<void> {
    await this.ensureUser();
    const { error } = await this.client.rpc('chat_respond_friend_request', { req_id: reqId, accept });
    if (error) throw new Error(error.message);
  }

  async deleteFriend(peerId: string): Promise<void> {
    const uid = await this.ensureUser();
    const { error } = await this.client
      .from('chat_friend_requests')
      .delete()
      .eq('status', 'accepted')
      .or(`and(requester_id.eq.${uid},addressee_id.eq.${peerId}),and(requester_id.eq.${peerId},addressee_id.eq.${uid})`);
    if (error) throw new Error(error.message);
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
    return ((profs as UserProfile[]) || []).map((p) => ({ ...p, remark: this.remarksCache[p.id] || null }));
  }

  async loadConversations(): Promise<ConversationItem[]> {
    const uid = await this.ensureUser();
    const [profileMap, membershipRes] = await Promise.all([
      this.refreshProfiles(),
      this.client
        .from('chat_conversation_members')
        .select('conversation_id, last_read_at, pinned, muted, cleared_at')
        .eq('user_id', uid),
    ]);

    const { data: myMemberships, error: mErr } = membershipRes;
    if (mErr) throw new Error(mErr.message);

    const myMap = new Map<string, { lastReadAt: string; pinned: boolean; muted: boolean; clearedAt: string | null }>();
    let convIds: string[] = [];
    const applyRows = (rows: any[]) => {
      for (const row of rows) {
        myMap.set(row.conversation_id, {
          lastReadAt: row.last_read_at,
          pinned: !!row.pinned,
          muted: !!row.muted,
          clearedAt: row.cleared_at || null,
        });
      }
      convIds = Array.from(myMap.keys());
    };
    applyRows(myMemberships || []);
    if (convIds.length === 0) {
      await this.ensureLobbyJoined();
      const { data: retried } = await this.client
        .from('chat_conversation_members')
        .select('conversation_id, last_read_at, pinned, muted, cleared_at')
        .eq('user_id', uid);
      applyRows(retried || []);
    }
    if (convIds.length === 0) return [];

    const [{ data: convs }, { data: allMembers }, { data: recentMsgs }] = await Promise.all([
      this.client.from('chat_conversations').select('id, type, name, created_at, owner_id, announcement').in('id', convIds),
      this.client.from('chat_conversation_members').select('conversation_id, user_id').in('conversation_id', convIds),
      this.client
        .from('chat_messages')
        .select('id, conversation_id, sender_id, content, created_at, msg_type, attachment_name, recalled')
        .in('conversation_id', convIds)
        .order('created_at', { ascending: false })
        .limit(1000),
    ]);

    const membersByConv = new Map<string, string[]>();
    for (const m of allMembers || []) {
      const arr = membersByConv.get(m.conversation_id) || [];
      arr.push(m.user_id);
      membersByConv.set(m.conversation_id, arr);
    }

    const lastMsgMap = new Map<string, MessageItem>();
    const unreadMap = new Map<string, number>();
    for (const m of (recentMsgs || []) as MessageItem[]) {
      const meta = myMap.get(m.conversation_id);
      const clearedMs = meta?.clearedAt ? new Date(meta.clearedAt).getTime() : 0;
      if (new Date(m.created_at).getTime() <= clearedMs) continue;
      if (!lastMsgMap.has(m.conversation_id)) lastMsgMap.set(m.conversation_id, m);
      const lastRead = new Date(meta?.lastReadAt || 0).getTime();
      if (m.sender_id !== uid && !m.recalled && new Date(m.created_at).getTime() > lastRead) {
        unreadMap.set(m.conversation_id, (unreadMap.get(m.conversation_id) || 0) + 1);
      }
    }

    const items: ConversationItem[] = [];
    for (const c of convs || []) {
      const meta = myMap.get(c.id)!;
      const last = lastMsgMap.get(c.id);
      // 「删除会话」语义：删除后若暂无新消息（公共大厅除外），先从列表隐藏，新消息到达自动恢复
      if (meta.clearedAt && !last && c.id !== LOBBY_ID) continue;
      const lastMessage = last
        ? {
            content: last.recalled ? '' : last.content,
            sender_id: last.sender_id,
            sender_name: this.displayNameOf(last.sender_id),
            created_at: last.created_at,
            recalled: !!last.recalled,
            msg_type: last.msg_type || 'text',
            attachment_name: last.attachment_name || null,
          }
        : undefined;
      const common = {
        id: c.id,
        unreadCount: unreadMap.get(c.id) || 0,
        lastReadAt: meta.lastReadAt || new Date(0).toISOString(),
        updatedAt: last?.created_at || c.created_at,
        lastMessage,
        pinned: meta.pinned,
        muted: meta.muted,
        clearedAt: meta.clearedAt,
      };
      if (c.type === 'direct') {
        const peerId = (membersByConv.get(c.id) || []).find((id) => id !== uid);
        const peer = peerId ? profileMap.get(peerId) : undefined;
        items.push({
          ...common,
          type: 'direct',
          name: (peerId && this.remarksCache[peerId]) || peer?.username || '好友',
          peerUsername: peer?.username,
          avatarColor: peer?.avatar_color || '#0B57D0',
          avatarUrl: peer?.avatar_url || null,
          peerId,
        });
      } else {
        items.push({
          ...common,
          type: 'group',
          name: c.name || '群聊',
          avatarColor: '#0B57D0',
          memberCount: (membersByConv.get(c.id) || []).length,
          ownerId: c.owner_id || null,
          announcement: c.announcement || '',
        });
      }
    }

    items.sort((a, b) => {
      const pinDiff = Number(!!b.pinned) - Number(!!a.pinned);
      if (pinDiff !== 0) return pinDiff;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return items;
  }

  async loadMessages(conversationId: string): Promise<MessageItem[]> {
    // 并行拉取用户资料、成员清空水位与最新消息，避免 5~6 次跨洲串行请求拖慢切换
    const [uid, profileMap, memberRes, msgRes] = await Promise.all([
      this.ensureUser(),
      this.profilesCache.size > 0 ? Promise.resolve(this.profilesCache) : this.refreshProfiles(),
      this.client
        .from('chat_conversation_members')
        .select('cleared_at')
        .eq('conversation_id', conversationId)
        .eq('user_id', this.userId || '')
        .maybeSingle(),
      this.client
        .from('chat_messages')
        .select('id, conversation_id, sender_id, content, created_at, msg_type, attachment_url, attachment_name, attachment_size, reply_to_id, recalled')
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: false })
        .limit(300),
    ]);
    void uid;
    if (msgRes.error) throw new Error(msgRes.error.message);
    const clearedAt = (memberRes.data?.cleared_at as string | null) || null;
    const clearedMs = clearedAt ? new Date(clearedAt).getTime() : 0;
    const rows = ((msgRes.data || []) as MessageItem[])
      .filter((m) => new Date(m.created_at).getTime() > clearedMs)
      .reverse();
    if (rows.length === 0) return [];

    const ids = rows.map((m) => m.id);
    const replyIds = Array.from(new Set(rows.map((m) => m.reply_to_id).filter((x): x is string => !!x && !ids.includes(x))));

    const [reactionsRes, missingRepliesRes] = await Promise.all([
      this.client.from('chat_message_reactions').select('message_id, user_id, emoji').in('message_id', ids),
      replyIds.length > 0
        ? this.client.from('chat_messages').select('id, sender_id, content, msg_type, recalled').in('id', replyIds)
        : Promise.resolve({ data: [] as any[] }),
    ]);

    const reactionRows = (reactionsRes.data || []) as Array<{ message_id: string; user_id: string; emoji: string }>;
    const byId = new Map<string, MessageItem>();
    for (const m of rows) {
      byId.set(m.id, {
        ...m,
        sender_name: this.displayNameOf(m.sender_id),
        sender_username: profileMap.get(m.sender_id)?.username || m.sender_id,
        sender_color: profileMap.get(m.sender_id)?.avatar_color || '#0B57D0',
        sender_avatar_url: profileMap.get(m.sender_id)?.avatar_url || null,
        reactions: summarizeReactions(reactionRows, m.id),
      });
    }
    for (const r of (missingRepliesRes.data || []) as any[]) {
      byId.set(r.id, {
        ...(r as MessageItem),
        sender_name: this.displayNameOf(r.sender_id),
        reactions: [],
      } as MessageItem);
    }
    for (const m of rows) {
      const full = byId.get(m.id)!;
      m.sender_name = full.sender_name;
      m.sender_username = full.sender_username;
      m.sender_color = full.sender_color;
      m.sender_avatar_url = full.sender_avatar_url;
      m.reactions = full.reactions;
      if (m.reply_to_id) {
        const target = byId.get(m.reply_to_id);
        m.reply_to = target
          ? {
              id: target.id,
              sender_name: target.sender_name,
              content: target.recalled ? '' : target.content || '',
              msg_type: target.msg_type || 'text',
              recalled: !!target.recalled,
            }
          : null;
      }
    }
    return rows;
  }

  async loadReactions(conversationId: string): Promise<Array<{ message_id: string; user_id: string; emoji: string }>> {
    const { data: msgs } = await this.client
      .from('chat_messages')
      .select('id')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(500);
    const msgIds = (msgs || []).map((m: { id: string }) => m.id);
    if (msgIds.length === 0) return [];
    const { data } = await this.client
      .from('chat_message_reactions')
      .select('message_id, user_id, emoji')
      .in('message_id', msgIds)
      .limit(2000);
    return (data || []) as Array<{ message_id: string; user_id: string; emoji: string }>;
  }

  async sendMessage(conversationId: string, content: string, replyToId?: string | null): Promise<MessageItem> {
    const uid = await this.ensureUser();
    if (this.profilesCache.size === 0) await this.refreshProfiles();
    const trimmed = content.trim();
    const { data, error } = await this.client
      .from('chat_messages')
      .insert({ conversation_id: conversationId, sender_id: uid, content: trimmed, reply_to_id: replyToId || null })
      .select('id, conversation_id, sender_id, content, created_at, msg_type, attachment_url, attachment_name, attachment_size, reply_to_id, recalled')
      .single();
    if (error) throw new Error(error.message);
    const row = data as MessageItem;
    // markRead 与引用预览并行执行，避免串行多一次跨洲往返拖慢发送
    const [, previewRes] = await Promise.all([
      this.markRead(conversationId).catch(() => undefined),
      row.reply_to_id
        ? this.client
            .from('chat_messages')
            .select('id, sender_id, content, msg_type, recalled')
            .eq('id', row.reply_to_id)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    let replyPreview: ReplyPreview | null = null;
    if (previewRes.data) {
      replyPreview = toReplyPreview(previewRes.data as { id: string; sender_id: string; content: string; msg_type?: string | null; recalled?: boolean }, (id) => this.displayNameOf(id));
    }
    return {
      ...row,
      sender_name: this.displayNameOf(uid),
      sender_username: profileOrFallback(this.profilesCache.get(uid), uid).username,
      sender_color: this.profilesCache.get(uid)?.avatar_color || '#0B57D0',
      sender_avatar_url: this.profilesCache.get(uid)?.avatar_url || null,
      reply_to: replyPreview,
      reactions: [],
    };
  }

  private async insertMessageRow(conversationId: string, row: Partial<MessageItem>, extra: Partial<MessageItem> = {}): Promise<MessageItem> {
    const { data, error } = await this.client.from('chat_messages').insert(row).select('*').single();
    if (error) throw new Error(error.message);
    await this.markRead(conversationId);
    const uid = this.userId!;
    return {
      ...(data as MessageItem),
      ...extra,
      sender_name: this.displayNameOf(uid),
      sender_username: this.profilesCache.get(uid)?.username || uid,
      sender_color: this.profilesCache.get(uid)?.avatar_color || '#0B57D0',
      sender_avatar_url: this.profilesCache.get(uid)?.avatar_url || null,
      reactions: [],
    };
  }

  async sendAttachment(conversationId: string, file: File, kind: 'image' | 'file', replyToId?: string | null): Promise<MessageItem> {
    const uid = await this.ensureUser();
    await this.refreshProfiles();
    const path = `${uid}/${kind}/${Date.now()}_${safeStorageName(file.name)}`;
    const { error: upErr } = await this.client.storage.from('chat-uploads').upload(path, file, {
      upsert: false,
      contentType: file.type || 'application/octet-stream',
    });
    if (upErr) throw new Error(`上传失败：${upErr.message}`);
    const { data: pub } = this.client.storage.from('chat-uploads').getPublicUrl(path);
    const url = pub.publicUrl;

    let replyPreview: ReplyPreview | null = null;
    if (replyToId) {
      const { data: rp } = await this.client.from('chat_messages').select('id, sender_id, content, msg_type, recalled').eq('id', replyToId).maybeSingle();
      if (rp) replyPreview = toReplyPreview(rp, (id) => this.displayNameOf(id));
    }
    return this.insertMessageRow(
      conversationId,
      {
        conversation_id: conversationId,
        sender_id: uid,
        content: kind === 'file' ? file.name : '',
        msg_type: kind,
        attachment_url: url,
        attachment_name: file.name,
        attachment_size: file.size,
        reply_to_id: replyToId || null,
      },
      { reply_to: replyPreview },
    );
  }

  async recallMessage(messageId: string): Promise<void> {
    await this.ensureUser();
    const { error } = await this.client.rpc('chat_recall_message', { msg_id: messageId });
    if (error) throw new Error(error.message.replace(/^.*recall_message.*?:\s*/, ''));
  }

  async toggleReaction(messageId: string, emoji: string): Promise<void> {
    const uid = await this.ensureUser();
    const { data: existing } = await this.client
      .from('chat_message_reactions')
      .select('emoji')
      .eq('message_id', messageId)
      .eq('user_id', uid)
      .maybeSingle();
    if (existing) {
      if (existing.emoji === emoji) {
        const { error } = await this.client.from('chat_message_reactions').delete().eq('message_id', messageId).eq('user_id', uid);
        if (error) throw new Error(error.message);
      } else {
        const { error } = await this.client.from('chat_message_reactions').update({ emoji }).eq('message_id', messageId).eq('user_id', uid);
        if (error) throw new Error(error.message);
      }
    } else {
      const { error } = await this.client.from('chat_message_reactions').insert({ message_id: messageId, user_id: uid, emoji });
      if (error) throw new Error(error.message);
    }
  }

  async uploadAvatar(file: File): Promise<string> {
    const uid = await this.ensureUser();
    const ext = safeStorageName(file.name).split('.').pop() || 'jpg';
    const path = `${uid}/avatars/${Date.now()}.${ext}`;
    const { error } = await this.client.storage.from('chat-uploads').upload(path, file, {
      upsert: true,
      contentType: file.type || 'image/jpeg',
    });
    if (error) throw new Error(`头像上传失败：${error.message}`);
    const { data: pub } = this.client.storage.from('chat-uploads').getPublicUrl(path);
    return pub.publicUrl;
  }

  async changePassword(newPassword: string): Promise<void> {
    await this.ensureUser();
    const { error } = await this.client.auth.updateUser({ password: newPassword });
    if (error) throw new Error(translateAuthError(error.message));
  }

  async searchMessages(query: string): Promise<MessageItem[]> {
    await this.ensureUser();
    const map = await this.refreshProfiles();
    const cleaned = query.replace(/[%_]/g, '').trim();
    if (!cleaned) return [];
    const { data, error } = await this.client
      .from('chat_messages')
      .select('id, conversation_id, sender_id, content, created_at, msg_type')
      .eq('recalled', false)
      .eq('msg_type', 'text')
      .ilike('content', `%${cleaned}%`)
      .order('created_at', { ascending: false })
      .limit(30);
    if (error) return [];
    return ((data || []) as MessageItem[]).map((m) => ({
      ...m,
      sender_name: this.displayNameOf(m.sender_id),
      sender_username: map.get(m.sender_id)?.username || m.sender_id,
    }));
  }

  async markRead(conversationId: string): Promise<void> {
    const uid = await this.ensureUser();
    await this.client
      .from('chat_conversation_members')
      .update({ last_read_at: new Date().toISOString() })
      .eq('conversation_id', conversationId)
      .eq('user_id', uid);
  }

  async updateConversationSettings(conversationId: string, patch: ConversationSettingsPatch): Promise<void> {
    // 清除会话使用数据库服务端 now()，避免与消息 created_at 存在客户端时钟差
    if (patch.clearedAt) {
      await this.ensureUser();
      const { error: rpcErr } = await this.client.rpc('chat_clear_conversation', { conv_id: conversationId });
      if (!rpcErr) return;
      console.warn('chat_clear_conversation rpc fallback', rpcErr.message);
    }
    const uid = await this.ensureUser();
    const row: Record<string, unknown> = {};
    if (patch.pinned !== undefined) row.pinned = patch.pinned;
    if (patch.muted !== undefined) row.muted = patch.muted;
    if (patch.lastReadAt !== undefined) row.last_read_at = patch.lastReadAt;
    if (patch.clearedAt !== undefined) {
      row.cleared_at = patch.clearedAt;
      if (patch.clearedAt) row.last_read_at = patch.clearedAt;
    }
    const { error } = await this.client
      .from('chat_conversation_members')
      .update(row)
      .eq('conversation_id', conversationId)
      .eq('user_id', uid);
    if (error) throw new Error(error.message);
  }

  async openDirectChat(peerId: string): Promise<string> {
    await this.ensureUser();
    const { data, error } = await this.client.rpc('chat_open_direct_chat', { peer_id: peerId });
    if (error) throw new Error(error.message);
    return data as string;
  }

  async createGroup(name: string, memberIds: string[]): Promise<string> {
    await this.ensureUser();
    const { data, error } = await this.client.rpc('chat_create_group', { group_name: name, member_ids: memberIds });
    if (error) throw new Error(error.message);
    return data as string;
  }

  async inviteGroupMembers(conversationId: string, memberIds: string[]): Promise<void> {
    await this.ensureUser();
    const { error } = await this.client.rpc('chat_invite_group_members', { conv_id: conversationId, member_ids: memberIds });
    if (error) throw new Error(error.message);
  }

  async updateGroupInfo(conversationId: string, patch: { name?: string; announcement?: string }): Promise<void> {
    await this.ensureUser();
    const { error } = await this.client.rpc('chat_update_group', {
      conv_id: conversationId,
      new_name: patch.name ?? null,
      new_announcement: patch.announcement ?? null,
    });
    if (error) throw new Error(error.message);
  }

  async leaveGroup(conversationId: string): Promise<void> {
    await this.ensureUser();
    const { error } = await this.client.rpc('chat_leave_group', { conv_id: conversationId });
    if (error) throw new Error(error.message);
  }

  private async hydrateRealtimeMessage(raw: MessageItem): Promise<MessageItem> {
    // 发送者资料已在缓存则立即用缓存渲染（后台异步刷新），避免每次收消息都串行多等 2~4 秒跨洲查询
    if (this.profilesCache.has(raw.sender_id)) {
      const now = Date.now();
      if (now - this.lastBgProfileSync > 10000) {
        this.lastBgProfileSync = now;
        this.refreshProfiles().catch(() => undefined);
      }
    } else {
      await Promise.race([
        this.refreshProfiles().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 1500)),
      ]);
    }
    let replyPreview: ReplyPreview | null = null;
    if (raw.reply_to_id) {
      try {
        const res = await Promise.race([
          this.client
            .from('chat_messages')
            .select('id, sender_id, content, msg_type, recalled')
            .eq('id', raw.reply_to_id)
            .maybeSingle(),
          new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 2500)),
        ]);
        if (res.data) replyPreview = toReplyPreview(res.data, (id) => this.displayNameOf(id));
      } catch {
        // best effort quote preview — 超时也绝不阻塞正文实时展示
      }
    }
    return {
      ...raw,
      reply_to: replyPreview,
      reactions: [],
      sender_name: this.displayNameOf(raw.sender_id),
      sender_username: this.profilesCache.get(raw.sender_id)?.username || '好友',
      sender_color: this.profilesCache.get(raw.sender_id)?.avatar_color || '#0B57D0',
      sender_avatar_url: this.profilesCache.get(raw.sender_id)?.avatar_url || null,
    };
  }

  subscribe(cb: BackendCallbacks): () => void {
    const uid = this.userId;
    let disposed = false;
    let channel: ReturnType<SupabaseClient['channel']> | null = null;

    const start = async () => {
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
          let msg: MessageItem;
          try {
            msg = await this.hydrateRealtimeMessage(raw);
          } catch {
            msg = { ...raw, reactions: [] };
          }
          if (disposed) return;
          cb.onMessage(msg);
          cb.onDirectoryChange();
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_messages' }, async (payload) => {
          const msg = await this.hydrateRealtimeMessage(payload.new as MessageItem);
          if (disposed) return;
          cb.onMessageUpdate?.(msg);
          cb.onDirectoryChange();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_message_reactions' }, () => {
          cb.onReactionChange?.();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_friend_requests' }, () => {
          cb.onFriendEvent?.();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_conversations' }, () => {
          cb.onGroupEvent?.();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_conversation_members' }, () => {
          cb.onGroupEvent?.();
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
            cb.onSubscribed?.();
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

function profileOrFallback(p: UserProfile | undefined, uid: string): UserProfile {
  return p || { id: uid, username: '好友', bio: '', avatar_color: '#0B57D0' };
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
  if (msg.includes('New password should be different')) return '新密码不能与旧密码相同';
  if (msg.includes('Anonymous sign-ins are disabled')) {
    return '匿名登录未开启。请在 Supabase 后台 Authentication -> Providers 中开启 Anonymous Sign-Ins，或直接使用邮箱注册。';
  }
  if (msg.includes('Email not confirmed')) return '邮箱尚未确认，请先点击邮件中的验证链接，或在后台关闭 Confirm email。';
  return msg;
}

// ---------------------------------------------------------------------------
// Demo Backend (离线演示)
// ---------------------------------------------------------------------------
interface DemoState {
  me: UserProfile;
  profiles: UserProfile[];
  conversations: Array<{
    id: string;
    type: 'group' | 'direct';
    name: string;
    avatarColor: string;
    peerId?: string;
    memberIds: string[];
    ownerId?: string | null;
    announcement?: string;
  }>;
  messages: MessageItem[];
  lastRead: Record<string, string>;
  remarks?: Record<string, string>;
  friendRequests?: Array<{
    id: string;
    requester_id: string;
    addressee_id: string;
    verify_msg: string;
    status: 'pending' | 'accepted' | 'rejected';
    created_at: string;
  }>;
  convSettings?: Record<string, { pinned?: boolean; muted?: boolean; clearedAt?: string | null }>;
}

const DEMO_KEY = 'chat_demo_state_v4';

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
    this.state.remarks ||= {};
    this.state.friendRequests ||= [];
    this.state.convSettings ||= {};
  }

  private seed(): DemoState {
    const now = Date.now();
    const me: UserProfile = { id: 'demo-me', username: '我', bio: '在忙，留言看到会回', avatar_color: '#0B57D0' };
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
        msg_type: 'text',
        recalled: false,
        created_at: new Date(now - minsAgo * 60000).toISOString(),
        sender_name: p.username,
        sender_color: p.avatar_color,
        reactions: [],
      };
    };
    return {
      me,
      profiles,
      conversations: [
        { id: 'demo-lobby', type: 'group', name: '公共大厅', avatarColor: '#0B57D0', memberIds: profiles.map((p) => p.id) },
        { id: 'demo-direct-lin', type: 'direct', name: '林知夏', avatarColor: '#7C3AED', peerId: 'demo-lin', memberIds: ['demo-me', 'demo-lin'] },
        { id: 'demo-direct-chen', type: 'direct', name: '陈默', avatarColor: '#059669', peerId: 'demo-chen', memberIds: ['demo-me', 'demo-chen'] },
      ],
      messages: [
        mkMsg('demo-lobby', 'demo-lin', '欢迎来到公共大厅，这里可以和大家一起聊。', 65),
        mkMsg('demo-lobby', 'demo-chen', '网页和安卓端都支持消息撤回、回复、图片文件和好友备注。', 58),
        mkMsg('demo-direct-lin', 'demo-lin', '晚上好，新的界面稿我整理好了，你有空看看。', 30),
      ],
      lastRead: { 'demo-lobby': new Date(now - 50 * 60000).toISOString() },
      remarks: {},
      friendRequests: [
        {
          id: 'demo-fr-1',
          requester_id: 'demo-su',
          addressee_id: 'demo-me',
          verify_msg: '我是苏黎，周末一起爬山的朋友～',
          status: 'pending',
          created_at: new Date(now - 20 * 60000).toISOString(),
        },
      ],
      convSettings: {},
    };
  }

  private save() {
    try {
      localStorage.setItem(DEMO_KEY, JSON.stringify(this.state));
    } catch {
      // ignore quota errors for local attachments
    }
  }

  private nameOf(id: string) {
    return this.state.remarks?.[id] || this.state.profiles.find((p) => p.id === id)?.username || '好友';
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
  async updateMyProfile(patch: Partial<Pick<UserProfile, 'username' | 'bio' | 'avatar_url'>>): Promise<UserProfile> {
    this.state.me = { ...this.state.me, ...patch };
    const idx = this.state.profiles.findIndex((p) => p.id === this.state.me.id);
    if (idx >= 0) this.state.profiles[idx] = this.state.me;
    this.save();
    return this.state.me;
  }

  async listProfiles(): Promise<UserProfile[]> {
    return this.state.profiles.map((p) => ({ ...p, remark: this.state.remarks?.[p.id] || null }));
  }

  async loadRemarks(): Promise<Record<string, string>> {
    return { ...(this.state.remarks || {}) };
  }

  async setRemark(peerId: string, remark: string): Promise<void> {
    this.state.remarks ||= {};
    if (!remark.trim()) delete this.state.remarks[peerId];
    else this.state.remarks[peerId] = remark.trim();
    this.save();
    this.listeners.forEach((l) => l.onDirectoryChange());
  }

  async loadFriends(): Promise<FriendData> {
    const uid = this.state.me.id;
    const reqs = this.state.friendRequests || [];
    const friendIds = new Set<string>();
    const incoming: FriendRequestItem[] = [];
    const outgoing: FriendRequestItem[] = [];
    for (const r of reqs) {
      const inc = r.addressee_id === uid;
      const otherId = inc ? r.requester_id : r.addressee_id;
      const item = { ...r, profile: this.state.profiles.find((p) => p.id === otherId) };
      if (r.status === 'accepted') friendIds.add(otherId);
      if (inc) incoming.push(item);
      else outgoing.push(item);
    }
    return { incoming, outgoing, friendIds: Array.from(friendIds) };
  }

  async sendFriendRequest(peerId: string, verifyMsg = ''): Promise<void> {
    this.state.friendRequests ||= [];
    const reverse = this.state.friendRequests.find(
      (r) => r.requester_id === peerId && r.addressee_id === this.state.me.id && r.status === 'pending',
    );
    if (reverse) {
      reverse.status = 'accepted';
    } else {
      this.state.friendRequests.unshift({
        id: `demo-fr-${Date.now()}`,
        requester_id: this.state.me.id,
        addressee_id: peerId,
        verify_msg: verifyMsg,
        status: 'pending',
        created_at: new Date().toISOString(),
      });
      // 演示模式下对方 1.5s 后自动同意
      this.timers.push(
        window.setTimeout(() => {
          const r = this.state.friendRequests?.find((x) => x.status === 'pending' && x.addressee_id === peerId);
          if (r) {
            r.status = 'accepted';
            this.save();
          }
          this.listeners.forEach((l) => l.onFriendEvent?.());
        }, 1500),
      );
    }
    this.save();
    this.listeners.forEach((l) => l.onFriendEvent?.());
  }

  async respondFriendRequest(reqId: string, accept: boolean): Promise<void> {
    const r = this.state.friendRequests?.find((x) => x.id === reqId);
    if (r) {
      r.status = accept ? 'accepted' : 'rejected';
      this.save();
      this.listeners.forEach((l) => l.onFriendEvent?.());
      this.listeners.forEach((l) => l.onDirectoryChange());
    }
  }

  async deleteFriend(peerId: string): Promise<void> {
    const uid = this.state.me.id;
    this.state.friendRequests = (this.state.friendRequests || []).filter(
      (r) => !(r.status === 'accepted' && ((r.requester_id === uid && r.addressee_id === peerId) || (r.addressee_id === uid && r.requester_id === peerId))),
    );
    this.save();
    this.listeners.forEach((l) => l.onFriendEvent?.());
  }

  async ensureLobbyJoined(): Promise<void> {
    return;
  }

  async listConversationMembers(conversationId: string): Promise<UserProfile[]> {
    const conv = this.state.conversations.find((c) => c.id === conversationId);
    const ids = conv?.memberIds || [];
    return this.state.profiles.filter((p) => ids.includes(p.id)).map((p) => ({ ...p, remark: this.state.remarks?.[p.id] || null }));
  }

  async loadConversations(): Promise<ConversationItem[]> {
    const uid = this.state.me.id;
    return this.state.conversations
      .map((c) => {
        const cs = this.state.convSettings?.[c.id] || {};
        const clearedMs = cs.clearedAt ? new Date(cs.clearedAt).getTime() : 0;
        const msgs = this.state.messages.filter((m) => m.conversation_id === c.id && new Date(m.created_at).getTime() > clearedMs);
        const last = msgs[msgs.length - 1];
        const lastRead = this.state.lastRead[c.id] || new Date(0).toISOString();
        const lastReadTs = new Date(lastRead).getTime();
        const unreadCount = msgs.filter((m) => m.sender_id !== uid && !m.recalled && new Date(m.created_at).getTime() > lastReadTs).length;
        const peer = c.peerId ? this.state.profiles.find((p) => p.id === c.peerId) : undefined;
        return {
          id: c.id,
          type: c.type,
          name: c.type === 'direct' && c.peerId ? this.nameOf(c.peerId) : c.name,
          peerUsername: peer?.username,
          avatarColor: c.avatarColor,
          avatarUrl: peer?.avatar_url || null,
          peerId: c.peerId,
          memberCount: c.memberIds.length,
          ownerId: c.ownerId ?? null,
          announcement: c.announcement || '',
          pinned: !!cs.pinned,
          muted: !!cs.muted,
          clearedAt: cs.clearedAt || null,
          lastMessage: last
            ? {
                content: last.recalled ? '' : last.content,
                sender_id: last.sender_id,
                sender_name: this.nameOf(last.sender_id),
                created_at: last.created_at,
                recalled: !!last.recalled,
                msg_type: last.msg_type || 'text',
                attachment_name: last.attachment_name || null,
              }
            : undefined,
          unreadCount,
          lastReadAt: lastRead,
          updatedAt: last?.created_at || new Date(0).toISOString(),
        };
      })
      .filter((c) => !(c.clearedAt && !c.lastMessage && c.id !== 'demo-lobby'))
      .sort((a, b) => {
        if (!!b.pinned !== !!a.pinned) return Number(!!b.pinned) - Number(!!a.pinned);
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
  }

  async loadMessages(conversationId: string): Promise<MessageItem[]> {
    const clearedAt = this.state.convSettings?.[conversationId]?.clearedAt;
    const clearedMs = clearedAt ? new Date(clearedAt).getTime() : 0;
    return this.state.messages
      .filter((m) => m.conversation_id === conversationId && new Date(m.created_at).getTime() > clearedMs)
      .map((m) => {
        const target = m.reply_to_id ? this.state.messages.find((x) => x.id === m.reply_to_id) : undefined;
        return {
          ...m,
          sender_name: this.nameOf(m.sender_id),
          sender_username: this.state.profiles.find((p) => p.id === m.sender_id)?.username || m.sender_id,
          reply_to: target
            ? { id: target.id, sender_name: this.nameOf(target.sender_id), content: target.content, msg_type: target.msg_type || 'text', recalled: !!target.recalled }
            : null,
          reactions: m.reactions || [],
        };
      });
  }

  async loadReactions(): Promise<Array<{ message_id: string; user_id: string; emoji: string }>> {
    const out: Array<{ message_id: string; user_id: string; emoji: string }> = [];
    for (const m of this.state.messages) {
      for (const r of m.reactions || []) {
        for (const uid of r.userIds) out.push({ message_id: m.id, user_id: uid, emoji: r.emoji });
      }
    }
    return out;
  }

  async sendMessage(conversationId: string, content: string, replyToId?: string | null): Promise<MessageItem> {
    let replyPreview: ReplyPreview | null = null;
    if (replyToId) {
      const t = this.state.messages.find((m) => m.id === replyToId);
      if (t) replyPreview = { id: t.id, sender_name: this.nameOf(t.sender_id), content: t.content, msg_type: t.msg_type || 'text', recalled: !!t.recalled };
    }
    const msg: MessageItem = {
      id: `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      conversation_id: conversationId,
      sender_id: this.state.me.id,
      content,
      msg_type: 'text',
      reply_to_id: replyToId || null,
      reply_to: replyPreview,
      created_at: new Date().toISOString(),
      sender_name: this.state.me.username,
      sender_color: this.state.me.avatar_color,
      reactions: [],
    };
    this.state.messages.push(msg);
    this.state.lastRead[conversationId] = new Date().toISOString();
    this.save();
    this.scheduleReply(conversationId, content);
    return msg;
  }

  async sendAttachment(conversationId: string, file: File, kind: 'image' | 'file', replyToId?: string | null): Promise<MessageItem> {
    const dataUrl = kind === 'image' ? await readFileDataUrl(file) : URL.createObjectURL(file);
    const msg: MessageItem = {
      id: `m-${Date.now()}`,
      conversation_id: conversationId,
      sender_id: this.state.me.id,
      content: kind === 'file' ? file.name : '',
      msg_type: kind,
      attachment_url: dataUrl,
      attachment_name: file.name,
      attachment_size: file.size,
      reply_to_id: replyToId || null,
      created_at: new Date().toISOString(),
      sender_name: this.state.me.username,
      sender_color: this.state.me.avatar_color,
      reactions: [],
    };
    this.state.messages.push(msg);
    this.state.lastRead[conversationId] = new Date().toISOString();
    this.save();
    return msg;
  }

  async uploadAvatar(file: File): Promise<string> {
    return readFileDataUrl(file);
  }

  async changePassword(): Promise<void> {
    return;
  }

  async recallMessage(messageId: string): Promise<void> {
    const m = this.state.messages.find((x) => x.id === messageId);
    if (!m) return;
    m.recalled = true;
    m.content = '';
    m.attachment_url = null;
    this.save();
    this.listeners.forEach((l) => l.onMessageUpdate?.({ ...m, sender_name: this.nameOf(m.sender_id) }));
    this.listeners.forEach((l) => l.onDirectoryChange());
  }

  async toggleReaction(messageId: string, emoji: string): Promise<void> {
    const m = this.state.messages.find((x) => x.id === messageId);
    if (!m) return;
    m.reactions ||= [];
    const uid = this.state.me.id;
    const existingIdx = m.reactions.findIndex((r) => r.userIds.includes(uid));
    if (existingIdx >= 0) {
      const grp = m.reactions[existingIdx];
      if (grp.emoji === emoji) {
        grp.userIds = grp.userIds.filter((x) => x !== uid);
        if (grp.userIds.length === 0) m.reactions.splice(existingIdx, 1);
      } else {
        grp.userIds = grp.userIds.filter((x) => x !== uid);
        if (grp.userIds.length === 0) m.reactions.splice(existingIdx, 1);
        const target = m.reactions.find((r) => r.emoji === emoji);
        if (target) target.userIds.push(uid);
        else m.reactions.push({ emoji, userIds: [uid] });
      }
    } else {
      const target = m.reactions.find((r) => r.emoji === emoji);
      if (target) target.userIds.push(uid);
      else m.reactions.push({ emoji, userIds: [uid] });
    }
    this.save();
    this.listeners.forEach((l) => l.onReactionChange?.());
  }

  async searchMessages(query: string): Promise<MessageItem[]> {
    const q = query.trim().toLowerCase();
    return this.state.messages
      .filter((m) => !m.recalled && (m.msg_type || 'text') === 'text' && m.content.toLowerCase().includes(q))
      .slice(-30)
      .reverse()
      .map((m) => ({ ...m, sender_name: this.nameOf(m.sender_id) }));
  }

  private scheduleReply(conversationId: string, _userText: string) {
    const conv = this.state.conversations.find((c) => c.id === conversationId);
    if (!conv) return;
    const pool = this.state.profiles.filter(
      (p) => p.id !== this.state.me.id && (conv.type === 'direct' ? p.id === conv.peerId : this.onlineIds.has(p.id)),
    );
    const sender = pool[0] || this.state.profiles[1];
    const reply = '收到（演示模式自动回复）';
    const t2 = window.setTimeout(() => {
      const msg: MessageItem = {
        id: `r-${Date.now()}`,
        conversation_id: conversationId,
        sender_id: sender.id,
        content: reply,
        msg_type: 'text',
        created_at: new Date().toISOString(),
        sender_name: this.nameOf(sender.id),
        sender_color: sender.avatar_color,
        reactions: [],
      };
      this.state.messages.push(msg);
      this.save();
      this.listeners.forEach((l) => l.onMessage(msg));
      this.listeners.forEach((l) => l.onDirectoryChange());
    }, 1800 + Math.random() * 1200);
    this.timers.push(t2);
  }

  async markRead(conversationId: string): Promise<void> {
    this.state.lastRead[conversationId] = new Date().toISOString();
    this.save();
  }

  async updateConversationSettings(conversationId: string, patch: ConversationSettingsPatch): Promise<void> {
    this.state.convSettings ||= {};
    const cur = this.state.convSettings[conversationId] || {};
    this.state.convSettings[conversationId] = {
      ...cur,
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.muted !== undefined ? { muted: patch.muted } : {}),
      ...(patch.clearedAt !== undefined ? { clearedAt: patch.clearedAt } : {}),
    };
    if (patch.lastReadAt) this.state.lastRead[conversationId] = patch.lastReadAt;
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

  async createGroup(name: string, memberIds: string[]): Promise<string> {
    const id = `demo-group-${Date.now()}`;
    this.state.conversations.push({
      id,
      type: 'group',
      name: name.trim() || '新建群聊',
      avatarColor: '#0B57D0',
      memberIds: Array.from(new Set([this.state.me.id, ...memberIds])),
      ownerId: this.state.me.id,
      announcement: '',
    });
    this.save();
    return id;
  }

  async inviteGroupMembers(conversationId: string, memberIds: string[]): Promise<void> {
    const c = this.state.conversations.find((x) => x.id === conversationId);
    if (c) {
      c.memberIds = Array.from(new Set([...c.memberIds, ...memberIds]));
      this.save();
    }
  }

  async updateGroupInfo(conversationId: string, patch: { name?: string; announcement?: string }): Promise<void> {
    const c = this.state.conversations.find((x) => x.id === conversationId);
    if (c) {
      if (patch.name) c.name = patch.name.trim();
      if (patch.announcement !== undefined) c.announcement = patch.announcement;
      this.save();
      this.listeners.forEach((l) => l.onDirectoryChange());
    }
  }

  async leaveGroup(conversationId: string): Promise<void> {
    const c = this.state.conversations.find((x) => x.id === conversationId);
    if (!c || c.id === 'demo-lobby') return;
    if (c.ownerId === this.state.me.id) {
      this.state.conversations = this.state.conversations.filter((x) => x.id !== conversationId);
      this.state.messages = this.state.messages.filter((m) => m.conversation_id !== conversationId);
    } else {
      c.memberIds = c.memberIds.filter((id) => id !== this.state.me.id);
    }
    this.save();
    this.listeners.forEach((l) => l.onDirectoryChange());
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

function readFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}
