import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ConversationItem, MessageItem, UserProfile } from '../lib/types';
import type { ChatBackend } from '../lib/chatApi';
import { Avatar } from './Avatar';
import { Icon } from './Icon';
import { ProfilePane, formatDayLabel, formatListTime, type TabKey, type ThemeMode } from './ChatViews';

interface DesktopWebProps {
  backend: ChatBackend;
  conversations: ConversationItem[];
  activeConvId: string | null;
  activeConversation: ConversationItem | undefined;
  messages: MessageItem[];
  profiles: UserProfile[];
  onlineIds: Set<string>;
  myProfile: UserProfile;
  myId: string;
  email: string | null;
  isDemo: boolean;
  themeMode: ThemeMode;
  tab: TabKey;
  onChangeTab: (t: TabKey) => void;
  onSelectConversation: (id: string) => void;
  onOpenDirect: (peerId: string) => void;
  onSend: (content: string) => Promise<void>;
  onProfileUpdated: (p: UserProfile) => void;
  onSignOut: () => void;
  onOpenConfig: () => void;
  onReplayOnboarding: () => void;
  onChangeTheme: (t: ThemeMode) => void;
  onRetryLobby: () => void;
}

const EMOJIS = ['😀', '😊', '😂', '🥹', '😍', '🤔', '😎', '🙌', '👍', '👏', '🙏', '💪', '🎉', '❤️', '🔥', '✨', '☕', '🌙', '🍀', '🚀', '🤝', '💡', '📌', '✅'];

function sameGroup(prev: MessageItem | undefined, cur: MessageItem): boolean {
  if (!prev || prev.sender_id !== cur.sender_id) return false;
  return new Date(cur.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60 * 1000;
}

function showTimeSep(prev: MessageItem | undefined, cur: MessageItem): boolean {
  if (!prev) return true;
  return new Date(cur.created_at).getTime() - new Date(prev.created_at).getTime() > 5 * 60 * 1000;
}

export const DesktopWeb: React.FC<DesktopWebProps> = ({
  backend,
  conversations,
  activeConvId,
  activeConversation,
  messages,
  profiles,
  onlineIds,
  myProfile,
  myId,
  email,
  isDemo,
  themeMode,
  tab,
  onChangeTab,
  onSelectConversation,
  onOpenDirect,
  onSend,
  onProfileUpdated,
  onSignOut,
  onOpenConfig,
  onReplayOnboarding,
  onChangeTheme,
  onRetryLobby,
}) => {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [groupsOpen, setGroupsOpen] = useState(true);
  const [dmsOpen, setDmsOpen] = useState(true);
  const [rightPanelOpen, setRightPanelOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1240 : false));
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState('');
  const [globalQuery, setGlobalQuery] = useState('');
  const [globalOpen, setGlobalOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [convMembers, setConvMembers] = useState<UserProfile[]>([]);

  const globalInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const sideTab: 'chats' | 'contacts' = tab === 'contacts' ? 'contacts' : 'chats';
  const tabHighlight: 'chats' | 'contacts' | null = tab === 'me' ? null : sideTab;
  const totalUnread = conversations.reduce((acc, c) => acc + c.unreadCount, 0);

  // Global keyboard shortcut Ctrl/Cmd + K -> focus search
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        globalInputRef.current?.focus();
        setGlobalOpen(true);
      }
      if (e.key === 'Escape') {
        setGlobalOpen(false);
        setGlobalQuery('');
        globalInputRef.current?.blur();
        setUserMenuOpen(false);
        setEmojiOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Reset per-conversation state & fetch members
  useEffect(() => {
    setDraft('');
    setEmojiOpen(false);
    setSearchOpen(false);
    setChatQuery('');
    const cid = activeConversation?.id;
    if (!cid || !backend.listConversationMembers) {
      setConvMembers([]);
      return;
    }
    let cancelled = false;
    const load = () => {
      backend
        .listConversationMembers!(cid)
        .then((list) => {
          if (!cancelled && list.length > 0) setConvMembers(list);
        })
        .catch(() => undefined);
    };
    load();
    const t = window.setInterval(load, 15000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, [activeConversation?.id, backend]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, activeConvId]);

  const groups = useMemo(() => conversations.filter((c) => c.type === 'group' && (filter === 'all' || c.unreadCount > 0)), [conversations, filter]);
  const dms = useMemo(() => conversations.filter((c) => c.type === 'direct' && (filter === 'all' || c.unreadCount > 0)), [conversations, filter]);

  // Global search results across conversations and users
  const gq = globalQuery.trim().toLowerCase();
  const globalResults = useMemo(() => {
    if (!gq) return { convs: [] as ConversationItem[], users: [] as UserProfile[] };
    return {
      convs: conversations.filter((c) => c.name.toLowerCase().includes(gq) || (c.lastMessage?.content || '').toLowerCase().includes(gq)).slice(0, 6),
      users: profiles.filter((p) => p.id !== myId && (p.username.toLowerCase().includes(gq) || p.bio.toLowerCase().includes(gq))).slice(0, 6),
    };
  }, [gq, conversations, profiles, myId]);

  const doSend = useCallback(async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setDraft('');
    setSending(true);
    setEmojiOpen(false);
    if (inputRef.current) inputRef.current.style.height = 'auto';
    try {
      await onSend(text);
    } catch {
      setDraft(text);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  }, [draft, sending, onSend]);

  const visibleMessages = chatQuery.trim()
    ? messages.filter((m) => m.content.toLowerCase().includes(chatQuery.trim().toLowerCase()))
    : messages;

  const onlineOthers = profiles.filter((p) => p.id !== myId && onlineIds.has(p.id));

  const renderConvRow = (c: ConversationItem) => {
    const selected = activeConvId === c.id && tab !== 'me';
    const unread = c.unreadCount > 0;
    const preview = c.lastMessage
      ? `${c.type === 'group' ? `${c.lastMessage.sender_name || ''}: ` : ''}${c.lastMessage.content}`
      : c.type === 'group'
        ? `${c.memberCount || 0} 位成员`
        : '开始对话';
    return (
      <button
        key={c.id}
        onClick={() => {
          if (tab !== 'chats') onChangeTab('chats');
          onSelectConversation(c.id);
        }}
        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
          selected ? 'bg-md-sel text-md-on-sel' : 'hover:bg-md-container'
        }`}
      >
        <Avatar name={c.name} size={40} group={c.type === 'group'} online={c.type === 'direct' ? !!c.peerOnline : undefined} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className={`truncate text-[14px] ${unread ? 'font-semibold' : 'font-medium'} ${selected ? 'text-md-on-sel' : 'text-md-on-surface'}`}>
              {c.name}
            </span>
            <span className={`shrink-0 text-[11px] ${unread ? 'font-medium text-md-primary' : 'text-md-tertiary'}`}>
              {formatListTime(c.lastMessage?.created_at || c.updatedAt)}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <span className={`truncate text-[12px] ${unread ? 'font-medium text-md-on-surface' : 'text-md-secondary'} ${selected ? 'text-md-on-sel/80' : ''}`}>
              {preview}
            </span>
            {unread && (
              <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#d93025] px-1 text-[10px] font-medium text-white">
                {c.unreadCount > 99 ? '99+' : c.unreadCount}
              </span>
            )}
          </div>
        </div>
      </button>
    );
  };

  const renderMembers = () => {
    const list = convMembers.length > 0 ? convMembers : profiles;
    const sorted = [...list].sort((a, b) => {
      const am = a.id === myId ? 1 : 0;
      const bm = b.id === myId ? 1 : 0;
      if (am !== bm) return am - bm;
      return Number(onlineIds.has(b.id)) - Number(onlineIds.has(a.id));
    });
    return sorted.map((m) => {
      const meRow = m.id === myId;
      const online = onlineIds.has(m.id);
      return (
        <button
          key={m.id}
          onClick={() => {
            if (!meRow) onOpenDirect(m.id);
          }}
          title={meRow ? '我' : '点击发起私聊'}
          className={`group flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${
            meRow ? 'cursor-default' : 'hover:bg-md-container'
          }`}
        >
          <Avatar name={m.username} size={32} online={online} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-medium text-md-on-surface">
              {m.username}
              {meRow && <span className="ml-1 text-[11px] font-normal text-md-tertiary">（我）</span>}
            </div>
            <div className="text-[11px] text-md-tertiary">{online ? '在线' : m.bio || '离线'}</div>
          </div>
          {!meRow && <Icon name="chat_bubble" size={15} className="text-md-tertiary opacity-0 transition group-hover:opacity-100" />}
        </button>
      );
    });
  };

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-md-surface text-md-on-surface">
      {/* Global Top App Bar (Google Workspace style) */}
      <header className="flex h-[60px] shrink-0 items-center justify-between gap-4 border-b border-md-outline-variant bg-md-surface px-5">
        <div className="flex w-[248px] shrink-0 items-center gap-2.5">
          <div className="flex h-[34px] w-[34px] items-center justify-center rounded-[10px] bg-md-primary-bg text-md-on-primary">
            <Icon name="chat_bubble" size={20} filled />
          </div>
          <span className="text-[20px] font-medium tracking-tight text-md-on-surface">Chat</span>
          <span className="rounded-md bg-md-container px-1.5 py-0.5 text-[10px] font-medium text-md-secondary">网页版</span>
        </div>

        {/* Center global search with Ctrl+K */}
        <div className="relative max-w-[540px] flex-1">
          <div className="flex h-10 items-center gap-2.5 rounded-full bg-md-container px-4 transition focus-within:bg-md-surface focus-within:ring-2 focus-within:ring-md-primary/30">
            <Icon name="search" size={19} className="text-md-secondary" />
            <input
              ref={globalInputRef}
              value={globalQuery}
              onChange={(e) => {
                setGlobalQuery(e.target.value);
                setGlobalOpen(true);
              }}
              onFocus={() => setGlobalOpen(true)}
              placeholder="搜索会话或联系人…"
              className="w-full bg-transparent text-[13px] text-md-on-surface placeholder:text-md-tertiary"
            />
            {globalQuery ? (
              <button onClick={() => { setGlobalQuery(''); globalInputRef.current?.focus(); }} aria-label="清空全局搜索" className="text-md-secondary hover:text-md-on-surface">
                <Icon name="close" size={16} />
              </button>
            ) : (
              <kbd className="shrink-0 whitespace-nowrap rounded border border-md-outline-variant bg-md-surface px-1.5 py-0.5 font-sans text-[10px] text-md-tertiary">Ctrl K</kbd>
            )}
          </div>

          {globalOpen && gq && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setGlobalOpen(false)} />
              <div className="absolute top-12 right-0 left-0 z-40 max-h-[420px] overflow-y-auto rounded-2xl border border-md-outline-variant bg-md-surface p-2 shadow-2xl">
                {globalResults.convs.length === 0 && globalResults.users.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[13px] text-md-tertiary">未找到与「{globalQuery}」相关的结果</div>
                ) : (
                  <>
                    {globalResults.convs.length > 0 && (
                      <div className="mb-1">
                        <div className="px-3 py-1.5 text-[11px] font-medium text-md-secondary">会话</div>
                        {globalResults.convs.map((c) => (
                          <button
                            key={c.id}
                            onClick={() => {
                              setGlobalOpen(false);
                              setGlobalQuery('');
                              onChangeTab('chats');
                              onSelectConversation(c.id);
                            }}
                            className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-md-container"
                          >
                            <Avatar name={c.name} size={32} group={c.type === 'group'} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-medium text-md-on-surface">{c.name}</div>
                              <div className="truncate text-[11px] text-md-secondary">{c.lastMessage?.content || '暂无消息'}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    {globalResults.users.length > 0 && (
                      <div>
                        <div className="px-3 py-1.5 text-[11px] font-medium text-md-secondary">联系人（点击发起私聊）</div>
                        {globalResults.users.map((u) => (
                          <button
                            key={u.id}
                            onClick={() => {
                              setGlobalOpen(false);
                              setGlobalQuery('');
                              onOpenDirect(u.id);
                            }}
                            className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-md-container"
                          >
                            <Avatar name={u.username} size={32} online={onlineIds.has(u.id)} />
                            <span className="truncate text-[13px] font-medium text-md-on-surface">{u.username}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <a
            href="https://stone2010.github.io/chat/Chat.apk"
            target="_blank"
            rel="noreferrer"
            className="mr-1 hidden h-9 items-center gap-1.5 rounded-full bg-md-container px-3.5 text-[12px] font-medium text-md-on-surface transition hover:bg-md-container-high md:flex"
            title="下载 Android 客户端"
          >
            <Icon name="android" size={17} className="text-md-primary" />
            下载 App
          </a>
          <button
            onClick={() => onChangeTheme(themeMode === 'dark' ? 'light' : 'dark')}
            title={themeMode === 'dark' ? '切换浅色模式' : '切换深色模式'}
            aria-label="切换深浅色"
            className="flex h-10 w-10 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container"
          >
            <Icon name={themeMode === 'dark' ? 'light_mode' : 'dark_mode'} size={21} />
          </button>

          <div className="relative">
            <button
              onClick={() => setUserMenuOpen((v) => !v)}
              aria-label="账号菜单"
              className="flex items-center justify-center rounded-full p-1 transition hover:bg-md-container"
            >
              <Avatar name={myProfile.username} size={32} />
            </button>
            {userMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setUserMenuOpen(false)} />
                <div className="absolute top-12 right-0 z-40 w-72 rounded-2xl border border-md-outline-variant bg-md-surface p-2 shadow-2xl">
                  <div className="mb-1.5 flex items-center gap-3 border-b border-md-outline-variant px-3 pt-2 pb-3">
                    <Avatar name={myProfile.username} size={40} />
                    <div className="min-w-0">
                      <div className="truncate text-[14px] font-medium text-md-on-surface">{myProfile.username}</div>
                      <div className="truncate text-[11px] text-md-secondary">{email || (isDemo ? '演示账号' : '')}</div>
                    </div>
                  </div>
                  {(
                    [
                      { label: '账号与设置', icon: 'settings' as const, action: () => onChangeTab('me') },
                      {
                        label: '切换深浅色外观',
                        icon: (themeMode === 'dark' ? 'light_mode' : 'dark_mode') as 'light_mode' | 'dark_mode',
                        action: () => onChangeTheme(themeMode === 'dark' ? 'light' : 'dark'),
                      },
                      { label: '权限设置引导', icon: 'notifications_active' as const, action: onReplayOnboarding },
                      { label: '服务器设置', icon: 'dns' as const, action: onOpenConfig },
                    ]
                  ).map((item) => (
                    <button
                      key={item.label}
                      onClick={() => {
                        setUserMenuOpen(false);
                        item.action();
                      }}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                    >
                      <Icon name={item.icon} size={19} className="text-md-secondary" />
                      {item.label}
                    </button>
                  ))}
                  {!isDemo && (
                    <button
                      onClick={() => {
                        setUserMenuOpen(false);
                        onSignOut();
                      }}
                      className="mt-1 flex w-full items-center gap-3 rounded-xl border-t border-md-outline-variant px-3 pt-3 pb-2 text-left text-[13px] font-medium text-md-error hover:bg-md-container"
                    >
                      <Icon name="logout" size={19} />
                      退出登录
                    </button>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Workspace Body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Left Sidebar: tabs + grouped sections + status bar */}
        <aside className="flex w-[280px] shrink-0 flex-col border-r border-md-outline-variant bg-md-bg">
          <div className="grid grid-cols-2 border-b border-md-outline-variant">
            <button
              onClick={() => onChangeTab('chats')}
              className={`relative flex h-12 items-center justify-center gap-1.5 text-[14px] transition ${
                sideTab === 'chats' ? 'font-medium text-md-primary' : 'text-md-secondary hover:text-md-on-surface'
              }`}
            >
              消息
              {totalUnread > 0 && (
                <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-md-sel px-1.5 text-[11px] font-medium text-md-on-sel">
                  {totalUnread > 99 ? '99+' : totalUnread}
                </span>
              )}
              {tabHighlight === 'chats' && <span className="absolute right-5 bottom-0 left-5 h-[3px] rounded-t-full bg-md-primary" />}
            </button>
            <button
              onClick={() => onChangeTab('contacts')}
              className={`relative flex h-12 items-center justify-center text-[14px] transition ${
                sideTab === 'contacts' ? 'font-medium text-md-primary' : 'text-md-secondary hover:text-md-on-surface'
              }`}
            >
              联系人
              {tabHighlight === 'contacts' && <span className="absolute right-5 bottom-0 left-5 h-[3px] rounded-t-full bg-md-primary" />}
            </button>
          </div>

          {sideTab === 'chats' ? (
            <>
              <div className="flex items-center justify-between px-4 pt-3 pb-1.5">
                <div className="flex gap-1.5">
                  {(['all', 'unread'] as const).map((f) => (
                    <button
                      key={f}
                      onClick={() => setFilter(f)}
                      className={`h-7 rounded-lg px-2.5 text-[12px] font-medium transition ${
                        filter === f ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container'
                      }`}
                    >
                      {f === 'all' ? '全部' : '未读'}
                    </button>
                  ))}
                </div>
                <button
                  onClick={() => onChangeTab('contacts')}
                  title="发起私聊"
                  aria-label="发起私聊"
                  className="flex h-8 w-8 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container hover:text-md-on-surface"
                >
                  <Icon name="add" size={20} />
                </button>
              </div>

              <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
                {conversations.length === 0 ? (
                  <div className="mt-4 rounded-2xl border border-md-outline-variant bg-md-surface p-4 text-center">
                    <p className="text-[13px] leading-relaxed text-md-secondary">还没有可显示的会话</p>
                    <button
                      onClick={onRetryLobby}
                      className="mt-3 h-9 rounded-full bg-md-sel px-4 text-[12px] font-medium text-md-on-sel hover:opacity-90"
                    >
                      重新加入公共大厅
                    </button>
                  </div>
                ) : (
                  <>
                    {groups.length > 0 && (
                      <div className="mb-2 mt-1">
                        <button
                          onClick={() => setGroupsOpen((v) => !v)}
                          className="flex w-full items-center gap-1 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-md-secondary hover:text-md-on-surface"
                        >
                          <Icon name="keyboard_arrow_down" size={17} className={`transition-transform ${groupsOpen ? '' : '-rotate-90'}`} />
                          <span>群聊</span>
                          <span className="ml-auto text-[11px] text-md-tertiary">{groups.length}</span>
                        </button>
                        {groupsOpen && <div className="mt-1 space-y-0.5">{groups.map(renderConvRow)}</div>}
                      </div>
                    )}
                    {(dms.length > 0 || filter === 'all') && (
                      <div className="mt-1">
                        <div className="flex items-center rounded-lg pr-1">
                          <button
                            onClick={() => setDmsOpen((v) => !v)}
                            className="flex flex-1 items-center gap-1 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-md-secondary hover:text-md-on-surface"
                          >
                            <Icon name="keyboard_arrow_down" size={17} className={`transition-transform ${dmsOpen ? '' : '-rotate-90'}`} />
                            <span>私信</span>
                            <span className="ml-1 text-[11px] text-md-tertiary">{dms.length}</span>
                          </button>
                          <button
                            onClick={() => onChangeTab('contacts')}
                            title="新建私聊"
                            aria-label="新建私聊"
                            className="flex h-7 w-7 items-center justify-center rounded-full text-md-secondary hover:bg-md-container"
                          >
                            <Icon name="add" size={16} />
                          </button>
                        </div>
                        {dmsOpen && (
                          <div className="mt-1 space-y-0.5">
                            {dms.length > 0 ? dms.map(renderConvRow) : <div className="px-3 py-2 text-[12px] text-md-tertiary">暂无私信，点 + 找一位好友</div>}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
              <div className="flex items-center justify-between px-3 pb-2 text-[12px] font-medium text-md-secondary">
                <span>联系人</span>
                <span className="text-md-tertiary">{onlineOthers.length} 人在线</span>
              </div>
              <div className="space-y-0.5">
                {profiles
                  .filter((p) => p.id !== myId)
                  .sort((a, b) => Number(onlineIds.has(b.id)) - Number(onlineIds.has(a.id)))
                  .map((p) => (
                    <button
                      key={p.id}
                      onClick={() => onOpenDirect(p.id)}
                      className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition hover:bg-md-container"
                    >
                      <Avatar name={p.username} size={38} online={onlineIds.has(p.id)} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-medium text-md-on-surface">{p.username}</div>
                        <div className="truncate text-[12px] text-md-secondary">{onlineIds.has(p.id) ? '在线' : p.bio || '离线'}</div>
                      </div>
                    </button>
                  ))}
              </div>
            </div>
          )}

          <div className="flex h-9 shrink-0 items-center justify-between border-t border-md-outline-variant bg-md-bg px-4 text-[11px] text-md-secondary">
            <span className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-[#1e8e3e]" />
              {isDemo ? '本地演示模式' : '实时连接正常'}
            </span>
            <span>{onlineIds.size} 人在线</span>
          </div>
        </aside>

        {/* Center Main Pane */}
        <main className="flex min-w-0 flex-1 flex-col bg-md-surface">
          {tab === 'me' ? (
            <>
              <div className="flex h-16 shrink-0 items-center gap-4 border-b border-md-outline-variant bg-md-surface px-6">
                <button
                  onClick={() => onChangeTab('chats')}
                  className="flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium text-md-primary transition hover:bg-md-container"
                >
                  <Icon name="arrow_back" size={18} />
                  返回聊天
                </button>
                <h2 className="text-[17px] font-medium text-md-on-surface">账号与设置</h2>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto bg-md-bg">
                <ProfilePane
                  profile={myProfile}
                  email={email}
                  backend={backend}
                  isDemo={isDemo}
                  themeMode={themeMode}
                  onChangeTheme={onChangeTheme}
                  onProfileUpdated={onProfileUpdated}
                  onSignOut={onSignOut}
                  onOpenConfig={onOpenConfig}
                  onReplayOnboarding={onReplayOnboarding}
                  isDesktop
                  embedded
                />
              </div>
            </>
          ) : !activeConversation ? (
            <div className="min-h-0 flex-1 overflow-y-auto bg-md-surface px-10 py-12">
              <div className="mx-auto max-w-4xl">
                <h1 className="text-[30px] font-normal tracking-tight text-md-on-surface">欢迎使用 Chat</h1>
                <p className="mt-2 text-[15px] text-md-secondary">选择一个工作区开始对话，或直接从下方快速入口开始。</p>
                <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="flex flex-col rounded-3xl border border-md-outline-variant bg-md-container p-6">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-md-sel text-md-primary">
                      <Icon name="forum" size={24} />
                    </div>
                    <div className="mt-4 text-[16px] font-medium text-md-on-surface">公共大厅</div>
                    <p className="mt-1.5 flex-1 text-[13px] leading-relaxed text-md-secondary">进入公共群组，和在线用户一起讨论。</p>
                    <button
                      onClick={onRetryLobby}
                      className="mt-5 h-9 self-start rounded-full bg-md-sel px-4 text-[13px] font-medium text-md-on-sel hover:opacity-90"
                    >
                      加入大厅
                    </button>
                  </div>
                  <div className="flex flex-col rounded-3xl border border-md-outline-variant bg-md-container p-6">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-md-sel text-md-primary">
                      <Icon name="person" size={24} />
                    </div>
                    <div className="mt-4 text-[16px] font-medium text-md-on-surface">发起私聊</div>
                    <p className="mt-1.5 flex-1 text-[13px] leading-relaxed text-md-secondary">当前有 {onlineOthers.length} 位好友在线，选择联系人开始一对一聊天。</p>
                    <button
                      onClick={() => onChangeTab('contacts')}
                      className="mt-5 h-9 self-start rounded-full bg-md-sel px-4 text-[13px] font-medium text-md-on-sel hover:opacity-90"
                    >
                      选择联系人
                    </button>
                  </div>
                  <div className="flex flex-col rounded-3xl border border-md-outline-variant bg-md-container p-6">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-md-sel text-md-primary">
                      <Icon name="android" size={24} />
                    </div>
                    <div className="mt-4 text-[16px] font-medium text-md-on-surface">Android 客户端</div>
                    <p className="mt-1.5 flex-1 text-[13px] leading-relaxed text-md-secondary">支持后台常驻保活、开机自启和系统消息推送。</p>
                    <a
                      href="https://stone2010.github.io/chat/Chat.apk"
                      target="_blank"
                      rel="noreferrer"
                      className="mt-5 inline-flex h-9 self-start items-center rounded-full bg-md-sel px-4 text-[13px] font-medium text-md-on-sel hover:opacity-90"
                    >
                      下载 APK
                    </a>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Channel Header */}
              <div className="flex h-16 shrink-0 items-center justify-between border-b border-md-outline-variant bg-md-surface px-6">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={activeConversation.name} size={38} group={activeConversation.type === 'group'} />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h1 className="truncate text-[16px] font-medium text-md-on-surface">{activeConversation.name}</h1>
                      {activeConversation.type === 'group' && (
                        <span className="rounded-md bg-md-container px-1.5 py-0.5 text-[10px] font-medium text-md-secondary">群聊</span>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-md-secondary">
                      {activeConversation.type === 'group' ? (
                        <span>{convMembers.length || activeConversation.memberCount || ''} 位成员 · 实时同步</span>
                      ) : activeConversation.peerOnline ? (
                        <>
                          <span className="h-1.5 w-1.5 rounded-full bg-[#1e8e3e]" />
                          <span>对方在线</span>
                        </>
                      ) : (
                        <span>对方离线</span>
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => {
                      setSearchOpen((v) => !v);
                      setChatQuery('');
                    }}
                    title="搜索聊天记录"
                    aria-label="搜索聊天记录"
                    className={`flex h-10 w-10 items-center justify-center rounded-full transition ${
                      searchOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container'
                    }`}
                  >
                    <Icon name="search" size={20} />
                  </button>
                  <button
                    onClick={() => setRightPanelOpen((v) => !v)}
                    title="成员与详情"
                    aria-label="成员与详情"
                    className={`flex h-10 w-10 items-center justify-center rounded-full transition ${
                      rightPanelOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container'
                    }`}
                  >
                    <Icon name="group" size={21} />
                  </button>
                </div>
              </div>

              {searchOpen && (
                <div className="border-b border-md-outline-variant bg-md-surface px-6 py-2.5">
                  <div className="mx-auto flex max-w-[860px] items-center gap-2.5">
                    <div className="flex h-9 flex-1 items-center gap-2 rounded-full bg-md-container px-3.5">
                      <Icon name="search" size={16} className="text-md-secondary" />
                      <input
                        autoFocus
                        value={chatQuery}
                        onChange={(e) => setChatQuery(e.target.value)}
                        placeholder="在当前会话中搜索消息内容…"
                        className="w-full bg-transparent text-[13px] text-md-on-surface placeholder:text-md-tertiary"
                      />
                    </div>
                    <span className="text-[12px] text-md-secondary">{visibleMessages.length} 条结果</span>
                    <button onClick={() => { setSearchOpen(false); setChatQuery(''); }} className="h-8 rounded-full px-3 text-[12px] text-md-primary hover:bg-md-container">
                      关闭
                    </button>
                  </div>
                </div>
              )}

              {/* Message stream */}
              <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto bg-md-surface">
                <div className="mx-auto w-full max-w-[860px] px-6 py-6">
                  <div className="mb-6 flex items-start gap-4 rounded-3xl bg-md-container p-5">
                    <Avatar name={activeConversation.name} size={44} group={activeConversation.type === 'group'} />
                    <div>
                      <div className="text-[15px] font-medium text-md-on-surface">
                        {activeConversation.type === 'group' ? `# ${activeConversation.name}` : `与 ${activeConversation.name} 的私聊`}
                      </div>
                      <p className="mt-1 text-[12px] leading-relaxed text-md-secondary">
                        {activeConversation.type === 'group'
                          ? '这里是群组频道，所有群成员都可以在此发言交流。你可以点击右侧成员列表直接找某位成员私聊。'
                          : '这是你们的私聊空间，消息通过加密连接实时同步到双方设备。'}
                      </p>
                    </div>
                  </div>

                  {visibleMessages.length === 0 ? (
                    <div className="py-16 text-center text-[13px] text-md-tertiary">{chatQuery ? '没有匹配的消息' : '暂时还没有消息，发送第一条消息吧'}</div>
                  ) : (
                    visibleMessages.map((m, idx) => {
                      const mine = m.sender_id === myId;
                      const prev = idx > 0 ? visibleMessages[idx - 1] : undefined;
                      const next = idx < visibleMessages.length - 1 ? visibleMessages[idx + 1] : undefined;
                      const firstInGroup = !sameGroup(prev, m);
                      const lastInGroup = !(next && sameGroup(next, m) && !showTimeSep(m, next));
                      const sep = showTimeSep(prev, m);
                      return (
                        <div key={m.id}>
                          {sep && !chatQuery && (
                            <div className="my-5 flex items-center gap-4">
                              <span className="h-px flex-1 bg-md-outline-variant" />
                              <span className="text-[11px] font-medium text-md-tertiary">{formatDayLabel(m.created_at)}</span>
                              <span className="h-px flex-1 bg-md-outline-variant" />
                            </div>
                          )}
                          <div className={`flex items-start gap-3 ${mine ? 'flex-row-reverse' : 'flex-row'} ${lastInGroup ? 'mb-4' : 'mb-1'}`}>
                            {!mine && (
                              <div className="w-8 shrink-0">{firstInGroup && <Avatar name={m.sender_name || 'U'} size={32} />}</div>
                            )}
                            <div className={`flex max-w-[68%] flex-col ${mine ? 'items-end' : 'items-start'}`}>
                              {!mine && firstInGroup && (
                                <div className="mb-1 ml-1 text-[12px] font-medium text-md-secondary">{m.sender_name || '好友'}</div>
                              )}
                              <div
                                className={`rounded-2xl px-4 py-2.5 text-[14px] leading-[1.6] break-words whitespace-pre-wrap ${
                                  mine
                                    ? 'rounded-tr-[6px] bg-md-bubble-mine text-md-bubble-mine-text'
                                    : 'rounded-tl-[6px] bg-md-bubble-other text-md-on-surface'
                                }`}
                              >
                                {m.content}
                              </div>
                              {lastInGroup && (
                                <div className="mt-1 px-1 text-[10px] text-md-tertiary">
                                  {new Date(m.created_at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}
                                </div>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Gemini two-row composer */}
              <div className="relative shrink-0 bg-md-surface px-6 pt-1 pb-5">
                <div className="relative mx-auto max-w-[860px]">
                  {emojiOpen && (
                    <>
                      <div className="fixed inset-0 z-20" onClick={() => setEmojiOpen(false)} />
                      <div className="absolute bottom-full left-0 z-30 mb-2 grid w-[272px] grid-cols-6 gap-1 rounded-3xl border border-md-outline-variant bg-md-surface p-3 shadow-2xl">
                        {EMOJIS.map((em) => (
                          <button
                            key={em}
                            onClick={() => {
                              setDraft((d) => d + em);
                              inputRef.current?.focus();
                            }}
                            className="flex h-9 w-9 items-center justify-center rounded-full text-[20px] hover:bg-md-container"
                          >
                            {em}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                  <div className="rounded-3xl border border-md-outline-variant bg-md-container transition-all focus-within:border-md-primary/40 focus-within:bg-md-surface focus-within:shadow-[0_4px_20px_rgba(11,87,208,0.08)]">
                    <textarea
                      ref={inputRef}
                      rows={1}
                      value={draft}
                      onChange={(e) => {
                        setDraft(e.target.value);
                        e.target.style.height = 'auto';
                        e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          doSend();
                        }
                      }}
                      placeholder="发消息…"
                      className="max-h-[140px] min-h-[48px] w-full resize-none bg-transparent px-5 pt-3.5 pb-1 text-[14px] leading-6 text-md-on-surface placeholder:text-md-tertiary"
                    />
                    <div className="flex items-center justify-between px-3 pb-2.5">
                      <button
                        type="button"
                        onClick={() => setEmojiOpen((v) => !v)}
                        title="插入表情"
                        aria-label="表情"
                        className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
                          emojiOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container-high'
                        }`}
                      >
                        <Icon name="mood" size={21} />
                      </button>
                      <div className="flex items-center gap-3">
                        <span className="hidden text-[11px] text-md-tertiary lg:inline">Enter 发送 · Shift + Enter 换行</span>
                        <button
                          type="button"
                          onClick={doSend}
                          disabled={!draft.trim() || sending}
                          aria-label="发送"
                          title="发送"
                          className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
                            draft.trim()
                              ? 'bg-md-primary-bg text-md-on-primary hover:opacity-90'
                              : 'cursor-default bg-md-container-high text-md-tertiary'
                          }`}
                        >
                          <Icon name="send" size={18} filled={!!draft.trim()} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </>
          )}
        </main>

        {/* Right Context & Members Panel */}
        {rightPanelOpen && tab !== 'me' && activeConversation && (
          <aside className="flex w-[268px] shrink-0 flex-col border-l border-md-outline-variant bg-md-surface">
            <div className="flex h-16 shrink-0 items-center justify-between border-b border-md-outline-variant px-5">
              <span className="text-[15px] font-medium text-md-on-surface">会话详情</span>
              <button
                onClick={() => setRightPanelOpen(false)}
                aria-label="收起详情面板"
                className="flex h-8 w-8 items-center justify-center rounded-full text-md-secondary hover:bg-md-container"
              >
                <Icon name="close" size={18} />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <div className="border-b border-md-outline-variant px-5 py-6 text-center">
                <div className="flex justify-center">
                  <Avatar name={activeConversation.name} size={64} group={activeConversation.type === 'group'} online={activeConversation.type === 'direct' ? activeConversation.peerOnline : undefined} />
                </div>
                <div className="mt-3 text-[16px] font-medium text-md-on-surface">{activeConversation.name}</div>
                <div className="mt-1 text-[12px] text-md-secondary">
                  {activeConversation.type === 'group' ? `群聊 · ${convMembers.length || activeConversation.memberCount || 0} 人` : '私聊对话'}
                </div>
              </div>

              <div className="px-3 py-4">
                <div className="flex items-center justify-between px-2.5 pb-2">
                  <span className="text-[13px] font-medium text-md-on-surface">成员列表</span>
                  <span className="text-[11px] text-md-tertiary">点击发起私聊</span>
                </div>
                <div className="space-y-0.5">{renderMembers()}</div>
              </div>

              <div className="mx-4 mb-5 rounded-2xl bg-md-container p-4 text-[12px] text-md-secondary">
                <div className="text-[13px] font-medium text-md-on-surface">关于此会话</div>
                <p className="mt-1.5 leading-relaxed">
                  {activeConversation.type === 'group'
                    ? '群内消息实时同步给所有成员。移动端切到后台时，开启系统通知与自启动权限可及时收到提醒。'
                    : '私聊采用独立会话隔离，其他成员无法查看你们之间的消息。'}
                </p>
              </div>
            </div>
          </aside>
        )}
      </div>
    </div>
  );
};
