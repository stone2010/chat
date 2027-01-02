import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConversationItem, MessageItem, UserProfile } from '../lib/types';
import { formatMessagePreview } from '../lib/types';
import type { ChatBackend } from '../lib/chatApi';
import { Avatar } from './Avatar';
import { PermissionCenter } from './PermissionCenter';
import { GithubCard, GitHubMark } from './GithubCard';
import { ContactsSyncModal, GithubFriendsModal } from './CommunityModals';
import { RobotSettingsModal } from './RobotSettingsModal';
import { Icon, type IconName } from './Icon';
import { isNativeAndroid, openMessageChannelSettings, openNotificationSettings } from '../lib/keepAlive';
import { UPDATE_CHECK_EVENT } from '../lib/update';
import { useVoiceRecorder } from '../lib/voice';
import {
  EMOJI_LIST,
  MessageBody,
  MessageMenu,
  ReactionPills,
  profileLabel,
} from './ChatExtras';

export type TabKey = 'chats' | 'contacts' | 'live' | 'me';
export type ThemeMode = 'light' | 'dark' | 'system';

export function formatListTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  if (d.toDateString() === now.toDateString()) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.floor((todayStart - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) {
    const weekdays = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
    return weekdays[d.getDay()];
  }
  return `${d.getMonth()}/${d.getDate()}`;
}

export function formatDayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  const yest = new Date(now.getTime() - 86400000);
  if (d.toDateString() === yest.toDateString()) return `昨天 ${hm}`;
  return `${d.getMonth()}月${d.getDate()}日 ${hm}`;
}

function shouldGroupWithPrev(prev: MessageItem | undefined, cur: MessageItem): boolean {
  if (!prev || prev.sender_id !== cur.sender_id || prev.recalled || cur.recalled) return false;
  return new Date(cur.created_at).getTime() - new Date(prev.created_at).getTime() < 5 * 60 * 1000;
}

function shouldShowTimeSeparator(prev: MessageItem | undefined, cur: MessageItem): boolean {
  if (!prev) return true;
  return new Date(cur.created_at).getTime() - new Date(prev.created_at).getTime() > 5 * 60 * 1000;
}


interface ConversationsPaneProps {
  conversations: ConversationItem[];
  activeConvId: string | null;
  myId: string;
  isDemo: boolean;
  themeMode: ThemeMode;
  onToggleTheme: () => void;
  onSelect: (id: string) => void;
  onSwitchTab: (t: TabKey) => void;
  isDesktop?: boolean;
  drafts?: Record<string, string>;
  onOpenConvMenu?: (conv: ConversationItem, x: number, y: number) => void;
  onCreateGroup?: () => void;
}

export const ConversationsPane: React.FC<ConversationsPaneProps> = ({
  conversations,
  activeConvId,
  isDemo,
  themeMode,
  onToggleTheme,
  onSelect,
  onSwitchTab,
  isDesktop,
  drafts = {},
  onOpenConvMenu,
  onCreateGroup,
}) => {
  const [query, setQuery] = useState('');
  const [plusOpen, setPlusOpen] = useState(false);
  const pressTimerRef = useRef<number | undefined>(undefined);
  const longPressRef = useRef(false);
  const startPtRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const q = query.trim().toLowerCase();

  useEffect(() => () => window.clearTimeout(pressTimerRef.current), []);

  const filtered = conversations.filter((c) => {
    if (!q) return true;
    return c.name.toLowerCase().includes(q) || (c.lastMessage?.content || '').toLowerCase().includes(q);
  });

  return (
    <div className="flex h-full flex-col bg-md-bg">
      <div className="shrink-0 pt-safe">
        <div className="flex items-center justify-between px-4 pt-4 pb-3">
          <h1 className="text-[22px] font-normal tracking-tight text-md-on-surface">消息</h1>
          <div className="flex items-center gap-0.5">
            {!isDesktop && (
              <button
                onClick={onToggleTheme}
                title={themeMode === 'dark' ? '切换浅色' : '切换深色'}
                aria-label="切换深浅色"
                className="flex h-10 w-10 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container"
              >
                <Icon name={themeMode === 'dark' ? 'light_mode' : 'dark_mode'} size={21} />
              </button>
            )}
            <div className="relative">
              <button
                onClick={() => setPlusOpen((v) => !v)}
                title="发起聊天或建群"
                aria-label="发起聊天"
                className="flex h-10 w-10 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container"
              >
                <Icon name="add" size={24} />
              </button>
              {plusOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setPlusOpen(false)} />
                  <div className="absolute top-11 right-0 z-40 w-40 rounded-2xl border border-md-outline-variant bg-md-surface p-1.5 shadow-xl">
                    <button
                      onClick={() => {
                        setPlusOpen(false);
                        onSwitchTab('contacts');
                      }}
                      className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] text-md-on-surface hover:bg-md-container"
                    >
                      <Icon name="person_add" size={18} className="text-md-secondary" />
                      发起私聊
                    </button>
                    {onCreateGroup && (
                      <button
                        onClick={() => {
                          setPlusOpen(false);
                          onCreateGroup();
                        }}
                        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left text-[13px] text-md-on-surface hover:bg-md-container"
                      >
                        <Icon name="group_add" size={18} className="text-md-secondary" />
                        创建群聊
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="px-3.5 pb-2.5">
          <div className="flex h-11 items-center gap-2.5 rounded-full bg-md-container px-4 transition focus-within:bg-md-surface focus-within:ring-2 focus-within:ring-md-primary/35">
            <Icon name="search" size={20} className="text-md-secondary" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索聊天"
              className="w-full bg-transparent text-[14px] text-md-on-surface placeholder:text-md-tertiary"
            />
            {query && (
              <button onClick={() => setQuery('')} aria-label="清除搜索" className="text-md-secondary hover:text-md-on-surface">
                <Icon name="close" size={18} />
              </button>
            )}
          </div>
        </div>

      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center pt-20 text-center">
            <Icon name="mark_chat_unread" size={32} className="text-md-tertiary" />
            <p className="mt-3 text-[14px] text-md-secondary">{query ? '没有找到匹配的聊天' : '暂无会话，去通讯录找好友聊聊吧'}</p>
          </div>
        ) : (
          <div className="space-y-0.5">
            {filtered.map((c) => {
              const selected = isDesktop && activeConvId === c.id;
              const unread = c.unreadCount > 0;
              const draft = (drafts[c.id] || '').trim();
              const preview = draft
                ? `【草稿】${draft}`
                : c.lastMessage
                  ? `${c.type === 'group' ? `${c.lastMessage.sender_name || ''}: ` : ''}${formatMessagePreview(c.lastMessage)}`
                  : c.type === 'group'
                    ? `${c.memberCount || 0} 位成员`
                    : '开始对话吧';
              return (
                <button
                  key={c.id}
                  onContextMenu={(e) => {
                    if (!onOpenConvMenu) return;
                    e.preventDefault();
                    onOpenConvMenu(c, e.clientX, e.clientY);
                  }}
                  onPointerDown={(e) => {
                    if (!onOpenConvMenu) return;
                    longPressRef.current = false;
                    startPtRef.current = { x: e.clientX, y: e.clientY };
                    window.clearTimeout(pressTimerRef.current);
                    pressTimerRef.current = window.setTimeout(() => {
                      longPressRef.current = true;
                      onOpenConvMenu(c, startPtRef.current.x, startPtRef.current.y);
                    }, 480);
                  }}
                  onPointerMove={(e) => {
                    if (Math.abs(e.clientX - startPtRef.current.x) > 10 || Math.abs(e.clientY - startPtRef.current.y) > 10) {
                      window.clearTimeout(pressTimerRef.current);
                    }
                  }}
                  onPointerUp={() => window.clearTimeout(pressTimerRef.current)}
                  onPointerCancel={() => window.clearTimeout(pressTimerRef.current)}
                  onPointerLeave={() => window.clearTimeout(pressTimerRef.current)}
                  onClick={() => {
                    if (longPressRef.current) {
                      longPressRef.current = false;
                      return;
                    }
                    onSelect(c.id);
                  }}
                  className={`flex w-full select-none items-center gap-3 rounded-2xl px-3 py-3 text-left transition-colors ${
                    selected ? 'bg-md-sel text-md-on-sel' : 'hover:bg-md-container'
                  }`}
                >
                  <Avatar name={c.name} url={c.avatarUrl} size={46} group={c.type === 'group'} online={c.type === 'direct' ? !!c.peerOnline : undefined} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1">
                        <span className={`truncate text-[15px] ${unread ? 'font-semibold' : 'font-medium'} ${selected ? 'text-md-on-sel' : 'text-md-on-surface'}`}>
                          {c.name}
                        </span>
                        {c.pinned && <Icon name="pin" size={13} className="shrink-0 text-md-primary" />}
                        {c.muted && <Icon name="notifications_off" size={14} className="shrink-0 text-md-tertiary" />}
                      </span>
                      <span className={`shrink-0 text-[12px] ${unread ? 'font-medium text-md-primary' : 'text-md-tertiary'}`}>
                        {formatListTime(c.lastMessage?.created_at || c.updatedAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span className={`truncate text-[13px] ${selected ? 'text-md-on-sel/85' : 'text-md-secondary'}`}>
                        {draft ? (
                          <>
                            <span className="mr-1 font-medium text-md-error">[草稿]</span>
                            {draft}
                          </>
                        ) : (
                          preview
                        )}
                      </span>
                      {unread &&
                        (c.muted ? (
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-md-tertiary" title={`${c.unreadCount} 条未读（免打扰）`} />
                        ) : (
                          <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[#d93025] px-1.5 text-[11px] font-medium text-white">
                            {c.unreadCount > 99 ? '99+' : c.unreadCount}
                          </span>
                        ))}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {isDemo && (
        <div className="px-4 pb-2 text-center text-[11px] text-md-tertiary">演示模式 · 数据仅保存在当前浏览器</div>
      )}
    </div>
  );
};

interface ContactsPaneProps {
  profiles: UserProfile[];
  onlineIds: Set<string>;
  myId: string;
  onOpenDirect: (peerId: string) => void;
  friendIds?: string[];
  incomingReqMap?: Record<string, string>;
  pendingFriendCount?: number;
  onOpenFriendRequests?: () => void;
  onOpenUserProfile?: (p: UserProfile) => void;
  onAddFriend?: (peerId: string) => void;
  onSearchUsers?: (query: string) => Promise<UserProfile[]>;
  isDesktop?: boolean;
  backend?: ChatBackend;
  myEmail?: string | null;
}

export const ContactsPane: React.FC<ContactsPaneProps> = ({
  profiles,
  onlineIds,
  myId,
  onOpenDirect,
  friendIds = [],
  incomingReqMap = {},
  pendingFriendCount = 0,
  onOpenFriendRequests,
  onOpenUserProfile,
  onAddFriend,
  onSearchUsers,
  backend,
  myEmail,
}) => {
  const [query, setQuery] = useState('');
  const [syncOpen, setSyncOpen] = useState(false);
  const [robotOpen, setRobotOpen] = useState(false);
  const [foundUsers, setFoundUsers] = useState<UserProfile[]>([]);
  const others = profiles.filter((p) => p.id !== myId);
  const qq = query.trim().toLowerCase();
  const filtered = others.filter(
    (p) =>
      (p.remark || '').toLowerCase().includes(qq) ||
      p.username.toLowerCase().includes(qq) ||
      (p.bio || '').toLowerCase().includes(qq),
  );
  const friendSet = new Set(friendIds);
  const friendsList = filtered.filter((p) => friendSet.has(p.id)).sort((a, b) => profileLabel(a).localeCompare(profileLabel(b), 'zh-CN'));
  const otherList = filtered.filter((p) => !friendSet.has(p.id));

  useEffect(() => {
    const q = query.trim();
    if (!q || !onSearchUsers) {
      setFoundUsers([]);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      onSearchUsers(q)
        .then((list) => {
          if (!cancelled) setFoundUsers(list.filter((p) => p.id !== myId));
        })
        .catch(() => {
          if (!cancelled) setFoundUsers([]);
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [query, onSearchUsers, myId]);

  const localIds = new Set([...friendsList, ...otherList].map((p) => p.id));
  const extraUsers = foundUsers.filter((p) => !localIds.has(p.id));

  const renderPerson = (p: UserProfile) => {
    const online = onlineIds.has(p.id);
    const isFriend = friendSet.has(p.id);
    const hasIncoming = !!incomingReqMap[p.id];
    return (
      <div key={p.id} className="flex items-center rounded-2xl pr-2 transition hover:bg-md-container">
        <button onClick={() => (isFriend ? onOpenDirect(p.id) : onOpenUserProfile ? onOpenUserProfile(p) : onOpenDirect(p.id))} className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left">
          <span
            onClick={(e) => {
              if (!onOpenUserProfile) return;
              e.stopPropagation();
              onOpenUserProfile(p);
            }}
            title="查看资料与备注"
          >
            <Avatar name={p.username} url={p.avatar_url} size={42} online={online} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-medium text-md-on-surface">{profileLabel(p)}</div>
            <div className="mt-0.5 truncate text-[12px] text-md-secondary">
              {p.remark ? `昵称：${p.username}` : p.bio || (online ? '在线' : '点击发起私聊')}
            </div>
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-1.5 pl-1">
          {hasIncoming ? (
            <button onClick={onOpenFriendRequests} className="h-8 rounded-full bg-md-sel px-3 text-[12px] font-medium text-md-on-sel">
              同意申请
            </button>
          ) : !isFriend && onAddFriend ? (
            <button
              onClick={() => onAddFriend(p.id)}
              className="h-8 rounded-full bg-md-sel px-3 text-[12px] font-medium text-md-on-sel hover:opacity-90"
            >
              加好友
            </button>
          ) : null}
          {onOpenUserProfile && (
            <button
              onClick={() => onOpenUserProfile(p)}
              aria-label="资料与设置"
              title="个人资料 / 备注"
              className="flex h-8 w-8 items-center justify-center rounded-full text-md-secondary hover:bg-md-container-high"
            >
              <Icon name="more_horiz" size={19} />
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col bg-md-bg">
      <div className="shrink-0 pt-safe">
        <div className="px-4 pt-4 pb-3">
          <h1 className="text-[22px] font-normal tracking-tight text-md-on-surface">通讯录</h1>
        </div>
        <div className="px-3.5 pb-3">
          <div className="flex h-11 items-center gap-2.5 rounded-full bg-md-container px-4 transition focus-within:bg-md-surface focus-within:ring-2 focus-within:ring-md-primary/35">
            <Icon name="search" size={20} className="text-md-secondary" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索昵称 / 签名，添加新朋友"
              className="w-full bg-transparent text-[14px] text-md-on-surface placeholder:text-md-tertiary"
            />
            {query && (
              <button onClick={() => setQuery('')} aria-label="清除搜索" className="text-md-secondary">
                <Icon name="close" size={18} />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-4">
        {onOpenFriendRequests && (
          <button
            onClick={onOpenFriendRequests}
            className="mb-3 flex w-full items-center gap-3 rounded-2xl bg-md-card px-3.5 py-3 text-left transition hover:bg-md-container"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-md-sel text-md-primary">
              <Icon name="person_add" size={20} />
            </span>
            <span className="flex-1 text-[15px] font-medium text-md-on-surface">新朋友</span>
            {pendingFriendCount > 0 ? (
              <span className="flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#d93025] px-1.5 text-[11px] font-medium text-white">
                {pendingFriendCount}
              </span>
            ) : (
              <Icon name="chevron_right" size={20} className="text-md-tertiary" />
            )}
          </button>
        )}

        {backend && (
          <button
            onClick={() => setSyncOpen(true)}
            data-testid="contacts-sync-entry"
            className="mb-3 flex w-full items-center gap-3 rounded-2xl bg-md-card px-3.5 py-3 text-left transition hover:bg-md-container"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-full bg-md-sel text-md-primary">
              <Icon name="contact_mail" size={20} />
            </span>
            <span className="flex-1">
              <span className="block text-[15px] font-medium text-md-on-surface">邮箱通讯录</span>
              <span className="mt-0.5 block text-[12px] text-md-secondary">同步通讯录文件，找到已在 Chat 的好友</span>
            </span>
            <Icon name="chevron_right" size={20} className="text-md-tertiary" />
          </button>
        )}

        {friendsList.length > 0 && (
          <div className="mb-2">
            <div className="px-3 py-1.5 text-[12px] font-medium text-md-secondary">我的好友 · {friendsList.length}</div>
            {friendsList.map(renderPerson)}
          </div>
        )}
        {otherList.length > 0 && (
          <div className="mt-2">
            <div className="px-3 py-1.5 text-[12px] font-medium text-md-secondary">其他用户 · {otherList.length}</div>
            {otherList.map(renderPerson)}
          </div>
        )}
        {extraUsers.length > 0 && (
          <div className="mt-2">
            <div className="px-3 py-1.5 text-[12px] font-medium text-md-secondary">搜索到的其他用户 · {extraUsers.length}</div>
            {extraUsers.map(renderPerson)}
          </div>
        )}
        {filtered.length === 0 && extraUsers.length === 0 && (
          <div className="flex flex-col items-center px-8 pt-16 text-center">
            <Icon name="group" size={34} className="text-md-tertiary" />
            <p className="mt-3 text-[13px] leading-relaxed text-md-secondary">
              {query ? '没有找到匹配的用户，换个关键词试试' : '暂无其他用户。好友注册同一服务器后会出现在这里。'}
            </p>
          </div>
        )}
      </div>
      {backend && (
        <ContactsSyncModal
          open={syncOpen}
          onClose={() => setSyncOpen(false)}
          backend={backend}
          myId={myId}
          myEmail={myEmail}
          onOpenDirect={onOpenDirect}
        />
      )}
    </div>
  );
};

export interface SharedChatActionProps {
  onSend: (content: string, replyToId?: string | null) => Promise<void>;
  onSendFile?: (file: File, kind: 'image' | 'file' | 'audio', replyToId?: string | null, transcript?: string) => Promise<void>;
  onSaveTranscript?: (msgId: string, text: string) => Promise<void>;
  onRecall: (messageId: string) => Promise<void>;
  onToggleReaction: (messageId: string, emoji: string) => Promise<void>;
  onCopyText: (text: string) => void;
  onOpenImage: (url: string, name?: string) => void;
  onDraftChange: (convId: string, text: string) => void;
  onToast: (msg: string) => void;
  onOpenGroupDetail?: () => void;
  onOpenUserProfile?: (user: { id: string; username?: string; avatar_url?: string | null }) => void;
  /** 语音通话：拨打私聊好友 */
  onVoiceCall?: (peerId: string, peerName: string) => void;
}

interface ChatRoomPaneProps extends SharedChatActionProps {
  conversation: ConversationItem | undefined;
  messages: MessageItem[];
  myId: string;
  online: boolean;
  onBack: () => void;
  isDesktop?: boolean;
  onOpenContacts?: () => void;
  hasMoreBefore?: boolean;
  onLoadOlder?: () => Promise<number>;
  scrollTarget?: { id: string; nonce: number } | null;
  onClearScrollTarget?: () => void;
  onJumpToMessage?: (msgId: string, convId?: string) => void;
}

export const ChatRoomPane: React.FC<ChatRoomPaneProps> = ({
  conversation,
  messages,
  myId,
  online,
  onBack,
  onSend,
  isDesktop,
  onOpenContacts,
  onSendFile,
  onSaveTranscript,
  onRecall,
  onToggleReaction,
  onCopyText,
  onOpenImage,
  onDraftChange,
  onToast,
  onOpenGroupDetail,
  onOpenUserProfile,
  onVoiceCall,
  hasMoreBefore,
  onLoadOlder,
  scrollTarget,
  onClearScrollTarget,
  onJumpToMessage,
}) => {
  const [draftMap, setDraftMap] = useState<Record<string, string>>({});
  const draftKey = conversation?.id || '';
  const draft = draftKey ? (draftKey in draftMap ? draftMap[draftKey] : (localStorage.getItem(`chat_draft_v1:${myId}:${draftKey}`) || '')) : '';
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [newMsgHint, setNewMsgHint] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [replyTarget, setReplyTarget] = useState<MessageItem | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; msg: MessageItem } | null>(null);
  const [announcementDismissed, setAnnouncementDismissed] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recorder = useVoiceRecorder({
    onToast,
    onDone: async (res) => {
      if (!onSendFile || !conversation) return;
      await onSendFile(res.file, 'audio', replyTarget?.id || null, res.transcript);
      setReplyTarget(null);
    },
  });
  const pressTimerRef = useRef<number | undefined>(undefined);
  const startPtRef = useRef({ x: 0, y: 0 });
  const nearBottomRef = useRef(true);
  const lastScrollConvRef = useRef<string | null>(null);
  const lastMsgIdRef = useRef<string | null>(null);
  const prependAnchorRef = useRef<{ height: number; top: number } | null>(null);
  const activeConvId = conversation?.id || null;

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

  useEffect(() => {
    setEmojiOpen(false);
    setPlusOpen(false);
    setSearchOpen(false);
    setSearchQuery('');
    setReplyTarget(null);
    setAnnouncementDismissed(false);
    if (inputRef.current) inputRef.current.style.height = 'auto';
  }, [conversation?.id]);

  // 草稿恢复/清空时自适应输入框高度（避免发送后或切会话后高度卡住）
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, 120);
    el.style.height = `${Math.max(next, 40)}px`;
    el.style.overflowY = el.scrollHeight > 120 ? 'auto' : 'hidden';
  }, [draft, conversation?.id]);

  // 软键盘弹出/收起（Android adjustResize + visualViewport）时，自动把最新消息滚到输入栏上方可见区域
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const onResize = () => {
      if (nearBottomRef.current || document.activeElement === inputRef.current) {
        window.requestAnimationFrame(() => {
          const el = scrollRef.current;
          if (el) el.scrollTop = el.scrollHeight;
        });
      }
    };
    vv.addEventListener('resize', onResize);
    return () => vv.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => () => window.clearTimeout(pressTimerRef.current), []);

  if (!conversation) {
    return (
      <div className="flex h-full flex-1 flex-col items-center justify-center bg-md-surface px-6 text-center">
        <div className="flex h-16 w-16 items-center justify-center rounded-full bg-md-sel text-md-primary">
          <Icon name="chat_bubble" size={30} filled />
        </div>
        <h2 className="mt-6 text-[28px] font-normal tracking-tight text-md-on-surface">今天想聊点什么？</h2>
        <p className="mt-2.5 max-w-sm text-[14px] leading-relaxed text-md-secondary">
          在左侧选择一个会话继续聊天，或者找一位好友发起私聊。
        </p>
        {onOpenContacts && (
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <button
              onClick={onOpenContacts}
              className="flex h-11 items-center gap-2 rounded-full bg-md-sel px-5 text-[14px] font-medium text-md-on-sel transition hover:opacity-90"
            >
              <Icon name="person" size={19} />
              找好友 / 发起私聊
            </button>
          </div>
        )}
      </div>
    );
  }

  const doSend = async () => {
    const text = draft;
    if (!text) return;
    setDraftMap((m) => ({ ...m, [draftKey]: '' }));
    onDraftChange(conversation.id, '');
    setSending(true);
    setEmojiOpen(false);
    const repId = replyTarget?.id || null;
    setReplyTarget(null);
    if (inputRef.current) inputRef.current.style.height = 'auto';
    try {
      await onSend(text, repId);
    } catch {
      setDraftMap((m) => ({ ...m, [draftKey]: text }));
      onDraftChange(conversation.id, text);
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  const handleFilePicked = async (e: React.ChangeEvent<HTMLInputElement>, kind: 'image' | 'file') => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onSendFile || uploading) return;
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

  const visibleMessages = searchQuery.trim()
    ? messages.filter((m) => !m.recalled && m.content.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : messages;

  return (
    <div className="flex h-full w-full flex-1 flex-col bg-md-surface">
      <div className="shrink-0 border-b border-md-outline-variant bg-md-surface pt-safe">
        <div className="flex h-16 items-center gap-2.5 px-3 sm:px-5">
          {!isDesktop && (
            <button
              onClick={onBack}
              aria-label="返回"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-md-on-surface transition hover:bg-md-container"
            >
              <Icon name="arrow_back" size={24} />
            </button>
          )}
          <button
            onClick={() => {
              if (conversation.type === 'group') onOpenGroupDetail?.();
              else if (conversation.peerId && onOpenUserProfile) onOpenUserProfile({ id: conversation.peerId, username: conversation.peerUsername, avatar_url: conversation.avatarUrl });
            }}
            title="查看聊天详情"
            className="flex shrink-0 rounded-full"
          >
            <Avatar
              name={conversation.name}
              url={conversation.avatarUrl}
              size={40}
              group={conversation.type === 'group'}
              online={conversation.type === 'direct' ? online : undefined}
            />
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[16px] font-medium text-md-on-surface">{conversation.name}</div>
            <div className="flex items-center gap-1.5 text-[12px] text-md-secondary">
              {conversation.type === 'group' ? (
                <span>{conversation.memberCount ? `${conversation.memberCount} 位成员` : '群聊'}</span>
              ) : online ? (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-[#1e8e3e]" />
                  <span>在线</span>
                </>
              ) : (
                <span>离线</span>
              )}
            </div>
          </div>
          {conversation.type === 'direct' && conversation.peerId && onVoiceCall && (
            <button
              onClick={() => conversation.peerId && onVoiceCall(conversation.peerId, conversation.name)}
              title="语音通话"
              aria-label="语音通话"
              className="flex h-10 w-10 items-center justify-center rounded-full text-[#1e8e3e] transition hover:bg-md-container"
            >
              <Icon name="call" size={22} />
            </button>
          )}
          <button
            onClick={() => {
              setSearchOpen((v) => !v);
              setSearchQuery('');
            }}
            title="搜索聊天记录"
            aria-label="搜索聊天记录"
            className={`flex h-10 w-10 items-center justify-center rounded-full transition ${
              searchOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container'
            }`}
          >
            <Icon name="search" size={21} />
          </button>
          <button
            onClick={() => {
              if (conversation.type === 'group') onOpenGroupDetail?.();
              else if (conversation.peerId && onOpenUserProfile) onOpenUserProfile({ id: conversation.peerId, username: conversation.peerUsername, avatar_url: conversation.avatarUrl });
            }}
            title={conversation.type === 'group' ? '群聊资料' : '好友资料'}
            aria-label={conversation.type === 'group' ? '群聊资料' : '好友资料'}
            className="flex h-10 w-10 items-center justify-center rounded-full text-md-secondary hover:bg-md-container"
          >
            <Icon name={conversation.type === 'group' ? 'group' : 'more_horiz'} size={21} />
          </button>
        </div>
        {searchOpen && (
          <div className="px-4 pb-3">
            <div className="flex h-10 items-center gap-2 rounded-full bg-md-container px-4">
              <Icon name="search" size={17} className="text-md-secondary" />
              <input
                autoFocus
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="在当前聊天中搜索…"
                className="w-full bg-transparent text-[13px] text-md-on-surface placeholder:text-md-tertiary"
              />
              <span className="shrink-0 text-[12px] text-md-tertiary">{visibleMessages.length} 条</span>
              <button onClick={() => { setSearchOpen(false); setSearchQuery(''); }} aria-label="关闭搜索" className="text-md-secondary">
                <Icon name="close" size={16} />
              </button>
            </div>
          </div>
        )}
        {conversation.type === 'group' && conversation.announcement && !announcementDismissed && (
          <div className="mx-3 mb-2.5 flex items-start gap-2 rounded-2xl bg-md-container px-3.5 py-2.5 text-[12px] text-md-secondary">
            <Icon name="campaign" size={16} className="mt-0.5 shrink-0 text-md-primary" />
            <div className="min-w-0 flex-1">
              <span className="font-medium text-md-on-surface">群公告：</span>
              {conversation.announcement}
            </div>
            <button onClick={() => setAnnouncementDismissed(true)} aria-label="收起群公告" className="text-md-tertiary">
              <Icon name="close" size={15} />
            </button>
          </div>
        )}
      </div>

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
        <div className="mx-auto w-full max-w-[840px] px-4 py-5 sm:px-8">
          {hasMoreBefore && !searchQuery.trim() && onLoadOlder && (
            <div className="mb-4 text-center">
              <button
                onClick={handleLoadOlderClick}
                disabled={loadingOlder}
                className="h-8 rounded-full bg-md-container px-4 text-[12px] font-medium text-md-primary disabled:opacity-60"
              >
                {loadingOlder ? '正在加载…' : '加载更早的消息'}
              </button>
            </div>
          )}
          {visibleMessages.length === 0 ? (
            <div className="py-20 text-center text-[13px] text-md-tertiary">
              {searchQuery ? '没有匹配的消息' : '还没有消息，打个招呼吧'}
            </div>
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
              const groupFirst = !shouldGroupWithPrev(prev, m);
              const groupLast = !(next && shouldGroupWithPrev(next, m) && !shouldShowTimeSeparator(m, next));
              const showTime = shouldShowTimeSeparator(prev, m);

              return (
                <div key={m.id}>
                  {showTime && !searchQuery && (
                    <div className="my-4 flex justify-center">
                      <span className="rounded-full bg-md-container px-3.5 py-1 text-[11px] font-medium text-md-secondary">
                        {formatDayLabel(m.created_at)}
                      </span>
                    </div>
                  )}
                  <div id={`msg-${m.id}`} className={`flex items-start gap-2.5 rounded-2xl transition-all ${mine ? 'flex-row-reverse' : 'flex-row'} ${groupLast ? 'mb-3.5' : 'mb-1.5'}`}>
                    {!mine && (
                      <div className="w-[34px] shrink-0">
                        {groupFirst && (
                          <button
                            onClick={() => onOpenUserProfile?.({ id: m.sender_id, username: m.sender_username || m.sender_name, avatar_url: m.sender_avatar_url })}
                            title="查看对方资料"
                            className="block rounded-full"
                          >
                            <Avatar name={m.sender_name || 'U'} url={m.sender_avatar_url} size={34} />
                          </button>
                        )}
                      </div>
                    )}
                    <div className={`flex min-w-0 max-w-[78%] flex-col sm:max-w-[68%] ${mine ? 'items-end' : 'items-start'}`}>
                      {!mine && conversation.type === 'group' && groupFirst && (
                        <button
                          onClick={() => onOpenUserProfile?.({ id: m.sender_id, username: m.sender_username || m.sender_name, avatar_url: m.sender_avatar_url })}
                          className="mb-1 ml-1 text-[12px] font-medium text-md-secondary hover:text-md-primary"
                        >
                          {m.sender_name || ''}
                        </button>
                      )}
                      <div className={`group flex max-w-full min-w-0 items-center gap-1 ${mine ? 'flex-row-reverse' : 'flex-row'}`}>
                        <div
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
                          className="max-w-full min-w-0 cursor-default select-text"
                        >
                          <MessageBody msg={m} mine={mine} onOpenImage={onOpenImage} onSaveTranscript={onSaveTranscript} onJumpTo={(id) => (onJumpToMessage ? onJumpToMessage(id) : undefined)} />
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
                            setMenu({ x: mine ? rect.left - 230 : rect.right + 6, y: rect.bottom + 4, msg: m });
                          }}
                          aria-label="消息操作"
                          title="回复 / 表情回应 / 撤回"
                          className="hidden h-7 w-7 shrink-0 items-center justify-center rounded-full text-md-tertiary transition hover:bg-md-container sm:flex sm:opacity-0 sm:group-hover:opacity-100"
                        >
                          <Icon name="more_horiz" size={17} />
                        </button>
                      </div>
                      <ReactionPills msg={m} myId={myId} onToggle={(msg, em) => onToggleReaction(msg.id, em)} />
                      {groupLast && (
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

      <div
        className="relative shrink-0 border-t border-md-outline-variant/60 bg-md-surface px-2.5 pt-2 sm:px-6"
        style={{ paddingBottom: 'calc(10px + env(safe-area-inset-bottom, 0px))' }}
      >
        <div className="mx-auto max-w-[840px]">
          {replyTarget && (
            <div className="mb-2 flex items-center gap-2 rounded-2xl bg-md-container px-3.5 py-2 text-[12px] text-md-secondary">
              <Icon name="reply" size={16} className="shrink-0 text-md-primary" />
              <div className="min-w-0 flex-1 truncate">
                回复 <span className="font-medium text-md-on-surface">{replyTarget.sender_name || '对方'}</span>：
                {formatMessagePreview({ content: replyTarget.content, msg_type: replyTarget.msg_type }).slice(0, 40)}
              </div>
              <button onClick={() => setReplyTarget(null)} aria-label="取消回复" className="text-md-tertiary hover:text-md-on-surface">
                <Icon name="close" size={16} />
              </button>
            </div>
          )}
          {uploading && <div className="mb-2 px-2 text-[12px] text-md-primary">正在上传并发送文件…</div>}
          {recorder.recording && (
            <div className="mb-2 flex items-center gap-2 rounded-2xl bg-rose-500/10 px-3.5 py-2 text-[12px] text-rose-600 dark:text-rose-300">
              <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" />
              <span className="shrink-0 font-medium">
                正在录音 {String(Math.floor(recorder.seconds / 60)).padStart(2, '0')}:{String(recorder.seconds % 60).padStart(2, '0')}
              </span>
              <span className="min-w-0 flex-1 truncate text-md-secondary">
                {recorder.liveText ? `识别：${recorder.liveText}` : '说话中…再点麦克风结束发送'}
              </span>
              <button type="button" onClick={recorder.cancel} className="shrink-0 text-[12px] text-md-secondary">
                取消
              </button>
            </div>
          )}
          <input ref={imageInputRef} type="file" accept="image/*" className="hidden" onChange={(e) => handleFilePicked(e, 'image')} />
          <input ref={fileInputRef} type="file" className="hidden" onChange={(e) => handleFilePicked(e, 'file')} />

          {emojiOpen && (
            <div className="mb-2 grid max-h-[208px] grid-cols-8 gap-1 overflow-y-auto rounded-2xl border border-md-outline-variant bg-md-container p-2.5 sm:grid-cols-10">
              {EMOJI_LIST.map((em) => (
                <button
                  key={em}
                  type="button"
                  onClick={() => {
                    const next = draft + em;
                    setDraftMap((m) => ({ ...m, [draftKey]: next }));
                    onDraftChange(conversation.id, next);
                    inputRef.current?.focus();
                  }}
                  className="flex h-9 w-full items-center justify-center rounded-full text-[21px] transition hover:bg-md-container-high"
                >
                  {em}
                </button>
              ))}
            </div>
          )}

          {plusOpen && !isDesktop && (
            <div className="mb-2 grid grid-cols-3 gap-3 rounded-2xl border border-md-outline-variant bg-md-container px-4 py-3.5">
              <button
                type="button"
                disabled={!onSendFile || uploading}
                onClick={() => {
                  setPlusOpen(false);
                  imageInputRef.current?.click();
                }}
                className="flex flex-col items-center gap-1.5 rounded-2xl py-1 text-md-on-surface transition active:scale-95 disabled:opacity-40"
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-md-surface text-md-primary shadow-sm">
                  <Icon name="image" size={24} />
                </span>
                <span className="text-[12px] text-md-secondary">相册图片</span>
              </button>
              <button
                type="button"
                disabled={!onSendFile || uploading}
                onClick={() => {
                  setPlusOpen(false);
                  fileInputRef.current?.click();
                }}
                className="flex flex-col items-center gap-1.5 rounded-2xl py-1 text-md-on-surface transition active:scale-95 disabled:opacity-40"
              >
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-md-surface text-md-primary shadow-sm">
                  <Icon name="attach_file" size={24} />
                </span>
                <span className="text-[12px] text-md-secondary">发送文件</span>
              </button>
              <button
                type="button"
                disabled={!onSendFile || uploading || recorder.busy}
                onClick={() => {
                  setPlusOpen(false);
                  if (recorder.recording) recorder.stop();
                  else recorder.start();
                }}
                className="flex flex-col items-center gap-1.5 rounded-2xl py-1 text-md-on-surface transition active:scale-95 disabled:opacity-40"
              >
                <span className={`flex h-12 w-12 items-center justify-center rounded-2xl bg-md-surface shadow-sm ${recorder.recording ? 'text-rose-500' : 'text-md-primary'}`}>
                  <Icon name={recorder.recording ? 'stop_circle' : 'mic'} size={24} />
                </span>
                <span className="text-[12px] text-md-secondary">{recorder.recording ? '结束录音' : '语音消息'}</span>
              </button>
            </div>
          )}

          <div className="flex items-end gap-1 rounded-[26px] border border-md-outline-variant bg-md-container px-2 py-1.5 transition-all focus-within:border-md-primary/50 focus-within:bg-md-surface focus-within:ring-2 focus-within:ring-md-primary/20">
            <button
              type="button"
              onClick={() => {
                setPlusOpen(false);
                setEmojiOpen((v) => !v);
              }}
              title="表情"
              aria-label="表情"
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
                emojiOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container-high'
              }`}
            >
              <Icon name="mood" size={22} />
            </button>

            {!isDesktop && (
              <button
                type="button"
                onClick={() => {
                  setEmojiOpen(false);
                  setPlusOpen((v) => !v);
                  inputRef.current?.blur();
                }}
                title="更多功能（图片、文件、语音）"
                aria-label="更多功能"
                className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition ${
                  plusOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container-high'
                }`}
              >
                <Icon name={plusOpen ? 'close' : 'add'} size={23} />
              </button>
            )}

            {isDesktop && (
              <>
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  disabled={!onSendFile || uploading}
                  title="发送图片"
                  aria-label="发送图片"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container-high disabled:opacity-40"
                >
                  <Icon name="image" size={21} />
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={!onSendFile || uploading}
                  title="发送文件"
                  aria-label="发送文件"
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container-high disabled:opacity-40"
                >
                  <Icon name="attach_file" size={21} />
                </button>
                <button
                  type="button"
                  onClick={() => (recorder.recording ? recorder.stop() : recorder.start())}
                  disabled={!onSendFile || uploading || recorder.busy}
                  title={recorder.recording ? '停止并发送语音' : '发送语音消息'}
                  aria-label="发送语音消息"
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition disabled:opacity-40 ${
                    recorder.recording ? 'bg-rose-500 text-white' : 'text-md-secondary hover:bg-md-container-high'
                  }`}
                >
                  <Icon name={recorder.recording ? 'stop_circle' : 'mic'} size={21} />
                </button>
              </>
            )}

            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                const val = e.target.value;
                setDraftMap((m) => ({ ...m, [draftKey]: val }));
                onDraftChange(conversation.id, val);
              }}
              onFocus={() => {
                setPlusOpen(false);
                if (nearBottomRef.current && scrollRef.current) {
                  window.setTimeout(() => {
                    const el = scrollRef.current;
                    if (el) el.scrollTop = el.scrollHeight;
                  }, 250);
                }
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
                const nativeKey = e.nativeEvent as KeyboardEvent;
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && nativeKey.keyCode !== 229) {
                  e.preventDefault();
                  doSend();
                }
              }}
              enterKeyHint="send"
              placeholder="发消息…"
              className="max-h-[120px] min-h-[36px] min-w-0 flex-1 resize-none self-center bg-transparent px-2 py-[6px] text-[16px] leading-[24px] text-md-on-surface placeholder:text-md-tertiary"
            />

            {recorder.recording ? (
              <button
                type="button"
                onClick={() => recorder.stop()}
                aria-label="停止并发送语音"
                title="停止并发送语音"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-500 text-white transition hover:opacity-90"
              >
                <Icon name="stop_circle" size={20} />
              </button>
            ) : draft.trim() ? (
              <button
                type="button"
                onClick={doSend}
                disabled={sending}
                aria-label="发送"
                title="发送"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-md-primary-bg text-md-on-primary transition hover:opacity-90 disabled:opacity-60"
              >
                <Icon name="send" filled size={19} />
              </button>
            ) : !isDesktop ? (
              <button
                type="button"
                onClick={() => (recorder.busy ? undefined : recorder.start())}
                disabled={!onSendFile || uploading || recorder.busy}
                aria-label="发送语音消息"
                title="发送语音消息"
                data-testid="mobile-voice-btn"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container-high disabled:opacity-40"
              >
                <Icon name="mic" size={22} />
              </button>
            ) : (
              <button
                type="button"
                onClick={doSend}
                disabled
                aria-label="发送"
                title="发送"
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-md-container-high text-md-tertiary"
              >
                <Icon name="send" size={19} />
              </button>
            )}
          </div>
          {isDesktop && <div className="mt-2 text-center text-[11px] text-md-tertiary">Enter 发送 · Shift + Enter 换行</div>}
        </div>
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

interface ProfilePaneProps {
  profile: UserProfile;
  email: string | null;
  backend: ChatBackend;
  isDemo: boolean;
  themeMode: ThemeMode;
  onChangeTheme: (t: ThemeMode) => void;
  onProfileUpdated: (p: UserProfile) => void;
  onSignOut: () => void;
  onOpenConfig: () => void;
  onReplayOnboarding: () => void;
  onChangePassword?: () => void;
  onToast?: (msg: string) => void;
  isDesktop?: boolean;
  embedded?: boolean;
  onOpenDirect?: (peerId: string) => void;
  appVersion?: string;
}

export const ProfilePane: React.FC<ProfilePaneProps> = ({
  profile,
  email,
  backend,
  isDemo,
  themeMode,
  onChangeTheme,
  onProfileUpdated,
  onSignOut,
  onOpenConfig,
  onReplayOnboarding,
  onChangePassword,
  onToast,
  embedded,
  onOpenDirect,
  appVersion,
}) => {
  const [editing, setEditing] = useState(false);
  const [username, setUsername] = useState(profile.username);
  const [bio, setBio] = useState(profile.bio);
  const [saving, setSaving] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [ghBindOpen, setGhBindOpen] = useState(false);
  const [ghToken, setGhToken] = useState('');
  const [ghBusy, setGhBusy] = useState(false);
  const [confirmUnbind, setConfirmUnbind] = useState(false);
  const [ghFriendsOpen, setGhFriendsOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [robotOpen, setRobotOpen] = useState(false);
  const [emailVerifyOpen, setEmailVerifyOpen] = useState(false);
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyTip, setVerifyTip] = useState<string | null>(null);

  const bindGithub = async () => {
    if (!ghToken.trim() || ghBusy) return;
    setGhBusy(true);
    try {
      const updated = await backend.githubBind(ghToken.trim());
      setGhToken('');
      setGhBindOpen(false);
      onProfileUpdated(updated);
      onToast?.('GitHub 账号验证并绑定成功');
    } catch (err: any) {
      onToast?.(err?.message || 'GitHub 绑定失败');
    } finally {
      setGhBusy(false);
    }
  };

  const unbindGithub = async () => {
    if (!confirmUnbind) {
      setConfirmUnbind(true);
      return;
    }
    setGhBusy(true);
    try {
      await backend.githubUnbind();
      const updated = await backend.getMyProfile();
      if (updated) onProfileUpdated(updated);
      setConfirmUnbind(false);
      onToast?.('已解绑 GitHub 账号');
    } catch (err: any) {
      onToast?.(err?.message || '解绑失败');
    } finally {
      setGhBusy(false);
    }
  };

  const refreshGithub = async () => {
    if (ghBusy) return;
    setGhBusy(true);
    try {
      const updated = await backend.githubRefresh();
      onProfileUpdated(updated);
      onToast?.('GitHub 数据已刷新');
    } catch (err: any) {
      onToast?.(err?.message || '刷新失败');
    } finally {
      setGhBusy(false);
    }
  };

  useEffect(() => {
    setUsername(profile.username);
    setBio(profile.bio);
  }, [profile]);

  const saveProfile = async () => {
    if (!username.trim()) {
      onToast?.('昵称不能为空');
      return;
    }
    setSaving(true);
    try {
      const updated = await backend.updateMyProfile({ username: username.trim().slice(0, 24), bio: bio.trim().slice(0, 120) });
      onProfileUpdated(updated);
      setEditing(false);
      onToast?.('资料已保存');
    } catch (err: any) {
      onToast?.(err?.message || '保存资料失败');
    } finally {
      setSaving(false);
    }
  };

  const handleAvatarFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setAvatarUploading(true);
    try {
      const url = await backend.uploadAvatar(file);
      const updated = await backend.updateMyProfile({ avatar_url: url });
      onProfileUpdated(updated);
      onToast?.('头像已更新');
    } catch (err: any) {
      onToast?.(err?.message || '头像上传失败');
    } finally {
      setAvatarUploading(false);
    }
  };

  return (
    <div className={embedded ? '' : 'h-full overflow-y-auto bg-md-bg pt-safe'}>
      <div className={embedded ? 'mx-auto w-full max-w-3xl px-6 pt-2 pb-10' : 'mx-auto w-full max-w-2xl px-4 pt-5 pb-10 sm:px-6'}>
        {!embedded && <h1 className="px-1 pb-4 text-[22px] font-normal tracking-tight text-md-on-surface">我的</h1>}

        <div className="rounded-3xl border border-md-outline-variant bg-md-card p-5 sm:p-6">
          {!editing ? (
            <div className="flex flex-wrap items-center gap-4">
              <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarFile} />
              <button
                onClick={() => avatarInputRef.current?.click()}
                title="点击更换头像"
                className="relative rounded-full transition hover:opacity-85"
              >
                <Avatar name={profile.username} url={profile.avatar_url} size={68} />
                <span className="absolute right-0 bottom-0 flex h-6 w-6 items-center justify-center rounded-full bg-md-primary-bg text-md-on-primary ring-2 ring-md-card">
                  <Icon name="edit" size={13} />
                </span>
              </button>
              <div className="min-w-0 flex-1">
                <div className="text-[22px] font-medium text-md-on-surface">{profile.username}</div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 break-all text-[13px] text-md-secondary">
                  <span>{avatarUploading ? '正在上传头像…' : email || (isDemo ? '演示账号' : '')}</span>
                  {!isDemo && email && profile.email_verified && (
                    <span className="inline-flex items-center gap-0.5 rounded-full bg-[#1e8e3e]/10 px-2 py-0.5 text-[11px] font-medium text-[#137333] dark:text-[#6dd58c]">
                      <Icon name="verified" size={12} />
                      邮箱已验证
                    </span>
                  )}
                </div>
                {!isDemo && email && !profile.email_verified && (
                  <div className="mt-1">
                    <button
                      onClick={() => setEmailVerifyOpen((v) => !v)}
                      className="text-[12px] font-medium text-md-primary hover:underline"
                    >
                      邮箱尚未验证 · 点击验证
                    </button>
                  </div>
                )}
                {profile.bio && <div className="mt-1.5 text-[14px] text-md-secondary">{profile.bio}</div>}
              </div>
              <button
                onClick={() => setEditing(true)}
                className="flex h-10 items-center gap-1.5 rounded-full border border-md-outline px-4 text-[13px] font-medium text-md-primary transition hover:bg-md-container"
              >
                <Icon name="edit" size={16} />
                修改用户名
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">用户名（好友看到的名称）</label>
                <input
                  value={username}
                  maxLength={24}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="用户名"
                  className="h-11 w-full rounded-xl border border-md-outline bg-md-surface px-3.5 text-[15px] text-md-on-surface focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">个性签名</label>
                <input
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="签名（选填）"
                  className="h-11 w-full rounded-xl border border-md-outline bg-md-surface px-3.5 text-[15px] text-md-on-surface focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button onClick={() => setEditing(false)} className="h-10 rounded-full px-5 text-[14px] font-medium text-md-secondary hover:bg-md-container">
                  取消
                </button>
                <button
                  onClick={saveProfile}
                  disabled={saving}
                  className="h-10 rounded-full bg-md-primary-bg px-6 text-[14px] font-medium text-md-on-primary hover:opacity-90 disabled:opacity-60"
                >
                  {saving ? '保存中…' : '保存'}
                </button>
              </div>
            </div>
          )}
        </div>

        {emailVerifyOpen && !profile.email_verified && (
          <div className="mt-4 rounded-3xl border border-md-outline-variant bg-md-card p-5">
            <div className="text-[14px] font-medium text-md-on-surface">验证邮箱地址</div>
            <p className="mt-1 text-[12px] leading-relaxed text-md-secondary">向 {email} 发送验证邮件，输入验证码或点击邮件链接即可完成验证。</p>
            <div className="mt-3 flex gap-2">
              <input
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder="输入验证码"
                className="h-10 min-w-0 flex-1 rounded-xl border border-md-outline bg-md-surface px-3 font-mono text-[15px] tracking-widest text-md-on-surface"
              />
              <button
                disabled={ghBusy}
                onClick={async () => {
                  setGhBusy(true);
                  const res = await backend.authVerifyEmailOtp(email || '', verifyCode);
                  setGhBusy(false);
                  if (res.ok) {
                    const updated = await backend.getMyProfile();
                    if (updated) onProfileUpdated(updated);
                    setEmailVerifyOpen(false);
                    setVerifyTip(null);
                    onToast?.('邮箱验证成功');
                  } else setVerifyTip(res.message || '验证失败');
                }}
                className="h-10 rounded-xl bg-md-primary-bg px-4 text-[13px] font-medium text-md-on-primary disabled:opacity-60"
              >
                验证
              </button>
            </div>
            <button
              disabled={ghBusy}
              onClick={async () => {
                setGhBusy(true);
                const res = await backend.authResendSignupOtp(email || '');
                setGhBusy(false);
                setVerifyTip(res.message || null);
              }}
              className="mt-2.5 text-[12px] font-medium text-md-primary"
            >
              发送 / 重发验证邮件
            </button>
            {verifyTip && <p className="mt-1.5 text-[12px] text-md-secondary">{verifyTip}</p>}
          </div>
        )}

        {!isDemo && (
          <div className="mt-4 rounded-3xl border border-md-outline-variant bg-md-card p-5">
            <div className="flex items-center justify-between pb-3">
              <div className="flex items-center gap-2 text-[14px] font-medium text-md-on-surface">
                <GitHubMark size={18} />
                <span>GitHub 开发者名片</span>
              </div>
              {profile.github_data ? (
                <span className="font-mono text-[11px] text-[#1e8e3e] dark:text-[#3fb950]">● connected</span>
              ) : (
                <span className="text-[12px] text-md-tertiary">未绑定</span>
              )}
            </div>

            {profile.github_data ? (
              <>
                <GithubCard profile={profile} />
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <button
                    onClick={refreshGithub}
                    disabled={ghBusy}
                    className="flex h-9 items-center gap-1.5 rounded-full bg-md-sel px-3.5 text-[12px] font-medium text-md-on-sel hover:opacity-90 disabled:opacity-50"
                  >
                    <Icon name="refresh" size={15} />
                    刷新数据
                  </button>
                  <button
                    onClick={() => setGhFriendsOpen(true)}
                    className="flex h-9 items-center gap-1.5 rounded-full bg-md-primary-bg px-3.5 text-[12px] font-medium text-md-on-primary hover:opacity-90"
                    data-testid="github-friends-btn"
                  >
                    <Icon name="group_add" size={16} />
                    GitHub 好友邀请
                  </button>
                  <button
                    onClick={unbindGithub}
                    disabled={ghBusy}
                    className={`ml-auto flex h-9 items-center rounded-full px-3 text-[12px] font-medium ${confirmUnbind ? 'bg-md-error-container text-md-on-error-container' : 'text-md-secondary hover:bg-md-container'}`}
                  >
                    {confirmUnbind ? '再次点击确认解绑' : '解绑'}
                  </button>
                </div>
              </>
            ) : (
              <div className="rounded-2xl border border-dashed border-[#30363d] bg-[#0d1117] p-4 font-mono text-[12px] text-[#8b949e]">
                <div className="text-[#3fb950]">$ link github --verify-token</div>
                <p className="mt-2 leading-relaxed">绑定 GitHub 账号后，你的个人主页和好友资料卡会展示科技感开发者名片（仓库、Star、语言栈、活跃度），还能一键邀请 GitHub 好友加入 Chat。</p>
                {!ghBindOpen ? (
                  <button
                    onClick={() => setGhBindOpen(true)}
                    data-testid="github-bind-open"
                    className="mt-3 flex h-9 items-center gap-2 rounded-lg bg-[#238636] px-4 font-sans text-[13px] font-medium text-white transition hover:bg-[#2ea043]"
                  >
                    <GitHubMark size={16} />
                    绑定 GitHub 账号
                  </button>
                ) : (
                  <div className="mt-3 space-y-2.5 font-sans">
                    <div className="rounded-lg bg-[#161b22] p-2.5 text-[11px] leading-relaxed text-[#c9d1d9]">
                      1. 打开 <a href="https://github.com/settings/tokens/new" target="_blank" rel="noreferrer" className="text-[#58a6ff] underline">GitHub Token 创建页</a>（classic 令牌<b className="text-[#3fb950]">无需勾选任何权限</b>即可）<br/>
                      2. 生成后复制 ghp_ 开头的 Token 粘贴到下方。Token 仅由服务端用于本次身份核验与公开数据拉取，<b>绝不会保存</b>。
                    </div>
                    <input
                      type="password"
                      value={ghToken}
                      onChange={(e) => setGhToken(e.target.value)}
                      placeholder="ghp_... 或 github_pat_..."
                      autoComplete="off"
                      data-testid="github-token-input"
                      className="h-10 w-full rounded-xl border border-md-outline bg-md-surface px-3 font-mono text-[13px] text-md-on-surface focus:border-md-primary focus:outline-none"
                    />
                    <div className="flex justify-end gap-2">
                      <button onClick={() => { setGhBindOpen(false); setGhToken(''); }} className="h-9 rounded-full px-3 text-[12px] text-md-secondary">取消</button>
                      <button
                        onClick={bindGithub}
                        disabled={ghBusy || !ghToken.trim()}
                        data-testid="github-bind-submit"
                        className="h-9 rounded-full bg-md-primary-bg px-4 text-[12px] font-medium text-md-on-primary disabled:opacity-60"
                      >
                        {ghBusy ? '正在验证 GitHub…' : '验证并绑定'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        <div className="mt-4 divide-y divide-md-outline-variant overflow-hidden rounded-3xl border border-md-outline-variant bg-md-card">
          {!isDemo && (
            <button onClick={() => setSyncOpen(true)} data-testid="profile-sync-contacts-btn" className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-md-container/60">
              <span className="flex items-center gap-2.5 text-[15px] font-medium text-md-on-surface">
                <Icon name="contact_mail" size={19} className="text-md-secondary" />
                同步邮箱通讯录
              </span>
              <Icon name="chevron_right" size={20} className="text-md-tertiary" />
            </button>
          )}
          {onChangePassword && (
            <button onClick={onChangePassword} className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-md-container/60">
              <span className="flex items-center gap-2.5 text-[15px] font-medium text-md-on-surface">
                <Icon name="lock" size={19} className="text-md-secondary" />
                修改密码
              </span>
              <Icon name="chevron_right" size={20} className="text-md-tertiary" />
            </button>
          )}
          <div className="px-5 py-4">
            <div className="flex items-center justify-between">
              <span className="text-[15px] font-medium text-md-on-surface">外观</span>
              <div className="flex gap-1.5">
                {(
                  [
                    { key: 'light', label: '浅色' },
                    { key: 'dark', label: '深色' },
                    { key: 'system', label: '跟随系统' },
                  ] as const
                ).map((opt) => {
                  const active = themeMode === opt.key;
                  return (
                    <button
                      key={opt.key}
                      onClick={() => onChangeTheme(opt.key)}
                      className={`h-8 rounded-lg px-3 text-[12px] font-medium transition ${
                        active ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {!isDemo && (
            <button
              onClick={() => setRobotOpen(true)}
              data-testid="profile-robot-entry"
              className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-md-container/60"
            >
              <span className="flex items-center gap-2.5 text-[15px] font-medium text-md-on-surface">
                <Icon name="devices" size={19} className="text-md-secondary" />
                桌面机器人接入
              </span>
              <Icon name="chevron_right" size={20} className="text-md-tertiary" />
            </button>
          )}
          <button
            onClick={onReplayOnboarding}
            className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-md-container/60"
          >
            <span className="text-[15px] font-medium text-md-on-surface">通知与保活权限引导</span>
            <Icon name="chevron_right" size={20} className="text-md-tertiary" />
          </button>
          <button
            onClick={() => window.dispatchEvent(new CustomEvent(UPDATE_CHECK_EVENT, { detail: { manual: true } }))}
            className="flex w-full items-center justify-between border-t border-md-outline-variant px-5 py-4 text-left transition hover:bg-md-container/60"
          >
            <span className="flex items-center gap-2.5 text-[15px] font-medium text-md-on-surface">
              <Icon name="refresh" size={19} className="text-md-secondary" />
              检查更新
            </span>
            <span className="flex items-center gap-1 text-[13px] text-md-secondary">
              v{appVersion || ''}
              <Icon name="chevron_right" size={20} className="text-md-tertiary" />
            </span>
          </button>
          {isNativeAndroid && (
            <>
            <button
              onClick={() => openMessageChannelSettings().catch(() => undefined)}
              className="flex w-full items-center justify-between border-t border-md-outline-variant px-5 py-4 text-left transition hover:bg-md-container/60"
            >
              <span className="text-left">
                <span className="block text-[15px] font-medium text-md-on-surface">横幅通知与焦点通知设置</span>
                <span className="mt-0.5 block text-[12px] text-md-secondary">开启悬浮横幅、提示音；澎湃机型可开启焦点通知</span>
              </span>
              <Icon name="chevron_right" size={20} className="ml-2 shrink-0 text-md-tertiary" />
            </button>
            <button
              onClick={() => openNotificationSettings().catch(() => undefined)}
              className="flex w-full items-center justify-between border-t border-md-outline-variant px-5 py-4 text-left transition hover:bg-md-container/60"
            >
              <span className="text-left">
                <span className="block text-[15px] font-medium text-md-on-surface">桌面红点/角标开关设置</span>
                <span className="mt-0.5 block text-[12px] text-md-secondary">小米/澎湃默认关闭角标权限，点此开启「显示桌面图标角标」</span>
              </span>
              <Icon name="chevron_right" size={20} className="ml-2 shrink-0 text-md-tertiary" />
            </button>
            </>
          )}
        </div>

        <div className="px-2 pt-5 pb-2 text-[13px] font-medium text-md-secondary">消息通知与后台保活</div>
        <PermissionCenter />

        <details className="group mt-4 overflow-hidden rounded-3xl border border-md-outline-variant bg-md-card">
          <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-4 text-[14px] font-medium text-md-secondary hover:bg-md-container/50">
            <span>高级与关于</span>
            <Icon name="keyboard_arrow_down" size={19} className="transition-transform group-open:rotate-180" />
          </summary>
          <div className="divide-y divide-md-outline-variant border-t border-md-outline-variant">
            <button onClick={onOpenConfig} className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-md-container/60">
              <span className="text-[15px] font-medium text-md-on-surface">服务器设置</span>
              <Icon name="chevron_right" size={20} className="text-md-tertiary" />
            </button>
            <a
              href="https://stone2010.github.io/chat/Chat.apk"
              target="_blank"
              rel="noreferrer"
              className="flex w-full items-center justify-between px-5 py-4 transition hover:bg-md-container/60"
            >
              <span className="text-[15px] font-medium text-md-on-surface">下载 Android 客户端</span>
              <Icon name="download" size={19} className="text-md-secondary" />
            </a>
            <a
              href="https://github.com/stone2010/chat"
              target="_blank"
              rel="noreferrer"
              className="flex w-full items-center justify-between px-5 py-4 transition hover:bg-md-container/60"
            >
              <span className="text-[15px] font-medium text-md-on-surface">关于</span>
              <span className="text-[13px] text-md-secondary">v{appVersion || ''}</span>
            </a>
          </div>
        </details>

        {!isDemo && (
          <button
            onClick={onSignOut}
            className="mt-5 flex w-full items-center justify-center gap-2 rounded-full border border-md-outline-variant bg-md-card py-3.5 text-[15px] font-medium text-md-error transition hover:bg-md-container"
          >
            <Icon name="logout" size={19} />
            退出登录
          </button>
        )}
      </div>
      <GithubFriendsModal
        open={ghFriendsOpen}
        onClose={() => setGhFriendsOpen(false)}
        backend={backend}
        myId={profile.id}
        onOpenDirect={onOpenDirect}
        onToast={onToast}
      />
      <RobotSettingsModal
        open={robotOpen}
        onClose={() => setRobotOpen(false)}
        backend={backend}
        onToast={onToast || (() => undefined)}
      />
      <ContactsSyncModal
        open={syncOpen}
        onClose={() => setSyncOpen(false)}
        backend={backend}
        myId={profile.id}
        myEmail={email}
        onOpenDirect={onOpenDirect}
        onToast={onToast}
      />
    </div>
  );
};

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: IconName }> = [
  { key: 'chats', label: '消息', icon: 'chat_bubble' },
  { key: 'contacts', label: '通讯录', icon: 'group' },
  { key: 'live', label: 'Live', icon: 'mic' },
  { key: 'me', label: '我的', icon: 'person' },
];

export function TabBar({
  tab,
  onChange,
  unreadTotal,
}: {
  tab: TabKey;
  onChange: (t: TabKey) => void;
  unreadTotal: number;
}) {
  // 原生 App 里本机没有虚拟设备服务，隐藏 Live 入口避免误导（网页端保留）
  const navItems = NAV_ITEMS.filter((item) => item.key !== 'live' || !isNativeAndroid);
  return (
    <div className="shrink-0 border-t border-md-outline-variant bg-md-rail pb-safe">
      <div className={`grid px-2 pt-2 pb-1.5 ${navItems.length === 4 ? 'grid-cols-4' : 'grid-cols-3'}`}>
        {navItems.map((item) => {
          const active = tab === item.key;
          return (
            <button
              key={item.key}
              onClick={() => onChange(item.key)}
              className="flex flex-col items-center gap-1 py-0.5"
            >
              <span
                className={`relative flex h-8 w-16 items-center justify-center rounded-full transition-colors ${
                  active ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary'
                }`}
              >
                <Icon name={item.icon} filled={active} size={23} />
                {item.key === 'chats' && unreadTotal > 0 && (
                  <span className="absolute top-0 -right-1.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#d93025] px-1 text-[10px] font-medium text-white">
                    {unreadTotal > 99 ? '99+' : unreadTotal}
                  </span>
                )}
              </span>
              <span className={`text-[12px] ${active ? 'font-medium text-md-on-surface' : 'text-md-secondary'}`}>{item.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
