import React, { useEffect, useState } from 'react';
import type { ConversationItem, FriendRequestItem, MessageItem, ReplyPreview, UserProfile } from '../lib/types';
import { formatMessagePreview } from '../lib/types';
import { Avatar } from './Avatar';
import { Icon, type IconName } from './Icon';
import { formatListTime } from './ChatViews';
import { GithubCard, GitHubMark } from './GithubCard';
import { transcribeViaDevice } from '../lib/voice';

export const EMOJI_LIST = [
  '😀', '😄', '😊', '🥰', '😍', '🤩', '😂', '🤣', '😅', '😭', '🥹', '😢', '😡', '🤬', '😱', '😳',
  '🤔', '🙄', '😏', '😎', '🤗', '🤫', '🙌', '👏', '👍', '👎', '👌', '✌️', '🤝', '🙏', '💪', '✊',
  '❤️', '🧡', '💛', '💚', '💙', '💔', '💯', '🔥', '✨', '🎉', '🎂', '🎁', '☕', '🍀', '🌙', '🚀',
];

export const QUICK_EMOJIS = ['👍', '❤️', '😂', '🎉', '😮', '😢'];

export function formatBytes(n?: number | null): string {
  if (!n || n <= 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function profileLabel(p: UserProfile): string {
  return p.remark || p.username;
}

// ---------------------------------------------------------------------------
// 通用弹窗骨架
// ---------------------------------------------------------------------------
export const Modal: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  maxWidthClass?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, subtitle, maxWidthClass = 'max-w-md', children }) => {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`animate-fadeIn flex max-h-[86vh] w-full ${maxWidthClass} flex-col overflow-hidden rounded-3xl border border-md-outline-variant bg-md-surface shadow-2xl`}>
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-md-outline-variant px-6 pt-5 pb-4">
          <div className="min-w-0">
            <h3 className="text-[18px] font-medium text-md-on-surface">{title}</h3>
            {subtitle && <p className="mt-1 text-[12px] leading-relaxed text-md-secondary">{subtitle}</p>}
          </div>
          <button
            onClick={onClose}
            aria-label="关闭弹窗"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-container"
          >
            <Icon name="close" size={20} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">{children}</div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 通用输入弹窗（备注 / 群名 / 群公告）
// ---------------------------------------------------------------------------
export const TextPromptModal: React.FC<{
  open: boolean;
  title: string;
  subtitle?: string;
  initialValue?: string;
  placeholder?: string;
  confirmText?: string;
  maxLength?: number;
  multiline?: boolean;
  onClose: () => void;
  onSubmit: (value: string) => Promise<void> | void;
}> = ({ open, title, subtitle, initialValue = '', placeholder, confirmText = '保存', maxLength = 40, multiline, onClose, onSubmit }) => {
  const [val, setVal] = useState(initialValue);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setVal(initialValue);
  }, [open, initialValue]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onSubmit(val);
      onClose();
    } catch {
      // 调用方负责 toast
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={title} subtitle={subtitle}>
      {multiline ? (
        <textarea
          autoFocus
          rows={4}
          maxLength={maxLength}
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder={placeholder}
          className="w-full rounded-2xl border border-md-outline bg-md-bg px-4 py-3 text-[14px] leading-relaxed text-md-on-surface focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
        />
      ) : (
        <input
          autoFocus
          maxLength={maxLength}
          value={val}
          onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={placeholder}
          className="h-12 w-full rounded-xl border border-md-outline bg-md-bg px-4 text-[15px] text-md-on-surface focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
        />
      )}
      <div className="mt-5 flex justify-end gap-2">
        <button onClick={onClose} className="h-10 rounded-full px-5 text-[14px] font-medium text-md-secondary hover:bg-md-container">
          取消
        </button>
        <button
          onClick={submit}
          disabled={busy}
          className="h-10 rounded-full bg-md-primary-bg px-6 text-[14px] font-medium text-md-on-primary hover:opacity-90 disabled:opacity-60"
        >
          {busy ? '提交中…' : confirmText}
        </button>
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// 确认对话框（替代浏览器原生 window.confirm）
// ---------------------------------------------------------------------------
export const ConfirmDialog: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  onConfirm: () => Promise<void> | void;
}> = ({ open, onClose, title, subtitle, confirmText = '确定', cancelText = '取消', danger = false, onConfirm }) => {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setBusy(false);
  }, [open]);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch {
      // 调用方已 toast 提示；保持弹窗或关闭由 onConfirm 内部决定，这里失败后也关闭以便重试
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title={title} subtitle={subtitle} maxWidthClass="max-w-sm">
      <div className="flex justify-end gap-2 pt-1">
        <button
          onClick={onClose}
          disabled={busy}
          className="h-10 rounded-full px-5 text-[14px] font-medium text-md-secondary hover:bg-md-container"
        >
          {cancelText}
        </button>
        <button
          onClick={submit}
          disabled={busy}
          autoFocus
          className={`h-10 rounded-full px-6 text-[14px] font-medium disabled:opacity-60 ${
            danger ? 'bg-md-error text-white hover:opacity-90' : 'bg-md-primary-bg text-md-on-primary hover:opacity-90'
          }`}
        >
          {busy ? '处理中…' : confirmText}
        </button>
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// 个人资料卡（查看资料 / 改备注 / 加好友 / 删好友 / 发消息）
// ---------------------------------------------------------------------------
export const ProfileCardModal: React.FC<{
  open: boolean;
  onClose: () => void;
  user: UserProfile | null;
  myId: string;
  myUsername?: string;
  online: boolean;
  isFriend: boolean;
  incomingReqId?: string | null;
  pendingSent?: boolean;
  onOpenDirect: (peerId: string) => void;
  onSetRemark: (peerId: string, remark: string) => Promise<void>;
  onAddFriend: (peerId: string, verifyMsg?: string) => Promise<void>;
  onDeleteFriend: (peerId: string) => Promise<void>;
  onAcceptRequest: (reqId: string) => Promise<void>;
  onToast: (msg: string) => void;
}> = ({
  open,
  onClose,
  user,
  myId,
  myUsername,
  online,
  isFriend,
  incomingReqId,
  pendingSent,
  onOpenDirect,
  onSetRemark,
  onAddFriend,
  onDeleteFriend,
  onAcceptRequest,
  onToast,
}) => {
  const [editingRemark, setEditingRemark] = useState(false);
  const [remarkDraft, setRemarkDraft] = useState('');
  const [verifyDraft, setVerifyDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setEditingRemark(false);
      setRemarkDraft(user?.remark || '');
      setVerifyDraft(`我是${myUsername || ''}`);
      setConfirmDelete(false);
    }
  }, [open, user, myUsername]);

  if (!user) return null;
  const isSelf = user.id === myId;
  const displayName = user.remark || user.username;

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      onToast(e?.message || '操作失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="个人资料" maxWidthClass="max-w-sm">
      <div className="flex flex-col items-center text-center">
        <Avatar name={user.username} url={user.avatar_url} size={84} online={online} />
        <div className="mt-3 text-[20px] font-medium text-md-on-surface">{displayName}</div>
        {user.remark && <div className="mt-0.5 text-[12px] text-md-secondary">昵称：{user.username}</div>}
        <div className="mt-1 flex items-center gap-1.5 text-[12px] text-md-secondary">
          <span className={`h-2 w-2 rounded-full ${online ? 'bg-[#1e8e3e]' : 'bg-md-tertiary'}`} />
          {online ? '在线' : '离线'}
          {isFriend && <span className="ml-1.5 rounded bg-md-sel px-1.5 py-0.5 text-[10px] font-medium text-md-on-sel">好友</span>}
        </div>
        {(user.email_verified || user.github_login) && (
          <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5 text-[11px]">
            {user.email_verified && (
              <span className="inline-flex items-center gap-0.5 rounded-full bg-[#1e8e3e]/10 px-2 py-0.5 font-medium text-[#137333] dark:text-[#6dd58c]">
                <Icon name="verified" size={12} />
                已验证邮箱
              </span>
            )}
            {user.github_login && (
              <a
                href={`https://github.com/${user.github_login}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-full bg-md-container px-2.5 py-0.5 font-mono font-medium text-md-primary hover:bg-md-container-high"
              >
                <GitHubMark size={12} />@{user.github_login}
              </a>
            )}
          </div>
        )}
        {user.bio && <p className="mt-3 rounded-2xl bg-md-container px-4 py-2.5 text-[13px] leading-relaxed text-md-secondary">{user.bio}</p>}
        {user.github_data && (
          <div className="mt-4 text-left">
            <GithubCard profile={user} compact />
          </div>
        )}
      </div>

      {!isSelf && (
        <div className="mt-5">
          {editingRemark ? (
            <div className="rounded-2xl bg-md-container p-3">
              <div className="text-[12px] font-medium text-md-secondary">设置好友备注（仅自己可见）</div>
              <input
                autoFocus
                maxLength={24}
                value={remarkDraft}
                onChange={(e) => setRemarkDraft(e.target.value)}
                placeholder="输入备注名，留空恢复昵称"
                className="mt-2 h-10 w-full rounded-xl border border-md-outline bg-md-surface px-3 text-[14px] text-md-on-surface"
              />
              <div className="mt-2.5 flex justify-end gap-2">
                <button onClick={() => setEditingRemark(false)} className="h-8 rounded-full px-3 text-[12px] text-md-secondary hover:bg-md-surface">
                  取消
                </button>
                <button
                  onClick={() =>
                    run(async () => {
                      await onSetRemark(user.id, remarkDraft.trim());
                      setEditingRemark(false);
                      onToast(remarkDraft.trim() ? '备注已保存' : '已清除备注');
                    })
                  }
                  className="h-8 rounded-full bg-md-primary-bg px-4 text-[12px] font-medium text-md-on-primary"
                >
                  保存备注
                </button>
              </div>
            </div>
          ) : (
            <button
              onClick={() => setEditingRemark(true)}
              className="flex w-full items-center justify-between rounded-2xl bg-md-container px-4 py-3 text-left transition hover:bg-md-container-high"
            >
              <span className="text-[14px] text-md-on-surface">{user.remark ? `备注：${user.remark}` : '设置备注'}</span>
              <Icon name="edit" size={17} className="text-md-secondary" />
            </button>
          )}
        </div>
      )}

      <div className="mt-5 space-y-2.5">
        {!isSelf && (
          <>
            {isFriend ? (
              <button
                onClick={() => {
                  onClose();
                  onOpenDirect(user.id);
                }}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-md-primary-bg text-[14px] font-medium text-md-on-primary hover:opacity-90"
              >
                <Icon name="chat_bubble" size={18} filled />
                发消息
              </button>
            ) : (
              <div className="rounded-2xl bg-md-container px-4 py-2.5 text-center text-[12px] leading-relaxed text-md-secondary">
                你们还不是好友，加为好友并等待对方同意后才能互发消息
              </div>
            )}

            {!isFriend && !incomingReqId && (
              <div className="space-y-2">
                {!pendingSent && (
                  <input
                    value={verifyDraft}
                    onChange={(e) => setVerifyDraft(e.target.value)}
                    maxLength={60}
                    placeholder="填写验证消息（对方可见）"
                    aria-label="好友验证消息"
                    className="h-10 w-full rounded-xl border border-md-outline bg-md-bg px-3.5 text-[13px] text-md-on-surface focus:border-md-primary focus:outline-none"
                  />
                )}
                <button
                  disabled={busy || pendingSent}
                  onClick={() =>
                    run(async () => {
                      await onAddFriend(user.id, verifyDraft);
                    })
                  }
                  className="flex h-11 w-full items-center justify-center gap-2 rounded-full border border-md-outline text-[14px] font-medium text-md-primary transition hover:bg-md-container disabled:opacity-60"
                >
                  <Icon name="person_add" size={18} />
                  {pendingSent ? '好友申请已发送，等待验证' : '加为好友'}
                </button>
              </div>
            )}

            {incomingReqId && (
              <button
                disabled={busy}
                onClick={() => run(async () => { await onAcceptRequest(incomingReqId); onToast('已同意好友申请'); })}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-full bg-md-sel text-[14px] font-medium text-md-on-sel"
              >
                <Icon name="person_add" size={18} />
                对方请求加你为好友，点击同意
              </button>
            )}

            {isFriend && (confirmDelete ? (
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setConfirmDelete(false)}
                  className="h-11 flex-1 rounded-full border border-md-outline text-[13px] text-md-secondary hover:bg-md-container"
                >
                  取消
                </button>
                <button
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      await onDeleteFriend(user.id);
                      onToast('已删除好友（历史聊天记录保留）');
                      onClose();
                    })
                  }
                  className="h-11 flex-1 rounded-full bg-md-error text-[13px] font-medium text-white disabled:opacity-60"
                >
                  确认删除
                </button>
              </div>
            ) : (
              <button
                disabled={busy}
                onClick={() => setConfirmDelete(true)}
                className="flex h-11 w-full items-center justify-center gap-2 rounded-full text-[14px] font-medium text-md-error transition hover:bg-md-container"
              >
                <Icon name="person_remove" size={18} />
                删除好友
              </button>
            ))}
          </>
        )}
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// 新朋友（好友申请列表）
// ---------------------------------------------------------------------------
export const FriendRequestsModal: React.FC<{
  open: boolean;
  onClose: () => void;
  incoming: FriendRequestItem[];
  outgoing: FriendRequestItem[];
  onRespond: (reqId: string, accept: boolean) => Promise<void>;
  onOpenDirect: (peerId: string) => void;
  onToast: (msg: string) => void;
}> = ({ open, onClose, incoming, outgoing, onRespond, onOpenDirect, onToast }) => {
  const [tab, setTab] = useState<'in' | 'out'>('in');
  const pendingIn = incoming.filter((r) => r.status === 'pending').length;

  useEffect(() => {
    if (open) setTab(incoming.some((r) => r.status === 'pending') ? 'in' : 'in');
  }, [open, incoming]);

  const renderList = (list: FriendRequestItem[], direction: 'in' | 'out') =>
    list.length === 0 ? (
      <div className="py-12 text-center text-[13px] text-md-tertiary">{direction === 'in' ? '暂无收到的好友申请' : '暂无发出的好友申请'}</div>
    ) : (
      <div className="space-y-2.5">
        {list.map((r) => {
          const p = r.profile;
          if (!p) return null;
          return (
            <div key={r.id} className="flex items-center gap-3 rounded-2xl border border-md-outline-variant bg-md-card p-3.5">
              <Avatar name={p.username} url={p.avatar_url} size={44} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-[14px] font-medium text-md-on-surface">{p.remark || p.username}</span>
                  <span className="shrink-0 text-[11px] text-md-tertiary">{formatListTime(r.created_at)}</span>
                </div>
                <div className="mt-0.5 line-clamp-2 text-[12px] text-md-secondary">
                  {r.verify_msg || (direction === 'in' ? '请求添加你为好友' : '已发送好友申请')}
                </div>
                {r.status !== 'pending' && (
                  <div className="mt-1 text-[11px] font-medium text-md-tertiary">{r.status === 'accepted' ? '已添加为好友' : '已拒绝'}</div>
                )}
              </div>
              {r.status === 'pending' && direction === 'in' ? (
                <div className="flex shrink-0 flex-col gap-1.5 sm:flex-row">
                  <button
                    onClick={() => onRespond(r.id, false).catch((e) => onToast(e?.message || '操作失败'))}
                    className="h-8 rounded-full border border-md-outline px-3 text-[12px] text-md-secondary hover:bg-md-container"
                  >
                    拒绝
                  </button>
                  <button
                    onClick={() => onRespond(r.id, true).catch((e) => onToast(e?.message || '操作失败'))}
                    className="h-8 rounded-full bg-md-primary-bg px-3.5 text-[12px] font-medium text-md-on-primary hover:opacity-90"
                  >
                    同意
                  </button>
                </div>
              ) : r.status === 'accepted' ? (
                <button
                  onClick={() => {
                    onClose();
                    onOpenDirect(p.id);
                  }}
                  className="h-8 shrink-0 rounded-full bg-md-sel px-3 text-[12px] font-medium text-md-on-sel hover:opacity-90"
                >
                  发消息
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    );

  return (
    <Modal open={open} onClose={onClose} title="新朋友" subtitle="处理好友申请，同意后双方互为好友">
      <div className="mb-4 flex gap-2">
        <button
          onClick={() => setTab('in')}
          className={`h-9 rounded-lg px-3.5 text-[13px] font-medium ${tab === 'in' ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container'}`}
        >
          收到的申请 {pendingIn > 0 && <span className="ml-1 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#d93025] px-1 text-[10px] text-white">{pendingIn}</span>}
        </button>
        <button
          onClick={() => setTab('out')}
          className={`h-9 rounded-lg px-3.5 text-[13px] font-medium ${tab === 'out' ? 'bg-md-sel text-md-on-sel' : 'text-md-secondary hover:bg-md-container'}`}
        >
          发出的申请
        </button>
      </div>
      {tab === 'in' ? renderList(incoming, 'in') : renderList(outgoing, 'out')}
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// 建群 / 邀请成员选择器
// ---------------------------------------------------------------------------
export const GroupMembersPickerModal: React.FC<{
  open: boolean;
  mode: 'create' | 'invite';
  profiles: UserProfile[];
  myId: string;
  excludeIds?: string[];
  onClose: () => void;
  onSubmit: (name: string, memberIds: string[]) => Promise<void>;
  onToast: (msg: string) => void;
}> = ({ open, mode, profiles, myId, excludeIds = [], onClose, onSubmit, onToast }) => {
  const [name, setName] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setName('');
      setSelected(new Set());
      setQuery('');
      setBusy(false);
    }
  }, [open]);

  const candidates = profiles.filter(
    (p) => p.id !== myId && !excludeIds.includes(p.id) && (!query.trim() || (p.remark || '').includes(query.trim()) || p.username.toLowerCase().includes(query.toLowerCase())),
  );

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const submit = async () => {
    if (mode === 'create' && !name.trim()) {
      onToast('请填写群名称');
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      await onSubmit(name.trim(), Array.from(selected));
      onClose();
    } catch (e: any) {
      onToast(e?.message || '操作失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={mode === 'create' ? '创建群聊' : '邀请成员进群'}
      subtitle={mode === 'create' ? '填写群名称并勾选想拉进群的联系人' : '勾选要邀请进群的联系人'}
      maxWidthClass="max-w-lg"
    >
      {mode === 'create' && (
        <input
          autoFocus
          maxLength={40}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="群名称（必填）"
          className="mb-3 h-11 w-full rounded-xl border border-md-outline bg-md-bg px-3.5 text-[14px] text-md-on-surface focus:border-md-primary"
        />
      )}
      <div className="mb-3 flex h-10 items-center gap-2 rounded-full bg-md-container px-3.5">
        <Icon name="search" size={17} className="text-md-secondary" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索联系人"
          className="w-full bg-transparent text-[13px] text-md-on-surface placeholder:text-md-tertiary"
        />
      </div>
      <div className="max-h-[320px] space-y-1 overflow-y-auto pr-1">
        {candidates.length === 0 ? (
          <div className="py-8 text-center text-[13px] text-md-tertiary">没有可选择的联系人</div>
        ) : (
          candidates.map((p) => {
            const checked = selected.has(p.id);
            return (
              <button
                key={p.id}
                onClick={() => toggle(p.id)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${checked ? 'bg-md-sel' : 'hover:bg-md-container'}`}
              >
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-md border ${
                    checked ? 'border-md-primary bg-md-primary text-md-on-primary' : 'border-md-outline'
                  }`}
                >
                  {checked && <Icon name="check" size={14} />}
                </span>
                <Avatar name={p.username} url={p.avatar_url} size={34} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium text-md-on-surface">{profileLabel(p)}</div>
                  <div className="truncate text-[11px] text-md-secondary">{p.remark ? `昵称：${p.username}` : p.bio || '点击勾选'}</div>
                </div>
              </button>
            );
          })
        )}
      </div>
      <div className="mt-5 flex items-center justify-between">
        <span className="text-[12px] text-md-secondary">已选 {selected.size} 人</span>
        <div className="flex gap-2">
          <button onClick={onClose} className="h-10 rounded-full px-5 text-[14px] text-md-secondary hover:bg-md-container">
            取消
          </button>
          <button
            onClick={submit}
            disabled={busy}
            className="h-10 rounded-full bg-md-primary-bg px-6 text-[14px] font-medium text-md-on-primary hover:opacity-90 disabled:opacity-60"
          >
            {busy ? '处理中…' : mode === 'create' ? '创建群聊' : `邀请进群`}
          </button>
        </div>
      </div>
    </Modal>
  );
};

// ---------------------------------------------------------------------------
// 会话右键 / 长按菜单
// ---------------------------------------------------------------------------
export type ConvMenuAction = 'pin' | 'mute' | 'read' | 'unread' | 'remark' | 'delete';

export const ConversationMenu: React.FC<{
  x: number;
  y: number;
  conv: ConversationItem | null;
  onClose: () => void;
  onAction: (action: ConvMenuAction) => void;
}> = ({ x, y, conv, onClose, onAction }) => {
  useEffect(() => {
    if (!conv) return;
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [conv, onClose]);

  if (!conv) return null;
  const left = Math.max(8, Math.min(x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 220));
  const top = Math.max(8, Math.min(y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 310));

  const items: Array<{ action: ConvMenuAction; label: string; icon: IconName; danger?: boolean; show: boolean }> = [
    { action: 'pin', label: conv.pinned ? '取消置顶' : '置顶会话', icon: 'pin', show: true },
    { action: 'mute', label: conv.muted ? '取消消息免打扰' : '消息免打扰', icon: conv.muted ? 'notifications' : 'notifications_off', show: true },
    conv.unreadCount > 0
      ? { action: 'read', label: '标为已读', icon: 'done_all', show: true }
      : { action: 'unread', label: '标为未读', icon: 'mark_as_unread', show: true },
    { action: 'remark', label: '修改好友备注', icon: 'edit', show: conv.type === 'direct' && !!conv.peerId },
    { action: 'delete', label: '删除会话', icon: 'delete', danger: true, show: true },
  ];

  return (
    <div
      className="fixed z-50 w-[208px] overflow-hidden rounded-2xl border border-md-outline-variant bg-md-surface py-1.5 shadow-2xl"
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {items
        .filter((i) => i.show)
        .map((i) => (
          <button
            key={i.action}
            onClick={() => {
              onClose();
              onAction(i.action);
            }}
            className={`flex w-full items-center gap-3 px-4 py-2.5 text-left text-[13px] transition hover:bg-md-container ${
              i.danger ? 'font-medium text-md-error' : 'text-md-on-surface'
            }`}
          >
            <Icon name={i.icon} size={18} className={i.danger ? 'text-md-error' : 'text-md-secondary'} />
            {i.label}
          </button>
        ))}
      <div className="border-t border-md-outline-variant px-4 pt-1.5 pb-0.5 text-[10px] text-md-tertiary">删除会话不影响对方聊天记录</div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 消息右键 / 长按菜单（表情回应、回复、复制、撤回）
// ---------------------------------------------------------------------------
export const MessageMenu: React.FC<{
  x: number;
  y: number;
  msg: MessageItem | null;
  myId: string;
  onClose: () => void;
  onReply: (msg: MessageItem) => void;
  onCopy: (msg: MessageItem) => void;
  onRecall: (msg: MessageItem) => void;
  onReact: (msg: MessageItem, emoji: string) => void;
}> = ({ x, y, msg, myId, onClose, onReply, onCopy, onRecall, onReact }) => {
  useEffect(() => {
    if (!msg) return;
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [msg, onClose]);

  if (!msg || msg.recalled) return null;
  const left = Math.max(8, Math.min(x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 240));
  const top = Math.max(8, Math.min(y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 270));
  const mine = msg.sender_id === myId;
  const canRecall = mine && Date.now() - new Date(msg.created_at).getTime() <= 2 * 60 * 1000;

  return (
    <div
      className="fixed z-50 w-[228px] rounded-2xl border border-md-outline-variant bg-md-surface p-2 shadow-2xl"
      style={{ left, top }}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="mb-1.5 flex items-center justify-between rounded-xl bg-md-container px-1.5 py-1">
        {QUICK_EMOJIS.map((em) => (
          <button
            key={em}
            onClick={() => {
              onClose();
              onReact(msg, em);
            }}
            title={`回应 ${em}`}
            className="flex h-8 w-8 items-center justify-center rounded-full text-[18px] transition hover:scale-110 hover:bg-md-container-high"
          >
            {em}
          </button>
        ))}
      </div>
      <button
        onClick={() => {
          onClose();
          onReply(msg);
        }}
        className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] text-md-on-surface hover:bg-md-container"
      >
        <Icon name="reply" size={18} className="text-md-secondary" />
        回复此消息
      </button>
      {!msg.msg_type || msg.msg_type === 'text' ? (
        <button
          onClick={() => {
            onClose();
            onCopy(msg);
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] text-md-on-surface hover:bg-md-container"
        >
          <Icon name="content_copy" size={18} className="text-md-secondary" />
          复制文字
        </button>
      ) : null}
      {canRecall && (
        <button
          onClick={() => {
            onClose();
            onRecall(msg);
          }}
          className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] font-medium text-md-error hover:bg-md-container"
        >
          <Icon name="undo" size={18} className="text-md-error" />
          撤回消息
        </button>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// 引用块、表情回应胶囊、消息正文（图片/文件/文本）
// ---------------------------------------------------------------------------
export const ReplyQuoteBlock: React.FC<{ reply: ReplyPreview; mine?: boolean; onJump?: (id: string) => void }> = ({ reply, mine, onJump }) => {
  const summary = formatMessagePreview({ content: reply.content, recalled: reply.recalled, msg_type: reply.msg_type });
  return (
    <div
      onClick={(e) => {
        if (!onJump) return;
        e.stopPropagation();
        onJump(reply.id);
      }}
      className={`mb-2 cursor-pointer rounded-xl px-3 py-2 text-left text-[12px] leading-relaxed transition ${
        mine ? 'bg-black/8 hover:bg-black/12' : 'bg-black/[0.05] hover:bg-black/[0.09] dark:bg-white/10 dark:hover:bg-white/15'
      }`}
      title="点击定位原消息"
    >
      <span className="font-medium opacity-85">{reply.sender_name || '好友'}：</span>
      <span className="opacity-80">{summary.slice(0, 60)}</span>
    </div>
  );
};

export const ReactionPills: React.FC<{
  msg: MessageItem;
  myId: string;
  onToggle: (msg: MessageItem, emoji: string) => void;
}> = ({ msg, myId, onToggle }) => {
  if (!msg.reactions || msg.reactions.length === 0) return null;
  return (
    <div className={`mt-1.5 flex flex-wrap gap-1.5 ${msg.sender_id === myId ? 'justify-end' : 'justify-start'}`}>
      {msg.reactions.map((r) => {
        const mine = r.userIds.includes(myId);
        return (
          <button
            key={r.emoji}
            onClick={() => onToggle(msg, r.emoji)}
            title={mine ? '取消我的表情回应' : '贴同款表情'}
            className={`flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium transition ${
              mine ? 'bg-md-sel text-md-on-sel ring-1 ring-md-primary/40' : 'bg-md-container text-md-secondary hover:bg-md-container-high'
            }`}
          >
            <span className="text-[13px] leading-none">{r.emoji}</span>
            <span>{r.userIds.length}</span>
          </button>
        );
      })}
    </div>
  );
};

const AudioBubble: React.FC<{
  msg: MessageItem;
  mine: boolean;
  desktop?: boolean;
  onSaveTranscript?: (msgId: string, text: string) => Promise<void>;
}> = ({ msg, mine, desktop, onSaveTranscript }) => {
  const [text, setText] = useState(msg.content || '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    setText(msg.content || '');
    setErr('');
  }, [msg.content, msg.id]);
  const doTranscribe = async () => {
    if (busy || !msg.attachment_url) return;
    setBusy(true);
    setErr('');
    try {
      const t = await transcribeViaDevice(msg.attachment_url);
      if (!t) throw new Error('empty');
      setText(t);
      try {
        await onSaveTranscript?.(msg.id, t);
      } catch {
        // 保存失败时本地仍展示文字
      }
    } catch {
      setErr('转文字失败：需要电脑上的语音服务在运行，或请发送方重录带文字的语音');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className={`flex min-w-[200px] max-w-[280px] flex-col gap-1.5 ${
        desktop ? 'rounded-2xl px-3 py-2' : 'rounded-2xl px-3 py-2'
      } ${mine ? 'bg-md-bubble-mine text-md-bubble-mine-text' : 'bg-md-bubble-other text-md-on-surface'}`}
    >
      <div className="flex items-center gap-2">
        <Icon name="graphic_eq" size={18} className="shrink-0 opacity-80" />
        <audio
          controls
          preload="metadata"
          src={msg.attachment_url || undefined}
          className="h-9 min-w-0 flex-1"
          style={{ maxWidth: 230 }}
        />
      </div>
      {text ? (
        <div className="whitespace-pre-wrap break-words text-[12.5px] leading-relaxed opacity-90">{text}</div>
      ) : (
        <button
          type="button"
          onClick={doTranscribe}
          disabled={busy}
          className="self-start text-[11.5px] font-medium underline decoration-dotted underline-offset-2 opacity-80 hover:opacity-100 disabled:opacity-50"
        >
          {busy ? '正在转文字…' : '转文字'}
        </button>
      )}
      {err && <div className="text-[11px] leading-snug opacity-80">{err}</div>}
    </div>
  );
};

export const MessageBody: React.FC<{
  msg: MessageItem;
  mine: boolean;
  onOpenImage: (url: string, name?: string) => void;
  onJumpTo: (id: string) => void;
  desktop?: boolean;
  onSaveTranscript?: (msgId: string, text: string) => Promise<void>;
}> = ({ msg, mine, onOpenImage, onJumpTo, desktop, onSaveTranscript }) => {
  if (msg.recalled) return null;
  if (msg.msg_type === 'audio' && msg.attachment_url) {
    return (
      <div>
        {msg.reply_to && <ReplyQuoteBlock reply={msg.reply_to} mine={mine} onJump={onJumpTo} />}
        <AudioBubble msg={msg} mine={mine} desktop={desktop} onSaveTranscript={onSaveTranscript} />
      </div>
    );
  }
  if (msg.msg_type === 'image' && msg.attachment_url) {
    return (
      <div>
        {msg.reply_to && <ReplyQuoteBlock reply={msg.reply_to} mine={mine} onJump={onJumpTo} />}
        <img
          src={msg.attachment_url}
          alt={msg.attachment_name || '图片'}
          onClick={() => onOpenImage(msg.attachment_url!, msg.attachment_name || undefined)}
          className={desktop ? "max-h-[280px] max-w-[320px] cursor-zoom-in rounded-lg border border-md-outline-variant/50 object-cover transition hover:opacity-95" : "max-h-[260px] max-w-[240px] cursor-zoom-in rounded-2xl object-cover shadow-sm transition hover:opacity-95 sm:max-w-[300px]"}
        />
      </div>
    );
  }
  if (msg.msg_type === 'file' && msg.attachment_url) {
    return (
      <div>
        {msg.reply_to && <ReplyQuoteBlock reply={msg.reply_to} mine={mine} onJump={onJumpTo} />}
        <a
          href={msg.attachment_url}
          target="_blank"
          rel="noreferrer"
          download={msg.attachment_name || true}
          className={desktop ? "flex min-w-[240px] items-center gap-3 rounded-lg border border-md-outline-variant bg-md-surface px-3 py-2.5 transition hover:bg-md-container" : "flex min-w-[220px] items-center gap-3 rounded-2xl border border-md-outline-variant bg-md-container px-3.5 py-3 transition hover:bg-md-container-high"}
        >
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-md-sel text-md-primary">
            <Icon name="description" size={22} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium text-md-on-surface">{msg.attachment_name || '文件'}</span>
            <span className="mt-0.5 block text-[11px] text-md-secondary">{formatBytes(msg.attachment_size)} · 点击下载</span>
          </span>
          <Icon name="download" size={18} className="text-md-secondary" />
        </a>
      </div>
    );
  }
  return (
    <div
      className={`max-w-full break-words [overflow-wrap:anywhere] whitespace-pre-wrap ${desktop ? "rounded-2xl px-4 py-2.5 text-[14px] leading-relaxed" : "rounded-2xl px-4 py-2.5 text-[14px] leading-[1.6]"} ${
        mine
          ? 'bg-md-bubble-mine text-md-bubble-mine-text ' + (desktop ? "rounded-tr-md" : "rounded-tr-[6px]")
          : 'bg-md-bubble-other text-md-on-surface ' + (desktop ? "rounded-tl-md" : "rounded-tl-[6px]")
      }`}
    >
      {msg.reply_to && <ReplyQuoteBlock reply={msg.reply_to} mine={mine} onJump={onJumpTo} />}
      {msg.content}
    </div>
  );
};

export const ImageLightbox: React.FC<{ url: string | null; name?: string; onClose: () => void }> = ({ url, onClose }) => {
  useEffect(() => {
    if (!url) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [url, onClose]);

  if (!url) return null;
  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black/90" onClick={onClose}>
      <div className="flex items-center justify-end gap-2 p-4" onClick={(e) => e.stopPropagation()}>
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          download
          className="flex h-10 items-center gap-1.5 rounded-full bg-white/15 px-4 text-[13px] text-white hover:bg-white/25"
        >
          <Icon name="download" size={18} />
          查看原图
        </a>
        <button onClick={onClose} aria-label="关闭大图" className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 text-white hover:bg-white/25">
          <Icon name="close" size={22} />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center p-4 pb-10">
        <img src={url} alt="原图预览" className="max-h-full max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 群详情面板（桌面右侧栏与手机群详情弹窗共用）
// ---------------------------------------------------------------------------
export const GroupDetailPanel: React.FC<{
  conv: ConversationItem;
  members: UserProfile[];
  onlineIds: Set<string>;
  myId: string;
  onOpenMember: (userId: string) => void;
  onProfileMember: (m: UserProfile) => void;
  onEditName: () => void;
  onEditAnnouncement: () => void;
  onInvite: () => void;
  onLeave: () => void;
  onRemoveMember?: (userId: string) => void;
  desktop?: boolean;
}> = ({
  conv,
  members,
  onlineIds,
  myId,
  onOpenMember,
  onProfileMember,
  onEditName,
  onEditAnnouncement,
  onInvite,
  onLeave,
  onRemoveMember,
  desktop,
}) => {
  const isOwner = conv.ownerId === myId;

  const sorted = [...members].sort((a, b) => {
    if (a.id === conv.ownerId) return -1;
    if (b.id === conv.ownerId) return 1;
    return Number(onlineIds.has(b.id)) - Number(onlineIds.has(a.id));
  });

  return (
    <div>
      {/* 群名 */}
      <div className={desktop ? "px-1 py-2" : "rounded-2xl bg-md-container p-4"}>
        <div className="flex items-center justify-between">
          <span className="text-[12px] font-medium text-md-secondary">群聊名称</span>
          {isOwner && (
            <button onClick={onEditName} className="flex items-center gap-1 text-[12px] font-medium text-md-primary hover:underline">
              <Icon name="edit" size={14} /> 修改
            </button>
          )}
        </div>
        <div className="mt-1.5 text-[15px] font-medium text-md-on-surface">{conv.name}</div>
      </div>

      {/* 群公告 */}
      <div className={desktop ? "mt-1 border-t border-md-outline-variant px-1 py-3" : "mt-3 rounded-2xl bg-md-container p-4"}>
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-[12px] font-medium text-md-secondary">
            <Icon name="campaign" size={16} className="text-md-primary" /> 群公告
          </span>
          {isOwner && (
            <button onClick={onEditAnnouncement} className="text-[12px] font-medium text-md-primary hover:underline">
              {conv.announcement ? '编辑' : '发布'}
            </button>
          )}
        </div>
        <p className="mt-1.5 text-[13px] leading-relaxed whitespace-pre-wrap text-md-on-surface">
          {conv.announcement || '暂无群公告'}
        </p>
      </div>

      {/* 成员列表 */}
      <div className="mt-4">
        <div className="flex items-center justify-between px-1 pb-2">
          <span className="text-[13px] font-medium text-md-on-surface">成员 ({members.length})</span>
          <button onClick={onInvite} className="flex h-7 items-center gap-1 rounded-full bg-md-sel px-2.5 text-[11px] font-medium text-md-on-sel hover:opacity-90">
            <Icon name="person_add" size={14} /> 邀请
          </button>
        </div>
        <div className="space-y-0.5">
          {sorted.map((m) => {
            const meRow = m.id === myId;
            const online = onlineIds.has(m.id);
            return (
              <div key={m.id} className="group flex items-center gap-2.5 rounded-xl px-2 py-2 transition hover:bg-md-container">
                <button
                  onClick={() => onProfileMember(m)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                  title="查看资料与备注"
                >
                  <Avatar name={m.username} url={m.avatar_url} size={32} online={online} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13px] font-medium text-md-on-surface">
                      {profileLabel(m)}
                      {meRow && <span className="ml-1 text-[11px] font-normal text-md-tertiary">（我）</span>}
                      {m.id === conv.ownerId && (
                        <span className="ml-1.5 rounded bg-md-sel px-1 py-0.5 text-[10px] font-medium text-md-on-sel">群主</span>
                      )}
                    </div>
                    <div className="truncate text-[11px] text-md-tertiary">
                      {m.remark ? `昵称：${m.username}` : online ? '在线' : m.bio || '离线'}
                    </div>
                  </div>
                </button>
                {isOwner && !meRow && m.id !== conv.ownerId && onRemoveMember && (
                  <button
                    onClick={() => onRemoveMember(m.id)}
                    title="移出群聊"
                    aria-label={`移出 ${profileLabel(m)}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-error-container/40 hover:text-md-error"
                  >
                    <Icon name="person_remove" size={16} />
                  </button>
                )}
                {!meRow && (
                  <button
                    onClick={() => onOpenMember(m.id)}
                    title="发起私聊"
                    aria-label={`私聊 ${profileLabel(m)}`}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-md-secondary transition hover:bg-md-sel hover:text-md-primary"
                  >
                    <Icon name="chat_bubble" size={16} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* 退群/解散 */}
      <button
        onClick={onLeave}
        className={desktop ? "mt-4 flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-md-outline text-[13px] font-medium text-md-error transition hover:bg-md-error-container/30" : "mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-full border border-md-error/30 text-[14px] font-medium text-md-error transition hover:bg-md-error-container/30"}
      >
        <Icon name={isOwner ? 'delete' : 'logout'} size={18} />
        {isOwner ? '解散群聊' : '退出群聊'}
      </button>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 修改密码弹窗
// ---------------------------------------------------------------------------
export const ChangePasswordModal: React.FC<{
  open: boolean;
  onClose: () => void;
  onSubmit: (password: string) => Promise<void>;
  onToast: (msg: string) => void;
}> = ({ open, onClose, onSubmit, onToast }) => {
  const [p1, setP1] = useState('');
  const [p2, setP2] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setP1('');
      setP2('');
      setShow(false);
    }
  }, [open]);

  const submit = async () => {
    if (p1.length < 6) {
      onToast('密码长度至少 6 位');
      return;
    }
    if (p1 !== p2) {
      onToast('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    try {
      await onSubmit(p1);
      onToast('密码已更新，下次登录请使用新密码');
      onClose();
    } catch (e: any) {
      onToast(e?.message || '修改密码失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="修改密码" subtitle="设置 6 位以上的新登录密码">
      <div className="space-y-3">
        <div className="relative">
          <input
            type={show ? 'text' : 'password'}
            value={p1}
            onChange={(e) => setP1(e.target.value)}
            placeholder="新密码（至少 6 位）"
            className="h-12 w-full rounded-xl border border-md-outline bg-md-bg px-4 pr-11 text-[14px] text-md-on-surface"
          />
          <button
            type="button"
            onClick={() => setShow((v) => !v)}
            aria-label="显示或隐藏密码"
            className="absolute top-1/2 right-3 -translate-y-1/2 text-md-secondary"
          >
            <Icon name={show ? 'visibility_off' : 'visibility'} size={19} />
          </button>
        </div>
        <input
          type={show ? 'text' : 'password'}
          value={p2}
          onChange={(e) => setP2(e.target.value)}
          placeholder="再次输入新密码"
          className="h-12 w-full rounded-xl border border-md-outline bg-md-bg px-4 text-[14px] text-md-on-surface"
        />
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <button onClick={onClose} className="h-10 rounded-full px-5 text-[14px] text-md-secondary hover:bg-md-container">
          取消
        </button>
        <button onClick={submit} disabled={busy} className="h-10 rounded-full bg-md-primary-bg px-6 text-[14px] font-medium text-md-on-primary disabled:opacity-60">
          {busy ? '提交中…' : '确认修改'}
        </button>
      </div>
    </Modal>
  );
};
