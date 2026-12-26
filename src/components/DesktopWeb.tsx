import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ConversationItem, MessageItem, UserProfile } from '../lib/types';
import { formatMessagePreview } from '../lib/types';
import type { ChatBackend } from '../lib/chatApi';
import { Avatar } from './Avatar';
import { Icon } from './Icon';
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

/**
 * 桌面网页版（PC QQ 交互骨架 × Google Web 桌面视觉）
 * - 第 1 栏：64px 窄导航栏（头像账号菜单 + 消息/联系人 + 底部主题/设置）
 * - 第 2 栏：280px 列表栏（顶部全局搜索 + 新建入口，消息/联系人平铺列表）
 * - 第 3 栏：独立聊天区（标题栏、消息流、底部停靠式工具栏 + 输入区 + 发送按钮）
 * - 详情面板：默认收起，按需从右侧展开
 */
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
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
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
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const sideTab: 'chats' | 'contacts' = tab === 'contacts' ? 'contacts' : 'chats';
  const totalUnread = conversations.reduce((acc, c) => acc + (c.muted ? 0 : c.unreadCount), 0);
  const friendSet = new Set(friendIds);

  // Ctrl/Cmd + K 聚焦全局搜索，Esc 关闭浮层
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

  // 切换会话清理临时状态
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

  useEffect(() => {
    if (!scrollTarget) return;
    const el = document.getElementById(`msg-${scrollTarget.id}`);
    if (!el) return;
    nearBottomRef.current = false;
    el.scrollIntoView({ behavior: 'auto', block: 'center' });
    el.classList.add('ring-2', 'ring-md-primary', 'rounded-lg');
    window.setTimeout(() => el.classList.remove('ring-2', 'ring-md-primary', 'rounded-lg'), 2200);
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

  const visibleConvs = conversations.filter((c) => filter === 'all' || c.unreadCount > 0);

  // 全局搜索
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

  const hasSearchResults =
    globalResults.convs.length > 0 || globalResults.users.length > 0 || msgSearchResults.length > 0;

  // ---------------- 第 2 栏：会话行 ----------------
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
        className={`group relative flex w-full cursor-pointer select-none items-center gap-3 px-3 py-2.5 text-left transition-colors ${
          selected ? 'bg-md-sel text-md-on-sel' : 'hover:bg-md-container'
        }`}
      >
        <Avatar name={c.name} url={c.avatarUrl} size={40} group={c.type === 'group'} online={c.type === 'direct' ? !!c.peerOnline : undefined} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1">
              <span className={`truncate text-[14px] ${unread ? 'font-semibold' : 'font-medium'} ${selected ? 'text-md-on-sel' : 'text-md-on-surface'}`}>
                {c.name}
              </span>
              {c.pinned && <Icon name="pin" size={12} className="shrink-0 text-md-primary" />}
              {c.muted && <Icon name="notifications_off" size={13} className="shrink-0 text-md-tertiary" />}
            </span>
            <span className={`shrink-0 text-[11px] group-hover:opacity-0 ${unread && !c.muted ? 'font-medium text-md-primary' : 'text-md-tertiary'} ${selected && !unread ? 'text-md-on-sel/70' : ''}`}>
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
                <span className="h-2 w-2 shrink-0 rounded-full bg-md-tertiary" title={`${c.unreadCount} 条未读（免打扰）`} />
              ) : (
                <span className="flex h-[17px] min-w-[17px] shrink-0 items-center justify-center rounded-full bg-[#d93025] px-1 text-[10px] font-medium leading-none text-white">
                  {c.unreadCount > 99 ? '99+' : c.unreadCount}
                </span>
              ))}
          </div>
        </div>
        <button
          onClick={(e) => {
            e.stopPropagation();
            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
            onOpenConvMenu(c, rect.right + 4, rect.top);
          }}
          aria-label="会话更多选项"
          title="置顶 / 免打扰 / 备注 / 删除会话"
          className="absolute right-2.5 top-2 hidden h-5 w-5 items-center justify-center rounded bg-md-surface text-md-secondary shadow-sm ring-1 ring-md-outline-variant hover:text-md-on-surface group-hover:flex"
        >
          <Icon name="more_horiz" size={14} />
        </button>
      </div>
    );
  };

  // ---------------- 第 2 栏：联系人列表 ----------------
  const renderContactsList = () => {
    const q = contactQuery.trim().toLowerCase();
    const others = profiles.filter((p) => p.id !== myId);
    const match = others.filter(
      (p) => !q || (p.remark || '').toLowerCase().includes(q) || p.username.toLowerCase().includes(q) || (p.bio || '').toLowerCase().includes(q),
    );
    const friends = match.filter((p) => friendSet.has(p.id));
    const nonFriends = match.filter((p) => !friendSet.has(p.id));

    const renderRow = (p: UserProfile) => {
      const online = onlineIds.has(p.id);
      return (
        <div key={p.id} className="flex items-center rounded-md px-2 py-1.5 transition hover:bg-md-container">
          <button onClick={() => onOpenDirect(p.id)} className="flex min-w-0 flex-1 items-center gap-2.5 text-left">
            <Avatar name={p.username} url={p.avatar_url} size={34} online={online} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13.5px] font-medium text-md-on-surface">{profileLabel(p)}</div>
              <div className="truncate text-[11.5px] text-md-tertiary">
                {p.remark ? `昵称：${p.username}` : online ? '在线' : p.bio || '离线'}
              </div>
            </div>
          </button>
          <button
            onClick={() => onOpenUserProfile(p)}
            title="资料与备注"
            aria-label={`资料与备注 ${profileLabel(p)}`}
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-md-tertiary transition hover:bg-md-container-high hover:text-md-on-surface"
          >
            <Icon name="more_horiz" size={17} />
          </button>
        </div>
      );
    };

    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="px-3 pt-2.5 pb-1.5">
          <div className="flex h-8 items-center gap-1.5 rounded-md border border-md-outline-variant bg-md-surface px-2.5 focus-within:border-md-primary">
            <Icon name="search" size={15} className="shrink-0 text-md-tertiary" />
            <input
              value={contactQuery}
              onChange={(e) => setContactQuery(e.target.value)}
              placeholder="搜索昵称或备注"
              className="w-full bg-transparent text-[12.5px] text-md-on-surface outline-none placeholder:text-md-tertiary"
            />
          </div>
        </div>

        <div className="px-1.5">
          <button
            onClick={onOpenFriendRequests}
            className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition hover:bg-md-container"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-md-sel text-md-primary">
              <Icon name="person_add" size={18} />
            </span>
            <span className="flex-1 text-[13.5px] text-md-on-surface">新朋友</span>
            {pendingFriendCount > 0 ? (
              <span className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#d93025] px-1 text-[10px] font-medium text-white">
                {pendingFriendCount}
              </span>
            ) : (
              <Icon name="chevron_right" size={16} className="text-md-tertiary" />
            )}
          </button>
          <button
            onClick={() => setContactsSyncOpen(true)}
            data-testid="desktop-contacts-sync-entry"
            className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition hover:bg-md-container"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-md-sel text-md-primary">
              <Icon name="contact_mail" size={18} />
            </span>
            <span className="flex-1 text-[13.5px] text-md-on-surface">通讯录同步</span>
            <Icon name="chevron_right" size={16} className="text-md-tertiary" />
          </button>
        </div>

        <div className="mx-3 my-1.5 border-t border-md-outline-variant" />

        <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
          {friends.map(renderRow)}
          {nonFriends.map(renderRow)}
          {match.length === 0 && (
            <div className="px-4 pt-10 text-center text-[12px] leading-relaxed text-md-tertiary">
              {q ? '没有找到匹配的联系人' : '暂无联系人，可通过全局搜索或邀请链接添加好友'}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-md-surface text-md-on-surface">
      {/* 第 1 栏：PC QQ 式窄导航栏 */}
      <nav aria-label="主导航" className="relative z-30 flex w-[64px] shrink-0 flex-col items-center border-r border-md-outline-variant bg-md-rail py-3">
        <div className="relative mb-4">
          <button
            onClick={() => setUserMenuOpen((v) => !v)}
            aria-label="账号菜单"
            title="账号菜单"
            className="block rounded-full p-0.5 transition ring-md-primary/50 hover:ring-2 focus:outline-none focus:ring-2"
          >
            <Avatar name={myProfile.username} url={myProfile.avatar_url} size={38} online />
          </button>
          {userMenuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setUserMenuOpen(false)} />
              <div className="absolute top-0 left-full z-50 ml-3 w-60 rounded-lg border border-md-outline-variant bg-md-surface p-1.5 shadow-xl">
                <button
                  onClick={() => {
                    setUserMenuOpen(false);
                    onChangeTab('me');
                  }}
                  className="mb-1 flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left transition hover:bg-md-container"
                >
                  <Avatar name={myProfile.username} url={myProfile.avatar_url} size={36} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-medium text-md-on-surface">{myProfile.username}</div>
                    <div className="truncate text-[11px] text-md-secondary">{email || (isDemo ? '演示账号' : '')}</div>
                  </div>
                </button>
                <div className="my-1 border-t border-md-outline-variant" />
                <button
                  onClick={() => {
                    setUserMenuOpen(false);
                    onChangeTab('me');
                  }}
                  className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                >
                  <Icon name="settings" size={17} className="text-md-secondary" />
                  账号与设置
                </button>
                {!isDemo && onChangePassword && (
                  <button
                    onClick={() => {
                      setUserMenuOpen(false);
                      onChangePassword();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                  >
                    <Icon name="lock" size={17} className="text-md-secondary" />
                    修改密码
                  </button>
                )}
                {!isDemo && (
                  <>
                    <div className="my-1 border-t border-md-outline-variant" />
                    <button
                      onClick={() => {
                        setUserMenuOpen(false);
                        onSignOut();
                      }}
                      className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] font-medium text-md-error transition hover:bg-md-container"
                    >
                      <Icon name="logout" size={17} />
                      退出登录
                    </button>
                  </>
                )}
              </div>
            </>
          )}
        </div>

        <div className="flex flex-col items-center gap-1.5">
          <button
            onClick={() => onChangeTab('chats')}
            aria-label="消息"
            title="消息"
            className={`relative flex h-[52px] w-12 flex-col items-center justify-center gap-1 rounded-lg transition ${
              sideTab === 'chats' && tab !== 'me' ? 'bg-md-sel text-md-primary' : 'text-md-secondary hover:bg-md-container hover:text-md-on-surface'
            }`}
          >
            <span className="relative">
              <Icon name="chat_bubble" size={20} />
              {totalUnread > 0 && (
                <span className="absolute -top-1.5 -right-2.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-[#d93025] px-1 text-[9px] font-medium leading-none text-white ring-2 ring-md-rail">
                  {totalUnread > 99 ? '99+' : totalUnread}
                </span>
              )}
            </span>
            <span className="text-[11px] font-medium leading-none tracking-normal">消息</span>
          </button>

          <button
            onClick={() => onChangeTab('contacts')}
            aria-label="联系人"
            title="联系人"
            className={`relative flex h-[52px] w-12 flex-col items-center justify-center gap-1 rounded-lg transition ${
              sideTab === 'contacts' && tab !== 'me' ? 'bg-md-sel text-md-primary' : 'text-md-secondary hover:bg-md-container hover:text-md-on-surface'
            }`}
          >
            <span className="relative">
              <Icon name="person" size={21} />
              {pendingFriendCount > 0 && (
                <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-[#d93025] ring-2 ring-md-rail" />
              )}
            </span>
            <span className="text-[11px] leading-none tracking-normal">联系人</span>
          </button>
        </div>

        <div className="flex-1" />

        <div className="flex flex-col items-center gap-1">
          <button
            onClick={() => onChangeTheme(themeMode === 'dark' ? 'light' : 'dark')}
            title={themeMode === 'dark' ? '切换浅色模式' : '切换深色模式'}
            aria-label="切换深浅色"
            className="flex h-9 w-9 items-center justify-center rounded-md text-md-secondary transition hover:bg-md-container hover:text-md-on-surface"
          >
            <Icon name={themeMode === 'dark' ? 'light_mode' : 'dark_mode'} size={19} />
          </button>
          <button
            onClick={() => onChangeTab('me')}
            title="设置"
            aria-label="设置"
            className={`flex h-9 w-9 items-center justify-center rounded-md transition ${
              tab === 'me' ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container hover:text-md-on-surface'
            }`}
          >
            <Icon name="settings" size={19} />
          </button>
        </div>
      </nav>

      {/* 第 2 栏：列表栏（搜索 + 消息/联系人列表） */}
      <aside className="relative z-20 flex w-[280px] shrink-0 flex-col border-r border-md-outline-variant bg-md-bg">
        <div className="relative flex items-center gap-2 px-3 pt-3 pb-1.5">
          <div className="relative flex-1">
            <div className="flex h-8 items-center gap-1.5 rounded-md border border-md-outline-variant bg-md-surface px-2.5 transition focus-within:border-md-primary">
              <Icon name="search" size={15} className="shrink-0 text-md-tertiary" />
              <input
                ref={globalInputRef}
                value={globalQuery}
                onChange={(e) => {
                  setGlobalQuery(e.target.value);
                  setGlobalOpen(true);
                }}
                onFocus={() => setGlobalOpen(true)}
                placeholder="搜索会话、联系人或聊天记录…"
                className="w-full bg-transparent text-[12.5px] text-md-on-surface outline-none placeholder:text-md-tertiary"
              />
              {globalQuery ? (
                <button
                  onClick={() => {
                    setGlobalQuery('');
                    globalInputRef.current?.focus();
                  }}
                  aria-label="清空全局搜索"
                  className="text-md-tertiary hover:text-md-on-surface"
                >
                  <Icon name="close" size={13} />
                </button>
              ) : null}
            </div>

            {globalOpen && gq && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setGlobalOpen(false)} />
                <div className="absolute top-12 left-0 z-50 max-h-[440px] w-[360px] overflow-y-auto rounded-lg border border-md-outline-variant bg-md-surface p-1.5 shadow-xl">
                  {!hasSearchResults ? (
                    <div className="px-4 py-6 text-center text-[13px] text-md-tertiary">未找到与「{globalQuery}」相关的结果</div>
                  ) : (
                    <>
                      {globalResults.convs.length > 0 && (
                        <div className="mb-1">
                          <div className="px-2.5 py-1.5 text-[11px] font-medium text-md-secondary">会话</div>
                          {globalResults.convs.map((c) => (
                            <button
                              key={c.id}
                              onClick={() => {
                                setGlobalOpen(false);
                                setGlobalQuery('');
                                onChangeTab('chats');
                                onSelectConversation(c.id);
                              }}
                              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left hover:bg-md-container"
                            >
                              <Avatar name={c.name} url={c.avatarUrl} size={30} group={c.type === 'group'} />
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
                          <div className="px-2.5 py-1.5 text-[11px] font-medium text-md-secondary">联系人（点击发起私聊）</div>
                          {globalResults.users.map((u) => (
                            <button
                              key={u.id}
                              onClick={() => {
                                setGlobalOpen(false);
                                setGlobalQuery('');
                                onOpenDirect(u.id);
                              }}
                              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left hover:bg-md-container"
                            >
                              <Avatar name={u.username} url={u.avatar_url} size={30} online={onlineIds.has(u.id)} />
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
                          <div className="px-2.5 py-1.5 text-[11px] font-medium text-md-secondary">聊天记录</div>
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
                                className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left hover:bg-md-container"
                              >
                                <Icon name="chat_bubble" size={16} className="shrink-0 text-md-tertiary" />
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

          <div className="relative">
            <button
              onClick={() => setPlusMenuOpen((v) => !v)}
              title="发起聊天 / 创建群聊"
              aria-label="新建聊天"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-md-outline-variant bg-md-surface text-md-secondary transition hover:bg-md-container hover:text-md-on-surface"
            >
              <Icon name="add" size={18} />
            </button>
            {plusMenuOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setPlusMenuOpen(false)} />
                <div className="absolute top-full right-0 z-50 mt-1.5 w-44 rounded-lg border border-md-outline-variant bg-md-surface p-1 shadow-lg">
                  <button
                    onClick={() => {
                      setPlusMenuOpen(false);
                      onChangeTab('contacts');
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-md-on-surface hover:bg-md-container"
                  >
                    <Icon name="person_add" size={16} className="text-md-secondary" />
                    发起私聊
                  </button>
                  <button
                    onClick={() => {
                      setPlusMenuOpen(false);
                      onOpenGroupPicker('create');
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-md-on-surface hover:bg-md-container"
                  >
                    <Icon name="group_add" size={16} className="text-md-secondary" />
                    创建群聊
                  </button>
                  <button
                    onClick={() => {
                      setPlusMenuOpen(false);
                      setContactsSyncOpen(true);
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-[13px] text-md-on-surface hover:bg-md-container"
                  >
                    <Icon name="contact_mail" size={16} className="text-md-secondary" />
                    通讯录同步
                  </button>
                </div>
              </>
            )}
          </div>
        </div>

        {sideTab === 'chats' ? (
          <>
            <div className="flex h-9 shrink-0 items-center gap-6 border-b border-md-outline-variant px-4">
              {(['all', 'unread'] as const).map((f) => (
                <button
                  key={f}
                  onClick={() => setFilter(f)}
                  className={`relative flex h-9 items-center text-[13px] transition ${
                    filter === f ? 'font-medium text-md-primary' : 'text-md-secondary hover:text-md-on-surface'
                  }`}
                >
                  {f === 'all' ? '全部' : '未读'}
                  {filter === f && <span className="absolute inset-x-0 bottom-0 h-[2px] bg-md-primary" />}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto py-1">
              {visibleConvs.length === 0 ? (
                <div className="px-4 py-12 text-center text-[12px] text-md-tertiary">
                  {filter === 'unread' ? '暂无未读会话' : '还没有会话，点右上角 + 发起聊天'}
                </div>
              ) : (
                visibleConvs.map(renderConvRow)
              )}
            </div>
          </>
        ) : (
          renderContactsList()
        )}

        {!isDemo && realtimeOk === false && (
          <div className="flex h-7 shrink-0 items-center justify-center gap-1.5 border-t border-md-outline-variant bg-md-surface text-[11px] text-md-error">
            <span className="h-1.5 w-1.5 rounded-full bg-md-error" />
            连接已断开，正在重连…
          </div>
        )}
      </aside>

      {/* 第 3 栏：聊天主区域 */}
      <main className="flex min-w-0 flex-1 flex-col bg-md-surface">
        {tab === 'me' ? (
          <>
            <div className="flex h-12 shrink-0 items-center gap-3 border-b border-md-outline-variant bg-md-surface px-4">
              <button
                onClick={() => onChangeTab('chats')}
                className="flex h-8 items-center gap-1 rounded-md px-2.5 text-[13px] font-medium text-md-primary transition hover:bg-md-container"
              >
                <Icon name="arrow_back" size={17} />
                返回聊天
              </button>
              <span className="text-md-outline-variant">|</span>
              <h2 className="text-[14px] font-medium text-md-on-surface">账号与设置</h2>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto bg-md-bg">
              <div className="mx-auto max-w-[780px] px-4 py-3">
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
            </div>
          </>
        ) : !activeConversation ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center bg-md-surface px-6 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-md-container text-md-tertiary">
              <Icon name="forum" size={28} />
            </div>
            <p className="mt-4 text-[14px] text-md-secondary">选择一个会话开始聊天</p>
            <p className="mt-1 text-[12px] text-md-tertiary">按 Ctrl + K 可搜索联系人或聊天记录</p>
            <button
              onClick={onRetryLobby}
              className="mt-5 h-8 rounded-md border border-md-outline bg-md-surface px-4 text-[13px] font-medium text-md-primary transition hover:bg-md-container"
            >
              进入公共大厅
            </button>
          </div>
        ) : (
          <>
            {/* 窗口标题栏（单行桌面工具栏，无大头像） */}
            <div className="flex h-12 shrink-0 items-center justify-between border-b border-md-outline-variant bg-md-surface px-4">
              <div className="flex min-w-0 items-center">
                <h1 className="truncate text-[15px] font-medium text-md-on-surface">{activeConversation.name}</h1>
                {activeConversation.pinned && <Icon name="pin" size={13} className="ml-1.5 shrink-0 text-md-primary" />}
                {activeConversation.muted && <Icon name="notifications_off" size={14} className="ml-1 shrink-0 text-md-tertiary" />}
                <span className="ml-2.5 flex shrink-0 items-center gap-1 text-[12px] font-normal text-md-secondary">
                  {activeConversation.type === 'group' ? (
                    <span>{activeConvMembers.length || activeConversation.memberCount || 0} 位成员</span>
                  ) : activeConversation.peerOnline ? (
                    <>
                      <span className="h-1.5 w-1.5 rounded-full bg-[#1e8e3e]" />
                      <span>在线</span>
                    </>
                  ) : (
                    <span>离线</span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-0.5">
                <button
                  onClick={() => {
                    setSearchOpen((v) => !v);
                    setChatQuery('');
                  }}
                  title="搜索聊天记录"
                  aria-label="搜索聊天记录"
                  className={`flex h-8 w-8 items-center justify-center rounded-md transition ${
                    searchOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container hover:text-md-on-surface'
                  }`}
                >
                  <Icon name="search" size={19} />
                </button>
                <button
                  onClick={() => setRightPanelOpen((v) => !v)}
                  title={activeConversation.type === 'group' ? '群资料与成员' : '好友资料与详情'}
                  aria-label="成员与详情"
                  className={`flex h-8 w-8 items-center justify-center rounded-md transition ${
                    rightPanelOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container hover:text-md-on-surface'
                  }`}
                >
                  <Icon name={activeConversation.type === 'group' ? 'group' : 'info'} size={19} />
                </button>
                <button
                  onClick={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    onOpenConvMenu(activeConversation, rect.right - 200, rect.bottom + 4);
                  }}
                  title="会话设置（置顶 / 免打扰 / 备注）"
                  aria-label="会话设置菜单"
                  className="flex h-8 w-8 items-center justify-center rounded-md text-md-secondary transition hover:bg-md-container hover:text-md-on-surface"
                >
                  <Icon name="more_horiz" size={19} />
                </button>
              </div>
            </div>

            {searchOpen && (
              <div className="flex items-center gap-3 border-b border-md-outline-variant bg-md-bg px-4 py-2">
                <div className="flex h-8 max-w-md flex-1 items-center gap-2 rounded-md border border-md-outline-variant bg-md-surface px-2.5 focus-within:border-md-primary">
                  <Icon name="search" size={15} className="shrink-0 text-md-tertiary" />
                  <input
                    autoFocus
                    value={chatQuery}
                    onChange={(e) => setChatQuery(e.target.value)}
                    placeholder="在当前会话中搜索消息内容…"
                    className="w-full bg-transparent text-[13px] text-md-on-surface outline-none placeholder:text-md-tertiary"
                  />
                </div>
                <span className="text-[12px] text-md-secondary">{visibleMessages.length} 条结果</span>
                <button
                  onClick={() => {
                    setSearchOpen(false);
                    setChatQuery('');
                  }}
                  className="h-7 rounded-md px-2.5 text-[12px] text-md-primary hover:bg-md-container"
                >
                  关闭
                </button>
              </div>
            )}

            {activeConversation.type === 'group' && activeConversation.announcement && (
              <div className="border-b border-md-outline-variant bg-md-container/60 px-4 py-1.5 text-[12px] text-md-secondary">
                <div className="flex items-start gap-2">
                  <Icon name="campaign" size={15} className="mt-0.5 shrink-0 text-md-primary" />
                  <div className="min-w-0 flex-1">
                    <span className="font-medium text-md-on-surface">群公告：</span>
                    <span className="whitespace-pre-wrap">{activeConversation.announcement}</span>
                  </div>
                </div>
              </div>
            )}

            {/* 消息流 */}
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
                <div className="mx-auto w-full max-w-[960px] px-5 py-4">
                  {hasMoreBefore && !chatQuery.trim() && onLoadOlder && (
                    <div className="mb-3 text-center">
                      <button
                        onClick={handleLoadOlderClick}
                        disabled={loadingOlder}
                        className="h-7 rounded-md border border-md-outline-variant bg-md-surface px-3 text-[12px] font-medium text-md-primary transition hover:bg-md-container disabled:opacity-60"
                      >
                        {loadingOlder ? '正在加载…' : '加载更早的消息'}
                      </button>
                    </div>
                  )}
                  {visibleMessages.length === 0 ? (
                    <div className="py-16 text-center text-[13px] text-md-tertiary">
                      {chatQuery ? '没有匹配的消息' : '暂无消息记录'}
                    </div>
                  ) : (
                    visibleMessages.map((m, idx) => {
                      if (m.recalled) {
                        return (
                          <div key={m.id} id={`msg-${m.id}`} className="my-2 text-center text-[11.5px] text-md-tertiary">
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
                          {sep && !chatQuery && <div className="my-4 text-center text-[11px] text-md-tertiary">{formatDayLabel(m.created_at)}</div>}
                          <div
                            id={`msg-${m.id}`}
                            className={`flex items-start gap-2.5 rounded-lg transition-colors ${mine ? 'flex-row-reverse' : 'flex-row'} ${lastInGroup ? 'mb-3.5' : 'mb-1'}`}
                          >
                            <div className="w-8 shrink-0">
                              {firstInGroup ? (
                                <button
                                  onClick={() => onOpenUserProfile({ id: m.sender_id, username: m.sender_username || m.sender_name, avatar_url: m.sender_avatar_url })}
                                  title="查看资料"
                                  className="block rounded-full transition hover:opacity-85"
                                >
                                  <Avatar name={mine ? myProfile.username : m.sender_name || 'U'} url={mine ? myProfile.avatar_url : m.sender_avatar_url} size={32} />
                                </button>
                              ) : null}
                            </div>

                            <div className={`flex min-w-0 max-w-[min(68%,540px)] flex-col ${mine ? 'items-end' : 'items-start'}`}>
                              {!mine && activeConversation.type === 'group' && firstInGroup && (
                                <button
                                  onClick={() => onOpenUserProfile({ id: m.sender_id, username: m.sender_username || m.sender_name, avatar_url: m.sender_avatar_url })}
                                  className="mb-1 ml-0.5 text-[11.5px] text-md-tertiary hover:text-md-primary"
                                >
                                  {m.sender_name || '群成员'}
                                </button>
                              )}
                              <div className="group relative flex max-w-full min-w-0 items-center">
                                <div
                                  className="max-w-full min-w-0 select-text"
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    setMenu({ x: e.clientX, y: e.clientY, msg: m });
                                  }}
                                >
                                  <MessageBody msg={m} mine={mine} desktop onOpenImage={onOpenImage} onJumpTo={(id) => onJumpToMessage(id)} />
                                </div>
                                
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                    setMenu({ x: mine ? rect.left - 232 : rect.right + 6, y: rect.bottom + 4, msg: m });
                                  }}
                                  aria-label="消息操作"
                                  title="回复 / 表情回应 / 撤回"
                                  className={`absolute top-0.5 flex h-7 w-7 items-center justify-center rounded-md bg-md-surface text-md-secondary opacity-0 shadow-sm ring-1 ring-md-outline-variant transition hover:bg-md-container hover:text-md-on-surface focus:opacity-100 group-hover:opacity-100 ${mine ? '-right-9' : '-left-9'}`}
                                >
                                  <Icon name="more_horiz" size={17} />
                                </button>
                              </div>
                              <ReactionPills msg={m} myId={myId} onToggle={(msg, em) => onToggleReaction(msg.id, em)} />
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
                  className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 rounded-md bg-md-primary-bg px-3.5 py-1.5 text-[12px] font-medium text-md-on-primary shadow-md"
                >
                  ↓ 有新消息，回到底部
                </button>
              )}
            </div>

            {/* 底部停靠输入区（QQ PC 式：上工具栏 + 中间文本框 + 右下发送按钮） */}
            <div className="relative shrink-0 border-t border-md-outline-variant bg-md-surface">
              {replyTarget && (
                <div className="mx-3.5 mt-2 flex items-center gap-2 rounded-md bg-md-container px-3 py-1.5 text-[12px] text-md-secondary">
                  <Icon name="reply" size={14} className="shrink-0 text-md-primary" />
                  <div className="min-w-0 flex-1 truncate">
                    回复 <span className="font-medium text-md-on-surface">{replyTarget.sender_name || '对方'}</span>：
                    {formatMessagePreview({ content: replyTarget.content, msg_type: replyTarget.msg_type }).slice(0, 50)}
                  </div>
                  <button onClick={() => setReplyTarget(null)} aria-label="取消回复" className="text-md-tertiary hover:text-md-on-surface">
                    <Icon name="close" size={15} />
                  </button>
                </div>
              )}

              <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => handleFilePicked(e, 'image')} />
              <input ref={fileInputRef} type="file" className="hidden" onChange={(e) => handleFilePicked(e, 'file')} />

              {emojiOpen && (
                <>
                  <div className="fixed inset-0 z-20" onClick={() => setEmojiOpen(false)} />
                  <div className="absolute bottom-full left-3 z-30 mb-2 grid max-h-[240px] w-[340px] grid-cols-8 gap-0.5 overflow-y-auto rounded-lg border border-md-outline-variant bg-md-surface p-2.5 shadow-xl">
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
                        className="flex h-8 w-8 items-center justify-center rounded text-[19px] hover:bg-md-container"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                </>
              )}

              <div className="flex items-center justify-between px-3 pt-2 pb-0.5">
                <div className="flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => setEmojiOpen((v) => !v)}
                    title="表情"
                    aria-label="表情"
                    className={`flex h-8 w-8 items-center justify-center rounded-md transition ${
                      emojiOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container hover:text-md-on-surface'
                    }`}
                  >
                    <Icon name="mood" size={20} />
                  </button>
                  <button
                    type="button"
                    onClick={() => imageInputRef.current?.click()}
                    disabled={!onSendFile || uploading}
                    title="发送图片"
                    aria-label="发送图片"
                    className="flex h-8 w-8 items-center justify-center rounded-md text-md-secondary transition hover:bg-md-container hover:text-md-on-surface disabled:opacity-40"
                  >
                    <Icon name="image" size={19} />
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!onSendFile || uploading}
                    title="发送文件"
                    aria-label="发送文件"
                    className="flex h-8 w-8 items-center justify-center rounded-md text-md-secondary transition hover:bg-md-container hover:text-md-on-surface disabled:opacity-40"
                  >
                    <Icon name="attach_file" size={20} />
                  </button>
                </div>
                {uploading && <span className="px-2 text-[12px] font-medium text-md-primary">正在上传文件，请稍候…</span>}
              </div>

              <div className="px-3.5">
                <textarea
                  ref={inputRef}
                  rows={3}
                  value={draft}
                  onChange={(e) => {
                    setDraftMap((m) => ({ ...m, [draftKey]: e.target.value }));
                    onDraftChange(activeConversation.id, e.target.value);
                    e.target.style.height = 'auto';
                    e.target.style.height = `${Math.min(Math.max(e.target.scrollHeight, 72), 160)}px`;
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
                  placeholder={replyTarget ? '回复消息…' : '输入消息…'}
                  className="max-h-[160px] min-h-[72px] w-full resize-none bg-transparent py-1.5 text-[14px] leading-6 text-md-on-surface outline-none placeholder:text-md-tertiary"
                />
              </div>

              <div className="flex items-center justify-end gap-3 px-3.5 pb-3 pt-1">
                <span className="text-[11px] text-md-tertiary">Enter 发送 · Shift + Enter 换行</span>
                <button
                  type="button"
                  onClick={doSend}
                  disabled={!draft.trim()}
                  aria-label="发送"
                  title="发送（Enter）"
                  className={`h-8 min-w-[80px] rounded-md px-5 text-[13px] font-medium transition ${
                    draft.trim()
                      ? 'bg-md-primary-bg text-md-on-primary shadow-sm hover:opacity-90'
                      : 'cursor-default bg-md-container text-md-tertiary'
                  }`}
                >
                  发送
                </button>
              </div>
            </div>
          </>
        )}
      </main>

      {/* 右侧详情抽屉（默认收起，按需打开） */}
      {rightPanelOpen && tab !== 'me' && activeConversation && (
        <aside className="flex w-[300px] shrink-0 flex-col border-l border-md-outline-variant bg-md-surface">
          <div className="flex h-12 shrink-0 items-center justify-between border-b border-md-outline-variant px-4">
            <span className="text-[14px] font-medium text-md-on-surface">
              {activeConversation.type === 'group' ? '群聊资料' : '聊天详情'}
            </span>
            <button
              onClick={() => setRightPanelOpen(false)}
              aria-label="收起详情面板"
              className="flex h-7 w-7 items-center justify-center rounded-md text-md-secondary hover:bg-md-container hover:text-md-on-surface"
            >
              <Icon name="close" size={17} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {activeConversation.type === 'direct' ? (
              <>
                <div className="border-b border-md-outline-variant px-4 py-5 text-center">
                  <div className="flex justify-center">
                    <Avatar
                      name={activeConversation.name}
                      url={activeConversation.avatarUrl}
                      size={56}
                      online={activeConversation.peerOnline}
                    />
                  </div>
                  <div className="mt-2.5 text-[15px] font-medium text-md-on-surface">{activeConversation.name}</div>
                  <div className="mt-0.5 text-[12px] text-md-secondary">
                    {activeConversation.name !== activeConversation.peerUsername && activeConversation.peerUsername
                      ? `昵称：${activeConversation.peerUsername} · `
                      : ''}
                    {activeConversation.peerOnline ? '在线' : '离线'}
                  </div>
                </div>
                <div className="divide-y divide-md-outline-variant">
                  <button
                    onClick={() => activeConversation.peerId && onEditRemark(activeConversation.peerId)}
                    className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                  >
                    <span>{activeConversation.name !== activeConversation.peerUsername ? `备注：${activeConversation.name}` : '设置好友备注'}</span>
                    <Icon name="edit" size={15} className="text-md-tertiary" />
                  </button>
                  <button
                    onClick={() =>
                      activeConversation.peerId &&
                      onOpenUserProfile({ id: activeConversation.peerId, username: activeConversation.peerUsername, avatar_url: activeConversation.avatarUrl })
                    }
                    className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                  >
                    <span>查看资料 / 好友管理</span>
                    <Icon name="chevron_right" size={17} className="text-md-tertiary" />
                  </button>
                  <button
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      onOpenConvMenu(activeConversation, rect.left - 190, rect.top);
                    }}
                    className="flex w-full items-center justify-between px-4 py-3 text-left text-[13px] text-md-on-surface transition hover:bg-md-container"
                  >
                    <span>置顶 / 免打扰 / 删除会话</span>
                    <Icon name="chevron_right" size={17} className="text-md-tertiary" />
                  </button>
                </div>
              </>
            ) : (
              <div className="px-4 pb-4 pt-2">
                <GroupDetailPanel
                  conv={activeConversation}
                  members={activeConvMembers}
                  onlineIds={onlineIds}
                  myId={myId}
                  desktop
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

      <ContactsSyncModal
        open={contactsSyncOpen}
        onClose={() => setContactsSyncOpen(false)}
        backend={backend}
        myId={myId}
        myEmail={email}
        onOpenDirect={onOpenDirect}
        onToast={onToast}
      />
    </div>
  );
};
