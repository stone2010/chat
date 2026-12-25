import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationItem, FriendData, MessageItem, SupabaseConfig, UserProfile } from './lib/types';
import { formatMessagePreview } from './lib/types';
import { getStoredConfig, isDemoMode, setDemoMode } from './lib/supabaseClient';
import { DemoBackend, SupabaseBackend, type ChatBackend } from './lib/chatApi';
import {
  addNotificationTapListener,
  ensureNotificationChannels,
  isNativeAndroid,
  notifyNewMessage,
} from './lib/keepAlive';
import { OnboardingPage, ONBOARDING_KEY } from './pages/OnboardingPage';
import { SupabaseSetupPage } from './pages/SupabaseSetupPage';
import { AuthPage } from './pages/AuthPage';
import { DesktopWeb } from './components/DesktopWeb';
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

function readAllDrafts(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(DRAFT_PREFIX)) {
        const v = localStorage.getItem(k);
        if (v) out[k.slice(DRAFT_PREFIX.length)] = v;
      }
    }
  } catch {
    // ignore storage errors
  }
  return out;
}

interface PromptConfig {
  kind: 'remark' | 'groupName' | 'announcement';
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
  const [tab, setTab] = useState<TabKey>('chats');
  const [toast, setToast] = useState<string | null>(null);
  const desktopLayout = useIsDesktop(960);

  // 草稿（本地持久化）
  const draftsRef = useRef<Record<string, string>>(readAllDrafts());
  const [drafts, setDrafts] = useState<Record<string, string>>(draftsRef.current);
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

  const refreshProfiles = useCallback(async () => {
    const b = backendRef.current;
    if (!b) return;
    try {
      const list = await b.listProfiles();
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
      }
      if (mark) {
        const maxMsgMs = msgs.reduce((acc, m) => Math.max(acc, new Date(m.created_at).getTime()), 0);
        markReadLocally(convId, maxMsgMs + 1);
        await b.markRead(convId);
      }
    } catch (e) {
      console.warn('loadActiveMessages', e);
    }
  }, [markReadLocally]);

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
    await loadActiveMessages(convId, true);
    await refreshConversations();
  }, [refreshConversations, markReadLocally, loadActiveMessages]);

  const setupBackendSession = useCallback(async (b: ChatBackend) => {
    localReadAtRef.current.clear();
    backendRef.current = b;
    setBackend(b);
    const profile = await b.getMyProfile();
    setMyProfile(profile);
    setScreen('main');
    screenRef.current = 'main';
    await b.ensureLobbyJoined?.();
    await Promise.all([refreshConversations(), refreshProfiles(), refreshFriends()]);
  }, [refreshConversations, refreshProfiles, refreshFriends]);

  const runInit = useCallback(async () => {
    ensureNotificationChannels().catch(() => undefined);

    if (isNativeAndroid && localStorage.getItem(ONBOARDING_KEY) !== '1') {
      setScreen('onboarding');
      return;
    }

    const cfg = getStoredConfig();
    setConfig(cfg);
    if (isDemoMode() && !cfg) {
      await setupBackendSession(new DemoBackend());
      return;
    }
    if (cfg) {
      const b = new SupabaseBackend(cfg);
      try {
        const user = await b.restoreSession();
        if (user) {
          await setupBackendSession(b);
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
  }, [setupBackendSession]);

  useEffect(() => {
    runInit().catch((e) => {
      console.error(e);
      setScreen('setup');
    });
  }, [runInit]);

  // Realtime subscription when main screen active
  useEffect(() => {
    if (screen !== 'main' || !backend) return;
    const unsubscribe = backend.subscribe({
      onMessage: (msg) => {
        const myId = backend.getCurrentUserId();
        if (msg.conversation_id === activeConvRef.current) {
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg].sort((a, b) => a.created_at.localeCompare(b.created_at))));
          if (!document.hidden) {
            markReadLocally(msg.conversation_id, msg.created_at ? new Date(msg.created_at).getTime() + 1 : 0);
            // 后台标记已读即可，列表刷新统一走下方 200ms 防抖，避免每条消息触发两次列表同步
            backend.markRead(msg.conversation_id).catch(() => undefined);
          }
        }
        const conv = convsRef.current.find((c) => c.id === msg.conversation_id);
        const muted = !!conv?.muted;
        if (msg.sender_id !== myId && !muted && (document.hidden || msg.conversation_id !== activeConvRef.current)) {
          const title = conv && conv.type === 'group' ? `${msg.sender_name || '好友'} · ${conv.name}` : `${msg.sender_name || '好友'} · Chat`;
          notifyNewMessage(title, formatMessagePreview(msg) || '[消息]', msg.conversation_id).catch(() => undefined);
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
          b.loadMessages(cid).then((fresh) => {
            if (activeConvRef.current !== cid) return;
            const rMap = new Map(fresh.map((m) => [m.id, m.reactions || []]));
            setMessages((prev) => prev.map((m) => ({ ...m, reactions: rMap.get(m.id) || [] })));
          }).catch(() => undefined);
        }, 120);
      },
      onFriendEvent: () => {
        refreshFriends();
      },
      onGroupEvent: () => {
        scheduleConversationsRefresh();
        const cid = activeConvRef.current;
        if (cid) {
          backend.listConversationMembers?.(cid).then((m) => setActiveConvMembers(m)).catch(() => undefined);
        }
      },
      onDirectoryChange: () => {
        // 仅资料表/昵称头像/备注等目录信息变更时刷新联系人资料（低频事件，不与普通消息混用）
        window.clearTimeout(dirRefreshTimerRef.current);
        dirRefreshTimerRef.current = window.setTimeout(() => {
          refreshProfiles();
          scheduleConversationsRefresh();
        }, 300);
      },
      onPresenceChange: (ids) => setOnlineIds(ids),
      onSubscribed: () => {
        // WebSocket 订阅就绪后补拉一次当前会话，覆盖订阅握手期间漏掉的消息
        const cid = activeConvRef.current;
        if (cid) loadActiveMessages(cid, false);
        refreshConversations();
      },
    });
    return unsubscribe;
  }, [screen, backend, refreshConversations, scheduleConversationsRefresh, markReadLocally, refreshFriends, loadActiveMessages, refreshProfiles]);

  // 兜底轮询与回前台补拉：即使 Realtime 偶发断线或事件丢失，也能自动补齐
  const pollBusyRef = useRef(false);
  useEffect(() => {
    if (screen !== 'main' || !activeConvId) return;
    const sync = async () => {
      if (pollBusyRef.current || activeConvRef.current !== activeConvId) return;
      pollBusyRef.current = true;
      try {
        await loadActiveMessages(activeConvId, false);
      } finally {
        pollBusyRef.current = false;
      }
    };
    const timer = window.setInterval(sync, 6000);
    const onVis = () => {
      if (!document.hidden) sync();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [screen, activeConvId, loadActiveMessages]);

  // Active conversation members (used by group panel, profile cards, invite modal)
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
    const t = window.setInterval(load, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [activeConvId, backend]);

  // Resume / focus / online handlers
  useEffect(() => {
    if (screen !== 'main') return;
    const syncNow = async () => {
      const b = backendRef.current;
      if (!b) return;
      await refreshConversations();
      const cid = activeConvRef.current;
      if (cid && !document.hidden) {
        await loadActiveMessages(cid, true);
        await refreshConversations();
      }
    };
    const onVis = () => {
      if (!document.hidden) syncNow();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', syncNow);
    window.addEventListener('online', syncNow);
    const interval = window.setInterval(() => {
      if (!document.hidden) refreshConversations();
    }, 25000);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', syncNow);
      window.removeEventListener('online', syncNow);
      window.clearInterval(interval);
    };
  }, [screen, refreshConversations, loadActiveMessages]);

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
    try {
      if (text) localStorage.setItem(`${DRAFT_PREFIX}${convId}`, text);
      else localStorage.removeItem(`${DRAFT_PREFIX}${convId}`);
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
    setMessages([]);
    if (!backend) return;
    await loadActiveMessages(id, true);
    await refreshConversations();
  };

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

  const handleSendFile = async (file: File, kind: 'image' | 'file', replyToId?: string | null) => {
    if (!backend || !activeConvId) return;
    try {
      const msg = await backend.sendAttachment(activeConvId, file, kind, replyToId);
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg].sort((a, b) => a.created_at.localeCompare(b.created_at))));
      scheduleConversationsRefresh();
      showToast(kind === 'image' ? '图片已发送' : '文件已发送');
    } catch (e: any) {
      showToast(e?.message || '文件发送失败');
      throw e;
    }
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
    try {
      const convId = await backend.openDirectChat(peerId);
      await refreshConversations();
      await handleSelectConversation(convId);
    } catch (e: any) {
      showToast(e?.message || '无法发起私聊');
    }
  };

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
        if (!window.confirm('确定删除该会话吗？\n\n只会从你的列表中移除，不会删除对方的聊天记录；对方再发新消息时会话会重新出现。')) return;
        // 乐观移除：立即从本地列表隐藏该会话，并使所有在途的旧会话列表请求失效
        convLoadSeqRef.current += 1;
        setConversations((prev) => prev.filter((c) => c.id !== conv.id));
        await backend.updateConversationSettings(conv.id, { clearedAt: new Date().toISOString() });
        if (activeConvId === conv.id) {
          activeConvRef.current = null;
          setActiveConvId(null);
          setMessages([]);
          if (!desktopLayout) setTab('chats');
        }
        showToast('已删除会话');
      }
      await refreshConversations();
    } catch (e: any) {
      showToast(e?.message || '操作失败');
    }
  };

  const handleSignOut = async () => {
    if (!backend) return;
    await backend.signOut();
    localReadAtRef.current.clear();
    setConversations([]);
    setMessages([]);
    setActiveConvId(null);
    setMyProfile(null);
    setFriendData({ incoming: [], outgoing: [], friendIds: [] });
    setProfileCardUser(null);
    setScreen('auth');
  };

  const openConfigScreen = () => {
    setDemoMode(false);
    setScreen('setup');
  };

  const handleReplayOnboarding = () => {
    localStorage.removeItem(ONBOARDING_KEY);
    setScreen('onboarding');
  };

  // Desktop auto-open lobby / most relevant conversation
  useEffect(() => {
    if (!desktopLayout || screen !== 'main' || tab === 'me' || activeConvId || conversations.length === 0) return;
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
    return (
      <>
        <AuthPage
          backend={backend}
          onAuthed={() => setupBackendSession(backend).catch((e) => showToast(e?.message || '初始化失败，请确认已运行建表 SQL'))}
          onOpenConfig={openConfigScreen}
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

  const totalUnread = conversations.reduce((acc, c) => acc + c.unreadCount, 0);
  const pendingFriendCount = friendData.incoming.filter((r) => r.status === 'pending').length;
  const isDesktop = desktopLayout;
  const lobbyConv = displayedConversations.find((c) => c.type === 'group') || displayedConversations[0];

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
    onDraftChange: handleDraftSave,
    onToast: showToast,
    onOpenGroupDetail: () => setGroupDetailOpen(true),
    onOpenUserProfile: openUserProfile,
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
        onAddFriend={async (pid) => {
          await backend.sendFriendRequest(pid, `我是${myProfile.username}`);
          await refreshFriends();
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
        placeholder={promptCfg?.kind === 'remark' ? '输入备注名（留空恢复昵称）' : promptCfg?.kind === 'announcement' ? '输入群公告内容' : '请输入名称'}
        onSubmit={async (val) => {
          try {
            if (!promptCfg) return;
            if (promptCfg.kind === 'remark' && promptCfg.peerId) {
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
            onLeave={async () => {
              const isOwner = activeConversation.ownerId === myId;
              if (!window.confirm(isOwner ? '确定解散该群聊吗？群内所有成员和消息都会被移除。' : '确定退出该群聊吗？')) return;
              try {
                await backend.leaveGroup(activeConversation.id);
                setGroupDetailOpen(false);
                activeConvRef.current = null;
                setActiveConvId(null);
                setMessages([]);
                await refreshConversations();
                showToast(isOwner ? '群聊已解散' : '已退出群聊');
              } catch (e: any) {
                showToast(e?.message || '操作失败');
              }
            }}
          />
        )}
      </Modal>
    </>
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
          onRetryLobby={async () => {
            await backend.ensureLobbyJoined?.();
            await refreshConversations();
            if (lobbyConv) handleSelectConversation(lobbyConv.id);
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
          onLeaveGroup={async () => {
            if (!activeConversation || activeConversation.type !== 'group') return;
            const isOwner = activeConversation.ownerId === myId;
            if (!window.confirm(isOwner ? '确定解散该群聊吗？' : '确定退出该群聊吗？')) return;
            try {
              await backend.leaveGroup(activeConversation.id);
              activeConvRef.current = null;
              setActiveConvId(null);
              setMessages([]);
              await refreshConversations();
              showToast(isOwner ? '群聊已解散' : '已退出群聊');
            } catch (e: any) {
              showToast(e?.message || '操作失败');
            }
          }}
          onSearchMessages={(q) => backend.searchMessages(q)}
          onProfileUpdated={sharedProfileProps.onProfileUpdated}
          onSignOut={handleSignOut}
          onOpenConfig={openConfigScreen}
          onReplayOnboarding={handleReplayOnboarding}
          onChangeTheme={setThemeMode}
          onChangePassword={sharedProfileProps.onChangePassword}
          {...chatActions}
        />
        {modals}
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
            onSelectLobby={() => {
              if (lobbyConv) handleSelectConversation(lobbyConv.id);
            }}
            onOpenContacts={() => setTab('contacts')}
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
                profiles={profiles}
                onlineIds={onlineIds}
                myId={myId}
                onOpenDirect={handleOpenDirect}
                friendIds={friendData.friendIds}
                incomingReqMap={Object.fromEntries(friendData.incoming.filter((r) => r.status === 'pending').map((r) => [r.requester_id, r.id]))}
                pendingFriendCount={pendingFriendCount}
                onOpenFriendRequests={() => setFriendReqOpen(true)}
                onOpenUserProfile={openUserProfile}
                onAddFriend={async (pid) => {
                  try {
                    await backend.sendFriendRequest(pid, `我是${myProfile.username}`);
                    await refreshFriends();
                    showToast('好友申请已发送');
                  } catch (e: any) {
                    showToast(e?.message || '发送申请失败');
                  }
                }}
              />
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
      {toast && <Toast msg={toast} />}
    </div>
  );
}

const Toast: React.FC<{ msg: string }> = ({ msg }) => (
  <div className="animate-fadeIn pointer-events-none fixed top-6 left-1/2 z-[70] w-[88%] max-w-sm -translate-x-1/2 rounded-xl bg-black/85 px-3.5 py-2.5 text-center text-xs leading-relaxed text-white dark:bg-white/90 dark:text-black">
    {msg}
  </div>
);
