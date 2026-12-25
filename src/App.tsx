import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { ConversationItem, MessageItem, SupabaseConfig, UserProfile } from './lib/types';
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
import {
  ChatRoomPane,
  ContactsPane,
  ConversationsPane,
  ProfilePane,
  TabBar,
  type TabKey,
  type ThemeMode,
} from './components/ChatViews';

type Screen = 'loading' | 'onboarding' | 'setup' | 'auth' | 'main';

export function App() {
  const [screen, setScreen] = useState<Screen>('loading');
  const [backend, setBackend] = useState<ChatBackend | null>(null);
  const [config, setConfig] = useState<SupabaseConfig | null>(null);
  const [myProfile, setMyProfile] = useState<UserProfile | null>(null);
  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [profiles, setProfiles] = useState<UserProfile[]>([]);
  const [onlineIds, setOnlineIds] = useState<Set<string>>(new Set());
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<MessageItem[]>([]);
  const [tab, setTab] = useState<TabKey>('chats');
  const [toast, setToast] = useState<string | null>(null);

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => {
    const t = localStorage.getItem('chat_theme_v1') as ThemeMode | null;
    return t === 'light' || t === 'dark' || t === 'system' ? t : 'system';
  });

  // Refs for callbacks inside realtime subscriptions
  const backendRef = useRef<ChatBackend | null>(null);
  const activeConvRef = useRef<string | null>(null);
  const myProfileRef = useRef<UserProfile | null>(null);
  const convsRef = useRef<ConversationItem[]>([]);
  const screenRef = useRef<Screen>('loading');
  const toastTimerRef = useRef<number | undefined>(undefined);
  const convRefreshTimerRef = useRef<number | undefined>(undefined);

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
      if (meta) meta.setAttribute('content', dark ? '#0B0B0D' : '#F4F4F1');
    };
    apply();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [themeMode]);

  const refreshConversations = useCallback(async () => {
    const b = backendRef.current;
    if (!b || screenRef.current !== 'main') return;
    try {
      const list = await b.loadConversations();
      setConversations(list);
    } catch (e) {
      console.warn('refreshConversations', e);
    }
  }, []);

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

  const scheduleConversationsRefresh = useCallback(() => {
    window.clearTimeout(convRefreshTimerRef.current);
    convRefreshTimerRef.current = window.setTimeout(() => {
      refreshConversations();
      refreshProfiles();
    }, 200);
  }, [refreshConversations, refreshProfiles]);

  const openConversationById = useCallback(async (convId: string) => {
    const b = backendRef.current;
    if (!b || screenRef.current !== 'main') return;
    activeConvRef.current = convId;
    setActiveConvId(convId);
    setTab('chats');
    try {
      await b.markRead(convId);
      const msgs = await b.loadMessages(convId);
      if (activeConvRef.current === convId) setMessages(msgs);
      await refreshConversations();
    } catch (e) {
      console.warn('openConversationById', e);
    }
  }, [refreshConversations]);

  const setupBackendSession = useCallback(async (b: ChatBackend) => {
    backendRef.current = b;
    setBackend(b);
    const profile = await b.getMyProfile();
    setMyProfile(profile);
    setScreen('main');
    screenRef.current = 'main';
    await Promise.all([refreshConversations(), refreshProfiles()]);
  }, [refreshConversations, refreshProfiles]);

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
          setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
          if (!document.hidden) {
            backend.markRead(msg.conversation_id).then(() => refreshConversations()).catch(() => undefined);
          }
        }
        // Local notification if from someone else and not actively viewing that chat
        if (msg.sender_id !== myId && (document.hidden || msg.conversation_id !== activeConvRef.current)) {
          const conv = convsRef.current.find((c) => c.id === msg.conversation_id);
          const title = conv && conv.type === 'group' ? `${msg.sender_name || '好友'} · ${conv.name}` : `${msg.sender_name || '好友'} · Chat`;
          notifyNewMessage(title, msg.content, msg.conversation_id).catch(() => undefined);
        }
        scheduleConversationsRefresh();
      },
      onDirectoryChange: () => scheduleConversationsRefresh(),
      onPresenceChange: (ids) => setOnlineIds(ids),
    });
    return unsubscribe;
  }, [screen, backend, refreshConversations, scheduleConversationsRefresh]);

  // Resume / focus / online handlers to catch up missed messages
  useEffect(() => {
    if (screen !== 'main') return;
    const syncNow = async () => {
      const b = backendRef.current;
      if (!b) return;
      await refreshConversations();
      const cid = activeConvRef.current;
      if (cid && !document.hidden) {
        try {
          const msgs = await b.loadMessages(cid);
          if (activeConvRef.current === cid) setMessages(msgs);
          await b.markRead(cid);
          await refreshConversations();
        } catch {
          // ignore network hiccup
        }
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
  }, [screen, refreshConversations]);

  // Notification taps (web custom event + native listener)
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

  // Computed values
  const displayedConversations = useMemo(
    () =>
      conversations.map((c) => ({
        ...c,
        peerOnline: c.peerId ? onlineIds.has(c.peerId) : undefined,
      })),
    [conversations, onlineIds],
  );

  const activeConversation = displayedConversations.find((c) => c.id === activeConvId);
  const myId = backend?.getCurrentUserId() || 'demo-me';

  const handleSelectConversation = async (id: string) => {
    setActiveConvId(id);
    activeConvRef.current = id;
    setTab('chats');
    if (!backend) return;
    try {
      const msgs = await backend.loadMessages(id);
      if (activeConvRef.current === id) setMessages(msgs);
      await backend.markRead(id);
      await refreshConversations();
    } catch (e: any) {
      showToast(e?.message || '加载消息失败');
    }
  };

  const handleSend = async (content: string) => {
    if (!backend || !activeConvId) return;
    try {
      const msg = await backend.sendMessage(activeConvId, content);
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]));
      await refreshConversations();
    } catch (e: any) {
      showToast(e?.message || '发送失败，请检查网络连接');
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

  const handleSignOut = async () => {
    if (!backend) return;
    await backend.signOut();
    setConversations([]);
    setMessages([]);
    setActiveConvId(null);
    setMyProfile(null);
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

  // Loading splash
  if (screen === 'loading') {
    return (
      <div className="flex h-full flex-col items-center justify-center bg-app">
        <Loader2 size={28} className="animate-spin text-brand-500" />
        <p className="mt-3 text-xs text-secondary">正在初始化 Chat…</p>
      </div>
    );
  }

  if (screen === 'onboarding') {
    return (
      <>
        <OnboardingPage
          onFinish={() => {
            // Re-run init skipping onboarding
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
      <div className="flex h-full items-center justify-center bg-app">
        <Loader2 size={24} className="animate-spin text-brand-500" />
      </div>
    );
  }

  const totalUnread = conversations.reduce((acc, c) => acc + c.unreadCount, 0);

  return (
    <div className="flex h-full w-full overflow-hidden bg-app text-primary">
      {/* Left sidebar / mobile primary pane */}
      <div
        className={`flex h-full w-full flex-col border-r border-hairline bg-surface md:w-[340px] md:shrink-0 lg:w-[360px] ${
          activeConvId ? 'hidden md:flex' : 'flex'
        }`}
      >
        <div className="min-h-0 flex-1">
          {tab === 'chats' && (
            <ConversationsPane
              conversations={displayedConversations}
              activeConvId={activeConvId}
              myId={myId}
              isDemo={backend.mode === 'demo'}
              themeMode={themeMode}
              onToggleTheme={() => setThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
              onSelect={handleSelectConversation}
              onSwitchTab={(t) => setTab(t)}
            />
          )}
          {tab === 'contacts' && (
            <ContactsPane profiles={profiles} onlineIds={onlineIds} myId={myId} onOpenDirect={handleOpenDirect} />
          )}
          {tab === 'me' && (
            <ProfilePane
              profile={myProfile}
              email={backend.getCurrentUserEmail()}
              backend={backend}
              isDemo={backend.mode === 'demo'}
              themeMode={themeMode}
              onChangeTheme={setThemeMode}
              onProfileUpdated={(p) => {
                setMyProfile(p);
                refreshProfiles();
              }}
              onSignOut={handleSignOut}
              onOpenConfig={openConfigScreen}
              onReplayOnboarding={handleReplayOnboarding}
            />
          )}
        </div>
        <TabBar tab={tab} onChange={setTab} unreadTotal={totalUnread} />
      </div>

      {/* Right chat pane */}
      <div className={`h-full min-w-0 flex-1 flex-col ${activeConvId ? 'flex' : 'hidden md:flex'}`}>
        <ChatRoomPane
          conversation={activeConversation}
          messages={messages}
          myId={myId}
          online={activeConversation?.peerOnline || false}
          onBack={() => setActiveConvId(null)}
          onSend={handleSend}
        />
      </div>

      {toast && <Toast msg={toast} />}
    </div>
  );
}

const Toast: React.FC<{ msg: string }> = ({ msg }) => (
  <div className="animate-fadeUp pointer-events-none fixed top-6 left-1/2 z-50 w-[88%] max-w-sm -translate-x-1/2 rounded-2xl bg-[#18181B]/95 px-4 py-3 text-center text-xs leading-relaxed text-white shadow-xl backdrop-blur dark:bg-white/95 dark:text-black">
    {msg}
  </div>
);
