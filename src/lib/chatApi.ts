import type { SupabaseClient, User } from '@supabase/supabase-js';
import { getSupabaseClient, saveSupabaseConfig } from './supabaseClient';
import type {
  ChatDeviceItem,
  ContactMatchItem,
  ConversationItem,
  GithubFriendsResult,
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
  onRealtimeStatus?: (ok: boolean) => void;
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
  authSignInWithGithub(): Promise<AuthResult>;
  completeGithubOAuth?(code: string, state: string): Promise<AuthResult>;
  authSignInAnonymous(): Promise<AuthResult>;
  authVerifyEmailOtp(email: string, token: string): Promise<AuthResult>;
  authResendSignupOtp(email: string): Promise<AuthResult>;
  authRequestPasswordReset(email: string): Promise<AuthResult>;
  authVerifyRecoveryOtp(email: string, token: string): Promise<AuthResult>;  signOut(): Promise<void>;
  getMyProfile(): Promise<UserProfile | null>;
  updateMyProfile(patch: Partial<Pick<UserProfile, 'username' | 'bio' | 'avatar_url'>>): Promise<UserProfile>;
  loadConversations(): Promise<ConversationItem[]>;
  loadMessages(conversationId: string): Promise<MessageItem[]>;
  loadMessagesAfter?(conversationId: string, afterIso: string): Promise<MessageItem[]>;
  loadMessagesBefore?(conversationId: string, beforeIso: string, limit?: number): Promise<MessageItem[]>;
  loadMessagesAround?(conversationId: string, messageId: string): Promise<MessageItem[]>;
  sendMessage(conversationId: string, content: string, replyToId?: string | null): Promise<MessageItem>;
  markRead(conversationId: string): Promise<void>;
  openDirectChat(peerId: string): Promise<string>;
  listProfiles(forceRefresh?: boolean): Promise<UserProfile[]>;
  ensureLobbyJoined?(): Promise<void>;
  searchUsers?(query: string): Promise<UserProfile[]>;
  listConversationMembers?(conversationId: string): Promise<UserProfile[]>;

  // 备注与好友
  loadRemarks(): Promise<Record<string, string>>;
  setRemark(peerId: string, remark: string): Promise<void>;
  loadFriends(): Promise<FriendData>;
  sendFriendRequest(peerId: string, verifyMsg?: string): Promise<'sent' | 'accepted'>;
  respondFriendRequest(reqId: string, accept: boolean): Promise<void>;
  deleteFriend(peerId: string): Promise<void>;
  matchContacts(emails: string[]): Promise<ContactMatchItem[]>;
  applyInvite(inviterUid: string): Promise<{ status: string }>;
  githubBind(token: string): Promise<UserProfile>;
  githubRefresh(token?: string): Promise<UserProfile>;
  githubUnbind(): Promise<void>;
  githubFriends(token?: string): Promise<GithubFriendsResult>;
  // 桌面机器人（赛博太白 / 小智）轻量绑定
  deviceCreate(label?: string): Promise<{ id: string; label: string; pair_code: string; token: string; created_at: string }>;
  deviceList(): Promise<ChatDeviceItem[]>;
  deviceRevoke(id: string): Promise<boolean>;
  // 消息操作、表情回应与附件
  recallMessage(messageId: string): Promise<void>;
  toggleReaction(messageId: string, emoji: string): Promise<void>;
  loadReactions(conversationId: string): Promise<Array<{ message_id: string; user_id: string; emoji: string }>>;
  loadReactionsByIds?(messageIds: string[]): Promise<Array<{ message_id: string; user_id: string; emoji: string }>>;
  sendAttachment(conversationId: string, file: File, kind: 'image' | 'file' | 'audio', replyToId?: string | null, transcript?: string): Promise<MessageItem>;
  /** 为语音消息补写转写文字（原消息 content 为空时） */
  setAudioTranscript?(messageId: string, text: string): Promise<void>;
  uploadAvatar(file: File): Promise<string>;
  changePassword(newPassword: string): Promise<void>;
  searchMessages(query: string): Promise<MessageItem[]>;

  // 会话设置与群聊管理
  updateConversationSettings(conversationId: string, patch: ConversationSettingsPatch): Promise<void>;
  createGroup(name: string, memberIds: string[]): Promise<string>;
  inviteGroupMembers(conversationId: string, memberIds: string[]): Promise<void>;
  updateGroupInfo(conversationId: string, patch: { name?: string; announcement?: string }): Promise<void>;
  leaveGroup(conversationId: string): Promise<void>;
  removeGroupMember?(conversationId: string, targetUserId: string): Promise<void>;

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

  private emailRedirectUrl(): string {
    return 'https://stone2010.github.io/chat/';
  }

  private oauthRedirectUrl(): string {
    // 回到当前站点的聊天入口（GitHub Pages 为 /chat/?app=1，本地开发为 /?app=1）
    const base = `${window.location.origin}${window.location.pathname.replace(/\/$/, '')}/`;
    return `${base}?app=1`;
  }

  // 自建 GitHub OAuth 2.0：直接跳 github.com/login/oauth/authorize，不经 Supabase provider
  async authSignInWithGithub(): Promise<AuthResult> {
    const { data, error } = await this.client.rpc('chat_github_oauth_config');
    if (error || !data?.ok) {
      return { ok: false, message: 'GitHub 登录尚未配置，请先在 GitHub 创建 OAuth App 并配置凭据' };
    }
    const clientId = String(data.client_id || '');
    const allow: string[] = Array.isArray(data.redirect_uris) ? data.redirect_uris : [];
    const redirectUri = allow.includes(this.oauthRedirectUrl())
      ? this.oauthRedirectUrl()
      : allow[0] || '';
    if (!clientId || !redirectUri) {
      return { ok: false, message: 'GitHub OAuth 配置不完整' };
    }
    const state = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    try {
      sessionStorage.setItem('chat_github_oauth_state', state);
      sessionStorage.setItem('chat_github_oauth_redirect', redirectUri);
    } catch { /* ignore */ }
    const authorize = new URL('https://github.com/login/oauth/authorize');
    authorize.searchParams.set('client_id', clientId);
    authorize.searchParams.set('redirect_uri', redirectUri);
    authorize.searchParams.set('scope', 'read:user user:email');
    authorize.searchParams.set('state', state);
    window.location.href = authorize.toString();
    return { ok: true };
  }

  // GitHub 回调后：校验 state -> 服务端 code 交换 -> verifyOtp 换取真实会话
  async completeGithubOAuth(code: string, state: string): Promise<AuthResult> {
    let savedState = '';
    let redirectUri = '';
    try {
      savedState = sessionStorage.getItem('chat_github_oauth_state') || '';
      redirectUri = sessionStorage.getItem('chat_github_oauth_redirect') || '';
      sessionStorage.removeItem('chat_github_oauth_state');
      sessionStorage.removeItem('chat_github_oauth_redirect');
    } catch { /* ignore */ }
    if (!savedState || savedState !== state) {
      return { ok: false, message: 'GitHub 登录校验失败（state 不匹配），请重试' };
    }
    const { data, error } = await this.client.rpc('chat_github_oauth_exchange', {
      p_code: code, p_redirect_uri: redirectUri,
    });
    if (error || !data?.ok) {
      return { ok: false, message: data?.error || translateAuthError(error?.message || 'GitHub 登录失败') };
    }
    const { error: vErr } = await this.client.auth.verifyOtp({
      token_hash: String(data.token_hash), type: 'magiclink',
    });
    if (vErr) return { ok: false, message: translateAuthError(vErr.message) };
    return { ok: true };
  }

  async authSignUp(email: string, password: string, username: string): Promise<AuthResult> {
    const cleanEmail = email.trim().toLowerCase();
    const { data, error } = await this.client.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        data: { username: username.trim() || cleanEmail.split('@')[0] },
        emailRedirectTo: this.emailRedirectUrl(),
      },
    });
    if (error) return { ok: false, message: translateAuthError(error.message) };
    if (!data.session) {
      return {
        ok: false,
        needEmailConfirm: true,
        message: `验证邮件已发送至 ${cleanEmail}。请查看收件箱（或垃圾邮件），输入邮件中的验证码或点击确认链接完成验证。`,
      };
    }
    this.userId = data.user!.id;
    this.email = data.user?.email || cleanEmail;
    await this.ensureMyProfileExists(data.user!);
    return { ok: true };
  }

  async authVerifyEmailOtp(email: string, token: string): Promise<AuthResult> {
    const { data, error } = await this.client.auth.verifyOtp({
      email: email.trim().toLowerCase(),
      token: token.trim(),
      type: 'signup',
    });
    if (error) return { ok: false, message: translateAuthError(error.message) };
    if (!data.user || !data.session) return { ok: false, message: '验证未成功，请检查验证码或重试' };
    this.userId = data.user.id;
    this.email = data.user.email || email.trim().toLowerCase();
    await this.ensureMyProfileExists(data.user);
    return { ok: true };
  }

  async authResendSignupOtp(email: string): Promise<AuthResult> {
    const { error } = await this.client.auth.resend({
      type: 'signup',
      email: email.trim().toLowerCase(),
      options: { emailRedirectTo: this.emailRedirectUrl() },
    });
    if (error) {
      if (/already confirmed|already registered/i.test(error.message)) {
        return { ok: true, message: '该邮箱已经完成验证，请直接登录' };
      }
      return { ok: false, message: translateAuthError(error.message) };
    }
    return { ok: true, message: '新的验证邮件已发送，请查收收件箱（或垃圾邮件）' };
  }

  async authRequestPasswordReset(email: string): Promise<AuthResult> {
    const { error } = await this.client.auth.resetPasswordForEmail(email.trim().toLowerCase(), {
      redirectTo: this.emailRedirectUrl(),
    });
    if (error) return { ok: false, message: translateAuthError(error.message) };
    return { ok: true, message: '若该邮箱已注册，重置邮件已发送，请查收验证码' };
  }

  async authVerifyRecoveryOtp(email: string, token: string): Promise<AuthResult> {
    const { data, error } = await this.client.auth.verifyOtp({
      email: email.trim().toLowerCase(),
      token: token.trim(),
      type: 'recovery',
    });
    if (error) return { ok: false, message: translateAuthError(error.message) };
    if (!data.session) return { ok: false, message: '验证失败，请重新获取验证码' };
    this.userId = data.user!.id;
    this.email = data.user?.email || email.trim().toLowerCase();
    return { ok: true };
  }

  async authSignInAnonymous(): Promise<AuthResult> {
    const { data, error } = await this.client.auth.signInAnonymously();
    if (error) return { ok: false, message: translateAuthError(error.message) };
    this.userId = data.user!.id;
    await this.ensureMyProfileExists(data.user!);
    return { ok: true };
  }

  private metaDisplayName(user: User | null): string | null {
    const m = (user?.user_metadata || {}) as Record<string, unknown>;
    const candidates = [m.full_name, m.user_name, m.preferred_username, m.name, m.username];
    for (const c of candidates) {
      if (typeof c === 'string' && c.trim()) return c.trim().slice(0, 24);
    }
    return null;
  }

  private async ensureMyProfileExists(user: User) {
    const metaName = this.metaDisplayName(user) || user.email?.split('@')[0] || `用户_${user.id.slice(0, 4)}`;
    const { error } = await this.client.from('chat_profiles').upsert(
      { id: user.id, username: metaName },
      { onConflict: 'id', ignoreDuplicates: true },
    );
    if (error) console.warn('ensureMyProfileExists', error.message);
  }

  async signOut(): Promise<void> {
    // scope: 'local' 只退出当前设备，不把同账号的手机端一起踢下线；限时等待避免网络卡死时退不出
    try {
      await Promise.race([
        this.client.auth.signOut({ scope: 'local' }).catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, 2500)),
      ]);
    } catch {
      // ignore network errors on sign-out
    }
    try {
      localStorage.removeItem('chat_auth_token');
    } catch {
      // ignore storage errors
    }
    this.userId = null;
    this.email = null;
    this.remarksCache = {};
    this.profilesCache = new Map();
  }

  async getMyProfile(): Promise<UserProfile | null> {
    await this.ensureUser();
    const { data: sessionData } = await this.client.auth.getSession();
    const user = sessionData.session?.user || null;
    const { data, error } = await this.client.from('chat_profiles').select('*').eq('id', user?.id || this.userId).maybeSingle();
    if (!error && data) return data as UserProfile;
    const fallback: UserProfile = {
      id: user?.id || this.userId!,
      username: this.metaDisplayName(user) || this.email?.split('@')[0] || `用户_${(user?.id || this.userId || '').slice(0, 4)}`,
      bio: '',
      avatar_color: '#4D6BFE',
      avatar_url: (user?.user_metadata?.avatar_url as string | undefined) || null,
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

  async listProfiles(forceRefresh = true): Promise<UserProfile[]> {
    const map = forceRefresh || this.profilesCache.size === 0 ? await this.refreshProfiles() : this.profilesCache;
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
    const { data, error } = await this.client
      .from('chat_friend_requests')
      .select('*')
      .or(`requester_id.eq.${uid},addressee_id.eq.${uid}`)
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);

    const rawRows = (data || []) as FriendRequestItem[];
    const otherIds = Array.from(new Set(rawRows.map((r) => (r.addressee_id === uid ? r.requester_id : r.addressee_id))));
    const missingIds = otherIds.filter((id) => !this.profilesCache.has(id));
    if (this.profilesCache.size === 0 || missingIds.length > 0) {
      if (missingIds.length > 0 && this.profilesCache.size > 0) {
        const { data: profs } = await this.client.from('chat_profiles').select('*').in('id', missingIds);
        for (const p of (profs || []) as UserProfile[]) this.profilesCache.set(p.id, p);
        await this.refreshRemarks();
      } else {
        await this.refreshProfiles();
      }
    }

    const friendSet = new Set<string>();
    const latestIn = new Map<string, FriendRequestItem>();
    const latestOut = new Map<string, FriendRequestItem>();
    for (const raw of rawRows) {
      const isIncoming = raw.addressee_id === uid;
      const otherId = isIncoming ? raw.requester_id : raw.addressee_id;
      if (raw.status === 'accepted') friendSet.add(otherId);
      const targetMap = isIncoming ? latestIn : latestOut;
      // 已按 created_at desc 排序，每个联系人只保留最新一条申请（QQ 新朋友按人去重）
      if (!targetMap.has(otherId)) {
        targetMap.set(otherId, { ...raw, profile: this.profilesCache.get(otherId) });
      }
    }
    const sortReq = (a: FriendRequestItem, b: FriendRequestItem) => {
      if (a.status === 'pending' && b.status !== 'pending') return -1;
      if (b.status === 'pending' && a.status !== 'pending') return 1;
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    };
    const incoming = Array.from(latestIn.values()).sort(sortReq);
    const outgoing = Array.from(latestOut.values()).sort(sortReq);
    return { incoming, outgoing, friendIds: Array.from(friendSet) };
  }

  async sendFriendRequest(peerId: string, verifyMsg = ''): Promise<'sent' | 'accepted'> {
    const uid = await this.ensureUser();
    // 查询对方是否已经向我发过待处理申请（互发申请时应自动成为好友）
    const findReverse = async (): Promise<string | null> => {
      const { data } = await this.client
        .from('chat_friend_requests')
        .select('id')
        .eq('requester_id', peerId)
        .eq('addressee_id', uid)
        .eq('status', 'pending')
        .limit(1);
      return data?.[0]?.id || null;
    };
    const acceptReverse = async (id: string): Promise<boolean> => {
      const { error } = await this.client.rpc('chat_respond_friend_request', { req_id: id, accept: true });
      if (!error) return true;
      // 并发下可能已被处理，重新读取状态确认
      return !(await findReverse());
    };

    const reverseId = await findReverse();
    if (reverseId && (await acceptReverse(reverseId))) return 'accepted';

    // 清理历史已拒绝旧记录，避免双方互删/重加后表内堆积多条重复关系行
    await this.client
      .from('chat_friend_requests')
      .delete()
      .eq('status', 'rejected')
      .or(`and(requester_id.eq.${uid},addressee_id.eq.${peerId}),and(requester_id.eq.${peerId},addressee_id.eq.${uid})`)
      .then(() => undefined, () => undefined);
    const { error } = await this.client.from('chat_friend_requests').insert({
      requester_id: uid,
      addressee_id: peerId,
      verify_msg: verifyMsg.trim().slice(0, 80),
    });
    if (error) {
      if (error.code === '23505') {
        // 双方几乎同时互发：唯一索引冲突说明对方申请已先落库，自动同意完成好友关系
        const id = await findReverse();
        if (id && (await acceptReverse(id))) return 'accepted';
        throw new Error('好友申请已发送，请等待对方确认');
      }
      throw new Error(error.message);
    }
    return 'sent';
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

  async matchContacts(emails: string[]): Promise<ContactMatchItem[]> {
    await this.ensureUser();
    const clean = Array.from(new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))).slice(0, 400);
    if (clean.length === 0) return [];
    const { data, error } = await this.client.rpc('chat_match_contacts', { emails: clean });
    if (error) throw new Error(error.message);
    return Array.isArray(data) ? (data as ContactMatchItem[]) : [];
  }

  async applyInvite(inviterUid: string): Promise<{ status: string }> {
    await this.ensureUser();
    const { data, error } = await this.client.rpc('chat_apply_invite', { inviter_uid: inviterUid });
    if (error) throw new Error(error.message);
    return (data || { status: 'unknown' }) as { status: string };
  }

  async deviceCreate(label?: string): Promise<{ id: string; label: string; pair_code: string; token: string; created_at: string }> {
    await this.ensureUser();
    const { data, error } = await this.client.rpc('chat_device_create', { p_label: label || '桌面机器人' });
    if (error) throw new Error(error.message);
    return data;
  }

  async deviceList(): Promise<ChatDeviceItem[]> {
    await this.ensureUser();
    const { data, error } = await this.client.rpc('chat_device_list');
    if (error) throw new Error(error.message);
    return Array.isArray(data) ? data : [];
  }

  async deviceRevoke(id: string): Promise<boolean> {
    await this.ensureUser();
    const { data, error } = await this.client.rpc('chat_device_revoke', { p_id: id });
    if (error) throw new Error(error.message);
    return !!data;
  }

  private async invokeGithub(action: string, token?: string): Promise<any> {
    const { data, error } = await this.client.functions.invoke('chat-github', {
      body: { action, ...(token ? { token } : {}) },
    });
    if (error) {
      let msg = error.message || 'GitHub 服务请求失败';
      try {
        const ctx: any = (error as any).context;
        if (ctx && typeof ctx.json === 'function') {
          const body = await ctx.json();
          if (body?.error) msg = body.error;
        }
      } catch {
        // keep fallback message
      }
      throw new Error(msg);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }

  async githubBind(token: string): Promise<UserProfile> {
    const uid = await this.ensureUser();
    const res = await this.invokeGithub('bind', token.trim());
    const p = res.profile as UserProfile;
    if (p && p.id === uid) this.profilesCache.set(uid, p);
    return p;
  }

  async githubRefresh(token?: string): Promise<UserProfile> {
    const uid = await this.ensureUser();
    const res = await this.invokeGithub('refresh', token?.trim() || undefined);
    const p = res.profile as UserProfile;
    if (p && p.id === uid) this.profilesCache.set(uid, p);
    return p;
  }

  async githubUnbind(): Promise<void> {
    await this.ensureUser();
    await this.invokeGithub('unbind');
    const cur = this.profilesCache.get(this.userId || '');
    if (cur) {
      this.profilesCache.set(cur.id, { ...cur, github_login: null, github_data: null, github_bound_at: null } as UserProfile);
    }
  }

  async githubFriends(token?: string): Promise<GithubFriendsResult> {
    await this.ensureUser();
    const res = await this.invokeGithub('friends', token?.trim() || undefined);
    return res as GithubFriendsResult;
  }

  async ensureLobbyJoined(): Promise<void> {
    // 公共大厅已下线（v1.7.0）：保留空实现以兼容旧调用点
  }

  async searchUsers(query: string): Promise<UserProfile[]> {
    const cleaned = query.trim().slice(0, 32);
    if (!cleaned) return [];
    const { data, error } = await this.client.rpc('chat_search_users', { search_q: cleaned });
    if (error) throw new Error(error.message);
    const rows = (Array.isArray(data) ? data : []) as UserProfile[];
    for (const p of rows) {
      if (p && p.id) this.profilesCache.set(p.id, { ...this.profilesCache.get(p.id), ...p });
    }
    return rows.map((p) => ({ ...p, remark: this.remarksCache[p.id] || null }));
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
    // 轻量同步：单次 RPC 在服务端只回传未隐藏会话的元数据 + 最后一条预览 + 未读数（几百字节级）
    await this.ensureUser();
    const fetchRpc = async () => {
      const { data, error } = await this.client.rpc('chat_sync_conversations');
      if (error) throw new Error(error.message);
      return (Array.isArray(data) ? data : []) as Array<{
        id: string;
        type: string;
        name: string | null;
        created_at: string;
        owner_id: string | null;
        announcement: string | null;
        last_read_at: string | null;
        pinned: boolean;
        muted: boolean;
        cleared_at: string | null;
        peer_id: string | null;
        member_count: number;
        unread_count: number;
        last_message: {
          content: string;
          sender_id: string;
          created_at: string;
          recalled: boolean;
          msg_type: string | null;
          attachment_name: string | null;
        } | null;
      }>;
    };
    let rows = await fetchRpc();
    if (rows.length === 0) return [];

    // 资料缓存已有则直接用缓存；只在出现未缓存的对方/发送者资料时才补拉一次全量资料
    let needRefreshProfiles = this.profilesCache.size === 0;
    for (const r of rows) {
      if (r.peer_id && !this.profilesCache.has(r.peer_id)) needRefreshProfiles = true;
      if (r.last_message?.sender_id && !this.profilesCache.has(r.last_message.sender_id)) needRefreshProfiles = true;
    }
    const profileMap = needRefreshProfiles ? await this.refreshProfiles() : this.profilesCache;

    const items: ConversationItem[] = rows.map((r) => {
      const last = r.last_message;
      const lastMessage = last
        ? {
            content: last.recalled ? '' : last.content,
            sender_id: last.sender_id,
            sender_name: this.displayNameOf(last.sender_id),
            created_at: last.created_at,
            recalled: !!last.recalled,
            msg_type: (last.msg_type as MessageType) || 'text',
            attachment_name: last.attachment_name || null,
          }
        : undefined;
      const common = {
        id: r.id,
        unreadCount: r.unread_count || 0,
        lastReadAt: r.last_read_at || new Date(0).toISOString(),
        updatedAt: last?.created_at || r.created_at,
        lastMessage,
        pinned: !!r.pinned,
        muted: !!r.muted,
        clearedAt: r.cleared_at || null,
      };
      if (r.type === 'direct') {
        const peerId = r.peer_id || undefined;
        const peer = peerId ? profileMap.get(peerId) : undefined;
        return {
          ...common,
          type: 'direct' as const,
          name: (peerId && this.remarksCache[peerId]) || peer?.username || '好友',
          peerUsername: peer?.username,
          avatarColor: peer?.avatar_color || '#0B57D0',
          avatarUrl: peer?.avatar_url || null,
          peerId,
        };
      }
      return {
        ...common,
        type: 'group' as const,
        name: r.name || '群聊',
        avatarColor: '#0B57D0',
        memberCount: r.member_count || 0,
        ownerId: r.owner_id || null,
        announcement: r.announcement || '',
      };
    });

    items.sort((a, b) => {
      const pinDiff = Number(!!b.pinned) - Number(!!a.pinned);
      if (pinDiff !== 0) return pinDiff;
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
    });
    return items;
  }

  private static readonly MSG_SELECT = 'id, conversation_id, sender_id, content, created_at, msg_type, attachment_url, attachment_name, attachment_size, reply_to_id, recalled';

  private async profileMapEnsuring(rows: MessageItem[]): Promise<Map<string, UserProfile>> {
    const missing = rows.some((m) => !this.profilesCache.has(m.sender_id));
    if (this.profilesCache.size === 0 || missing) {
      await Promise.race([
        this.refreshProfiles().catch(() => this.profilesCache),
        new Promise<Map<string, UserProfile>>((resolve) => setTimeout(() => resolve(this.profilesCache), 1800)),
      ]);
    }
    return this.profilesCache;
  }

  private async hydrateMessageRows(rows: MessageItem[], profileMap: Map<string, UserProfile>): Promise<MessageItem[]> {
    if (rows.length === 0) return [];
    const sorted = [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at));
    const ids = sorted.map((m) => m.id);
    const idSet = new Set(ids);
    const replyIds = Array.from(new Set(sorted.map((m) => m.reply_to_id).filter((x): x is string => !!x && !idSet.has(x))));

    const [reactionsRes, missingRepliesRes] = await Promise.all([
      this.client
        .from('chat_message_reactions')
        .select('message_id, user_id, emoji')
        .in('message_id', ids)
        .limit(2000)
        .then((r) => r, () => ({ data: [] as any[] })),
      replyIds.length > 0
        ? Promise.race([
            this.client
              .from('chat_messages')
              .select('id, sender_id, content, msg_type, recalled')
              .in('id', replyIds)
              .then((r) => r, () => ({ data: [] as any[] })),
            new Promise<{ data: any[] }>((resolve) => setTimeout(() => resolve({ data: [] }), 3500)),
          ])
        : Promise.resolve({ data: [] as any[] }),
    ]);

    const reactionRows = (reactionsRes.data || []) as Array<{ message_id: string; user_id: string; emoji: string }>;
    const byId = new Map<string, { id: string; sender_id: string; content: string; msg_type?: MessageType; recalled?: boolean }>();
    for (const r of sorted) byId.set(r.id, r);
    for (const r of (missingRepliesRes.data || []) as any[]) {
      if (!byId.has(r.id)) byId.set(r.id, r);
    }
    return sorted.map((m) => {
      const target = m.reply_to_id ? byId.get(m.reply_to_id) : undefined;
      return {
        ...m,
        sender_name: this.displayNameOf(m.sender_id),
        sender_username: profileMap.get(m.sender_id)?.username || m.sender_id,
        sender_color: profileMap.get(m.sender_id)?.avatar_color || '#0B57D0',
        sender_avatar_url: profileMap.get(m.sender_id)?.avatar_url || null,
        reactions: summarizeReactions(reactionRows, m.id),
        reply_to: target
          ? {
              id: target.id,
              sender_name: this.displayNameOf(target.sender_id),
              content: target.recalled ? '' : target.content || '',
              msg_type: target.msg_type || 'text',
              recalled: !!target.recalled,
            }
          : null,
      };
    });
  }

  async loadMessages(conversationId: string): Promise<MessageItem[]> {
    // cleared_at 与入群水位 joined_at 已由数据库 RLS 在服务端过滤，无需额外查成员行，首屏只取最新 60 条
    const [, msgRes] = await Promise.all([
      this.profilesCache.size > 0 ? Promise.resolve(this.profilesCache) : this.refreshProfiles(),
      this.client
        .from('chat_messages')
        .select(SupabaseBackend.MSG_SELECT)
        .eq('conversation_id', conversationId)
        .order('created_at', { ascending: false })
        .limit(60),
    ]);
    if (msgRes.error) throw new Error(msgRes.error.message);
    const rows = ((msgRes.data || []) as MessageItem[]).reverse();
    const profileMap = await this.profileMapEnsuring(rows);
    return this.hydrateMessageRows(rows, profileMap);
  }

  async loadMessagesAfter(conversationId: string, afterIso: string): Promise<MessageItem[]> {
    const { data, error } = await this.client
      .from('chat_messages')
      .select(SupabaseBackend.MSG_SELECT)
      .eq('conversation_id', conversationId)
      .gt('created_at', afterIso)
      .order('created_at', { ascending: true })
      .limit(80);
    if (error) throw new Error(error.message);
    const rows = (data || []) as MessageItem[];
    if (rows.length === 0) return [];
    const profileMap = await this.profileMapEnsuring(rows);
    return this.hydrateMessageRows(rows, profileMap);
  }

  async loadMessagesBefore(conversationId: string, beforeIso: string, limit = 60): Promise<MessageItem[]> {
    const { data, error } = await this.client
      .from('chat_messages')
      .select(SupabaseBackend.MSG_SELECT)
      .eq('conversation_id', conversationId)
      .lt('created_at', beforeIso)
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw new Error(error.message);
    const rows = ((data || []) as MessageItem[]).reverse();
    const profileMap = await this.profileMapEnsuring(rows);
    return this.hydrateMessageRows(rows, profileMap);
  }

  async loadMessagesAround(conversationId: string, messageId: string): Promise<MessageItem[]> {
    const { data: targetData } = await this.client
      .from('chat_messages')
      .select('id, created_at')
      .eq('id', messageId)
      .eq('conversation_id', conversationId)
      .maybeSingle();
    if (!targetData) return [];
    const centerIso = (targetData as { created_at: string }).created_at;
    const [olderRes, newerRes] = await Promise.all([
      this.client
        .from('chat_messages')
        .select(SupabaseBackend.MSG_SELECT)
        .eq('conversation_id', conversationId)
        .lte('created_at', centerIso)
        .order('created_at', { ascending: false })
        .limit(30),
      this.client
        .from('chat_messages')
        .select(SupabaseBackend.MSG_SELECT)
        .eq('conversation_id', conversationId)
        .gt('created_at', centerIso)
        .order('created_at', { ascending: true })
        .limit(30),
    ]);
    const map = new Map<string, MessageItem>();
    for (const r of ((olderRes.data || []) as MessageItem[])) map.set(r.id, r);
    for (const r of ((newerRes.data || []) as MessageItem[])) map.set(r.id, r);
    const merged = Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
    const profileMap = await this.profileMapEnsuring(merged);
    return this.hydrateMessageRows(merged, profileMap);
  }

  async loadReactions(conversationId: string): Promise<Array<{ message_id: string; user_id: string; emoji: string }>> {
    const { data: msgs } = await this.client
      .from('chat_messages')
      .select('id')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(80);
    const msgIds = (msgs || []).map((m: { id: string }) => m.id);
    return this.loadReactionsByIds(msgIds);
  }

  async loadReactionsByIds(messageIds: string[]): Promise<Array<{ message_id: string; user_id: string; emoji: string }>> {
    const ids = messageIds.slice(-120);
    if (ids.length === 0) return [];
    const { data } = await this.client
      .from('chat_message_reactions')
      .select('message_id, user_id, emoji')
      .in('message_id', ids)
      .limit(1500);
    return (data || []) as Array<{ message_id: string; user_id: string; emoji: string }>;
  }

  async sendMessage(conversationId: string, content: string, replyToId?: string | null): Promise<MessageItem> {
    const uid = await this.ensureUser();
    if (this.profilesCache.size === 0) await this.refreshProfiles();
    const text = content.slice(0, 5000);
    if (!text.trim()) throw new Error('不能发送空白消息');
    const { data, error } = await this.client
      .from('chat_messages')
      .insert({ conversation_id: conversationId, sender_id: uid, content: text, reply_to_id: replyToId || null })
      .select(SupabaseBackend.MSG_SELECT)
      .single();
    if (error) throw new Error(error.message);
    const row = data as MessageItem;
    // 已读标记不阻塞本地回显（服务端时钟 RPC）；引用预览带超时熔断，避免拖慢发送回显
    this.markRead(conversationId).catch(() => undefined);
    let replyPreview: ReplyPreview | null = null;
    if (row.reply_to_id) {
      try {
        const res = await Promise.race([
          this.client.from('chat_messages').select('id, sender_id, content, msg_type, recalled').eq('id', row.reply_to_id).maybeSingle(),
          new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 1200)),
        ]);
        if (res.data) replyPreview = toReplyPreview(res.data, (id) => this.displayNameOf(id));
      } catch {
        // best-effort quote preview
      }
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
    const { data, error } = await this.client.from('chat_messages').insert(row).select(SupabaseBackend.MSG_SELECT).single();
    if (error) throw new Error(error.message);
    this.markRead(conversationId).catch(() => undefined);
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

  async sendAttachment(conversationId: string, file: File, kind: 'image' | 'file' | 'audio', replyToId?: string | null, transcript?: string): Promise<MessageItem> {
    const uid = await this.ensureUser();
    if (file.size > 50 * 1024 * 1024) throw new Error('文件大小不能超过 50MB');
    if (!this.profilesCache.has(uid)) await this.refreshProfiles();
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
      try {
        const { data: rp } = await Promise.race([
          this.client.from('chat_messages').select('id, sender_id, content, msg_type, recalled').eq('id', replyToId).maybeSingle(),
          new Promise<{ data: null }>((resolve) => setTimeout(() => resolve({ data: null }), 1200)),
        ]);
        if (rp) replyPreview = toReplyPreview(rp, (id) => this.displayNameOf(id));
      } catch {
        // best-effort quote preview
      }
    }
    return this.insertMessageRow(
      conversationId,
      {
        conversation_id: conversationId,
        sender_id: uid,
        content: kind === 'file' ? file.name : kind === 'audio' ? (transcript || '').trim().slice(0, 400) : '',
        msg_type: kind,
        attachment_url: url,
        attachment_name: file.name,
        attachment_size: file.size,
        reply_to_id: replyToId || null,
      },
      { reply_to: replyPreview },
    );
  }

  async setAudioTranscript(messageId: string, text: string): Promise<void> {
    await this.ensureUser();
    const { error } = await this.client.rpc('chat_set_audio_transcript', { p_message_id: messageId, p_text: text.slice(0, 400) });
    if (error) throw new Error(error.message);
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
    const cleaned = query.trim();
    if (!cleaned) return [];
    // 单次轻量 RPC：只搜索本人未清除/未退群可见的文本消息，且不回拉全量 profiles
    const { data, error } = await this.client.rpc('chat_search_messages', { search_q: cleaned });
    let rows: MessageItem[] = [];
    if (!error && Array.isArray(data)) {
      rows = (data as Array<Partial<MessageItem>>).map((r) => ({
        id: String(r.id),
        conversation_id: String(r.conversation_id),
        sender_id: String(r.sender_id),
        content: String(r.content || ''),
        created_at: String(r.created_at),
        msg_type: (r.msg_type as MessageType) || 'text',
      }));
    } else if (error) {
      // RPC 未部署时兜底（仍只走缓存资料）
      const { data: fallback } = await this.client
        .from('chat_messages')
        .select('id, conversation_id, sender_id, content, created_at, msg_type')
        .eq('recalled', false)
        .eq('msg_type', 'text')
        .ilike('content', `%${cleaned.replace(/[%_]/g, '')}%`)
        .order('created_at', { ascending: false })
        .limit(30);
      rows = (fallback || []) as MessageItem[];
    }
    // 只为结果中出现但未缓存的发送者补拉一次资料
    const missing = Array.from(new Set(rows.map((m) => m.sender_id).filter((id) => !this.profilesCache.has(id))));
    if (missing.length > 0) {
      const { data: profs } = await this.client.from('chat_profiles').select('*').in('id', missing);
      for (const p of (profs || []) as UserProfile[]) this.profilesCache.set(p.id, p);
    }
    return rows.map((m) => ({
      ...m,
      sender_name: this.displayNameOf(m.sender_id),
      sender_username: this.profilesCache.get(m.sender_id)?.username || m.sender_id,
    }));
  }

  async markRead(conversationId: string): Promise<void> {
    const uid = await this.ensureUser();
    const { error } = await this.client.rpc('chat_mark_read', { conv_id: conversationId });
    if (error) {
      await this.client
        .from('chat_conversation_members')
        .update({ last_read_at: new Date().toISOString() })
        .eq('conversation_id', conversationId)
        .eq('user_id', uid);
    }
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

  async removeGroupMember(conversationId: string, targetUserId: string): Promise<void> {
    await this.ensureUser();
    const { error } = await this.client.rpc('chat_remove_group_member', { conv_id: conversationId, target_user_id: targetUserId });
    if (error) throw new Error(error.message);
  }

  private async hydrateRealtimeMessage(raw: MessageItem): Promise<MessageItem> {
    // 发送者资料已在缓存则立即用缓存渲染；资料变更由 chat_profiles Realtime 订阅驱动刷新，
    // 普通收消息不再附带全量 chat_profiles / chat_remarks 拉取（仅未知新发送者补拉一次）
    if (!this.profilesCache.has(raw.sender_id)) {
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
    let profileSubTimer: ReturnType<typeof setTimeout> | null = null;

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
          // 普通收发消息不再触发全量 profiles/remarks 拉取；侧栏预览由 App 统一防抖刷新
          cb.onMessage(msg);
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'chat_messages' }, async (payload) => {
          const msg = await this.hydrateRealtimeMessage(payload.new as MessageItem);
          if (disposed) return;
          cb.onMessageUpdate?.(msg);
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
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_conversation_members' }, (payload) => {
          // 仅在拉人/退群/被移出等成员增减时刷新；已读/置顶/免打扰的 UPDATE 本地已乐观处理
          if (payload.eventType === 'INSERT' || payload.eventType === 'DELETE') cb.onGroupEvent?.();
        })
        .on('postgres_changes', { event: '*', schema: 'public', table: 'chat_profiles' }, () => {
          // 昵称/头像/签名批量变更合并为一次资料刷新；App 层随后直接读缓存，不二次拉表
          if (profileSubTimer) clearTimeout(profileSubTimer);
          profileSubTimer = setTimeout(() => {
            this.refreshProfiles()
              .catch(() => this.profilesCache)
              .then(() => {
                if (!disposed) cb.onDirectoryChange();
              });
          }, 500);
        })
        .on('presence', { event: 'sync' }, () => {
          if (!channel) return;
          const state = channel.presenceState();
          cb.onPresenceChange(new Set(Object.keys(state).filter((k) => k !== 'anon')));
        })
        .subscribe((status) => {
          if (status === 'SUBSCRIBED' && uid && channel) {
            cb.onRealtimeStatus?.(true);
            channel.track({ online_at: new Date().toISOString() }).catch(() => undefined);
            cb.onSubscribed?.();
          } else if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            cb.onRealtimeStatus?.(false);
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
      if (profileSubTimer) clearTimeout(profileSubTimer);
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
  if (msg.includes('User already registered')) return '该邮箱已注册，请直接登录（忘记密码可点击下方找回）';
  if (msg.includes('Password should be at least')) return '密码长度至少需要 6 位';
  if (msg.includes('New password should be different')) return '新密码不能与旧密码相同';
  if (msg.includes('Anonymous sign-ins are disabled')) {
    return '匿名登录未开启，请直接使用邮箱注册或登录';
  }
  if (msg.includes('Email not confirmed')) return '邮箱尚未完成验证，请先完成邮箱验证（可在下方点击去验证）';
  if (msg.includes('Token has expired or is invalid') || msg.includes('otp_expired')) {
    return '验证码错误或已过期，请核对后重试或重新获取';
  }
  if (msg.includes('For security purposes, you can only request this')) return '操作太频繁了，请稍等约 30 秒后再试';
  if (msg.toLowerCase().includes('email rate limit exceeded')) return '验证邮件发送已达当前小时上限，请稍后再试';
  if (msg.toLowerCase().includes('email address not authorized') || msg.toLowerCase().includes('not authorized')) {
    return '当前发信通道暂未授权该邮箱，请联系管理员完成 SMTP 配置后重试';
  }
  if (msg.toLowerCase().includes('invalid email') || msg.includes('email_address_invalid')) return '邮箱地址格式无效';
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
        { id: 'demo-direct-lin', type: 'direct', name: '林知夏', avatarColor: '#7C3AED', peerId: 'demo-lin', memberIds: ['demo-me', 'demo-lin'] },
        { id: 'demo-direct-chen', type: 'direct', name: '陈默', avatarColor: '#059669', peerId: 'demo-chen', memberIds: ['demo-me', 'demo-chen'] },
      ],
      messages: [
        mkMsg('demo-direct-lin', 'demo-lin', '晚上好，新的界面稿我整理好了，你有空看看。', 30),
      ],
      lastRead: { 'demo-direct-lin': new Date(now - 50 * 60000).toISOString() },
      remarks: {},
      friendRequests: [
        {
          id: 'demo-fr-0a',
          requester_id: 'demo-me',
          addressee_id: 'demo-lin',
          verify_msg: '我是我',
          status: 'accepted',
          created_at: new Date(now - 5 * 24 * 60 * 60000).toISOString(),
        },
        {
          id: 'demo-fr-0b',
          requester_id: 'demo-me',
          addressee_id: 'demo-chen',
          verify_msg: '我是我',
          status: 'accepted',
          created_at: new Date(now - 4 * 24 * 60 * 60000).toISOString(),
        },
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
  async authSignInWithGithub() {
    return { ok: true };
  }
  async completeGithubOAuth() {
    return { ok: true };
  }
  async authSignInAnonymous() {
    return { ok: true };
  }
  async authVerifyEmailOtp() { return { ok: true }; }
  async authResendSignupOtp() { return { ok: true, message: '演示模式无需验证邮件' }; }
  async authRequestPasswordReset() { return { ok: true, message: '演示模式' }; }
  async authVerifyRecoveryOtp() { return { ok: true }; }
  async matchContacts(): Promise<ContactMatchItem[]> { return []; }
  async applyInvite(): Promise<{ status: string }> { return { status: 'self' }; }
  async deviceCreate(label?: string): Promise<{ id: string; label: string; pair_code: string; token: string; created_at: string }> {
    return { id: 'demo', label: label || '桌面机器人', pair_code: '123456', token: 'demo-token', created_at: new Date().toISOString() };
  }
  async deviceList(): Promise<ChatDeviceItem[]> { return []; }
  async deviceRevoke(): Promise<boolean> { return true; }
  async githubBind(): Promise<UserProfile> { return this.state.me; }
  async githubRefresh(): Promise<UserProfile> { return this.state.me; }
  async githubUnbind(): Promise<void> {}
  async githubFriends(): Promise<GithubFriendsResult> {
    return { ok: true, github_login: 'demo', total_count: 0, matched: [], unmatched: [] };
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

  async listProfiles(_forceRefresh = true): Promise<UserProfile[]> {
    void _forceRefresh;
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
    const incomingMap = new Map<string, FriendRequestItem>();
    const outgoingMap = new Map<string, FriendRequestItem>();
    for (const r of reqs) {
      const inc = r.addressee_id === uid;
      const otherId = inc ? r.requester_id : r.addressee_id;
      const item = { ...r, profile: this.state.profiles.find((p) => p.id === otherId) };
      if (r.status === 'accepted') friendIds.add(otherId);
      const map = inc ? incomingMap : outgoingMap;
      const cur = map.get(otherId);
      if (!cur || new Date(r.created_at).getTime() > new Date(cur.created_at).getTime()) map.set(otherId, item);
    }
    return { incoming: Array.from(incomingMap.values()), outgoing: Array.from(outgoingMap.values()), friendIds: Array.from(friendIds) };
  }

  async sendFriendRequest(peerId: string, verifyMsg = ''): Promise<'sent' | 'accepted'> {
    this.state.friendRequests ||= [];
    const reverse = this.state.friendRequests.find(
      (r) => r.requester_id === peerId && r.addressee_id === this.state.me.id && r.status === 'pending',
    );
    let result: 'sent' | 'accepted' = 'sent';
    if (reverse) {
      reverse.status = 'accepted';
      result = 'accepted';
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
    return result;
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
      .filter((c) => !(c.clearedAt && !c.lastMessage))
      .sort((a, b) => {
        if (!!b.pinned !== !!a.pinned) return Number(!!b.pinned) - Number(!!a.pinned);
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      });
  }

  private decorateDemoMessages(list: MessageItem[]): MessageItem[] {
    return list.map((m) => {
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

  private visibleDemoMessages(conversationId: string): MessageItem[] {
    const clearedAt = this.state.convSettings?.[conversationId]?.clearedAt;
    const clearedMs = clearedAt ? new Date(clearedAt).getTime() : 0;
    return this.state.messages
      .filter((m) => m.conversation_id === conversationId && new Date(m.created_at).getTime() > clearedMs)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async loadMessages(conversationId: string): Promise<MessageItem[]> {
    return this.decorateDemoMessages(this.visibleDemoMessages(conversationId).slice(-60));
  }

  async loadMessagesAfter(conversationId: string, afterIso: string): Promise<MessageItem[]> {
    return this.decorateDemoMessages(this.visibleDemoMessages(conversationId).filter((m) => m.created_at > afterIso));
  }

  async loadMessagesBefore(conversationId: string, beforeIso: string, limit = 60): Promise<MessageItem[]> {
    return this.decorateDemoMessages(this.visibleDemoMessages(conversationId).filter((m) => m.created_at < beforeIso).slice(-limit));
  }

  async loadMessagesAround(conversationId: string, messageId: string): Promise<MessageItem[]> {
    const all = this.visibleDemoMessages(conversationId);
    const idx = all.findIndex((m) => m.id === messageId);
    if (idx < 0) return [];
    return this.decorateDemoMessages(all.slice(Math.max(0, idx - 30), idx + 31));
  }

  async loadReactionsByIds(messageIds: string[]): Promise<Array<{ message_id: string; user_id: string; emoji: string }>> {
    const set = new Set(messageIds);
    const out: Array<{ message_id: string; user_id: string; emoji: string }> = [];
    for (const m of this.state.messages) {
      if (!set.has(m.id)) continue;
      for (const r of m.reactions || []) for (const uid of r.userIds) out.push({ message_id: m.id, user_id: uid, emoji: r.emoji });
    }
    return out;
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

  async sendAttachment(conversationId: string, file: File, kind: 'image' | 'file' | 'audio', replyToId?: string | null, transcript?: string): Promise<MessageItem> {
    const dataUrl = kind === 'file' ? URL.createObjectURL(file) : await readFileDataUrl(file);
    const msg: MessageItem = {
      id: `m-${Date.now()}`,
      conversation_id: conversationId,
      sender_id: this.state.me.id,
      content: kind === 'file' ? file.name : kind === 'audio' ? (transcript || '').trim().slice(0, 400) : '',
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

  async setAudioTranscript(messageId: string, text: string): Promise<void> {
    const m = this.state.messages.find((x) => x.id === messageId);
    if (!m) return;
    m.content = text.slice(0, 400);
    this.save();
    this.listeners.forEach((l) => l.onMessageUpdate?.({ ...m, sender_name: this.nameOf(m.sender_id) }));
  }

  async searchUsers(query: string): Promise<UserProfile[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return this.state.profiles
      .filter((p) => p.id !== this.state.me.id && (p.username.toLowerCase().includes(q) || (p.bio || '').toLowerCase().includes(q)))
      .slice(0, 20)
      .map((p) => ({ ...p, remark: this.state.remarks?.[p.id] || null }));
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
    const uid = this.state.me.id;
    const isFriend = (this.state.friendRequests || []).some(
      (r) => r.status === 'accepted' && ((r.requester_id === uid && r.addressee_id === peerId) || (r.addressee_id === uid && r.requester_id === peerId)),
    );
    if (!isFriend) throw new Error('你们还不是好友，请先发送好友申请并等待对方同意');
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
    if (!c) return;
    if (c.ownerId === this.state.me.id) {
      this.state.conversations = this.state.conversations.filter((x) => x.id !== conversationId);
      this.state.messages = this.state.messages.filter((m) => m.conversation_id !== conversationId);
    } else {
      c.memberIds = c.memberIds.filter((id) => id !== this.state.me.id);
    }
    this.save();
    this.listeners.forEach((l) => l.onGroupEvent?.());
  }

  async removeGroupMember(conversationId: string, targetUserId: string): Promise<void> {
    const c = this.state.conversations.find((x) => x.id === conversationId);
    if (!c || c.ownerId !== this.state.me.id) return;
    c.memberIds = c.memberIds.filter((id) => id !== targetUserId);
    this.save();
    this.listeners.forEach((l) => l.onGroupEvent?.());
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
