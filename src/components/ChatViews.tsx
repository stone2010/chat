import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ChevronRight,
  Edit3,
  ExternalLink,
  LogOut,
  MessageSquare,
  Moon,
  Plus,
  Search,
  Send,
  Settings2,
  ShieldCheck,
  Sun,
  UserPlus,
} from 'lucide-react';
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
  const sameDay = d.toDateString() === now.toDateString();
  const pad = (n: number) => String(n).padStart(2, '0');
  if (sameDay) return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const diffDays = Math.floor((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()) / 86400000);
  if (diffDays === 1) return '昨天';
  if (diffDays < 7) return `${diffDays}天前`;
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export function formatDayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return '今天';
  const yest = new Date(now.getTime() - 86400000);
  if (d.toDateString() === yest.toDateString()) return '昨天';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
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
  myId,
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
  const totalUnread = conversations.reduce((acc, c) => acc + c.unreadCount, 0);

  return (
    <div className="flex h-full flex-col bg-surface">
      {/* Header */}
      <div className="bg-glass sticky top-0 z-10 px-5 pt-safe">
        <div className="flex items-center justify-between pt-4 pb-3">
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-primary">消息</h1>
            {totalUnread > 0 && (
              <span className="rounded-full bg-brand-500 px-2 py-0.5 text-[11px] font-semibold text-white">{totalUnread}</span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={onToggleTheme}
              title="切换主题"
              className="flex h-9 w-9 items-center justify-center rounded-full text-secondary transition hover:bg-surface-2 hover:text-primary"
            >
              {themeMode === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
            </button>
            <button
              onClick={() => onSwitchTab('contacts')}
              title="发起聊天"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-2 text-primary ring-1 ring-[var(--border)] transition active:scale-95"
            >
              <Plus size={19} />
            </button>
          </div>
        </div>
        <div className="mb-3 flex items-center gap-2 rounded-2xl bg-surface-2 px-3.5 py-2.5 ring-1 ring-[var(--border)] focus-within:ring-brand-500/40">
          <Search size={15} className="text-tertiary" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索联系人或聊天内容"
            className="w-full bg-transparent text-sm text-primary placeholder:text-tertiary"
          />
        </div>
        {isDemo && (
          <div className="mb-2 rounded-xl bg-brand-500/8 px-3 py-2 text-[11px] text-brand-600 dark:text-blue-300">
            当前为 Demo 演示模式 · 发送消息可体验模拟回复与通知
          </div>
        )}
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto pb-4">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-8 pt-24 text-center">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-tertiary">
              <MessageSquare size={24} />
            </div>
            <p className="mt-4 text-sm font-medium text-primary">{query ? '没有找到相关会话' : '暂无会话'}</p>
            <p className="mt-1 text-xs text-secondary">去「通讯录」找一位好友开始聊天吧</p>
          </div>
        ) : (
          filtered.map((c) => (
            <button
              key={c.id}
              onClick={() => onSelect(c.id)}
              className={`flex w-full items-center gap-3.5 px-5 py-3.5 text-left transition-colors ${
                activeConvId === c.id ? 'bg-surface-2' : 'hover:bg-surface-2/60'
              }`}
            >
              <div className="relative">
                <Avatar name={c.name} color={c.avatarColor} size={52} group={c.type === 'group'} online={c.type === 'direct' ? !!c.peerOnline : undefined} />
                {c.unreadCount > 0 && (
                  <span className="absolute -top-1 -left-1 flex h-[19px] min-w-[19px] items-center justify-center rounded-full bg-[#FF3B30] px-1 text-[10px] font-bold text-white ring-2 ring-[var(--surface)]">
                    {c.unreadCount > 99 ? '99+' : c.unreadCount}
                  </span>
                )}
              </div>
              <div className="min-w-0 flex-1 border-b border-hairline pb-0.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[15px] font-semibold text-primary">{c.name}</span>
                  <span className="shrink-0 text-[11px] text-tertiary">{formatListTime(c.lastMessage?.created_at || c.updatedAt)}</span>
                </div>
                <p className={`mt-1 truncate text-[13px] ${c.unreadCount > 0 ? 'font-medium text-primary' : 'text-secondary'}`}>
                  {c.lastMessage
                    ? `${c.type === 'group' && c.lastMessage.sender_id !== myId ? `${c.lastMessage.sender_name || ''}: ` : ''}${c.lastMessage.content}`
                    : c.type === 'group'
                      ? `${c.memberCount || ''} 人加入，快来打个招呼吧`
                      : '开始一段新对话'}
                </p>
              </div>
            </button>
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
  const filtered = others.filter((p) => p.username.toLowerCase().includes(query.toLowerCase()) || p.bio.toLowerCase().includes(query.toLowerCase()));
  const onlineList = filtered.filter((p) => onlineIds.has(p.id));
  const offlineList = filtered.filter((p) => !onlineIds.has(p.id));

  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="bg-glass sticky top-0 z-10 px-5 pt-safe">
        <div className="pt-4 pb-3">
          <h1 className="text-2xl font-bold tracking-tight text-primary">通讯录</h1>
          <p className="mt-0.5 text-xs text-secondary">
            共 {others.length} 位成员 · <span className="text-emerald-500">{onlineList.length} 人在线</span>
          </p>
        </div>
        <div className="mb-3 flex items-center gap-2 rounded-2xl bg-surface-2 px-3.5 py-2.5 ring-1 ring-[var(--border)]">
          <Search size={15} className="text-tertiary" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索昵称或签名"
            className="w-full bg-transparent text-sm text-primary placeholder:text-tertiary"
          />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-3 pb-6">
        {onlineList.length > 0 && (
          <>
            <div className="px-3 pt-3 pb-2 text-xs font-semibold text-secondary">在线 ({onlineList.length})</div>
            {onlineList.map((p) => (
              <ContactRow key={p.id} p={p} online onOpen={() => onOpenDirect(p.id)} />
            ))}
          </>
        )}
        {offlineList.length > 0 && (
          <>
            <div className="px-3 pt-4 pb-2 text-xs font-semibold text-secondary">离线 / 其他 ({offlineList.length})</div>
            {offlineList.map((p) => (
              <ContactRow key={p.id} p={p} online={false} onOpen={() => onOpenDirect(p.id)} />
            ))}
          </>
        )}
        {filtered.length === 0 && (
          <div className="px-6 pt-20 text-center text-xs leading-relaxed text-secondary">
            暂时没有其他用户。
            <br />
            让朋友用邮箱或匿名方式注册同一个 Supabase 项目，就会自动出现在这里（也会自动加入公共大厅）。
          </div>
        )}
      </div>
    </div>
  );
};

const ContactRow: React.FC<{ p: UserProfile; online: boolean; onOpen: () => void }> = ({ p, online, onOpen }) => (
  <button onClick={onOpen} className="flex w-full items-center gap-3.5 rounded-2xl px-3 py-3 text-left transition hover:bg-surface-2 active:scale-[0.99]">
    <Avatar name={p.username} color={p.avatar_color} size={46} online={online} />
    <div className="min-w-0 flex-1">
      <div className="text-[15px] font-semibold text-primary">{p.username}</div>
      <div className="mt-0.5 truncate text-xs text-secondary">{p.bio || (online ? '在线' : '离线')}</div>
    </div>
    <div className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-2 text-secondary">
      <MessageSquare size={15} />
    </div>
  </button>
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
        <div className="flex h-20 w-20 items-center justify-center rounded-[26px] bg-brand-500/10 text-brand-500">
          <MessageSquare size={34} />
        </div>
        <h2 className="mt-6 text-lg font-semibold text-primary">选择一个会话开始聊天</h2>
        <p className="mt-2 text-xs text-secondary">实时同步 · 端到端传输基于 Supabase TLS 加密通道</p>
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
      {/* Room header */}
      <div className="bg-glass sticky top-0 z-10 flex items-center gap-3 border-b border-hairline px-4 py-3 pt-safe">
        <button onClick={onBack} className="flex h-9 w-9 items-center justify-center rounded-full text-primary transition hover:bg-surface-2 md:hidden">
          <ArrowLeft size={21} />
        </button>
        <Avatar
          name={conversation.name}
          color={conversation.avatarColor}
          size={38}
          group={conversation.type === 'group'}
          online={conversation.type === 'direct' ? online : undefined}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold text-primary">{conversation.name}</div>
          <div className="text-[11px] text-secondary">
            {conversation.type === 'group'
              ? `${conversation.memberCount || ''} 位成员 · 群聊`
              : online
                ? '● 在线'
                : '离线 · 消息将在对方上线时送达'}
          </div>
        </div>
      </div>

      {/* Messages */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-2xl space-y-1">
          {messages.map((m, idx) => {
            const mine = m.sender_id === myId;
            const prev = idx > 0 ? messages[idx - 1] : undefined;
            const showTime = shouldShowTimeSeparator(prev, m);
            const next = idx < messages.length - 1 ? messages[idx + 1] : undefined;
            const sameSenderNext = next && next.sender_id === m.sender_id && !shouldShowTimeSeparator(m, next);
            const d = new Date(m.created_at);
            const timeStr = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

            return (
              <div key={m.id}>
                {showTime && <div className="my-4 text-center text-[11px] font-medium text-tertiary">{formatDayLabel(m.created_at)} · {timeStr}</div>}
                <div className={`flex items-end gap-2.5 ${mine ? 'flex-row-reverse' : 'flex-row'} ${sameSenderNext ? 'mb-1' : 'mb-3'}`}>
                  {!mine && (
                    <div className={sameSenderNext ? 'invisible' : ''}>
                      <Avatar name={m.sender_name || 'U'} color={m.sender_color} size={32} />
                    </div>
                  )}
                  <div className={`max-w-[78%] sm:max-w-[68%] ${mine ? 'items-end' : 'items-start'}`}>
                    {!mine && conversation.type === 'group' && !sameSenderNext && (
                      <div className="mb-1 ml-1 text-[11px] font-medium text-secondary">{m.sender_name || '好友'}</div>
                    )}
                    <div
                      className={`whitespace-pre-wrap break-words px-4 py-2.5 text-[14.5px] leading-relaxed shadow-bubble ${
                        mine
                          ? 'rounded-[20px] rounded-br-[6px] bg-brand-500 text-white'
                          : 'rounded-[20px] rounded-bl-[6px] bg-surface text-primary ring-1 ring-[var(--border)]'
                      }`}
                    >
                      {m.content}
                    </div>
                    {!sameSenderNext && (
                      <div className={`mt-1 text-[10px] text-tertiary ${mine ? 'text-right mr-1' : 'ml-1'}`}>{timeStr}</div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Composer */}
      <div className="border-t border-hairline bg-surface px-3 py-2.5 pb-safe">
        <div className="mx-auto flex max-w-3xl items-end gap-2">
          <textarea
            ref={inputRef}
            rows={1}
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              e.target.style.height = 'auto';
              e.target.style.height = `${Math.min(e.target.scrollHeight, 120)}px`;
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                doSend();
              }
            }}
            enterKeyHint="send"
            placeholder="输入消息..."
            className="max-h-[120px] flex-1 resize-none rounded-2xl bg-surface-2 px-4 py-3 text-sm text-primary ring-1 ring-[var(--border)] placeholder:text-tertiary focus:ring-brand-500/40"
          />
          <button
            onClick={doSend}
            disabled={!draft.trim() || sending}
            className={`flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-2xl transition ${
              draft.trim() ? 'bg-brand-500 text-white shadow-md shadow-brand-500/25 active:scale-95' : 'bg-surface-2 text-tertiary'
            }`}
          >
            <Send size={18} />
          </button>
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

  return (
    <div className="h-full overflow-y-auto bg-app px-4 pt-safe">
      <div className="mx-auto max-w-xl space-y-4 py-5 pb-10">
        <h1 className="px-1 text-2xl font-bold tracking-tight text-primary">我的</h1>

        {/* User card */}
        <div className="rounded-3xl border border-hairline bg-surface p-5">
          {!editing ? (
            <>
              <div className="flex items-center gap-4">
                <Avatar name={profile.username} color={profile.avatar_color} size={64} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <h2 className="truncate text-lg font-bold text-primary">{profile.username}</h2>
                    <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-secondary">
                      {isDemo ? 'Demo 模式' : 'Supabase'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-secondary">{email || (isDemo ? '本地离线演示账号' : '')}</p>
                  {profile.bio && <p className="mt-1.5 text-xs text-secondary">{profile.bio}</p>}
                </div>
                <button
                  onClick={() => setEditing(true)}
                  className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-2 text-secondary transition hover:text-primary"
                >
                  <Edit3 size={15} />
                </button>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-secondary">昵称</label>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full rounded-xl bg-surface-2 px-3.5 py-2.5 text-sm text-primary ring-1 ring-[var(--border)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-secondary">个性签名</label>
                <input
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="一句话介绍自己"
                  className="w-full rounded-xl bg-surface-2 px-3.5 py-2.5 text-sm text-primary ring-1 ring-[var(--border)]"
                />
              </div>
              <div className="flex justify-end gap-2 pt-1">
                <button onClick={() => setEditing(false)} className="rounded-full px-4 py-1.5 text-xs text-secondary">
                  取消
                </button>
                <button onClick={saveProfile} disabled={saving} className="rounded-full bg-brand-500 px-4 py-1.5 text-xs font-semibold text-white">
                  保存
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Appearance */}
        <div className="rounded-3xl border border-hairline bg-surface p-5">
          <div className="text-xs font-semibold uppercase tracking-wider text-secondary">外观</div>
          <div className="mt-3 grid grid-cols-3 gap-2">
            {([
              { key: 'light', label: '浅色' },
              { key: 'dark', label: '深色' },
              { key: 'system', label: '跟随系统' },
            ] as Array<{ key: ThemeMode; label: string }>).map((t) => (
              <button
                key={t.key}
                onClick={() => onChangeTheme(t.key)}
                className={`rounded-xl py-2 text-xs font-medium transition ${
                  themeMode === t.key
                    ? 'bg-brand-500 text-white shadow-sm'
                    : 'bg-surface-2 text-secondary hover:text-primary'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Permissions & keep alive */}
        <div>
          <div className="mb-3 flex items-center justify-between px-1">
            <div className="flex items-center gap-1.5 text-sm font-bold text-primary">
              <ShieldCheck size={16} className="text-brand-500" />
              权限与后台保活
            </div>
            <button onClick={onReplayOnboarding} className="text-xs font-medium text-brand-500 hover:underline">
              重播新手引导
            </button>
          </div>
          <PermissionCenter />
        </div>

        {/* Backend & account */}
        <div className="space-y-2 rounded-3xl border border-hairline bg-surface p-3">
          <button onClick={onOpenConfig} className="flex w-full items-center justify-between rounded-2xl px-3 py-3 text-left transition hover:bg-surface-2">
            <div className="flex items-center gap-3">
              <Settings2 size={17} className="text-secondary" />
              <div>
                <div className="text-sm font-medium text-primary">Supabase 连接设置</div>
                <div className="text-[11px] text-tertiary">{isDemo ? '当前为 Demo 模式，点击接入真实后端' : '更换 URL / Key 或切换为 Demo 演示'}</div>
              </div>
            </div>
            <ChevronRight size={16} className="text-tertiary" />
          </button>

          <a
            href="https://github.com/stone2010/chat"
            target="_blank"
            rel="noreferrer"
            className="flex w-full items-center justify-between rounded-2xl px-3 py-3 text-left transition hover:bg-surface-2"
          >
            <div className="flex items-center gap-3">
              <ExternalLink size={17} className="text-secondary" />
              <div>
                <div className="text-sm font-medium text-primary">开源项目与源码</div>
                <div className="text-[11px] text-tertiary">github.com/stone2010/chat</div>
              </div>
            </div>
            <ChevronRight size={16} className="text-tertiary" />
          </a>

          <a
            href="https://stone2010.github.io/chat/Chat.apk"
            target="_blank"
            rel="noreferrer"
            className="flex w-full items-center justify-between rounded-2xl px-3 py-3 text-left transition hover:bg-surface-2"
          >
            <div className="flex items-center gap-3">
              <Plus size={17} className="text-secondary" />
              <div>
                <div className="text-sm font-medium text-primary">下载 Android 手机客户端</div>
                <div className="text-[11px] text-tertiary">支持自启动与后台保活，体验更佳</div>
              </div>
            </div>
            <ExternalLink size={15} className="text-tertiary" />
          </a>

          {!isDemo && (
            <button
              onClick={onSignOut}
              className="flex w-full items-center justify-center gap-2 rounded-2xl py-3 text-sm font-medium text-rose-500 transition hover:bg-rose-500/5"
            >
              <LogOut size={15} />
              退出当前账号
            </button>
          )}
        </div>

        <p className="text-center text-[11px] text-tertiary">Chat v1.0.0 · 极简实时消息</p>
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
      <div className="grid grid-cols-3 px-4 pt-2 pb-1.5">
        <TabButton active={tab === 'chats'} onClick={() => onChange('chats')} label="消息" icon={<MessageSquare size={20} />} badge={unreadTotal} />
        <TabButton active={tab === 'contacts'} onClick={() => onChange('contacts')} label="通讯录" icon={<UserPlus size={20} />} />
        <TabButton active={tab === 'me'} onClick={() => onChange('me')} label="我的" icon={<Settings2 size={20} />} />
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
  <button onClick={onClick} className={`flex flex-col items-center gap-0.5 py-1 transition-colors ${active ? 'text-brand-500' : 'text-secondary'}`}>
    <span className="relative">
      {icon}
      {!!badge && badge > 0 && (
        <span className="absolute -top-1.5 -right-2.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#FF3B30] px-1 text-[9px] font-bold text-white">
          {badge > 99 ? '99+' : badge}
        </span>
      )}
    </span>
    <span className="text-[11px] font-medium">{label}</span>
  </button>
);
