import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, MessageSquare, Moon, Search, Sun, Users, UserRound } from 'lucide-react';
import type { ConversationItem, MessageItem, UserProfile } from '../lib/types';
import type { ChatBackend } from '../lib/chatApi';
import { Avatar } from './Avatar';
import { PermissionCenter } from './PermissionCenter';

export type TabKey = 'chats' | 'contacts' | 'me';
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
}

export const ConversationsPane: React.FC<ConversationsPaneProps> = ({
  conversations,
  activeConvId,
  isDemo,
  themeMode,
  onToggleTheme,
  onSelect,
  onSwitchTab,
}) => {
  const [query, setQuery] = useState('');
  const filtered = conversations.filter(
    (c) =>
      c.name.toLowerCase().includes(query.toLowerCase()) ||
      (c.lastMessage?.content || '').toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="sticky top-0 z-10 bg-surface">
        <div className="flex items-center justify-between px-4 pt-safe">
          <div className="flex items-center gap-2 pt-4 pb-3">
            <h1 className="text-[22px] font-semibold tracking-tight text-primary">消息</h1>
            {isDemo && <span className="text-xs text-tertiary">演示</span>}
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={onToggleTheme}
              title={themeMode === 'dark' ? '切换浅色' : '切换深色'}
              className="flex h-9 w-9 items-center justify-center text-secondary active:text-primary"
            >
              {themeMode === 'dark' ? <Sun size={19} strokeWidth={1.8} /> : <Moon size={19} strokeWidth={1.8} />}
            </button>
            <button
              onClick={() => onSwitchTab('contacts')}
              title="通讯录"
              className="flex h-9 w-9 items-center justify-center text-primary active:text-secondary"
            >
              <Users size={20} strokeWidth={1.8} />
            </button>
          </div>
        </div>
        <div className="px-4 pb-2.5">
          <div className="flex h-9 items-center gap-2 rounded-[8px] bg-surface-2 px-3">
            <Search size={14} className="text-tertiary" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索"
              className="w-full bg-transparent text-[14px] text-primary placeholder:text-tertiary"
            />
          </div>
        </div>
        <div className="border-b border-hairline" />
      </div>

      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="pt-24 text-center text-[13px] text-tertiary">{query ? '无匹配结果' : '暂无会话'}</div>
        ) : (
          filtered.map((c, idx) => (
            <div
              key={c.id}
              onClick={() => onSelect(c.id)}
              className={`flex cursor-pointer items-center gap-3 px-4 transition-colors ${
                activeConvId === c.id ? 'bg-surface-2' : 'hover:bg-surface-2/60'
              }`}
            >
              <div className="relative py-3">
                <Avatar name={c.name} size={50} group={c.type === 'group'} online={c.type === 'direct' ? !!c.peerOnline : undefined} />
                {c.unreadCount > 0 && (
                  <span className="absolute top-2 -left-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-[#FA5151] px-1 text-[10px] font-medium text-white">
                    {c.unreadCount > 99 ? '99+' : c.unreadCount}
                  </span>
                )}
              </div>
              <div className={`min-w-0 flex-1 py-3 ${idx < filtered.length - 1 ? 'border-b border-hairline' : ''}`}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[16px] text-primary">{c.name}</span>
                  <span className="shrink-0 text-[12px] text-tertiary">{formatListTime(c.lastMessage?.created_at || c.updatedAt)}</span>
                </div>
                <div className="mt-1 flex items-center gap-1 text-[14px] text-secondary">
                  <span className="truncate">
                    {c.lastMessage
                      ? `${c.type === 'group' ? `${c.lastMessage.sender_name || ''}: ` : ''}${c.lastMessage.content}`
                      : c.type === 'group'
                        ? `${c.memberCount || 0} 位成员`
                        : '暂无消息'}
                  </span>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};

interface ContactsPaneProps {
  profiles: UserProfile[];
  onlineIds: Set<string>;
  myId: string;
  onOpenDirect: (peerId: string) => void;
}

export const ContactsPane: React.FC<ContactsPaneProps> = ({ profiles, onlineIds, myId, onOpenDirect }) => {
  const [query, setQuery] = useState('');
  const others = profiles.filter((p) => p.id !== myId);
  const filtered = others.filter(
    (p) => p.username.toLowerCase().includes(query.toLowerCase()) || p.bio.toLowerCase().includes(query.toLowerCase()),
  );
  const onlineList = filtered.filter((p) => onlineIds.has(p.id));
  const offlineList = filtered.filter((p) => !onlineIds.has(p.id));

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="sticky top-0 z-10 bg-surface">
        <div className="px-4 pt-safe">
          <h1 className="pt-4 pb-3 text-[22px] font-semibold tracking-tight text-primary">通讯录</h1>
        </div>
        <div className="px-4 pb-2.5">
          <div className="flex h-9 items-center gap-2 rounded-[8px] bg-surface-2 px-3">
            <Search size={14} className="text-tertiary" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索"
              className="w-full bg-transparent text-[14px] text-primary placeholder:text-tertiary"
            />
          </div>
        </div>
        <div className="border-b border-hairline" />
      </div>

      <div className="flex-1 overflow-y-auto">
        {onlineList.length > 0 && (
          <>
            <div className="bg-app px-4 py-1.5 text-[12px] text-secondary">在线</div>
            {onlineList.map((p) => (
              <ContactRow key={p.id} p={p} online onOpen={() => onOpenDirect(p.id)} />
            ))}
          </>
        )}
        {offlineList.length > 0 && (
          <>
            <div className="bg-app px-4 py-1.5 text-[12px] text-secondary">离线</div>
            {offlineList.map((p) => (
              <ContactRow key={p.id} p={p} online={false} onOpen={() => onOpenDirect(p.id)} />
            ))}
          </>
        )}
        {filtered.length === 0 && (
          <div className="px-8 pt-24 text-center text-[13px] leading-relaxed text-secondary">
            暂无其他用户。好友注册同一服务器后会出现在这里。
          </div>
        )}
      </div>
    </div>
  );
};

const ContactRow: React.FC<{ p: UserProfile; online: boolean; onOpen: () => void }> = ({ p, online, onOpen }) => (
  <div onClick={onOpen} className="flex cursor-pointer items-center gap-3 px-4 active:bg-surface-2">
    <Avatar name={p.username} size={44} online={online} />
    <div className="min-w-0 flex-1 border-b border-hairline py-2.5">
      <div className="text-[15px] text-primary">{p.username}</div>
      {p.bio && <div className="mt-0.5 truncate text-xs text-secondary">{p.bio}</div>}
    </div>
  </div>
);

interface ChatRoomPaneProps {
  conversation: ConversationItem | undefined;
  messages: MessageItem[];
  myId: string;
  online: boolean;
  onBack: () => void;
  onSend: (content: string) => Promise<void>;
}

export const ChatRoomPane: React.FC<ChatRoomPaneProps> = ({ conversation, messages, myId, online, onBack, onSend }) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, conversation?.id]);

  useEffect(() => {
    setDraft('');
  }, [conversation?.id]);

  if (!conversation) {
    return (
      <div className="hidden h-full flex-1 flex-col items-center justify-center bg-app md:flex">
        <MessageSquare size={36} strokeWidth={1.3} className="text-tertiary" />
        <p className="mt-3 text-[13px] text-tertiary">选择会话开始聊天</p>
      </div>
    );
  }

  const doSend = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await onSend(text);
      setDraft('');
      if (inputRef.current) inputRef.current.style.height = 'auto';
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  };

  return (
    <div className="flex h-full flex-1 flex-col bg-app">
      <div className="sticky top-0 z-10 border-b border-hairline bg-glass pt-safe">
        <div className="flex h-[52px] items-center px-2">
          <button onClick={onBack} className="flex h-10 w-10 shrink-0 items-center justify-center text-primary md:hidden" aria-label="返回">
            <ChevronLeft size={26} strokeWidth={1.8} />
          </button>
          <div className="min-w-0 flex-1 pl-1">
            <div className="truncate text-[16px] font-medium text-primary">{conversation.name}</div>
            <div className="text-[11px] text-secondary">
              {conversation.type === 'group' ? `${conversation.memberCount || ''} 人` : online ? '在线' : '离线'}
            </div>
          </div>
        </div>
      </div>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-3">
        <div className="mx-auto max-w-2xl">
          {messages.map((m, idx) => {
            const mine = m.sender_id === myId;
            const prev = idx > 0 ? messages[idx - 1] : undefined;
            const showTime = shouldShowTimeSeparator(prev, m);
            const next = idx < messages.length - 1 ? messages[idx + 1] : undefined;
            const compactNext = next && next.sender_id === m.sender_id && !shouldShowTimeSeparator(m, next);

            return (
              <div key={m.id}>
                {showTime && <div className="my-3.5 text-center text-[11px] text-tertiary">{formatDayLabel(m.created_at)}</div>}
                <div className={`flex items-start gap-2.5 ${mine ? 'flex-row-reverse' : 'flex-row'} ${compactNext ? 'mb-1' : 'mb-3.5'}`}>
                  {!mine && (
                    <div className={compactNext ? 'invisible' : ''}>
                      <Avatar name={m.sender_name || 'U'} size={36} />
                    </div>
                  )}
                  <div className={`flex max-w-[76%] flex-col sm:max-w-[68%] ${mine ? 'items-end' : 'items-start'}`}>
                    {!mine && conversation.type === 'group' && !compactNext && (
                      <div className="mb-1 ml-0.5 text-[11px] text-secondary">{m.sender_name || ''}</div>
                    )}
                    <div
                      className={`rounded-[8px] px-3.5 py-2.5 text-[15px] leading-[1.5] break-words whitespace-pre-wrap ${
                        mine ? 'bg-brand-500 text-white' : 'bg-surface text-primary'
                      }`}
                    >
                      {m.content}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="border-t border-hairline bg-surface px-3 py-2 pb-safe">
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            ref={inputRef}
            rows={1}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 110)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                doSend();
              }
            }}
            enterKeyHint="send"
            placeholder="发消息…"
            className="max-h-[110px] min-h-[38px] flex-1 resize-none rounded-[8px] bg-surface-2 px-3 py-2 text-[15px] leading-[1.4] text-primary placeholder:text-tertiary"
          />
          {draft.trim() && (
            <button
              onClick={doSend}
              disabled={sending}
              className="h-[38px] shrink-0 rounded-[8px] bg-brand-500 px-4 text-[14px] font-medium text-white active:bg-brand-600 disabled:opacity-60"
            >
              发送
            </button>
          )}
        </div>
      </div>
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
}) => {
  const [editing, setEditing] = useState(false);
  const [username, setUsername] = useState(profile.username);
  const [bio, setBio] = useState(profile.bio);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setUsername(profile.username);
    setBio(profile.bio);
  }, [profile]);

  const saveProfile = async () => {
    if (!username.trim()) return;
    setSaving(true);
    try {
      const updated = await backend.updateMyProfile({ username: username.trim(), bio: bio.trim() });
      onProfileUpdated(updated);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const cycleTheme = () => {
    const order: ThemeMode[] = ['light', 'dark', 'system'];
    onChangeTheme(order[(order.indexOf(themeMode) + 1) % order.length]);
  };

  const themeLabel = themeMode === 'light' ? '浅色' : themeMode === 'dark' ? '深色' : '跟随系统';

  return (
    <div className="h-full overflow-y-auto bg-app">
      <div className="px-4 pt-safe">
        <h1 className="pt-4 pb-3 text-[22px] font-semibold tracking-tight text-primary">我的</h1>
      </div>

      <div className="border-t border-b border-hairline bg-surface px-4 py-4">
        {!editing ? (
          <div onClick={() => setEditing(true)} className="flex cursor-pointer items-center gap-4">
            <Avatar name={profile.username} size={60} />
            <div className="min-w-0 flex-1">
              <div className="text-[19px] font-medium text-primary">{profile.username}</div>
              <div className="mt-0.5 text-[12px] text-secondary">{email || (isDemo ? '演示账号' : '')}</div>
              {profile.bio && <div className="mt-1 text-[13px] text-secondary">{profile.bio}</div>}
            </div>
            <ChevronRight size={18} className="text-tertiary" />
          </div>
        ) : (
          <div className="space-y-2.5">
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="昵称"
              className="w-full rounded-[8px] bg-surface-2 px-3 py-2.5 text-[15px] text-primary"
            />
            <input
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder="签名（选填）"
              className="w-full rounded-[8px] bg-surface-2 px-3 py-2.5 text-[14px] text-primary placeholder:text-tertiary"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button onClick={() => setEditing(false)} className="px-3 py-1 text-[13px] text-secondary">
                取消
              </button>
              <button onClick={saveProfile} disabled={saving} className="rounded-[7px] bg-brand-500 px-4 py-1.5 text-[13px] text-white">
                保存
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="space-y-3 py-4">
        <div className="border-t border-b border-hairline bg-surface">
          <button onClick={cycleTheme} className="flex w-full items-center justify-between border-b border-hairline px-4 py-3.5 text-left active:bg-surface-2">
            <span className="text-[15px] text-primary">外观</span>
            <span className="flex items-center text-[14px] text-secondary">
              {themeLabel}
              <ChevronRight size={15} className="ml-1 text-tertiary" />
            </span>
          </button>
          <button onClick={onReplayOnboarding} className="flex w-full items-center justify-between px-4 py-3.5 text-left active:bg-surface-2">
            <span className="text-[15px] text-primary">权限设置引导</span>
            <ChevronRight size={15} className="text-tertiary" />
          </button>
        </div>

        <PermissionCenter bare />

        <div className="border-t border-b border-hairline bg-surface">
          <button onClick={onOpenConfig} className="flex w-full items-center justify-between border-b border-hairline px-4 py-3.5 text-left active:bg-surface-2">
            <span className="text-[15px] text-primary">服务器设置</span>
            <ChevronRight size={15} className="text-tertiary" />
          </button>
          <a
            href="https://stone2010.github.io/chat/Chat.apk"
            target="_blank"
            rel="noreferrer"
            className="flex w-full items-center justify-between border-b border-hairline px-4 py-3.5 text-left active:bg-surface-2"
          >
            <span className="text-[15px] text-primary">下载 Android 客户端</span>
            <ChevronRight size={15} className="text-tertiary" />
          </a>
          <a
            href="https://github.com/stone2010/chat"
            target="_blank"
            rel="noreferrer"
            className="flex w-full items-center justify-between px-4 py-3.5 text-left active:bg-surface-2"
          >
            <span className="text-[15px] text-primary">关于</span>
            <span className="text-[13px] text-secondary">v1.0.1</span>
          </a>
        </div>

        {!isDemo && (
          <button
            onClick={onSignOut}
            className="w-full border-t border-b border-hairline bg-surface py-3.5 text-center text-[15px] text-[#D94343] active:bg-surface-2"
          >
            退出登录
          </button>
        )}
      </div>
    </div>
  );
};

export function TabBar({
  tab,
  onChange,
  unreadTotal,
}: {
  tab: TabKey;
  onChange: (t: TabKey) => void;
  unreadTotal: number;
}) {
  return (
    <div className="border-t border-hairline bg-glass pb-safe">
      <div className="grid grid-cols-3 px-4 pt-1.5 pb-1">
        <TabButton active={tab === 'chats'} onClick={() => onChange('chats')} label="消息" icon={<MessageSquare size={22} strokeWidth={1.8} />} badge={unreadTotal} />
        <TabButton active={tab === 'contacts'} onClick={() => onChange('contacts')} label="通讯录" icon={<Users size={22} strokeWidth={1.8} />} />
        <TabButton active={tab === 'me'} onClick={() => onChange('me')} label="我的" icon={<UserRound size={22} strokeWidth={1.8} />} />
      </div>
    </div>
  );
}

const TabButton: React.FC<{ active: boolean; onClick: () => void; label: string; icon: React.ReactNode; badge?: number }> = ({
  active,
  onClick,
  label,
  icon,
  badge,
}) => (
  <button onClick={onClick} className={`flex flex-col items-center gap-0.5 py-1 ${active ? 'text-brand-500' : 'text-secondary'}`}>
    <span className="relative">
      {icon}
      {!!badge && badge > 0 && (
        <span className="absolute -top-1 -right-2.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#FA5151] px-1 text-[10px] font-medium text-white">
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </span>
    <span className="text-[11px]">{label}</span>
  </button>
);
