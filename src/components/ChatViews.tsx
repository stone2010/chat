import React, { useEffect, useRef, useState } from 'react';
import type { ConversationItem, MessageItem, UserProfile } from '../lib/types';
import type { ChatBackend } from '../lib/chatApi';
import { Avatar } from './Avatar';
import { PermissionCenter } from './PermissionCenter';
import { Icon, type IconName } from './Icon';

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

function shouldGroupWithPrev(prev: MessageItem | undefined, cur: MessageItem): boolean {
  if (!prev || prev.sender_id !== cur.sender_id) return false;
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
}) => {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'unread' | 'direct'>('all');
  const q = query.trim().toLowerCase();

  const filtered = conversations.filter((c) => {
    if (filter === 'unread' && c.unreadCount === 0) return false;
    if (filter === 'direct' && c.type !== 'direct') return false;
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
            <button
              onClick={() => onSwitchTab('contacts')}
              title="发起聊天"
              aria-label="发起聊天"
              className="flex h-10 w-10 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container"
            >
              <Icon name="add_comment" size={22} />
            </button>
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

        <div className="flex items-center gap-2 px-3.5 pb-2.5">
          {(
            [
              { key: 'all', label: '全部' },
              { key: 'unread', label: '未读' },
              { key: 'direct', label: '私信' },
            ] as const
          ).map((chip) => {
            const active = filter === chip.key;
            return (
              <button
                key={chip.key}
                onClick={() => setFilter(chip.key)}
                className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium transition ${
                  active
                    ? 'bg-md-sel text-md-on-sel'
                    : 'border border-md-outline text-md-secondary hover:bg-md-container'
                }`}
              >
                {active && <Icon name="check" size={15} />}
                {chip.label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-3">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center pt-20 text-center">
            <Icon name="mark_chat_unread" size={32} className="text-md-tertiary" />
            <p className="mt-3 text-[14px] text-md-secondary">{query ? '没有找到匹配的聊天' : filter === 'unread' ? '没有未读消息' : '暂无会话'}</p>
          </div>
        ) : (
          <div className="space-y-0.5">
            {filtered.map((c) => {
              const selected = isDesktop && activeConvId === c.id;
              const unread = c.unreadCount > 0;
              const preview = c.lastMessage
                ? `${c.type === 'group' ? `${c.lastMessage.sender_name || ''}: ` : ''}${c.lastMessage.content}`
                : c.type === 'group'
                  ? `${c.memberCount || 0} 位成员`
                  : '开始对话吧';
              return (
                <button
                  key={c.id}
                  onClick={() => onSelect(c.id)}
                  className={`flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left transition-colors ${
                    selected ? 'bg-md-sel text-md-on-sel' : 'hover:bg-md-container'
                  }`}
                >
                  <Avatar
                    name={c.name}
                    size={46}
                    group={c.type === 'group'}
                    online={c.type === 'direct' ? !!c.peerOnline : undefined}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className={`truncate text-[15px] ${unread ? 'font-semibold' : 'font-medium'} ${selected ? 'text-md-on-sel' : 'text-md-on-surface'}`}>
                        {c.name}
                      </span>
                      <span className={`shrink-0 text-[12px] ${unread ? 'font-medium text-md-primary' : 'text-md-tertiary'} ${selected && !unread ? 'text-md-on-sel/70' : ''}`}>
                        {formatListTime(c.lastMessage?.created_at || c.updatedAt)}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2">
                      <span className={`truncate text-[13px] ${unread ? 'font-medium text-md-on-surface' : 'text-md-secondary'} ${selected ? 'text-md-on-sel/85' : ''}`}>
                        {preview}
                      </span>
                      {unread && (
                        <span className="flex h-5 min-w-[20px] shrink-0 items-center justify-center rounded-full bg-[#d93025] px-1.5 text-[11px] font-medium text-white">
                          {c.unreadCount > 99 ? '99+' : c.unreadCount}
                        </span>
                      )}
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
  isDesktop?: boolean;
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
              placeholder="搜索联系人"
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
        {onlineList.length > 0 && (
          <div className="mb-1">
            <div className="px-3 py-1.5 text-[12px] font-medium text-md-secondary">在线 · {onlineList.length}</div>
            <div className="space-y-0.5">
              {onlineList.map((p) => (
                <ContactRow key={p.id} p={p} online onOpen={() => onOpenDirect(p.id)} />
              ))}
            </div>
          </div>
        )}
        {offlineList.length > 0 && (
          <div className="mt-2 mb-1">
            <div className="px-3 py-1.5 text-[12px] font-medium text-md-secondary">离线</div>
            <div className="space-y-0.5">
              {offlineList.map((p) => (
                <ContactRow key={p.id} p={p} online={false} onOpen={() => onOpenDirect(p.id)} />
              ))}
            </div>
          </div>
        )}
        {filtered.length === 0 && (
          <div className="flex flex-col items-center px-8 pt-20 text-center">
            <Icon name="group" size={34} className="text-md-tertiary" />
            <p className="mt-3 text-[13px] leading-relaxed text-md-secondary">
              {query ? '没有找到匹配的联系人' : '暂无其他用户。好友注册同一服务器后会出现在这里。'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
};

const ContactRow: React.FC<{ p: UserProfile; online: boolean; onOpen: () => void }> = ({ p, online, onOpen }) => (
  <button
    onClick={onOpen}
    className="group flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors hover:bg-md-container"
  >
    <Avatar name={p.username} size={42} online={online} />
    <div className="min-w-0 flex-1">
      <div className="truncate text-[15px] font-medium text-md-on-surface">{p.username}</div>
      <div className="mt-0.5 truncate text-[12px] text-md-secondary">{p.bio || (online ? '在线' : '点击发起私聊')}</div>
    </div>
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-md-sel text-md-on-sel">
      <Icon name="chat_bubble" size={18} filled />
    </span>
  </button>
);

const EMOJIS = ['😀', '😊', '😂', '🥹', '😍', '🤔', '😎', '🙌', '👍', '👏', '🙏', '💪', '🎉', '❤️', '🔥', '✨', '☕', '🌙', '🍀', '🚀', '🤝', '💡', '📌', '✅'];

interface ChatRoomPaneProps {
  conversation: ConversationItem | undefined;
  messages: MessageItem[];
  myId: string;
  online: boolean;
  onBack: () => void;
  onSend: (content: string) => Promise<void>;
  isDesktop?: boolean;
  onSelectLobby?: () => void;
  onOpenContacts?: () => void;
}

export const ChatRoomPane: React.FC<ChatRoomPaneProps> = ({
  conversation,
  messages,
  myId,
  online,
  onBack,
  onSend,
  isDesktop,
  onSelectLobby,
  onOpenContacts,
}) => {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length, conversation?.id]);

  useEffect(() => {
    setDraft('');
    setEmojiOpen(false);
    setSearchOpen(false);
    setSearchQuery('');
  }, [conversation?.id]);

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
        {(onSelectLobby || onOpenContacts) && (
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            {onSelectLobby && (
              <button
                onClick={onSelectLobby}
                className="flex h-11 items-center gap-2 rounded-full border border-md-outline px-5 text-[14px] font-medium text-md-primary transition hover:bg-md-sel/35"
              >
                <Icon name="forum" size={19} />
                进入公共大厅
              </button>
            )}
            {onOpenContacts && (
              <button
                onClick={onOpenContacts}
                className="flex h-11 items-center gap-2 rounded-full bg-md-sel px-5 text-[14px] font-medium text-md-on-sel transition hover:opacity-90"
              >
                <Icon name="person" size={19} />
                发起私聊
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const doSend = async () => {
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
  };

  const visibleMessages = searchQuery.trim()
    ? messages.filter((m) => m.content.toLowerCase().includes(searchQuery.trim().toLowerCase()))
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
          <Avatar
            name={conversation.name}
            size={40}
            group={conversation.type === 'group'}
            online={conversation.type === 'direct' ? online : undefined}
          />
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
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto bg-md-surface">
        <div className="mx-auto w-full max-w-[840px] px-4 py-5 sm:px-8">
          {visibleMessages.length === 0 ? (
            <div className="py-20 text-center text-[13px] text-md-tertiary">
              {searchQuery ? '没有匹配的消息' : '还没有消息，打个招呼吧'}
            </div>
          ) : (
            visibleMessages.map((m, idx) => {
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
                  <div className={`flex items-start gap-2.5 ${mine ? 'flex-row-reverse' : 'flex-row'} ${groupLast ? 'mb-3.5' : 'mb-1'}`}>
                    {!mine && (
                      <div className="w-[34px] shrink-0">
                        {groupFirst && <Avatar name={m.sender_name || 'U'} size={34} />}
                      </div>
                    )}
                    <div className={`flex max-w-[78%] flex-col sm:max-w-[66%] ${mine ? 'items-end' : 'items-start'}`}>
                      {!mine && conversation.type === 'group' && groupFirst && (
                        <div className="mb-1 ml-1 text-[12px] font-medium text-md-secondary">{m.sender_name || ''}</div>
                      )}
                      <div
                        className={`rounded-2xl px-4 py-2.5 text-[15px] leading-[1.5] break-words whitespace-pre-wrap ${
                          mine
                            ? 'rounded-tr-[6px] bg-md-bubble-mine text-md-bubble-mine-text'
                            : 'rounded-tl-[6px] bg-md-bubble-other text-md-on-surface'
                        }`}
                      >
                        {m.content}
                      </div>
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

      <div className="shrink-0 bg-md-surface px-3 pt-1 pb-3 sm:px-6 sm:pb-4 pb-safe">
        <div className="relative mx-auto max-w-[840px]">
          {emojiOpen && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setEmojiOpen(false)} />
              <div className="animate-fadeIn absolute bottom-16 left-2 z-30 grid w-[272px] grid-cols-6 gap-1 rounded-3xl border border-md-outline-variant bg-md-card p-3 shadow-xl">
                {EMOJIS.map((em) => (
                  <button
                    key={em}
                    onClick={() => {
                      setDraft((d) => d + em);
                      inputRef.current?.focus();
                    }}
                    className="flex h-9 w-9 items-center justify-center rounded-full text-[20px] transition hover:bg-md-container"
                  >
                    {em}
                  </button>
                ))}
              </div>
            </>
          )}
          <div className="flex items-end gap-1 rounded-[28px] border border-md-outline-variant bg-md-container px-3 py-2 transition-all focus-within:bg-md-surface focus-within:ring-2 focus-within:ring-md-primary/30">
            <button
              type="button"
              onClick={() => setEmojiOpen((v) => !v)}
              title="表情"
              aria-label="表情"
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition ${
                emojiOpen ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container-high'
              }`}
            >
              <Icon name="mood" size={23} />
            </button>
            <textarea
              ref={inputRef}
              rows={1}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = `${Math.min(e.target.scrollHeight, 132)}px`;
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  doSend();
                }
              }}
              enterKeyHint="send"
              placeholder="发消息…"
              className="max-h-[132px] min-h-[40px] flex-1 resize-none bg-transparent px-2 py-2 text-[15px] leading-6 text-md-on-surface placeholder:text-md-tertiary"
            />
            <button
              type="button"
              onClick={doSend}
              disabled={!draft.trim() || sending}
              aria-label="发送"
              title="发送"
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition ${
                draft.trim()
                  ? 'bg-md-primary-bg text-md-on-primary hover:opacity-90'
                  : 'cursor-default bg-md-container-high text-md-tertiary'
              }`}
            >
              <Icon name="send" filled={!!draft.trim()} size={20} />
            </button>
          </div>
          {isDesktop && <div className="mt-2 text-center text-[11px] text-md-tertiary">Enter 发送 · Shift + Enter 换行</div>}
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
  isDesktop?: boolean;
  embedded?: boolean;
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
  embedded,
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
    <div className={embedded ? '' : 'h-full overflow-y-auto bg-md-bg pt-safe'}>
      <div className={embedded ? 'mx-auto w-full max-w-3xl px-6 pt-2 pb-10' : 'mx-auto w-full max-w-2xl px-4 pt-5 pb-10 sm:px-6'}>
        {!embedded && <h1 className="px-1 pb-4 text-[22px] font-normal tracking-tight text-md-on-surface">我的</h1>}

        <div className="rounded-3xl border border-md-outline-variant bg-md-card p-5 sm:p-6">
          {!editing ? (
            <div className="flex flex-wrap items-center gap-4">
              <Avatar name={profile.username} size={68} />
              <div className="min-w-0 flex-1">
                <div className="text-[22px] font-medium text-md-on-surface">{profile.username}</div>
                <div className="mt-0.5 break-all text-[13px] text-md-secondary">{email || (isDemo ? '演示账号' : '')}</div>
                {profile.bio && <div className="mt-1.5 text-[14px] text-md-secondary">{profile.bio}</div>}
              </div>
              <button
                onClick={() => setEditing(true)}
                className="flex h-10 items-center gap-1.5 rounded-full border border-md-outline px-4 text-[13px] font-medium text-md-primary transition hover:bg-md-container"
              >
                <Icon name="edit" size={16} />
                编辑资料
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">昵称</label>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="昵称"
                  className="h-11 w-full rounded-xl border border-md-outline bg-md-surface px-3.5 text-[15px] text-md-on-surface focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
                />
              </div>
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">签名</label>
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

        <div className="mt-4 divide-y divide-md-outline-variant overflow-hidden rounded-3xl border border-md-outline-variant bg-md-card">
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
          <button
            onClick={onReplayOnboarding}
            className="flex w-full items-center justify-between px-5 py-4 text-left transition hover:bg-md-container/60"
          >
            <span className="text-[15px] font-medium text-md-on-surface">权限设置引导</span>
            <Icon name="chevron_right" size={20} className="text-md-tertiary" />
          </button>
        </div>

        <div className="px-2 pt-5 pb-2 text-[13px] font-medium text-md-secondary">通知与后台</div>
        <PermissionCenter />

        <div className="mt-4 divide-y divide-md-outline-variant overflow-hidden rounded-3xl border border-md-outline-variant bg-md-card">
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
            <span className="text-[13px] text-md-secondary">v1.2.0</span>
          </a>
        </div>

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
    </div>
  );
};

const NAV_ITEMS: Array<{ key: TabKey; label: string; icon: IconName }> = [
  { key: 'chats', label: '消息', icon: 'chat_bubble' },
  { key: 'contacts', label: '通讯录', icon: 'group' },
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
  return (
    <div className="shrink-0 border-t border-md-outline-variant bg-md-rail pb-safe">
      <div className="grid grid-cols-3 px-2 pt-2 pb-1.5">
        {NAV_ITEMS.map((item) => {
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

export function NavRail({
  tab,
  onChange,
  unreadTotal,
  themeMode,
  onToggleTheme,
}: {
  tab: TabKey;
  onChange: (t: TabKey) => void;
  unreadTotal: number;
  themeMode: ThemeMode;
  onToggleTheme: () => void;
}) {
  return (
    <div className="flex w-[80px] shrink-0 flex-col items-center bg-md-rail py-4">
      <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-md-primary-bg text-md-on-primary shadow-sm">
        <Icon name="chat_bubble" filled size={24} />
      </div>

      <div className="mt-7 flex w-full flex-col items-center space-y-4">
        {NAV_ITEMS.map((item) => {
          const active = tab === item.key;
          return (
            <button key={item.key} onClick={() => onChange(item.key)} className="group flex w-full flex-col items-center gap-1.5">
              <span
                className={`relative flex h-8 w-14 items-center justify-center rounded-full transition-colors ${
                  active ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary group-hover:bg-md-container-high group-hover:text-md-on-surface'
                }`}
              >
                <Icon name={item.icon} filled={active} size={24} />
                {item.key === 'chats' && unreadTotal > 0 && (
                  <span className="absolute -top-1 right-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#d93025] px-1 text-[10px] font-medium text-white ring-2 ring-[var(--md-rail)]">
                    {unreadTotal > 99 ? '99+' : unreadTotal}
                  </span>
                )}
              </span>
              <span className={`text-[12px] ${active ? 'font-medium text-md-on-surface' : 'text-md-secondary'}`}>{item.label}</span>
            </button>
          );
        })}
      </div>

      <button
        onClick={onToggleTheme}
        title={themeMode === 'dark' ? '切换浅色模式' : '切换深色模式'}
        aria-label="切换深浅色"
        className="mt-auto flex h-11 w-11 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container"
      >
        <Icon name={themeMode === 'dark' ? 'light_mode' : 'dark_mode'} size={22} />
      </button>
    </div>
  );
}
