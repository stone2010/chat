import { APP_VERSION as APP_VERSION_CONST } from './lib/version';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationItem, FriendData, MessageItem, SupabaseConfig, UserProfile } from './lib/types';
import { formatMessagePreview } from './lib/types';
import { getStoredConfig, isDemoMode, setDemoMode } from './lib/supabaseClient';
import { useVoiceCall, type CallEndInfo } from './lib/call';
import { CallOverlay } from './components/CallOverlay';
import { DemoBackend, SupabaseBackend, type ChatBackend } from './lib/chatApi';
import {
  addNotificationTapListener,
  ensureNotificationChannels,
  isNativeAndroid,
  notifyNewMessage,
  syncNativeAuthFromBackend,
  restoreAuthFromNative,
  setNativeBadgeCount,
  setNativeActiveConversation,
  markNativeConversationRead,
  clearNativeAuthAndNotifications,
  setKeepAliveEnabled,
} from './lib/keepAlive';
import { OnboardingPage, ONBOARDING_KEY } from './pages/OnboardingPage';
import { SupabaseSetupPage } from './pages/SupabaseSetupPage';
import { AuthPage } from './pages/AuthPage';
import { LandingPage } from './components/LandingPage';
import { DesktopWeb } from './components/DesktopWeb';
import { LiveChat } from './components/LiveChat';
import {
  ChatRoomPane,
  ContactsPane,
  ConversationsPane,
  ProfilePane,
  TabBar,
  type TabKey,
  type ThemeMode,
} from './components/ChatViews';
import {
  ChangePasswordModal,
  ConversationMenu,
  FriendRequestsModal,
  ConfirmDialog,
  GroupDetailPanel,
  GroupMembersPickerModal,
  ImageLightbox,
  Modal,
  ProfileCardModal,
  TextPromptModal,
  type ConvMenuAction,
} from './components/ChatExtras';

function useIsDesktop(breakpoint = 960): boolean {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(`(min-width: ${breakpoint}px)`).matches : false,
  );
  useEffect(() => {
    const mq = window.matchMedia(`(min-width: ${breakpoint}px)`);
    const onChange = (e: MediaQueryListEvent) => setIsDesktop(e.matches);
    setIsDesktop(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [breakpoint]);
  return isDesktop;
}

type Screen = 'loading' | 'onboarding' | 'setup' | 'auth' | 'main';
const DRAFT_PREFIX = 'chat_draft_v1:';
const PENDING_INVITE_KEY = 'chat_pending_invite_uid';
const APP_VERSION = APP_VERSION_CONST;

function shouldShowLandingInitially(): boolean {
  if (typeof window === 'undefined') return false;
  if (isNativeAndroid || isDemoMode()) return false;
  try {
    const url = new URL(window.location.href);
    if (url.searchParams.get('app') === '1' || url.searchParams.has('invite') || url.searchParams.has('code')) return false;
    if (url.hash && (url.hash.includes('access_token=') || url.hash.includes('type=recovery') || url.hash.startsWith('#app'))) return false;
  } catch {
    // ignore URL parse issues
  }
  return true;
}

function captureUrlLaunchParams(): { pendingInvite?: string; isRecovery?: boolean } {
  try {
    const url = new URL(window.location.href);
    const invite = url.searchParams.get('invite');
    const out: { pendingInvite?: string; isRecovery?: boolean } = {};
    let changed = false;
    if (invite && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(invite)) {
      try { localStorage.setItem(PENDING_INVITE_KEY, invite.toLowerCase()); } catch { /* ignore */ }
      out.pendingInvite = invite.toLowerCase();
      url.searchParams.delete('invite');
      changed = true;
    }
    if (url.hash && url.hash.includes('type=recovery')) {
      out.isRecovery = true;
    }
    if (changed) {
      window.history.replaceState(window.history.state, '', url.toString());
    }
    return out;
  } catch {
    return {};
  }
}

function readDraftsForUser(uid: string): Record<string, string> {
  const out: Record<string, string> = {};
  const prefix = `${DRAFT_PREFIX}${uid}:`;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(prefix)) {
        const v = localStorage.getItem(k);
        if (v) out[k.slice(prefix.length)] = v;
      }
    }
  } catch {
    // ignore storage errors
  }
  return out;
}

interface PromptConfig {
  kind: 'remark' | 'groupName' | 'announcement' | 'username';
  convId?: string;
  peerId?: string;
  title: string;
  subtitle?: string;
  initial: string;
  multiline?: boolean;
  maxLength?: number;
}

export function App() {
  const [screen, setScreen] = useState<Screen>('loading');
  const [showLanding, setShowLanding] = useState<boolean>(shouldShowLandingInitially);
  const [backend, setBackend] = useState<ChatBackend | null>(null);
  const [config, setConfig] = useState<SupabaseConfig | null>(null);
  const [myProfile, setMyProfile] = useState<UserProfile | null>(null);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [friendData, setFriendData] = useState<FriendData>({ incoming: [], outgoing: [], friendIds: [] });
  const [activeConvMembers, setActiveConvMembers] = useState<UserProfile[]>([]);
  const [onlineIds, setOnlineIds] = useState<Set<string>>(new Set());
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [hasMoreBefore, setHasMoreBefore] = useState(false);
  const [scrollTarget, setScrollTarget] = useState<{ id: string; nonce: number } | null>(null);
  const [realtimeOk, setRealtimeOk] = useState(true);
  const [tab, setTab] = useState<TabKey>('chats');
  const [toast, setToast] = useState<string | null>(null);
  const desktopLayout = useIsDesktop(960);

  const [confirmCfg, setConfirmCfg] = useState<{
    title: string;
    subtitle?: string;
    confirmText?: string;
    danger?: boolean;
    action: () => Promise<void>;
  } | null>(null);

  // 草稿（按用户 uid 隔离本地持久化）
  const draftsRef = useRef<Record<string, string>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftDebounceRef = useRef<number | undefined>(undefined);

  // 统一弹窗状态
  const [profileCardUser, setProfileCardUser] = useState<UserProfile | null>(null);
  const [friendReqOpen, setFriendReqOpen] = useState(false);
  const [groupPickerMode, setGroupPickerMode] = useState<'create' | 'invite' | null>(null);
  const [promptCfg, setPromptCfg] = useState<PromptConfig | null>(null);
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; name?: string } | null>(null);
  const [convMenu, setConvMenu] = useState<{ x: number; y: number; conv: ConversationItem } | null>(null);
  const [groupDetailOpen, setGroupDetailOpen] = useState(false);

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const t = localStorage.getItem('chat_theme_v1') as ThemeMode | null;
    return t === 'light' || t === 'dark' || t === 'system' ? t : 'system';
  });

  const backendRef = useRef<ChatBackend | null>(null);
  const messagesRef = useRef<MessageItem[]>([]);
  messagesRef.current = messages;
  const activeConvRef = useRef<string | null>(null);
  const myProfileRef = useRef<UserProfile | null>(null);
  const convsRef = useRef<ConversationItem[]>([]);
  const screenRef = useRef<Screen>('loading');
  const toastTimerRef = useRef<number | undefined>(undefined);
  const convRefreshTimerRef = useRef<number | undefined>(undefined);
  const reactRefreshTimerRef = useRef<number | undefined>(undefined);
  const localReadAtRef = useRef<Map<string, number>>(new Map());

  activeConvRef.current = activeConvId;
  myProfileRef.current = myProfile;
  convsRef.current = conversations;
  screenRef.current = screen;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 3200);
  }, []);

  // Theme application
  useEffect(() => {
    localStorage.setItem('chat_theme_v1', themeMode);
    const apply = () => {
      const dark = themeMode === 'dark' || (themeMode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.classList.toggle('dark', dark);
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', dark ? '#131314' : '#F8FAFD');
    };
    apply();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [themeMode]);

  const applyLocalReadFloor = useCallback((list: ConversationItem[]) => {
    const floors = localReadAtRef.current;
    if (floors.size === 0) return list;
    return list.map((c) => {
      const floor = floors.get(c.id);
      if (!floor) return c;
      const lastMsgTime = c.lastMessage ? new Date(c.lastMessage.created_at).getTime() : 0;
      if (lastMsgTime > floor) {
        floors.delete(c.id);
        return c;
      }
      return { ...c, unreadCount: 0, lastReadAt: new Date(floor).toISOString() };
    });
  }, []);

  const markReadLocally = useCallback((convId: string, extraFloorMs = 0) => {
    const knownLast = convsRef.current.find((c) => c.id === convId)?.lastMessage?.created_at;
    const knownLastMs = knownLast ? new Date(knownLast).getTime() : 0;
    const floor = Math.max(Date.now(), knownLastMs + 1, extraFloorMs);
    localReadAtRef.current.set(convId, floor);
    setConversations((prev) =>
      prev.map((c) => (c.id === convId ? { ...c, unreadCount: 0, lastReadAt: new Date(floor).toISOString() } : c)),
    );
  }, []);

  const convRetryTimerRef = useRef<number | undefined>(undefined);
  const convLoadSeqRef = useRef(0);
  const dirRefreshTimerRef = useRef<number | undefined>(undefined);

  const refreshConversations = useCallback(async () => {
    const b = backendRef.current;
    if (!b || screenRef.current !== 'main') return;
    const seq = ++convLoadSeqRef.current;
    try {
      const list = await b.loadConversations();
      if (seq === convLoadSeqRef.current) setConversations(applyLocalReadFloor(list));
    } catch (e) {
      console.warn('refreshConversations', e);
      window.clearTimeout(convRetryTimerRef.current);
      convRetryTimerRef.current = window.setTimeout(() => {
        const b2 = backendRef.current;
        if (!b2 || screenRef.current !== 'main') return;
        b2.loadConversations().then((list) => {
          if (seq === convLoadSeqRef.current) setConversations(applyLocalReadFloor(list));
        }).catch(() => undefined);
      }, 2500);
    }
  }, [applyLocalReadFloor]);

  const refreshProfiles = useCallback(async (force = false) => {
    const b = backendRef.current;
    if (!b) return;
    try {
      const list = await b.listProfiles(force);
      setProfiles(list);
    } catch (e) {
      console.warn('refreshProfiles', e);
    }
  }, []);

  const refreshFriends = useCallback(async () => {
    const b = backendRef.current;
    if (!b) return;
    try {
      const fd = await b.loadFriends();
      setFriendData(fd);
    } catch (e) {
      console.warn('refreshFriends', e);
    }
  }, []);

  // 语音通话：网页端 ↔ 网页端（WebRTC），网页端 ↔ 小智硬件（经 voice-bridge 中转）
  const handleCallEnd = useCallback(async (info: CallEndInfo) => {
    const b = backendRef.current;
    if (!b || b.mode === 'demo') return;
    if (info.direction !== 'out') return;
    let text = '';
    if (info.outcome === 'completed') {
      const sec = Math.max(1, info.durationSec);
      const mm = Math.floor(sec / 60);
      const ss = sec % 60;
      text = `📞 语音通话 ${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
    } else if (info.outcome === 'declined') {
      text = '📞 对方已拒绝';
    } else if (info.outcome === 'busy') {
      text = '📞 对方正在通话中';
    } else if (info.outcome === 'missed') {
      text = '📞 无人接听';
    } else if (info.outcome === 'failed') {
      text = '📞 通话连接失败';
    } else if (info.outcome === 'offline') {
      text = '📞 对方不在线';
    }
    if (!text) return;
    try {
      const convId = await b.openDirectChat(info.peerId);
      const msg = await b.sendMessage(convId, text);
      if (activeConvRef.current === convId) {
        setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg].sort((a, c) => a.created_at.localeCompare(c.created_at))));
      }
      void refreshConversations();
    } catch (e) {
      console.warn('call record', e);
    }
  }, [refreshConversations]);

  const callMyId = screen === 'main' && backend?.mode === 'supabase' ? backend.getCurrentUserId() || '' : '';
  const voiceCall = useVoiceCall({
    enabled: !!callMyId,
    myId: callMyId,
    myName: myProfile?.username || '',
    myConvIds: conversations.map((c) => c.id),
    onEnd: handleCallEnd,
    onToast: showToast,
  });
  const startVoiceCall = useCallback((peerId: string, peerName: string) => {
    if (backendRef.current?.mode === 'demo') {
      showToast('演示模式不支持语音通话');
      return;
    }
    void voiceCall.startCall(peerId, peerName);
  }, [showToast, voiceCall.startCall]);

  const loadActiveMessages = useCallback(async (convId: string, mark = true) => {
    const b = backendRef.current;
    if (!b) return;
    try {
      const msgs = await b.loadMessages(convId);
      // 与本地已有消息合并去重（避免加载途中 Realtime 收到的新消息被旧快照覆盖）
      if (activeConvRef.current === convId) {
        setMessages((prev) => {
          const map = new Map<string, MessageItem>();
          for (const m of prev) {
            if (m.conversation_id === convId) map.set(m.id, m);
          }
          for (const m of msgs) {
            const local = map.get(m.id);
            map.set(
              m.id,
              local
                ? { ...m, reactions: m.reactions?.length ? m.reactions : local.reactions, reply_to: m.reply_to || local.reply_to }
                : m,
            );
          }
          return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
        });
        setHasMoreBefore(msgs.length >= 60);
      }
      if (mark) {
        const maxMsgMs = msgs.reduce((acc, m) => Math.max(acc, new Date(m.created_at).getTime()), 0);
        markReadLocally(convId, maxMsgMs + 1);
        b.markRead(convId).catch(() => undefined);
      }
    } catch (e) {
      console.warn('loadActiveMessages', e);
    }
  }, [markReadLocally]);

  // 增量补拉：只拉取本地最后一条之后的新消息（空闲时返回空数组，仅百字节级流量）
  const syncIncremental = useCallback(async (convId: string, mark = true) => {
    const b = backendRef.current;
    if (!b || activeConvRef.current !== convId) return;
    const mine = messagesRef.current.filter((m) => m.conversation_id === convId);
    if (mine.length === 0 || !b.loadMessagesAfter) {
      await loadActiveMessages(convId, mark);
      return;
    }
    const lastIso = mine.reduce((acc, m) => (m.created_at > acc ? m.created_at : acc), mine[0].created_at);
    try {
      const fresh = await b.loadMessagesAfter(convId, lastIso);
      if (fresh.length > 0) {
        setMessages((prev) => {
          const map = new Map<string, MessageItem>();
          for (const m of prev) if (m.conversation_id === convId) map.set(m.id, m);
          for (const m of fresh) map.set(m.id, m);
          return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
        });
      }
      if (mark && !document.hidden) {
        const maxMsgMs = Math.max(
          new Date(lastIso).getTime(),
          fresh.reduce((acc, m) => Math.max(acc, new Date(m.created_at).getTime()), 0),
        );
        markReadLocally(convId, maxMsgMs + 1);
        b.markRead(convId).catch(() => undefined);
      }
    } catch (e) {
      console.warn('syncIncremental', e);
    }
  }, [loadActiveMessages, markReadLocally]);

  const scheduleConversationsRefresh = useCallback(() => {
    window.clearTimeout(convRefreshTimerRef.current);
    convRefreshTimerRef.current = window.setTimeout(() => {
      // 资料表变更已由 chat_profiles Realtime 事件驱动刷新，普通收发消息不再拉全量用户资料
      refreshConversations();
    }, 200);
  }, [refreshConversations]);

  const openConversationById = useCallback(async (convId: string) => {
    const b = backendRef.current;
    if (!b || screenRef.current !== 'main') return;
    activeConvRef.current = convId;
    setActiveConvId(convId);
    setTab('chats');
    markReadLocally(convId);
    markNativeConversationRead(convId, convsRef.current.reduce((acc, c) => acc + (c.id === convId || c.muted ? 0 : c.unreadCount), 0));
    await loadActiveMessages(convId, true);
    await refreshConversations();
  }, [refreshConversations, markReadLocally, loadActiveMessages]);

  const setupBackendSession = useCallback(async (b: ChatBackend) => {
    localReadAtRef.current.clear();
    convLoadSeqRef.current += 1;
    activeConvRef.current = null;
    setActiveConvId(null);
    setMessages([]);
    setHasMoreBefore(false);
    setConversations([]);
    backendRef.current = b;
    setBackend(b);
    const profile = await b.getMyProfile();
    setMyProfile(profile);
    const userDrafts = readDraftsForUser(profile?.id || b.getCurrentUserId() || 'anon');
    draftsRef.current = userDrafts;
    setDrafts(userDrafts);
    setScreen('main');
    screenRef.current = 'main';
    if (isNativeAndroid && b.mode === 'supabase' && (b as SupabaseBackend).client) {
      const client = (b as SupabaseBackend).client;
      restoreAuthFromNative(client)
        .catch(() => undefined)
        .finally(() => syncNativeAuthFromBackend(b).catch(() => undefined));
      try {
        if (localStorage.getItem('chat_ka_default_v180') !== '1') {
          localStorage.setItem('chat_ka_default_v180', '1');
          setKeepAliveEnabled(true).catch(() => undefined);
        }
      } catch { /* ignore */ }
    }
    await Promise.all([refreshConversations(), refreshProfiles(true), refreshFriends()]);
  }, [refreshConversations, refreshProfiles, refreshFriends]);

  const applyPendingInviteIfNeeded = useCallback(async (b: ChatBackend) => {
    let inviter = '';
    try {
      inviter = localStorage.getItem(PENDING_INVITE_KEY) || '';
    } catch { /* ignore */ }
    if (!inviter || inviter === b.getCurrentUserId()) {
      try { localStorage.removeItem(PENDING_INVITE_KEY); } catch { /* ignore */ }
      return;
    }
    try {
      const r = await b.applyInvite(inviter);
      try { localStorage.removeItem(PENDING_INVITE_KEY); } catch { /* ignore */ }
      if (r.status === 'sent') showToast('邀请已接收：已向邀请人发送好友申请');
      else if (r.status === 'auto_accepted') {
        showToast('邀请已生效：你们已自动成为好友');
        await refreshFriends();
      } else if (r.status === 'already_friend') showToast('你已和邀请人是好友');
      else if (r.status === 'already_sent') showToast('好友申请此前已发送，请等待对方确认');
    } catch {
      // keep pending invite for next launch if network error
    }
  }, [refreshFriends]);

  const runInit = useCallback(async () => {
    const launch = captureUrlLaunchParams();
    ensureNotificationChannels().catch(() => undefined);

    if (isNativeAndroid && localStorage.getItem(ONBOARDING_KEY) !== '1') {
      setScreen('onboarding');
      return;
    }

    const cfg = getStoredConfig();
    setConfig(cfg);
    // 自建 GitHub OAuth 回调：?code=...&state=... -> 服务端换 token_hash -> verifyOtp 登录
    let ghCode = '';
    let ghState = '';
    try {
      const u = new URL(window.location.href);
      ghCode = u.searchParams.get('code') || '';
      ghState = u.searchParams.get('state') || '';
      if (ghCode) {
        u.searchParams.delete('code');
        u.searchParams.delete('state');
        window.history.replaceState(window.history.state, '', u.toString());
      }
    } catch { /* ignore */ }

    if (isDemoMode() && !cfg) {
      await setupBackendSession(new DemoBackend());
      return;
    }
    if (cfg) {
      const b = new SupabaseBackend(cfg);
      if (ghCode && ghState) {
        try {
          const r = await b.completeGithubOAuth(ghCode, ghState);
          if (r.ok) {
            await setupBackendSession(b);
            applyPendingInviteIfNeeded(b).catch(() => undefined);
            return;
          }
          showToast(r.message || 'GitHub 登录失败');
        } catch (e) {
          console.warn('completeGithubOAuth failed', e);
          showToast('GitHub 登录失败，请重试');
        }
        backendRef.current = b;
        setBackend(b);
        setScreen('auth');
        return;
      }
      try {
        const user = await b.restoreSession();
        if (user) {
          await setupBackendSession(b);
          applyPendingInviteIfNeeded(b).catch(() => undefined);
          if (launch.isRecovery) {
            window.setTimeout(() => {
              setPasswordOpen(true);
              showToast('邮箱验证成功，请设置新密码');
              try { window.history.replaceState({}, '', window.location.pathname + window.location.search); } catch { /* ignore */ }
            }, 800);
          }
          return;
        }
      } catch (e) {
        console.warn('restoreSession failed', e);
      }
      backendRef.current = b;
      setBackend(b);
      setScreen('auth');
      return;
    }
    setScreen('setup');
  }, [setupBackendSession, applyPendingInviteIfNeeded]);

  useEffect(() => {
    // 邮件链接回调兜底：当链接带回 recovery session 时自动弹出设置新密码
    const b = backendRef.current || (getStoredConfig() ? new SupabaseBackend(getStoredConfig()!) : null);
    if (!b || !('client' in b)) return;
    const sub = (b as SupabaseBackend).client.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordOpen(true);
        showToast('请设置你的新密码');
      }
    });
    return () => sub.data.subscription.unsubscribe();
  }, []);

  useEffect(() => {
    runInit().catch((e) => {
      console.error(e);
      setScreen('setup');
    });
  }, [runInit]);

  // Realtime subscription when main screen active
  useEffect(() => {
    if (screen !== 'main' || !backend) return;
    // 已读上报节流（每会话 2 秒最多一次，合并突发连发），减少 RPC 写放大与成员表 Realtime 广播
    let lastMarkReadRpc = 0;
    let markReadTrailing: number | undefined;
    const throttledMarkRead = (convId: string) => {
      const now = Date.now();
      if (now - lastMarkReadRpc >= 2000) {
        lastMarkReadRpc = now;
        backend.markRead(convId).catch(() => undefined);
      } else if (markReadTrailing === undefined) {
        markReadTrailing = window.setTimeout(() => {
          markReadTrailing = undefined;
          lastMarkReadRpc = Date.now();
          backend.markRead(convId).catch(() => undefined);
        }, Math.max(200, 2050 - (now - lastMarkReadRpc)));
      }
    };
    const unsubscribe = backend.subscribe({
      onMessage: (msg) => {
        const myId = backend.getCurrentUserId();
        if (msg.conversation_id === activeConvRef.current) {
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg].sort((a, b) => a.created_at.localeCompare(b.created_at))));
          if (!document.hidden && msg.sender_id !== myId) {
            markReadLocally(msg.conversation_id, msg.created_at ? new Date(msg.created_at).getTime() + 1 : 0);
            throttledMarkRead(msg.conversation_id);
          }
        }
        const conv = convsRef.current.find((c) => c.id === msg.conversation_id);
        const muted = !!conv?.muted;
        if (msg.sender_id !== myId && !muted && (document.hidden || msg.conversation_id !== activeConvRef.current)) {
          const previewText = formatMessagePreview(msg) || '[消息]';
          const isGroup = conv?.type === 'group';
          const title = isGroup ? conv?.name || '群聊消息' : conv?.name || msg.sender_name || '好友';
          const body = isGroup ? `${msg.sender_name || '好友'}: ${previewText}` : previewText;
          const uInConv = (conv?.unreadCount || 0) + 1;
          const totalU = convsRef.current.reduce((acc, c) => acc + (c.muted ? 0 : c.unreadCount || 0), 0) + 1;
          notifyNewMessage(title, body, msg.conversation_id, { createdAtIso: msg.created_at, unreadCount: uInConv, totalUnread: totalU }).catch(() => undefined);
        }
        scheduleConversationsRefresh();
      },
      onMessageUpdate: (msg) => {
        setMessages((prev) =>
          prev.map((m) => (m.id === msg.id ? { ...m, ...msg, reactions: m.reactions, reply_to: m.reply_to } : m)),
        );
        scheduleConversationsRefresh();
      },
      onReactionChange: () => {
        window.clearTimeout(reactRefreshTimerRef.current);
        reactRefreshTimerRef.current = window.setTimeout(() => {
          const cid = activeConvRef.current;
          const b = backendRef.current;
          if (!cid || !b) return;
          const ids = messagesRef.current.filter((m) => m.conversation_id === cid).map((m) => m.id);
          if (ids.length === 0) return;
          if (b.loadReactionsByIds) {
            b.loadReactionsByIds(ids).then((rows) => {
              if (activeConvRef.current !== cid) return;
              const grouped = new Map<string, Array<{ emoji: string; userIds: string[] }>>();
              for (const r of rows) {
                const arr = grouped.get(r.message_id) || [];
                let item = arr.find((x) => x.emoji === r.emoji);
                if (!item) {
                  item = { emoji: r.emoji, userIds: [] };
                  arr.push(item);
                }
                if (!item.userIds.includes(r.user_id)) item.userIds.push(r.user_id);
                grouped.set(r.message_id, arr);
              }
              setMessages((prev) => prev.map((m) => (grouped.has(m.id) ? { ...m, reactions: grouped.get(m.id) } : m)));
            }).catch(() => undefined);
          } else {
            b.loadMessages(cid).then((fresh) => {
              if (activeConvRef.current !== cid) return;
              const rMap = new Map(fresh.map((m) => [m.id, m.reactions || []]));
              setMessages((prev) => prev.map((m) => ({ ...m, reactions: rMap.get(m.id) || [] })));
            }).catch(() => undefined);
          }
        }, 200);
      },
      onFriendEvent: () => {
        refreshFriends();
      },
      onGroupEvent: () => {
        scheduleConversationsRefresh();
        const cid = activeConvRef.current;
        if (cid && convsRef.current.find((c) => c.id === cid)?.type === 'group') {
          backend.listConversationMembers?.(cid).then((m) => setActiveConvMembers(m)).catch(() => undefined);
        }
      },
      onDirectoryChange: () => {
        // 资料变更时 chatApi 已刷新内部缓存，这里直接读缓存（不重复拉全表）
        window.clearTimeout(dirRefreshTimerRef.current);
        dirRefreshTimerRef.current = window.setTimeout(() => {
          refreshProfiles(false);
          scheduleConversationsRefresh();
        }, 300);
      },
      onPresenceChange: (ids) => setOnlineIds(ids),
      onRealtimeStatus: (ok) => setRealtimeOk(ok),
      onSubscribed: () => {
        // WebSocket 订阅就绪后补拉一次当前会话，覆盖订阅握手期间漏掉的消息
        const cid = activeConvRef.current;
        if (cid) syncIncremental(cid, true);
        refreshConversations();
      },
    });
    return () => {
      if (markReadTrailing !== undefined) window.clearTimeout(markReadTrailing);
      unsubscribe();
    };
  }, [screen, backend, refreshConversations, scheduleConversationsRefresh, markReadLocally, refreshFriends, loadActiveMessages, refreshProfiles, syncIncremental]);

  // 网络在线状态提示
  useEffect(() => {
    const onOnline = () => setRealtimeOk(true);
    const onOffline = () => setRealtimeOk(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // 兜底轮询与回前台补拉：增量拉取，空闲几乎零流量；页面隐藏时暂停
  const pollBusyRef = useRef(false);
  useEffect(() => {
    if (screen !== 'main' || !activeConvId) return;
    const sync = async () => {
      if (pollBusyRef.current || activeConvRef.current !== activeConvId || document.hidden) return;
      pollBusyRef.current = true;
      try {
        await syncIncremental(activeConvId, true);
      } finally {
        pollBusyRef.current = false;
      }
    };
    const timer = window.setInterval(sync, 10000);
    const onVis = () => {
      if (!document.hidden) sync();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [screen, activeConvId, syncIncremental]);

  // Active conversation members (used by group panel, profile cards, invite modal)
  const activeConvType = conversations.find((c) => c.id === activeConvId)?.type;
  useEffect(() => {
    if (!backend || !activeConvId) {
      setActiveConvMembers([]);
      return;
    }
    let cancelled = false;
    const load = () => {
      backend.listConversationMembers?.(activeConvId).then((list) => {
        if (!cancelled) setActiveConvMembers(list);
      }).catch(() => undefined);
    };
    load();
    const t = activeConvType === 'group' ? window.setInterval(load, 20000) : undefined;
    return () => {
      cancelled = true;
      if (t !== undefined) window.clearInterval(t);
    };
  }, [activeConvId, backend, activeConvType]);

  // Resume / focus / online handlers
  useEffect(() => {
    if (screen !== 'main') return;
    const syncNow = async () => {
      const b = backendRef.current;
      if (!b) return;
      await Promise.all([refreshConversations(), refreshFriends()]);
      const cid = activeConvRef.current;
      if (cid && !document.hidden) {
        await syncIncremental(cid, true);
      }
    };
    const onVis = () => {
      if (!document.hidden) syncNow();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', syncNow);
    window.addEventListener('online', syncNow);
    const interval = window.setInterval(() => {
      if (!document.hidden) {
        void refreshConversations();
        void refreshFriends();
      }
    }, 25000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', syncNow);
      window.removeEventListener('online', syncNow);
      window.clearInterval(interval);
    };
  }, [screen, refreshConversations, refreshFriends, syncIncremental]);

  // 原生后台服务凭证同步：token 刷新/重新登录时同步给原生轮询器；退出登录清空原生凭证与角标
  useEffect(() => {
    if (!isNativeAndroid || !backend || backend.mode !== 'supabase' || screen !== 'main') return;
    const client = (backend as SupabaseBackend).client;
    const sub = client.auth.onAuthStateChange((event) => {
      if (event === 'TOKEN_REFRESHED' || event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        syncNativeAuthFromBackend(backend).catch(() => undefined);
      } else if (event === 'SIGNED_OUT') {
        clearNativeAuthAndNotifications().catch(() => undefined);
      }
    });
    return () => sub.data.subscription.unsubscribe();
  }, [backend, screen]);

  // 同步「当前正在查看的会话」给原生通知器：正在看的会话不弹横幅，其他会话照常提醒
  useEffect(() => {
    if (!isNativeAndroid) return;
    const syncViewing = () => {
      const viewing = screenRef.current === 'main' && !document.hidden ? (activeConvRef.current || '') : '';
      setNativeActiveConversation(viewing);
    };
    syncViewing();
    document.addEventListener('visibilitychange', syncViewing);
    return () => {
      document.removeEventListener('visibilitychange', syncViewing);
      setNativeActiveConversation('');
    };
  }, [activeConvId, screen]);

  // Notification taps
  useEffect(() => {
    const handler = (e: Event) => {
      const id = (e as CustomEvent).detail as string;
      if (id) openConversationById(id);
    };
    window.addEventListener('chat:open-conversation', handler);
    const nativeHandlePromise = addNotificationTapListener((id) => openConversationById(id));
    return () => {
      window.removeEventListener('chat:open-conversation', handler);
      nativeHandlePromise?.then((h) => h.remove());
    };
  }, [openConversationById]);

  const displayedConversations = useMemo(
    () =>
      conversations.map((c) => ({
        ...c,
        peerOnline: c.peerId ? onlineIds.has(c.peerId) : undefined,
      })),
    [conversations, onlineIds],
  );

  const activeConversation = displayedConversations.find((c) => c.id === activeConvId);
  // 只渲染属于当前会话的消息，杜绝跨会话串屏
  const activeMessages = useMemo(
    () => (activeConvId ? messages.filter((m) => m.conversation_id === activeConvId) : []),
    [messages, activeConvId],
  );
  const myId = backend?.getCurrentUserId() || 'demo-me';

  const handleDraftSave = useCallback((convId: string, text: string) => {
    draftsRef.current[convId] = text;
    const uid = backendRef.current?.getCurrentUserId() || myProfileRef.current?.id || 'anon';
    try {
      const key = `${DRAFT_PREFIX}${uid}:${convId}`;
      if (text) localStorage.setItem(key, text);
      else localStorage.removeItem(key);
    } catch {
      // ignore
    }
    window.clearTimeout(draftDebounceRef.current);
    draftDebounceRef.current = window.setTimeout(() => {
      setDrafts({ ...draftsRef.current });
    }, 350);
  }, []);

  const handleSelectConversation = async (id: string) => {
    setActiveConvId(id);
    activeConvRef.current = id;
    setTab('chats');
    markReadLocally(id);
    markNativeConversationRead(id, convsRef.current.reduce((acc, c) => acc + (c.id === id || c.muted ? 0 : c.unreadCount), 0));
    setMessages([]);
    setHasMoreBefore(false);
    if (!backend) return;
    await loadActiveMessages(id, true);
    await refreshConversations();
  };

  const handleLoadOlder = useCallback(async (): Promise<number> => {
    const b = backendRef.current;
    const cid = activeConvRef.current;
    if (!b || !cid || !b.loadMessagesBefore) return 0;
    const list = messagesRef.current.filter((m) => m.conversation_id === cid);
    if (list.length === 0) return 0;
    const earliest = list.reduce((acc, m) => (m.created_at < acc ? m.created_at : acc), list[0].created_at);
    try {
      const older = await b.loadMessagesBefore(cid, earliest, 60);
      if (older.length === 0) {
        setHasMoreBefore(false);
        return 0;
      }
      setMessages((prev) => {
        const map = new Map<string, MessageItem>();
        for (const m of prev) if (m.conversation_id === cid) map.set(m.id, m);
        for (const m of older) if (!map.has(m.id)) map.set(m.id, m);
        return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
      });
      if (older.length < 60) setHasMoreBefore(false);
      return older.length;
    } catch (e: any) {
      showToast(e?.message || '加载更早消息失败');
      return 0;
    }
  }, [showToast]);

  const handleJumpToMessage = useCallback(async (targetId: string, convId?: string) => {
    const b = backendRef.current;
    if (!b) return;
    const targetConv = convId || activeConvRef.current;
    if (!targetConv) return;
    const switching = targetConv !== activeConvRef.current;
    if (switching) {
      activeConvRef.current = targetConv;
      setActiveConvId(targetConv);
      setTab('chats');
      setMessages([]);
      markReadLocally(targetConv);
    }
    const alreadyLoaded = !switching && messagesRef.current.some((m) => m.id === targetId);
    if (!alreadyLoaded) {
      try {
        if (b.loadMessagesAround) {
          const around = await b.loadMessagesAround(targetConv, targetId);
          if (!around.some((m) => m.id === targetId)) {
            showToast('原消息不存在、已被清除或不可见');
            return;
          }
          setMessages((prev) => {
            const map = new Map<string, MessageItem>();
            for (const m of prev) if (m.conversation_id === targetConv) map.set(m.id, m);
            for (const m of around) map.set(m.id, m);
            return Array.from(map.values()).sort((a, b) => a.created_at.localeCompare(b.created_at));
          });
          setHasMoreBefore(true);
        } else {
          await loadActiveMessages(targetConv, true);
        }
      } catch (e: any) {
        showToast(e?.message || '定位原消息失败');
        return;
      }
    }
    markReadLocally(targetConv);
    b.markRead(targetConv).catch(() => undefined);
    refreshConversations();
    setScrollTarget({ id: targetId, nonce: Date.now() });
  }, [loadActiveMessages, markReadLocally, refreshConversations, showToast]);

  const handleRemoveMember = useCallback((userId: string) => {
    const cid = activeConvRef.current;
    if (!backendRef.current || !cid || !backendRef.current.removeGroupMember) return;
    const target = activeConvMembers.find((m) => m.id === userId);
    setConfirmCfg({
      title: '将该成员移出群聊？',
      subtitle: target ? `${target.remark || target.username} 将退出本群，无法再查看群内消息。` : undefined,
      confirmText: '移出群聊',
      danger: true,
      action: async () => {
        await backendRef.current!.removeGroupMember!(cid, userId);
        const members = (await backendRef.current!.listConversationMembers?.(cid)) || [];
        setActiveConvMembers(members);
        await refreshConversations();
        showToast('已移出群聊');
      },
    });
  }, [activeConvMembers, refreshConversations, showToast]);

  const handleSend = async (content: string, replyToId?: string | null) => {
    if (!backend || !activeConvId) return;
    try {
      const msg = await backend.sendMessage(activeConvId, content, replyToId);
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg].sort((a, b) => a.created_at.localeCompare(b.created_at))));
      handleDraftSave(activeConvId, '');
      scheduleConversationsRefresh();
    } catch (e: any) {
      showToast(e?.message || '发送失败，请检查网络连接');
      throw e;
    }
  };

  const handleSendFile = async (file: File, kind: 'image' | 'file' | 'audio', replyToId?: string | null, transcript?: string) => {
    if (!backend || !activeConvId) return;
    try {
      const msg = await backend.sendAttachment(activeConvId, file, kind, replyToId, transcript);
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg].sort((a, b) => a.created_at.localeCompare(b.created_at))));
      scheduleConversationsRefresh();
      showToast(kind === 'image' ? '图片已发送' : kind === 'audio' ? '语音已发送' : '文件已发送');
    } catch (e: any) {
      showToast(e?.message || '文件发送失败');
      throw e;
    }
  };

  const handleSaveTranscript = async (msgId: string, text: string) => {
    if (!backend?.setAudioTranscript) return;
    await backend.setAudioTranscript(msgId, text);
    setMessages((prev) => prev.map((m) => (m.id === msgId ? { ...m, content: text.slice(0, 400) } : m)));
  };

  const handleRecallMessage = async (messageId: string) => {
    if (!backend) return;
    try {
      await backend.recallMessage(messageId);
      setMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, recalled: true, content: '', attachment_url: null } : m)));
      await refreshConversations();
      showToast('消息已撤回');
    } catch (e: any) {
      showToast(e?.message || '撤回失败（超过 2 分钟的消息不可撤回）');
    }
  };

  const handleToggleReaction = async (messageId: string, emoji: string) => {
    if (!backend) return;
    try {
      await backend.toggleReaction(messageId, emoji);
      // 本地立即响应，随后 Realtime 再对齐全员
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== messageId) return m;
          const reactions = [...(m.reactions || [])];
          const prevIdx = reactions.findIndex((r) => r.userIds.includes(myId));
          if (prevIdx >= 0) {
            const sameEmoji = reactions[prevIdx].emoji === emoji;
            reactions.splice(prevIdx, 1);
            if (!sameEmoji) {
              const target = reactions.find((r) => r.emoji === emoji);
              if (target) target.userIds = [...target.userIds, myId];
              else reactions.push({ emoji, userIds: [myId] });
            }
          } else {
            const target = reactions.find((r) => r.emoji === emoji);
            if (target) target.userIds = [...target.userIds, myId];
            else reactions.push({ emoji, userIds: [myId] });
          }
          return { ...m, reactions };
        }),
      );
    } catch (e: any) {
      showToast(e?.message || '表情回应失败');
    }
  };

  const handleOpenDirect = async (peerId: string) => {
    if (!backend) return;
    if (backend.mode !== 'demo' && !friendData.friendIds.includes(peerId)) {
      showToast('你们还不是好友，先加好友才能发消息');
      return;
    }
    try {
      const convId = await backend.openDirectChat(peerId);
      await refreshConversations();
      await handleSelectConversation(convId);
    } catch (e: any) {
      showToast(e?.message || '无法发起私聊');
    }
  };

  const handleUpdateUsername = async (name: string) => {
    if (!backend) return;
    const next = name.trim().slice(0, 24);
    if (!next) {
      showToast('用户名不能为空');
      return;
    }
    if (next === myProfile?.username) return;
    try {
      const updated = await backend.updateMyProfile({ username: next });
      setMyProfile(updated);
      await Promise.all([refreshProfiles(), refreshConversations()]);
      showToast('用户名已修改');
    } catch (e: any) {
      showToast(e?.message || '修改用户名失败');
    }
  };

  const searchUsersCb = useCallback((q: string) => {
    const b = backendRef.current;
    if (!b) return Promise.resolve([]);
    if (b.searchUsers) return b.searchUsers(q);
    const needle = q.trim().toLowerCase();
    if (!needle) return Promise.resolve([]);
    return Promise.resolve(
      profiles.filter((p) => p.id !== b.getCurrentUserId() && (p.username.toLowerCase().includes(needle) || (p.bio || '').toLowerCase().includes(needle))),
    );
  }, [profiles]);

  const handleOpenConvMenu = useCallback((conv: ConversationItem, x: number, y: number) => {
    setConvMenu({ x, y, conv });
  }, []);

  const handleConvMenuAction = async (action: ConvMenuAction) => {
    if (!backend || !convMenu) return;
    const conv = convMenu.conv;
    try {
      if (action === 'pin') {
        const nextPinned = !conv.pinned;
        convLoadSeqRef.current += 1;
        setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, pinned: nextPinned } : c)));
        try {
          await backend.updateConversationSettings(conv.id, { pinned: nextPinned });
        } catch (err) {
          setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, pinned: !nextPinned } : c)));
          throw err;
        }
        showToast(nextPinned ? '已置顶会话' : '已取消置顶');
      } else if (action === 'mute') {
        const nextMuted = !conv.muted;
        convLoadSeqRef.current += 1;
        setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, muted: nextMuted } : c)));
        try {
          await backend.updateConversationSettings(conv.id, { muted: nextMuted });
        } catch (err) {
          setConversations((prev) => prev.map((c) => (c.id === conv.id ? { ...c, muted: !nextMuted } : c)));
          throw err;
        }
        showToast(nextMuted ? '已开启消息免打扰（不弹通知提醒）' : '已取消消息免打扰');
      } else if (action === 'read') {
        markReadLocally(conv.id);
        await backend.markRead(conv.id);
      } else if (action === 'unread') {
        const lastMs = conv.lastMessage ? new Date(conv.lastMessage.created_at).getTime() : Date.now();
        localReadAtRef.current.delete(conv.id);
        await backend.updateConversationSettings(conv.id, { lastReadAt: new Date(lastMs - 1).toISOString() });
      } else if (action === 'remark' && conv.peerId) {
        const prof = profiles.find((p) => p.id === conv.peerId);
        setPromptCfg({
          kind: 'remark',
          peerId: conv.peerId,
          title: `修改备注（${prof?.username || conv.peerUsername || conv.name}）`,
          subtitle: '备注名只有你自己可见，留空保存则恢复对方昵称',
          initial: prof?.remark || '',
          maxLength: 24,
        });
        return;
      } else if (action === 'delete') {
        setConfirmCfg({
          title: '删除该会话？',
          subtitle: '只会从你的列表中移除，不会删除对方的聊天记录；对方再发新消息时会话会重新出现。',
          confirmText: '删除会话',
          danger: true,
          action: async () => {
            convLoadSeqRef.current += 1;
            setConversations((prev) => prev.filter((c) => c.id !== conv.id));
            await backend.updateConversationSettings(conv.id, { clearedAt: new Date().toISOString() });
            if (activeConvRef.current === conv.id) {
              activeConvRef.current = null;
              setActiveConvId(null);
              setMessages([]);
              setHasMoreBefore(false);
              if (!desktopLayout) setTab('chats');
            }
            showToast('已删除会话');
          },
        });
        return;
      }
      await refreshConversations();
    } catch (e: any) {
      showToast(e?.message || '操作失败');
    }
  };

  const requestLeaveGroup = useCallback((convId: string) => {
    const target = convsRef.current.find((c) => c.id === convId);
    const isOwner = target?.ownerId === myProfileRef.current?.id;
    setConfirmCfg({
      title: isOwner ? '确定解散该群聊吗？' : '确定退出该群聊吗？',
      subtitle: isOwner ? '群内所有成员和消息都会被移除。' : '退出后将不再接收该群的新消息。',
      confirmText: isOwner ? '解散群聊' : '退出群聊',
      danger: true,
      action: async () => {
        if (!backendRef.current) return;
        await backendRef.current.leaveGroup(convId);
        setGroupDetailOpen(false);
        if (activeConvRef.current === convId) {
          activeConvRef.current = null;
          setActiveConvId(null);
          setMessages([]);
          setHasMoreBefore(false);
        }
        await refreshConversations();
        showToast(isOwner ? '群聊已解散' : '已退出群聊');
      },
    });
  }, [refreshConversations, showToast]);

  const handleSignOut = async () => {
    if (!backend) return;
    // 先给退出请求最多 3 秒，随后无条件切回登录页，避免注销接口慢导致界面卡死
    await Promise.race([backend.signOut(), new Promise((r) => setTimeout(r, 3000))]);
    localReadAtRef.current.clear();
    activeConvRef.current = null;
    convLoadSeqRef.current += 1;
    draftsRef.current = {};
    setDrafts({});
    setHasMoreBefore(false);
    setConversations([]);
    setMessages([]);
    setActiveConvId(null);
    setProfiles([]);
    setMyProfile(null);
    setFriendData({ incoming: [], outgoing: [], friendIds: [] });
    setProfileCardUser(null);
    clearNativeAuthAndNotifications().catch(() => undefined);
    setScreen('auth');
  };

  const handleEnterFromLanding = useCallback(() => {
    setShowLanding(false);
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('app', '1');
      window.history.replaceState(window.history.state, '', url.toString());
    } catch { /* ignore */ }
  }, []);

  const handleBackToLanding = useCallback(() => {
    setShowLanding(true);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('app');
      window.history.replaceState(window.history.state, '', url.toString());
    } catch { /* ignore */ }
  }, []);

  const openConfigScreen = () => {
    setDemoMode(false);
    setScreen('setup');
  };

  const handleReplayOnboarding = () => {
    localStorage.removeItem(ONBOARDING_KEY);
    setScreen('onboarding');
  };

  const searchMessagesCb = useCallback((q: string) => {
    const b = backendRef.current;
    return b ? b.searchMessages(q) : Promise.resolve([]);
  }, []);
  const clearScrollTarget = useCallback(() => setScrollTarget(null), []);
  const jumpToMessageProp = useCallback((msgId: string, convId?: string) => {
    handleJumpToMessage(msgId, convId).catch((e) => showToast(e?.message || '定位失败'));
  }, [handleJumpToMessage, showToast]);

  const totalUnread = useMemo(
    () => conversations.reduce((acc, c) => acc + (c.muted ? 0 : c.unreadCount), 0),
    [conversations],
  );
  useEffect(() => {
    if (screen !== 'main') {
      document.title = 'Chat · 聊得简单，也聊得高级';
      return;
    }
    document.title = totalUnread > 0 ? `(${totalUnread > 99 ? '99+' : totalUnread}) Chat` : 'Chat';
    if (isNativeAndroid) setNativeBadgeCount(totalUnread);
  }, [totalUnread, screen]);

  // 桌面端自动打开最相关的会话
  useEffect(() => {
    if (!desktopLayout || screen !== 'main' || tab === 'me' || tab === 'live' || activeConvId || conversations.length === 0) return;
    if (activeConvRef.current) return;
    const target = conversations.find((c) => c.type === 'group') || conversations[0];
    const id = target.id;
    activeConvRef.current = id;
    setActiveConvId(id);
    setTab('chats');
    markReadLocally(id);
    loadActiveMessages(id, true).then(() => refreshConversations()).catch(() => undefined);
  }, [desktopLayout, screen, tab, activeConvId, conversations, markReadLocally, loadActiveMessages, refreshConversations]);

  if (screen === 'loading') {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-md-surface">
        <span className="h-8 w-8 animate-spin rounded-full border-[3px] border-md-sel border-t-md-primary" />
        <p className="mt-3 text-xs text-md-secondary">正在初始化 Chat…</p>
      </div>
    );
  }

  if (screen === 'onboarding') {
    return (
      <>
        <OnboardingPage
          onFinish={() => {
            const cfg = getStoredConfig();
            setConfig(cfg);
            if (isDemoMode() && !cfg) {
              setupBackendSession(new DemoBackend()).catch(() => setScreen('setup'));
              return;
            }
            if (cfg) {
              const b = new SupabaseBackend(cfg);
              b.restoreSession().then((u) => {
                if (u) setupBackendSession(b).catch(() => setScreen('auth'));
                else {
                  backendRef.current = b;
                  setBackend(b);
                  setScreen('auth');
                }
              });
              return;
            }
            setScreen('setup');
          }}
        />
        {toast && <Toast msg={toast} />}
      </>
    );
  }

  if (screen === 'setup') {
    return (
      <>
        <SupabaseSetupPage
          initialConfig={config || getStoredConfig()}
          onConnected={async (cfg) => {
            setConfig(cfg);
            setDemoMode(false);
            const b = new SupabaseBackend(cfg);
            backendRef.current = b;
            setBackend(b);
            const u = await b.restoreSession();
            if (u) await setupBackendSession(b);
            else setScreen('auth');
          }}
          onEnterDemo={async () => {
            setConfig(null);
            await setupBackendSession(new DemoBackend());
          }}
        />
        {toast && <Toast msg={toast} />}
      </>
    );
  }

  if (screen === 'auth' && backend) {
    if (showLanding && !isNativeAndroid && backend.mode !== 'demo') {
      return (
        <>
          <LandingPage appVersion={APP_VERSION} onEnterApp={handleEnterFromLanding} />
          {toast && <Toast msg={toast} />}
        </>
      );
    }
    return (
      <>
        <AuthPage
          backend={backend}
          onAuthed={async () => { await setupBackendSession(backend).catch((e) => showToast(e?.message || '初始化失败，请确认已运行建表 SQL')); if (backendRef.current) applyPendingInviteIfNeeded(backendRef.current).catch(() => undefined); }}
          onOpenConfig={openConfigScreen}
          onBackHome={!isNativeAndroid && backend.mode !== 'demo' ? handleBackToLanding : undefined}
          appVersion={APP_VERSION}
        />
        {toast && <Toast msg={toast} />}
      </>
    );
  }

  if (!backend || !myProfile) {
    return (
      <div className="flex h-full items-center justify-center bg-md-surface">
        <span className="h-8 w-8 animate-spin rounded-full border-[3px] border-md-sel border-t-md-primary" />
      </div>
    );
  }

  const pendingFriendCount = friendData.incoming.filter((r) => r.status === 'pending').length;
  const isDesktop = desktopLayout;

  const openUserProfile = (u: UserProfile | { id: string; username?: string; avatar_url?: string | null }) => {
    const fromList = profiles.find((p) => p.id === u.id);
    if (fromList) {
      setProfileCardUser(fromList);
      return;
    }
    setProfileCardUser({
      id: u.id,
      username: u.username || '好友',
      bio: '',
      avatar_color: '#0B57D0',
      avatar_url: u.avatar_url ?? null,
    });
  };

  const sharedProfileProps = {
    profile: myProfile,
    email: backend.getCurrentUserEmail(),
    backend,
    isDemo: backend.mode === 'demo',
    themeMode,
    onChangeTheme: setThemeMode,
    onProfileUpdated: (p: UserProfile) => {
      setMyProfile(p);
      refreshProfiles();
      refreshConversations();
    },
    onSignOut: handleSignOut,
    onOpenConfig: openConfigScreen,
    onReplayOnboarding: handleReplayOnboarding,
    onChangePassword: backend.mode === 'demo' ? undefined : () => setPasswordOpen(true),
    onToast: showToast,
    onOpenDirect: handleOpenDirect,
    appVersion: APP_VERSION,
  };

  // 各端共用的回调集合
  const chatActions = {
    onSend: handleSend,
    onSendFile: handleSendFile,
    onRecall: handleRecallMessage,
    onToggleReaction: handleToggleReaction,
    onCopyText: (text: string) => {
      navigator.clipboard?.writeText(text).then(() => showToast('已复制')).catch(() => showToast('复制失败'));
    },
    onOpenImage: (url: string, name?: string) => setLightbox({ url, name }),
    onSaveTranscript: handleSaveTranscript,
    onDraftChange: handleDraftSave,
    onToast: showToast,
    onOpenGroupDetail: () => setGroupDetailOpen(true),
    onOpenUserProfile: openUserProfile,
    onVoiceCall: startVoiceCall,
  };

  const modals = (
    <>
      <ProfileCardModal
        open={!!profileCardUser}
        onClose={() => setProfileCardUser(null)}
        user={profileCardUser ? profiles.find((p) => p.id === profileCardUser.id) || profileCardUser : null}
        myId={myId}
        online={profileCardUser ? onlineIds.has(profileCardUser.id) : false}
        isFriend={profileCardUser ? friendData.friendIds.includes(profileCardUser.id) : false}
        pendingSent={profileCardUser ? friendData.outgoing.some((r) => r.addressee_id === profileCardUser.id && r.status === 'pending') : false}
        incomingReqId={
          profileCardUser
            ? friendData.incoming.find((r) => r.requester_id === profileCardUser.id && r.status === 'pending')?.id || null
            : null
        }
        onOpenDirect={(pid) => handleOpenDirect(pid)}
        onSetRemark={async (pid, remark) => {
          await backend.setRemark(pid, remark);
          await refreshProfiles();
          await refreshConversations();
        }}
        myUsername={myProfile.username}
        onAddFriend={async (pid, verifyMsg) => {
          const result = await backend.sendFriendRequest(pid, verifyMsg?.trim() || `我是${myProfile.username}`);
          await refreshFriends();
          showToast(result === 'accepted' ? '对方已先申请，你们已成为好友' : '好友申请已发送');
        }}
        onDeleteFriend={async (pid) => {
          await backend.deleteFriend(pid);
          await refreshFriends();
        }}
        onAcceptRequest={async (reqId) => {
          await backend.respondFriendRequest(reqId, true);
          await refreshFriends();
          await refreshConversations();
        }}
        onToast={showToast}
      />

      <FriendRequestsModal
        open={friendReqOpen}
        onClose={() => setFriendReqOpen(false)}
        incoming={friendData.incoming}
        outgoing={friendData.outgoing}
        onRespond={async (reqId, accept) => {
          try {
            await backend.respondFriendRequest(reqId, accept);
            await refreshFriends();
            await refreshConversations();
            showToast(accept ? '已同意，你们已成为好友' : '已拒绝该申请');
          } catch (e: any) {
            showToast(e?.message || '操作失败');
          }
        }}
        onOpenDirect={(pid) => handleOpenDirect(pid)}
        onToast={showToast}
      />

      <GroupMembersPickerModal
        open={groupPickerMode !== null}
        mode={groupPickerMode || 'create'}
        profiles={profiles}
        myId={myId}
        excludeIds={groupPickerMode === 'invite' ? activeConvMembers.map((m) => m.id) : []}
        onClose={() => setGroupPickerMode(null)}
        onSubmit={async (name, memberIds) => {
          if (groupPickerMode === 'create') {
            const cid = await backend.createGroup(name, memberIds);
            await refreshConversations();
            await handleSelectConversation(cid);
            showToast('群聊已创建');
          } else if (groupPickerMode === 'invite' && activeConvId) {
            await backend.inviteGroupMembers(activeConvId, memberIds);
            const members = (await backend.listConversationMembers?.(activeConvId)) || [];
            setActiveConvMembers(members);
            await refreshConversations();
            showToast(`已邀请 ${memberIds.length} 位成员（新成员将自动看到群聊）`);
          }
        }}
        onToast={showToast}
      />

      <TextPromptModal
        open={!!promptCfg}
        onClose={() => setPromptCfg(null)}
        title={promptCfg?.title || ''}
        subtitle={promptCfg?.subtitle}
        initialValue={promptCfg?.initial || ''}
        multiline={promptCfg?.multiline}
        maxLength={promptCfg?.maxLength || 40}
        placeholder={promptCfg?.kind === 'remark' ? '输入备注名（留空恢复昵称）' : promptCfg?.kind === 'announcement' ? '输入群公告内容' : promptCfg?.kind === 'username' ? '输入新的用户名' : '请输入名称'}
        onSubmit={async (val) => {
          try {
            if (!promptCfg) return;
            if (promptCfg.kind === 'username') {
              await handleUpdateUsername(val);
            } else if (promptCfg.kind === 'remark' && promptCfg.peerId) {
              await backend.setRemark(promptCfg.peerId, val);
              await refreshProfiles();
              await refreshConversations();
              showToast(val.trim() ? '备注已更新' : '已恢复对方昵称');
            } else if (promptCfg.kind === 'groupName' && promptCfg.convId) {
              await backend.updateGroupInfo(promptCfg.convId, { name: val.trim() });
              await refreshConversations();
              showToast('群名称已修改');
            } else if (promptCfg.kind === 'announcement' && promptCfg.convId) {
              await backend.updateGroupInfo(promptCfg.convId, { announcement: val.trim() });
              await refreshConversations();
              showToast('群公告已更新');
            }
          } catch (e: any) {
            showToast(e?.message || '保存失败');
            throw e;
          }
        }}
      />

      <ChangePasswordModal
        open={passwordOpen}
        onClose={() => setPasswordOpen(false)}
        onSubmit={(pwd) => backend.changePassword(pwd)}
        onToast={showToast}
      />

      <ImageLightbox url={lightbox?.url || null} name={lightbox?.name} onClose={() => setLightbox(null)} />

      <ConfirmDialog
        open={!!confirmCfg}
        onClose={() => setConfirmCfg(null)}
        title={confirmCfg?.title || ''}
        subtitle={confirmCfg?.subtitle}
        confirmText={confirmCfg?.confirmText}
        danger={confirmCfg?.danger}
        onConfirm={async () => {
          if (confirmCfg) await confirmCfg.action();
        }}
      />

      <ConversationMenu
        x={convMenu?.x || 0}
        y={convMenu?.y || 0}
        conv={convMenu ? displayedConversations.find((c) => c.id === convMenu.conv.id) || convMenu.conv : null}
        onClose={() => setConvMenu(null)}
        onAction={handleConvMenuAction}
      />

      {/* 移动端群资料弹窗（桌面端直接显示在右侧面板中） */}
      <Modal open={groupDetailOpen && !isDesktop && activeConversation?.type === 'group'} onClose={() => setGroupDetailOpen(false)} title="群聊资料" maxWidthClass="max-w-md">
        {activeConversation?.type === 'group' && (
          <GroupDetailPanel
            conv={activeConversation}
            members={activeConvMembers}
            onlineIds={onlineIds}
            myId={myId}
            onRemoveMember={handleRemoveMember}
            onOpenMember={(uid) => {
              setGroupDetailOpen(false);
              handleOpenDirect(uid);
            }}
            onProfileMember={(m) => openUserProfile(m)}
            onEditName={() =>
              setPromptCfg({
                kind: 'groupName',
                convId: activeConversation.id,
                title: '修改群名称',
                initial: activeConversation.name,
                maxLength: 40,
              })
            }
            onEditAnnouncement={() =>
              setPromptCfg({
                kind: 'announcement',
                convId: activeConversation.id,
                title: '编辑群公告',
                initial: activeConversation.announcement || '',
                multiline: true,
                maxLength: 500,
              })
            }
            onInvite={() => {
              setGroupDetailOpen(false);
              setGroupPickerMode('invite');
            }}
            onLeave={() => requestLeaveGroup(activeConversation.id)}
          />
        )}
      </Modal>
    </>
  );

  const callOverlay = (
    <CallOverlay
      call={voiceCall.call}
      myName={myProfile.username}
      onAccept={() => { void voiceCall.acceptCall(); }}
      onReject={voiceCall.rejectCall}
      onHangUp={voiceCall.hangUp}
      onToggleMute={voiceCall.toggleMute}
    />
  );

  if (isDesktop) {
    return (
      <>
        <DesktopWeb
          backend={backend}
          conversations={displayedConversations}
          activeConvId={activeConvId}
          activeConversation={activeConversation}
          messages={activeMessages}
          profiles={profiles}
          onlineIds={onlineIds}
          myProfile={myProfile}
          myId={myId}
          email={backend.getCurrentUserEmail()}
          isDemo={backend.mode === 'demo'}
          themeMode={themeMode}
          tab={tab}
          onChangeTab={setTab}
          onSelectConversation={handleSelectConversation}
          onOpenDirect={handleOpenDirect}
          onSearchUsers={searchUsersCb}
          onUpdateUsername={() => {
            setPromptCfg({
              kind: 'username',
              title: '修改用户名',
              subtitle: '好友会看到你的新用户名（最多 24 字）',
              initial: myProfile.username,
              maxLength: 24,
            });
          }}
          drafts={drafts}
          friendIds={friendData.friendIds}
          pendingFriendCount={pendingFriendCount}
          activeConvMembers={activeConvMembers}
          onOpenConvMenu={handleOpenConvMenu}
          onOpenFriendRequests={() => setFriendReqOpen(true)}
          onOpenGroupPicker={(mode) => setGroupPickerMode(mode)}
          onEditRemark={(peerId) => {
            const prof = profiles.find((p) => p.id === peerId);
            setPromptCfg({
              kind: 'remark',
              peerId,
              title: `修改备注（${prof?.username || '好友'}）`,
              subtitle: '备注名只有你自己可见，留空保存则恢复对方昵称',
              initial: prof?.remark || '',
              maxLength: 24,
            });
          }}
          onEditGroupName={() =>
            activeConversation &&
            setPromptCfg({
              kind: 'groupName',
              convId: activeConversation.id,
              title: '修改群名称',
              initial: activeConversation.name,
              maxLength: 40,
            })
          }
          onEditGroupAnnouncement={() =>
            activeConversation &&
            setPromptCfg({
              kind: 'announcement',
              convId: activeConversation.id,
              title: '编辑群公告',
              initial: activeConversation.announcement || '',
              multiline: true,
              maxLength: 500,
            })
          }
          onLeaveGroup={() => {
            if (activeConversation && activeConversation.type === 'group') requestLeaveGroup(activeConversation.id);
          }}
          onRemoveMember={handleRemoveMember}
          onSearchMessages={searchMessagesCb}
          hasMoreBefore={hasMoreBefore}
          onLoadOlder={handleLoadOlder}
          scrollTarget={scrollTarget}
          onClearScrollTarget={clearScrollTarget}
          onJumpToMessage={jumpToMessageProp}
          realtimeOk={realtimeOk}
          appVersion={APP_VERSION}
          onProfileUpdated={sharedProfileProps.onProfileUpdated}
          onSignOut={handleSignOut}
          onOpenConfig={openConfigScreen}
          onReplayOnboarding={handleReplayOnboarding}
          onChangeTheme={setThemeMode}
          onChangePassword={sharedProfileProps.onChangePassword}
          {...chatActions}
        />
        {modals}
        {callOverlay}
        {toast && <Toast msg={toast} />}
      </>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-md-bg text-md-on-surface">
      {tab === 'chats' && activeConvId ? (
        <div className="flex h-full w-full flex-col bg-md-surface">
          <ChatRoomPane
            conversation={activeConversation}
            messages={activeMessages}
            myId={myId}
            online={activeConversation?.peerOnline || false}
            onBack={() => {
              setActiveConvId(null);
              activeConvRef.current = null;
            }}
            isDesktop={false}
            onOpenContacts={() => setTab('contacts')}
            hasMoreBefore={hasMoreBefore}
            onLoadOlder={handleLoadOlder}
            scrollTarget={scrollTarget}
            onClearScrollTarget={clearScrollTarget}
            onJumpToMessage={jumpToMessageProp}
            {...chatActions}
          />
        </div>
      ) : (
        <div className="flex h-full w-full flex-col bg-md-bg">
          <div className="min-h-0 flex-1">
            {tab === 'chats' && (
              <ConversationsPane
                conversations={displayedConversations}
                activeConvId={activeConvId}
                myId={myId}
                isDemo={backend.mode === 'demo'}
                themeMode={themeMode}
                onToggleTheme={() => setThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
                onSelect={(id) => {
                  if (tab !== 'chats') setTab('chats');
                  handleSelectConversation(id);
                }}
                onSwitchTab={(t) => setTab(t)}
                isDesktop={false}
                drafts={drafts}
                onOpenConvMenu={handleOpenConvMenu}
                onCreateGroup={() => setGroupPickerMode('create')}
              />
            )}
            {tab === 'contacts' && (
              <ContactsPane
                backend={backend}
                myEmail={backend.getCurrentUserEmail()}
                profiles={profiles}
                onlineIds={onlineIds}
                myId={myId}
                onOpenDirect={handleOpenDirect}
                friendIds={friendData.friendIds}
                incomingReqMap={Object.fromEntries(friendData.incoming.filter((r) => r.status === 'pending').map((r) => [r.requester_id, r.id]))}
                pendingFriendCount={pendingFriendCount}
                onOpenFriendRequests={() => setFriendReqOpen(true)}
                onOpenUserProfile={openUserProfile}
                onSearchUsers={searchUsersCb}
                onAddFriend={async (pid) => {
                  try {
                    const result = await backend.sendFriendRequest(pid, `我是${myProfile.username}`);
                    await refreshFriends();
                    showToast(result === 'accepted' ? '对方已先申请，你们已成为好友' : '好友申请已发送');
                  } catch (e: any) {
                    showToast(e?.message || '发送申请失败');
                  }
                }}
              />
            )}
            {tab === 'live' && (
              <LiveChat />
            )}
            {tab === 'me' && (
              <ProfilePane
                {...sharedProfileProps}
                isDesktop={false}
              />
            )}
          </div>
          <TabBar tab={tab} onChange={setTab} unreadTotal={totalUnread} />
        </div>
      )}
      {modals}
      {callOverlay}
      {toast && <Toast msg={toast} />}
    </div>
  );
}

const Toast: React.FC<{ msg: string }> = ({ msg }) => (
  <div className="animate-fadeIn pointer-events-none fixed top-6 left-1/2 z-[70] w-[88%] max-w-sm -translate-x-1/2 rounded-xl bg-black/85 px-3.5 py-2.5 text-center text-xs leading-relaxed text-white dark:bg-white/90 dark:text-black">
    {msg}
  </div>
);
