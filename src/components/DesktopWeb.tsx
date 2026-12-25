import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ConversationItem, MessageItem, UserProfile } from '../lib/types';
import { formatMessagePreview } from '../lib/types';
import type { ChatBackend } from '../lib/chatApi';
import { Avatar } from './Avatar';
import { Icon, type IconName } from './Icon';
import { ProfilePane, formatDayLabel, formatListTime, type TabKey, type ThemeMode } from './ChatViews';
import { ContactsSyncModal } from './CommunityModals';
import {
  EMOJI_LIST,
  GroupDetailPanel,
  MessageBody,
  MessageMenu,
  ReactionPills,
  profileLabel,
} from './ChatExtras';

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
  onProfileUpdated: (p: UserProfile) => void;
  onSignOut: () => void;
  onOpenConfig: () => void;
  onReplayOnboarding: () => void;
  onChangeTheme: (t: ThemeMode) => void;
  onChangePassword?: () => void;
  onRetryLobby: () => void;

  // 共享消息交互
  onSend: (content: string, replyToId?: string | null) => Promise<void>;
  onSendFile?: (file: File, kind: 'image' | 'file', replyToId?: string | null) => Promise<void>;
  onRecall: (messageId: string) => Promise<void>;
  onToggleReaction: (messageId: string, emoji: string) => Promise<void>;
  onCopyText: (text: string) => void;
  onOpenImage: (url: string, name?: string) => void;
  onDraftChange: (convId: string, text: string) => void;
  onToast: (msg: string) => void;

  // 会话、好友、群聊扩展
  drafts: Record<string, string>;
  friendIds: string[];
  pendingFriendCount: number;
  activeConvMembers: UserProfile[];
  onOpenConvMenu: (conv: ConversationItem, x: number, y: number) => void;
  onOpenFriendRequests: () => void;
  onOpenGroupPicker: (mode: 'create' | 'invite') => void;
  onOpenUserProfile: (user: { id: string; username?: string; avatar_url?: string | null }) => void;
  onEditRemark: (peerId: string) => void;
  onEditGroupName: () => void;
  onEditGroupAnnouncement: () => void;
  onLeaveGroup: () => void;
  onSearchMessages: (query: string) => Promise<MessageItem[]>;
  hasMoreBefore?: boolean;
  onLoadOlder?: () => Promise<number>;
  scrollTarget?: { id: string; nonce: number } | null;
  onClearScrollTarget?: () => void;
  onJumpToMessage: (msgId: string, convId?: string) => void;
  onRemoveMember?: (userId: string) => void;
  realtimeOk?: boolean;
}

function sameGroup(prev: MessageItem | undefined, cur: MessageItem): boolean {
  if (!prev || prev.sender_id !== cur.sender_id || prev.recalled || cur.recalled) return false;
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
  onProfileUpdated,
  onSignOut,
  onOpenConfig,
  onReplayOnboarding,
  onChangeTheme,
  onChangePassword,
  onRetryLobby,
  onSend,
  onSendFile,
  onRecall,
  onToggleReaction,
  onCopyText,
  onOpenImage,
  onDraftChange,
  onToast,
  drafts,
  friendIds,
  pendingFriendCount,
  activeConvMembers,
  onOpenConvMenu,
  onOpenFriendRequests,
  onOpenGroupPicker,
  onOpenUserProfile,
  onEditRemark,
  onEditGroupName,
  onEditGroupAnnouncement,
  onLeaveGroup,
  onSearchMessages,
  hasMoreBefore,
  onLoadOlder,
  scrollTarget,
  onClearScrollTarget,
  onJumpToMessage,
  onRemoveMember,
  realtimeOk,
}) => {
  const [filter, setFilter] = useState<'all' | 'unread'>('all');
  const [groupsOpen, setGroupsOpen] = useState(true);
  const [dmsOpen, setDmsOpen] = useState(true);
  const [friendsOpen, setFriendsOpen] = useState(true);
  const [othersOpen, setOthersOpen] = useState(true);
  const [rightPanelOpen, setRightPanelOpen] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1240 : false));
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatQuery, setChatQuery] = useState('');
  const [contactsSyncOpen, setContactsSyncOpen] = useState(false);
  const [contactQuery, setContactQuery] = useState('');
  const [globalQuery, setGlobalQuery] = useState('');
  const [globalOpen, setGlobalOpen] = useState(false);
  const [msgSearchResults, setMsgSearchResults] = useState<MessageItem[]>([]);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [draftMap, setDraftMap] = useState<Record<string, string>>({});
  const draftKey = activeConversation?.id || '';
  const draft = draftKey
    ? (draftKey in draftMap ? draftMap[draftKey] : (drafts[draftKey] ?? localStorage.getItem(`chat_draft_v1:${myId}:${draftKey}`) ?? ''))
    : '';
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [newMsgHint, setNewMsgHint] = useState(false);
  const [replyTarget, setReplyTarget] = useState<MessageItem | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; msg: MessageItem } | null>(null);

  const globalInputRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pressTimerRef = useRef<number | undefined>(undefined);
  const startPtRef = useRef({ x: 0, y: 0 });

  const sideTab: 'chats' | 'contacts' = tab === 'contacts' ? 'contacts' : 'chats';
  const tabHighlight: 'chats' | 'contacts' | null = tab === 'me' ? null : sideTab;
  const totalUnread = conversations.reduce((acc, c) => acc + (c.muted ? 0 : c.unreadCount), 0);

  // Global keyboard shortcut Ctrl/Cmd + K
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
        setPlusMenuOpen(false);
        setEmojiOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Reset per-conversation draft & transient state
  useEffect(() => {
    setEmojiOpen(false);
    setSearchOpen(false);
    setChatQuery('');
    setReplyTarget(null);
    setMenu(null);
    if (inputRef.current) inputRef.current.style.height = 'auto';
  }, [activeConversation?.id]);

  const nearBottomRef = useRef(true);
  const lastScrollConvRef = useRef<string | null>(null);
  const lastMsgIdRef = useRef<string | null>(null);
  const prependAnchorRef = useRef<{ height: number; top: number } | null>(null);

  // 智能滚动：切换会话/贴近底部/自己发送时吸底；阅读历史时来新消息仅显示提示；加载历史保持锚点
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (prependAnchorRef.current) {
      const { height, top } = prependAnchorRef.current;
      prependAnchorRef.current = null;
      lastMsgIdRef.current = messages[messages.length - 1]?.id || null;
      el.scrollTop = top + Math.max(0, el.scrollHeight - height);
      return;
    }
    if (lastScrollConvRef.current !== activeConvId) {
      lastScrollConvRef.current = activeConvId;
      lastMsgIdRef.current = messages[messages.length - 1]?.id || null;
      nearBottomRef.current = true;
      setNewMsgHint(false);
      el.scrollTop = el.scrollHeight;
      return;
    }
    const last = messages[messages.length - 1];
    const isNewTail = !!last && last.id !== lastMsgIdRef.current;
    lastMsgIdRef.current = last?.id || null;
    if (nearBottomRef.current || (last && last.sender_id === myId && isNewTail)) {
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
      setNewMsgHint(false);
    } else if (isNewTail) {
      setNewMsgHint(true);
    }
  }, [messages, activeConvId, myId]);

  // 点击引用或搜索结果定位：可靠滚动并高亮目标消息
  useEffect(() => {
    if (!scrollTarget) return;
    const el = document.getElementById(`msg-${scrollTarget.id}`);
    if (!el) return;
    nearBottomRef.current = false;
    el.scrollIntoView({ behavior: 'auto', block: 'center' });
    el.classList.add('ring-2', 'ring-md-primary', 'rounded-2xl');
    window.setTimeout(() => el.classList.remove('ring-2', 'ring-md-primary', 'rounded-2xl'), 2000);
    onClearScrollTarget?.();
  }, [scrollTarget, messages, onClearScrollTarget]);

  const handleLoadOlderClick = async () => {
    const el = scrollRef.current;
    if (!el || !onLoadOlder || loadingOlder) return;
    prependAnchorRef.current = { height: el.scrollHeight, top: el.scrollTop };
    setLoadingOlder(true);
    try {
      const n = await onLoadOlder();
      if (n === 0) prependAnchorRef.current = null;
    } catch {
      prependAnchorRef.current = null;
    } finally {
      setLoadingOlder(false);
    }
  };

  useEffect(() => () => window.clearTimeout(pressTimerRef.current), []);

  const groups = useMemo(() => conversations.filter((c) => c.type === 'group' && (filter === 'all' || c.unreadCount > 0)), [conversations, filter]);
  const dms = useMemo(() => conversations.filter((c) => c.type === 'direct' && (filter === 'all' || c.unreadCount > 0)), [conversations, filter]);

  // Global search: conversations, contacts, and message content
  const gq = globalQuery.trim().toLowerCase();
  const globalResults = useMemo(() => {
    if (!gq) return { convs: [] as ConversationItem[], users: [] as UserProfile[] };
    return {
      convs: conversations
        .filter((c) => c.name.toLowerCase().includes(gq) || (c.lastMessage?.content || '').toLowerCase().includes(gq))
        .slice(0, 6),
      users: profiles
        .filter(
          (p) =>
            p.id !== myId &&
            (p.username.toLowerCase().includes(gq) || (p.remark || '').toLowerCase().includes(gq) || (p.bio || '').toLowerCase().includes(gq)),
        )
        .slice(0, 6),
    };
  }, [gq, conversations, profiles, myId]);

  useEffect(() => {
    if (!gq) {
      setMsgSearchResults([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      onSearchMessages(gq)
        .then((list) => {
          if (!cancelled) setMsgSearchResults(list);
        })
        .catch(() => undefined);
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [gq, onSearchMessages]);

  const doSend = useCallback(async () => {
    const text = draft;
    if (!text.trim() || !activeConversation) return;
    setDraftMap((m) => ({ ...m, [draftKey]: '' }));
    onDraftChange(activeConversation.id, '');
    setSending(true);
    setEmojiOpen(false);
    const repId = replyTarget?.id || null;
    setReplyTarget(null);
    nearBottomRef.current = true;
    if (inputRef.current) inputRef.current.style.height = 'auto';
    try {
      await onSend(text, repId);
    } catch {
      setDraftMap((m) => ({ ...m, [draftKey]: text }));
      onDraftChange(activeConversation.id, text);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  }, [draft, draftKey, activeConversation, onSend, replyTarget, onDraftChange]);

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>, kind: 'image' | 'file') => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onSendFile || uploading || !activeConversation) return;
    if (file.size > 50 * 1024 * 1024) {
      onToast('文件大小不能超过 50MB');
      return;
    }
    setUploading(true);
    try {
      await onSendFile(file, kind, replyTarget?.id || null);
      setReplyTarget(null);
    } catch {
      // toast 已由 App 提示
    } finally {
      setUploading(false);
      inputRef.current?.focus();
    }
  };

  const visibleMessages = chatQuery.trim()
    ? messages.filter((m) => !m.recalled && m.content.toLowerCase().includes(chatQuery.trim().toLowerCase()))
    : messages;

  const onlineOthers = profiles.filter((p) => p.id !== myId && onlineIds.has(p.id));
  const friendSet = new Set(friendIds);

  const openContactProfile = (p: UserProfile) => {
    onOpenUserProfile(p);
  };

  const renderConvRow = (c: ConversationItem) => {
    const selected = activeConvId === c.id && tab !== 'me';
    const unread = c.unreadCount > 0;
    const draftText = (drafts[c.id] || '').trim();
    const preview = c.lastMessage
      ? `${c.type === 'group' ? `${c.lastMessage.sender_name || ''}: ` : ''}${formatMessagePreview(c.lastMessage)}`
      : c.type === 'group'
        ? `${c.memberCount || 0} 位成员`
        : '开始对话';

    return (
      <div
        key={c.id}
        role="button"
        tabIndex={0}
        data-conv-id={c.id}
        data-conv-name={c.name}
        data-conv-type={c.type}
        onClick={() => {
          if (tab !== 'chats') onChangeTab('chats');
          onSelectConversation(c.id);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            if (tab !== 'chats') onChangeTab('chats');
            onSelectConversation(c.id);
          }
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onOpenConvMenu(c, e.clientX, e.clientY);
        }}
        className={`group relative flex w-full cursor-pointer select-none items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
          selected ? 'bg-md-sel text-md-on-sel' : 'hover:bg-md-container'
        }`}
      >
        <Avatar name={c.name} url={c.avatarUrl} size={40} group={c.type === 'group'} online={c.type === 'direct' ? !!c.peerOnline : undefined} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1">
              <span className={`truncate text-[14px] ${unread ? 'font-semibold' : 'font-medium'} ${selected ? 'text-md-on-sel' : 'text-md-on-surface'}`}>
                {c.name}
              </span>
              {c.pinned && <Icon name="pin" size={13} className="shrink-0 text-md-primary" />}
              {c.muted && <Icon name="notifications_off" size={14} className="shrink-0 text-md-tertiary" />}
            </span>
            <span className={`shrink-0 text-[11px] ${unread && !c.muted ? 'font-medium text-md-primary' : 'text-md-tertiary'} ${selected && !unread ? 'text-md-on-sel/70' : ''}`}>
              {formatListTime(c.lastMessage?.created_at || c.updatedAt)}
            </span>
          </div>
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <span className={`truncate text-[12px] ${selected ? 'text-md-on-sel/80' : 'text-md-secondary'}`}>
              {draftText ? (
                <>
                  <span className="mr-1 font-medium text-md-error">[草稿]</span>
                  {draftText}
                </>
              ) : (
                preview
              )}
            </span>
            {unread &&
              (c.muted ? (
                <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-md-tertiary" title={`${c.unreadCount} 条未读（免打扰）`} />
              ) : (
                <span className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-[#d93025] px-1 text-[10px] font-medium text-white">
                  {c.unreadCount > 99 ? '99+' : c.unreadCount}
                </span>
              ))}
          </div>
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            onOpenConvMenu(c, rect.left - 180, rect.bottom + 4);
          }}
          aria-label="会话更多选项"
          title="置顶 / 免打扰 / 备注 / 删除会话"
          className={`absolute right-2 bottom-2 hidden h-7 w-7 items-center justify-center rounded-full shadow-sm group-hover:flex ${
            selected ? 'bg-md-sel text-md-on-sel' : 'bg-md-surface text-md-secondary border border-md-outline-variant'
          }`}
        >
          <Icon name="more_horiz" size={17} />
        </button>
      </div>
    );
  };

  const renderContactsList = () => {
    const q = contactQuery.trim().toLowerCase();
    const others = profiles.filter((p) => p.id !== myId);
    const match = others.filter(
      (p) => !q || (p.remark || '').toLowerCase().includes(q) || p.username.toLowerCase().includes(q) || (p.bio || '').toLowerCase().includes(q),
    );
    const friends = match.filter((p) => friendSet.has(p.id));
    const nonFriends = match.filter((p) => !friendSet.has(p.id));

    const renderRow = (p: UserProfile, isFriend: boolean) => {
      const online = onlineIds.has(p.id);
      return (
        <div key={p.id} className="flex items-center rounded-xl pr-1.5 transition hover:bg-md-container">
          <button onClick={() => onOpenDirect(p.id)} className="flex min-w-0 flex-1 items-center gap-3 px-2.5 py-2.5 text-left">
            <span
              onClick={(e) => {
                e.stopPropagation();
                openContactProfile(p);
              }}
              title="查看资料"
            >
              <Avatar name={p.username} url={p.avatar_url} size={38} online={online} />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium text-md-on-surface">{profileLabel(p)}</div>
              <div className="truncate text-[12px] text-md-secondary">
                {p.remark ? `昵称：${p.username}` : online ? '在线' : p.bio || '离线'}
              </div>
            </div>
          </button>
          <div className="flex shrink-0 items-center gap-1">
            {!isFriend && (
              <button
                onClick={() => onOpenUserProfile(p)}
                title="加好友 / 发申请"
                className="h-7 rounded-full bg-md-sel px-2.5 text-[11px] font-medium text-md-on-sel hover:opacity-90"
              >
                加好友
              </button>
            )}
            <button
              onClick={() => onOpenUserProfile(p)}
              title="资料与备注"
              aria-label={`资料与备注 ${profileLabel(p)}`}
              className="flex h-7 w-7 items-center justify-center rounded-full text-md-secondary hover:bg-md-container-high"
            >
              <Icon name="more_horiz" size={17} />
            </button>
          </div>
        </div>
      );
    };

    return (
      <>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
        <div className="px-2.5 pb-2.5">
          <div className="flex h-9 items-center gap-2 rounded-full bg-md-container px-3">
            <Icon name="search" size={16} className="text-md-secondary" />
            <input
              value={contactQuery}
              onChange={(e) => setContactQuery(e.target.value)}
              placeholder="搜索昵称或备注"
              className="w-full bg-transparent text-[12px] text-md-on-surface placeholder:text-md-tertiary"
            />
          </div>
        </div>

        <button
          onClick={onOpenFriendRequests}
          className="mb-2 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-md-container"
        >
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-md-sel text-md-primary">
            <Icon name="person_add" size={19} />
          </span>
          <span className="flex-1 text-[14px] font-medium text-md-on-surface">新朋友</span>
          {pendingFriendCount > 0 ? (
            <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#d93025] px-1.5 text-[11px] font-medium text-white">
              {pendingFriendCount}
            </span>
          ) : (
            <Icon name="chevron_right" size={18} className="text-md-tertiary" />
          )}
        </button>
        {!isDemo && (
          <button
            onClick={() => setContactsSyncOpen(true)}
            data-testid="desktop-contacts-sync-entry"
            className="mb-2 flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-md-container"
          >
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-md-sel text-md-primary">
              <Icon name="contact_mail" size={19} />
            </span>
            <span className="flex-1 text-[14px] font-medium text-md-on-surface">邮箱通讯录同步</span>
            <Icon name="chevron_right" size={18} className="text-md-tertiary" />
          </button>
        )}

        {friends.length > 0 && (
          <div className="mb-2">
            <button onClick={() => setFriendsOpen((v) => !v)} className="flex w-full items-center gap-1 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-md-secondary">
              <Icon name="keyboard_arrow_down" size={16} className={`transition-transform ${friendsOpen ? '' : '-rotate-90'}`} />
              我的好友
              <span className="ml-auto text-[11px] text-md-tertiary">{friends.length}</span>
            </button>
            {friendsOpen && <div className="space-y-0.5">{friends.map((p) => renderRow(p, true))}</div>}
          </div>
        )}

        {nonFriends.length > 0 && (
          <div className="mt-1">
            <button onClick={() => setOthersOpen((v) => !v)} className="flex w-full items-center gap-1 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-medium text-md-secondary">
              <Icon name="keyboard_arrow_down" size={16} className={`transition-transform ${othersOpen ? '' : '-rotate-90'}`} />
              其他用户（可添加好友）
              <span className="ml-auto text-[11px] text-md-tertiary">{nonFriends.length}</span>
            </button>
            {othersOpen && <div className="space-y-0.5">{nonFriends.map((p) => renderRow(p, false))}</div>}
          </div>
        )}

        {match.length === 0 && (
          <div className="px-4 pt-12 text-center text-[12px] leading-relaxed text-md-tertiary">
            {q ? '没有找到匹配的联系人' : '暂无其他用户注册，分享网页链接给好友即可添加'}
          </div>
        )}
      </div>
      <ContactsSyncModal
        open={contactsSyncOpen}
        onClose={() => setContactsSyncOpen(false)}
        backend={backend}
        myId={myId}
        myEmail={email}
        onOpenDirect={onOpenDirect}
        onToast={onToast}
      />
      </>
    );
  };

  const hasSearchResults =
    globalResults.convs.length > 0 || globalResults.users.length > 0 || msgSearchResults.length > 0;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-md-surface text-md-on-surface">
      {/* Global Top App Bar */}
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
              placeholder="搜索会话、联系人或聊天记录…"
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
              <div className="absolute top-12 right-0 left-0 z-40 max-h-[440px] overflow-y-auto rounded-2xl border border-md-outline-variant bg-md-surface p-2 shadow-2xl">
                {!hasSearchResults ? (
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
                            <Avatar name={c.name} url={c.avatarUrl} size={32} group={c.type === 'group'} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-medium text-md-on-surface">{c.name}</div>
                              <div className="truncate text-[11px] text-md-secondary">{c.lastMessage ? formatMessagePreview(c.lastMessage) : '暂无消息'}</div>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    {globalResults.users.length > 0 && (
                      <div className="mb-1">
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
                            <Avatar name={u.username} url={u.avatar_url} size={32} online={onlineIds.has(u.id)} />
                            <div className="min-w-0 flex-1">
                              <div className="truncate text-[13px] font-medium text-md-on-surface">{profileLabel(u)}</div>
                              {u.remark && <div className="text-[11px] text-md-tertiary">昵称：{u.username}</div>}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    {msgSearchResults.length > 0 && (
                      <div>
                        <div className="px-3 py-1.5 text-[11px] font-medium text-md-secondary">聊天记录</div>
                        {msgSearchResults.slice(0, 10).map((m) => {
                          const conv = conversations.find((c) => c.id === m.conversation_id);
                          return (
                            <button
                              key={m.id}
                              onClick={() => {
                                const cid = m.conversation_id;
                                setGlobalOpen(false);
                                setGlobalQuery('');
                                onChangeTab('chats');
                                onJumpToMessage(m.id, cid);
                              }}
                              className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-md-container"
                            >
                              <Icon name="chat_bubble" size={18} className="shrink-0 text-md-tertiary" />
                              <div className="min-w-0 flex-1">
                                <div className="truncate text-[12px] text-md-on-surface">
                                  <span className="font-medium">{m.sender_name}</span>：{m.content.slice(0, 40)}
                                </div>
                                <div className="truncate text-[11px] text-md-tertiary">
                                  {conv?.name || '会话'} · {formatListTime(m.created_at)}
                                </div>
                              </div>
                            </button>
                          );
                        })}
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
              <Avatar name={myProfile.username} url={myProfile.avatar_url} size={32} />
            </button>
            {userMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setUserMenuOpen(false)} />
                <div className="absolute top-12 right-0 z-40 w-64 rounded-2xl border border-md-outline-variant bg-md-surface p-2 shadow-2xl">
                  <div className="mb-1.5 flex items-center gap-3 border-b border-md-outline-variant px-3 pt-2 pb-3">
                    <Avatar name={myProfile.username} url={myProfile.avatar_url} size={40} />
                    <div className="min-w-0">
                      <div className="truncate text-[14px] font-medium text-md-on-surface">{myProfile.username}</div>
                      <div className="truncate text-[11px] text-md-secondary">{email || (isDemo ? '演示账号' : '')}</div>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      setUserMenuOpen(false);
                      onChangeTab('me');
                    }}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                  >
                    <Icon name="settings" size={19} className="text-md-secondary" />
                    账号与设置
                  </button>
                  {!isDemo && onChangePassword && (
                    <button
                      onClick={() => {
                        setUserMenuOpen(false);
                        onChangePassword();
                      }}
                      className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                    >
                      <Icon name="lock" size={19} className="text-md-secondary" />
                      修改密码
                    </button>
                  )}
                  <button
                    onClick={() => {
                      setUserMenuOpen(false);
                      onChangeTheme(themeMode === 'dark' ? 'light' : 'dark');
                    }}
                    className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                  >
                    <Icon name={themeMode === 'dark' ? 'light_mode' : 'dark_mode'} size={19} className="text-md-secondary" />
                    切换深浅色外观
                  </button>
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
        {/* Left Sidebar */}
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
              className={`relative flex h-12 items-center justify-center gap-1.5 text-[14px] transition ${
                sideTab === 'contacts' ? 'font-medium text-md-primary' : 'text-md-secondary hover:text-md-on-surface'
              }`}
            >
              联系人
              {pendingFriendCount > 0 && (
                <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#d93025] px-1 text-[10px] font-medium text-white">
                  {pendingFriendCount}
                </span>
              )}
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
                <div className="relative">
                  <button
                    onClick={() => setPlusMenuOpen((v) => !v)}
                    title="新建聊天或群聊"
                    aria-label="新建聊天"
                    className="flex h-8 w-8 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container hover:text-md-on-surface"
                  >
                    <Icon name="add" size={20} />
                  </button>
                  {plusMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setPlusMenuOpen(false)} />
                      <div className="absolute top-9 right-0 z-40 w-40 rounded-2xl border border-md-outline-variant bg-md-surface p-1.5 shadow-xl">
                        <button
                          onClick={() => {
                            setPlusMenuOpen(false);
                            onChangeTab('contacts');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-md-on-surface hover:bg-md-container"
                        >
                          <Icon name="person_add" size={17} className="text-md-secondary" />
                          发起私聊
                        </button>
                        <button
                          onClick={() => {
                            setPlusMenuOpen(false);
                            onOpenGroupPicker('create');
                          }}
                          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] text-md-on-surface hover:bg-md-container"
                        >
                          <Icon name="group_add" size={17} className="text-md-secondary" />
                          创建群聊
                        </button>
                      </div>
                    </>
                  )}
                </div>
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
                            {dms.length > 0 ? dms.map(renderConvRow) : <div className="px-3 py-2 text-[12px] text-md-tertiary">暂无私信，点上方 + 找人聊天</div>}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </>
          ) : (
            renderContactsList()
          )}

          <div className="flex h-9 shrink-0 items-center justify-between border-t border-md-outline-variant bg-md-bg px-4 text-[11px] text-md-secondary">
            <span className="flex items-center gap-1.5">
              <span className={`h-1.5 w-1.5 rounded-full ${isDemo || realtimeOk !== false ? 'bg-[#1e8e3e]' : 'bg-md-error'}`} />
              {isDemo ? '本地演示模式' : realtimeOk !== false ? '实时连接正常' : '连接已断开，重连中…'}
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
                  onChangePassword={onChangePassword}
                  onToast={onToast}
                  isDesktop
                  embedded
                  onOpenDirect={onOpenDirect}
                />
              </div>
            </>
          ) : !activeConversation ? (
            <div className="min-h-0 flex-1 overflow-y-auto bg-md-surface px-10 py-12">
              <div className="mx-auto max-w-4xl">
                <h1 className="text-[30px] font-normal tracking-tight text-md-on-surface">欢迎使用 Chat</h1>
                <p className="mt-2 text-[15px] text-md-secondary">选择一个会话开始聊天，或从下方快速开始。</p>
                <div className="mt-8 grid grid-cols-1 gap-4 md:grid-cols-3">
                  <div className="flex flex-col rounded-3xl border border-md-outline-variant bg-md-container p-6">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-md-sel text-md-primary">
                      <Icon name="forum" size={24} />
                    </div>
                    <div className="mt-4 text-[16px] font-medium text-md-on-surface">公共大厅</div>
                    <p className="mt-1.5 flex-1 text-[13px] leading-relaxed text-md-secondary">进入公共群组，和在线用户一起交流。</p>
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
                    <p className="mt-1.5 flex-1 text-[13px] leading-relaxed text-md-secondary">当前有 {onlineOthers.length} 位用户在线，也可以给好友设置专属备注。</p>
                    <button
                      onClick={() => onChangeTab('contacts')}
                      className="mt-5 h-9 self-start rounded-full bg-md-sel px-4 text-[13px] font-medium text-md-on-sel hover:opacity-90"
                    >
                      选择联系人
                    </button>
                  </div>
                  <div className="flex flex-col rounded-3xl border border-md-outline-variant bg-md-container p-6">
                    <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-md-sel text-md-primary">
                      <Icon name="group_add" size={24} />
                    </div>
                    <div className="mt-4 text-[16px] font-medium text-md-on-surface">创建群聊</div>
                    <p className="mt-1.5 flex-1 text-[13px] leading-relaxed text-md-secondary">勾选联系人建立专属群聊，支持群公告与成员邀请。</p>
                    <button
                      onClick={() => onOpenGroupPicker('create')}
                      className="mt-5 h-9 self-start rounded-full bg-md-sel px-4 text-[13px] font-medium text-md-on-sel hover:opacity-90"
                    >
                      新建群聊
                    </button>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <>
              {/* Channel Header */}
              <div className="flex h-16 shrink-0 items-center justify-between border-b border-md-outline-variant bg-md-surface px-6">
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar
                    name={activeConversation.name}
                    url={activeConversation.avatarUrl}
                    size={38}
                    group={activeConversation.type === 'group'}
                  />
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <h1 className="truncate text-[16px] font-medium text-md-on-surface">{activeConversation.name}</h1>
                      {activeConversation.type === 'group' && (
                        <span className="rounded-md bg-md-container px-1.5 py-0.5 text-[10px] font-medium text-md-secondary">群聊</span>
                      )}
                      {activeConversation.pinned && <Icon name="pin" size={14} className="text-md-primary" />}
                      {activeConversation.muted && <Icon name="notifications_off" size={15} className="text-md-tertiary" />}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-md-secondary">
                      {activeConversation.type === 'group' ? (
                        <span>{activeConvMembers.length || activeConversation.memberCount || ''} 位成员 · 实时同步</span>
                      ) : activeConversation.peerOnline ? (
                        <>
                          <span className="h-1.5 w-1.5 rounded-full bg-[#1e8e3e]" />
                          <span>对方在线</span>
                          {activeConversation.peerUsername && activeConversation.name !== activeConversation.peerUsername && (
                            <span className="ml-1 text-md-tertiary">（昵称：{activeConversation.peerUsername}）</span>
                          )}
                        </>
                      ) : (
                        <span>对方离线{activeConversation.peerUsername && activeConversation.name !== activeConversation.peerUsername ? ` · 昵称：${activeConversation.peerUsername}` : ''}</span>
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
                    title={activeConversation.type === 'group' ? '群资料与成员' : '好友资料与详情'}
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

              {activeConversation.type === 'group' && activeConversation.announcement && (
                <div className="border-b border-md-outline-variant bg-md-container/60 px-6 py-2 text-[12px] text-md-secondary">
                  <div className="mx-auto flex max-w-[860px] items-start gap-2">
                    <Icon name="campaign" size={16} className="mt-0.5 shrink-0 text-md-primary" />
                    <div className="min-w-0 flex-1">
                      <span className="font-medium text-md-on-surface">群公告：</span>
                      <span className="whitespace-pre-wrap">{activeConversation.announcement}</span>
                    </div>
                  </div>
                </div>
              )}

              {/* Message stream */}
              <div className="relative min-h-0 flex-1 overflow-hidden">
              <div
                ref={scrollRef}
                onScroll={() => {
                  const el = scrollRef.current;
                  if (!el) return;
                  const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
                  nearBottomRef.current = near;
                  if (near) setNewMsgHint(false);
                }}
                className="h-full w-full overflow-y-auto overflow-x-hidden bg-md-surface"
              >
                <div className="mx-auto w-full max-w-[860px] px-6 py-6">
                  {hasMoreBefore && !chatQuery.trim() && onLoadOlder && (
                    <div className="mb-4 text-center">
                      <button
                        onClick={handleLoadOlderClick}
                        disabled={loadingOlder}
                        className="h-8 rounded-full bg-md-container px-4 text-[12px] font-medium text-md-primary transition hover:bg-md-container-high disabled:opacity-60"
                      >
                        {loadingOlder ? '正在加载…' : '加载更早的消息'}
                      </button>
                    </div>
                  )}
                  <div className="mb-6 flex items-start gap-4 rounded-3xl bg-md-container p-5">
                    <Avatar name={activeConversation.name} url={activeConversation.avatarUrl} size={44} group={activeConversation.type === 'group'} />
                    <div>
                      <div className="text-[15px] font-medium text-md-on-surface">
                        {activeConversation.type === 'group' ? `# ${activeConversation.name}` : `与 ${activeConversation.name} 的私聊`}
                      </div>
                      <p className="mt-1 text-[12px] leading-relaxed text-md-secondary">
                        {activeConversation.type === 'group'
                          ? '支持回复引用、表情回应、图片与文件发送；右键或长按消息可撤回（2 分钟内）与复制。点击右侧成员头像可查看资料或私聊。'
                          : '支持消息撤回、回复引用、图片文件发送。右键会话列表可设置好友备注、置顶或免打扰。'}
                      </p>
                    </div>
                  </div>

                  {visibleMessages.length === 0 ? (
                    <div className="py-16 text-center text-[13px] text-md-tertiary">{chatQuery ? '没有匹配的消息' : '暂时还没有消息，发送第一条消息吧'}</div>
                  ) : (
                    visibleMessages.map((m, idx) => {
                      if (m.recalled) {
                        return (
                          <div key={m.id} id={`msg-${m.id}`} className="my-2 text-center text-[12px] text-md-tertiary">
                            {m.sender_id === myId ? '你' : m.sender_name || '对方'} 撤回了一条消息
                          </div>
                        );
                      }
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
                          <div id={`msg-${m.id}`} className={`flex items-start gap-3 rounded-2xl transition-all ${mine ? 'flex-row-reverse' : 'flex-row'} ${lastInGroup ? 'mb-4' : 'mb-1.5'}`}>
                            {!mine && (
                              <div className="w-8 shrink-0">
                                {firstInGroup && (
                                  <button
                                    onClick={() => onOpenUserProfile({ id: m.sender_id, username: m.sender_username || m.sender_name, avatar_url: m.sender_avatar_url })}
                                    title="查看对方资料"
                                    className="block rounded-full"
                                  >
                                    <Avatar name={m.sender_name || 'U'} url={m.sender_avatar_url} size={32} />
                                  </button>
                                )}
                              </div>
                            )}
                            <div className={`flex min-w-0 max-w-[68%] flex-col ${mine ? 'items-end' : 'items-start'}`}>
                              {!mine && firstInGroup && (
                                <button
                                  onClick={() => onOpenUserProfile({ id: m.sender_id, username: m.sender_username || m.sender_name, avatar_url: m.sender_avatar_url })}
                                  className="mb-1 ml-1 text-[12px] font-medium text-md-secondary hover:text-md-primary"
                                >
                                  {m.sender_name || '好友'}
                                </button>
                              )}
                              <div className={`group flex max-w-full min-w-0 items-center gap-1.5 ${mine ? 'flex-row-reverse' : 'flex-row'}`}>
                                <div className="max-w-full min-w-0"
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    setMenu({ x: e.clientX, y: e.clientY, msg: m });
                                  }}
                                  onPointerDown={(e) => {
                                    startPtRef.current = { x: e.clientX, y: e.clientY };
                                    window.clearTimeout(pressTimerRef.current);
                                    pressTimerRef.current = window.setTimeout(() => {
                                      setMenu({ x: startPtRef.current.x, y: startPtRef.current.y, msg: m });
                                    }, 500);
                                  }}
                                  onPointerMove={(e) => {
                                    if (Math.abs(e.clientX - startPtRef.current.x) > 10 || Math.abs(e.clientY - startPtRef.current.y) > 10) {
                                      window.clearTimeout(pressTimerRef.current);
                                    }
                                  }}
                                  onPointerUp={() => window.clearTimeout(pressTimerRef.current)}
                                  onPointerCancel={() => window.clearTimeout(pressTimerRef.current)}
                                  onPointerLeave={() => window.clearTimeout(pressTimerRef.current)}
                                >
                                  <MessageBody msg={m} mine={mine} onOpenImage={onOpenImage} onJumpTo={(id) => onJumpToMessage(id)} />
                                </div>
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                    setMenu({ x: mine ? rect.left - 232 : rect.right + 6, y: rect.bottom + 4, msg: m });
                                  }}
                                  aria-label="消息操作"
                                  title="回复 / 表情回应 / 撤回"
                                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-md-tertiary opacity-0 transition hover:bg-md-container hover:text-md-on-surface focus:opacity-100 group-hover:opacity-100"
                                >
                                  <Icon name="more_horiz" size={18} />
                                </button>
                              </div>
                              <ReactionPills msg={m} myId={myId} onToggle={(msg, em) => onToggleReaction(msg.id, em)} />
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
              {newMsgHint && (
                <button
                  onClick={() => {
                    nearBottomRef.current = true;
                    setNewMsgHint(false);
                    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                  }}
                  className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-full bg-md-primary-bg px-4 py-1.5 text-[12px] font-medium text-md-on-primary shadow-lg"
                >
                  ↓ 有新消息，回到底部
                </button>
              )}
              </div>

              {/* Composer */}
              <div className="relative shrink-0 bg-md-surface px-6 pt-1 pb-5">
                <div className="mx-auto max-w-[860px]">
                  {replyTarget && (
                    <div className="mb-2 flex items-center gap-2 rounded-2xl bg-md-container px-4 py-2 text-[12px] text-md-secondary">
                      <Icon name="reply" size={16} className="shrink-0 text-md-primary" />
                      <div className="min-w-0 flex-1 truncate">
                        回复 <span className="font-medium text-md-on-surface">{replyTarget.sender_name || '对方'}</span>：
                        {formatMessagePreview({ content: replyTarget.content, msg_type: replyTarget.msg_type }).slice(0, 50)}
                      </div>
                      <button onClick={() => setReplyTarget(null)} aria-label="取消回复" className="text-md-tertiary hover:text-md-on-surface">
                        <Icon name="close" size={16} />
                      </button>
                    </div>
                  )}
                  {uploading && <div className="mb-2 px-2 text-[12px] font-medium text-md-primary">正在上传文件，请稍候…</div>}

                  <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => handleFilePicked(e, 'image')} />
                  <input ref={fileInputRef} type="file" className="hidden" onChange={(e) => handleFilePicked(e, 'file')} />

                  <div className="relative">
                    {emojiOpen && (
                      <>
                        <div className="fixed inset-0 z-20" onClick={() => setEmojiOpen(false)} />
                        <div className="absolute bottom-full left-0 z-30 mb-2 grid max-h-[230px] w-[340px] grid-cols-8 gap-0.5 overflow-y-auto rounded-3xl border border-md-outline-variant bg-md-surface p-3 shadow-2xl">
                          {EMOJI_LIST.map((em) => (
                            <button
                              key={em}
                              onClick={() => {
                                setDraftMap((m) => {
                                  const next = draft + em;
                                  onDraftChange(activeConversation.id, next);
                                  return { ...m, [draftKey]: next };
                                });
                                inputRef.current?.focus();
                              }}
                              className="flex h-8 w-8 items-center justify-center rounded-full text-[19px] hover:bg-md-container"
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
                          setDraftMap((m) => ({ ...m, [draftKey]: e.target.value }));
                          onDraftChange(activeConversation.id, e.target.value);
                          e.target.style.height = 'auto';
                          e.target.style.height = `${Math.min(e.target.scrollHeight, 140)}px`;
                        }}
                        onPaste={(e) => {
                          const items = e.clipboardData?.items || [];
                          for (const item of items) {
                            if (item.type.startsWith('image/')) {
                              const f = item.getAsFile();
                              if (f && onSendFile && !uploading) {
                                e.preventDefault();
                                setUploading(true);
                                onSendFile(f, 'image', replyTarget?.id || null)
                                  .then(() => setReplyTarget(null))
                                  .catch(() => undefined)
                                  .finally(() => setUploading(false));
                              }
                              return;
                            }
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                            e.preventDefault();
                            doSend();
                          }
                        }}
                        placeholder={replyTarget ? '回复消息…' : '发消息…（可直接 Ctrl+V 粘贴截图）'}
                        className="max-h-[140px] min-h-[48px] w-full resize-none bg-transparent px-5 pt-3.5 pb-1 text-[14px] leading-6 text-md-on-surface placeholder:text-md-tertiary"
                      />
                      <div className="flex items-center justify-between px-3 pb-2.5">
                        <div className="flex items-center gap-1">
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
                          <button
                            type="button"
                            onClick={() => imageInputRef.current?.click()}
                            disabled={!onSendFile || uploading}
                            title="发送图片"
                            aria-label="发送图片"
                            className="flex h-9 w-9 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container-high disabled:opacity-40"
                          >
                            <Icon name="image" size={21} />
                          </button>
                          <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={!onSendFile || uploading}
                            title="发送文件"
                            aria-label="发送文件"
                            className="flex h-9 w-9 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container-high disabled:opacity-40"
                          >
                            <Icon name="attach_file" size={21} />
                          </button>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="hidden text-[11px] text-md-tertiary lg:inline">Enter 发送 · Shift + Enter 换行</span>
                          <button
                            type="button"
                            onClick={doSend}
                            disabled={!draft.trim()}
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
              </div>
            </>
          )}
        </main>

        {/* Right Context Panel */}
        {rightPanelOpen && tab !== 'me' && activeConversation && (
          <aside className="flex w-[284px] shrink-0 flex-col border-l border-md-outline-variant bg-md-surface">
            <div className="flex h-16 shrink-0 items-center justify-between border-b border-md-outline-variant px-5">
              <span className="text-[15px] font-medium text-md-on-surface">
                {activeConversation.type === 'group' ? '群聊资料' : '好友详情'}
              </span>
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
                  <Avatar
                    name={activeConversation.name}
                    url={activeConversation.avatarUrl}
                    size={64}
                    group={activeConversation.type === 'group'}
                    online={activeConversation.type === 'direct' ? activeConversation.peerOnline : undefined}
                  />
                </div>
                <div className="mt-3 text-[16px] font-medium text-md-on-surface">{activeConversation.name}</div>
                <div className="mt-1 text-[12px] text-md-secondary">
                  {activeConversation.type === 'group'
                    ? `群聊 · ${activeConvMembers.length || activeConversation.memberCount || 0} 人`
                    : activeConversation.name !== activeConversation.peerUsername && activeConversation.peerUsername
                      ? `昵称：${activeConversation.peerUsername}`
                      : '私聊对话'}
                </div>
              </div>

              {activeConversation.type === 'direct' ? (
                <div className="space-y-3 p-4">
                  <button
                    onClick={() => activeConversation.peerId && onEditRemark(activeConversation.peerId)}
                    className="flex w-full items-center justify-between rounded-2xl bg-md-container px-4 py-3 text-left transition hover:bg-md-container-high"
                  >
                    <span className="text-[13px] text-md-on-surface">
                      {activeConversation.name !== activeConversation.peerUsername ? `备注：${activeConversation.name}` : '设置好友备注'}
                    </span>
                    <Icon name="edit" size={16} className="text-md-secondary" />
                  </button>
                  <button
                    onClick={() =>
                      activeConversation.peerId &&
                      onOpenUserProfile({ id: activeConversation.peerId, username: activeConversation.peerUsername, avatar_url: activeConversation.avatarUrl })
                    }
                    className="flex w-full items-center justify-between rounded-2xl bg-md-container px-4 py-3 text-left transition hover:bg-md-container-high"
                  >
                    <span className="text-[13px] text-md-on-surface">查看个人资料 / 好友管理</span>
                    <Icon name="chevron_right" size={18} className="text-md-secondary" />
                  </button>
                  <div className="rounded-2xl bg-md-container/70 p-3.5 text-[12px] leading-relaxed text-md-secondary">
                    右键左侧会话列表可以置顶、开启消息免打扰、标为未读或删除会话（不影响对方记录）。
                  </div>
                </div>
              ) : (
                <div className="p-4">
                  <GroupDetailPanel
                    conv={activeConversation}
                    members={activeConvMembers}
                    onlineIds={onlineIds}
                    myId={myId}
                    onOpenMember={(uid) => onOpenDirect(uid)}
                    onProfileMember={(m) => onOpenUserProfile(m)}
                    onEditName={onEditGroupName}
                    onEditAnnouncement={onEditGroupAnnouncement}
                    onInvite={() => onOpenGroupPicker('invite')}
                    onLeave={onLeaveGroup}
                    onRemoveMember={onRemoveMember}
                  />
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      <MessageMenu
        x={menu?.x || 0}
        y={menu?.y || 0}
        msg={menu?.msg || null}
        myId={myId}
        onClose={() => setMenu(null)}
        onReply={(m) => {
          setReplyTarget(m);
          inputRef.current?.focus();
        }}
        onCopy={(m) => onCopyText(m.content)}
        onRecall={(m) => onRecall(m.id)}
        onReact={(m, em) => onToggleReaction(m.id, em)}
      />
    </div>
  );
};
