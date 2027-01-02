import React, { useEffect, useRef, useState } from 'react';
import type { ContactMatchItem, GithubFriendsResult } from '../lib/types';
import type { ChatBackend } from '../lib/chatApi';
import { Avatar } from './Avatar';
import { Icon } from './Icon';

export function buildInviteUrl(userId: string): string {
  return `https://stone2010.github.io/chat/?invite=${encodeURIComponent(userId)}`;
}

export function extractEmailsFromText(text: string): string[] {
  const found = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g) || [];
  const clean = found.map((e) => e.toLowerCase().replace(/^\.+|\.+$/g, ''));
  return Array.from(new Set(clean)).slice(0, 500);
}

const CommunityModal: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}> = ({ open, onClose, title, subtitle, children }) => {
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
      <div className="animate-fadeIn flex max-h-[88vh] w-full max-w-md flex-col overflow-hidden rounded-3xl border border-md-outline-variant bg-md-surface shadow-2xl">
        <div className="flex shrink-0 items-start justify-between gap-3 border-b border-md-outline-variant px-5 pt-5 pb-4">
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
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------------------
// 邮箱通讯录同步（本地解析文件，仅把邮箱地址发给服务端做已验证账号匹配）
// ---------------------------------------------------------------------------
export const ContactsSyncModal: React.FC<{
  open: boolean;
  onClose: () => void;
  backend: ChatBackend;
  myId: string;
  myEmail?: string | null;
  onOpenDirect?: (peerId: string) => void;
  onToast?: (msg: string) => void;
}> = ({ open, onClose, backend, myId, myEmail, onOpenDirect, onToast }) => {
  const [inputMode, setInputMode] = useState<'file' | 'paste'>('file');
  const [pasteText, setPasteText] = useState('');
  const [emails, setEmails] = useState<string[]>([]);
  const [fileName, setFileName] = useState('');
  const [matching, setMatching] = useState(false);
  const [matched, setMatched] = useState<ContactMatchItem[] | null>(null);
  const [friendIds, setFriendIds] = useState<Set<string>>(new Set());
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());
  const [busyPeer, setBusyPeer] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    backend.loadFriends().then((fd) => {
      setFriendIds(new Set(fd.friendIds));
      setPendingIds(new Set(fd.outgoing.filter((r) => r.status === 'pending').map((r) => r.addressee_id)));
    }).catch(() => undefined);
  }, [open, backend]);

  const runMatch = async (list: string[]) => {
    if (list.length === 0) {
      setMatched([]);
      return;
    }
    setMatching(true);
    try {
      const res = await backend.matchContacts(list);
      setMatched(res);
    } catch (e: any) {
      onToast?.(e?.message || '匹配失败，请稍后重试');
    } finally {
      setMatching(false);
    }
  };

  const handleFile = async (file?: File | null) => {
    if (!file) return;
    setFileName(file.name);
    try {
      const text = await file.text();
      const found = extractEmailsFromText(text).filter((e) => e !== (myEmail || '').toLowerCase());
      setEmails(found);
      await runMatch(found);
      if (found.length === 0) onToast?.('文件中未识别到有效邮箱地址');
    } catch {
      onToast?.('文件读取失败，请确认是 .vcf 或 .csv 文件');
    }
  };

  const handlePasteMatch = async () => {
    const found = extractEmailsFromText(pasteText).filter((e) => e !== (myEmail || '').toLowerCase());
    setEmails(found);
    await runMatch(found);
  };

  const copyText = async (text: string, tip: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast?.(tip);
    } catch {
      onToast?.('复制失败，请手动复制');
    }
  };

  const handleAddFriend = async (m: ContactMatchItem) => {
    setBusyPeer(m.id);
    try {
      const result = await backend.sendFriendRequest(m.id, '通过邮箱通讯录匹配添加');
      const fd = await backend.loadFriends();
      setFriendIds(new Set(fd.friendIds));
      setPendingIds(new Set(fd.outgoing.filter((r) => r.status === 'pending').map((r) => r.addressee_id)));
      if (fd.friendIds.includes(m.id)) {
        onToast?.(`已与 ${m.username} 成为好友`);
      } else {
        setSentIds((prev) => new Set(prev).add(m.id));
        onToast?.(result === 'accepted' ? '对方已先申请，你们已成为好友' : '好友申请已发送');
      }
    } catch (e: any) {
      onToast?.(e?.message || '发送申请失败');
    } finally {
      setBusyPeer(null);
    }
  };

  const inviteUrl = buildInviteUrl(myId);
  const matchedEmails = new Set((matched || []).map((m) => m.email.toLowerCase()));
  const unmatched = emails.filter((e) => !matchedEmails.has(e));

  return (
    <CommunityModal
      open={open}
      onClose={onClose}
      title="同步邮箱通讯录"
      subtitle="支持 QQ 邮箱 / Gmail / Outlook 导出的 .vcf 或 .csv 文件。文件仅在本地解析，只把提取出的邮箱用于匹配已完成验证的 Chat 账号。"
    >
      <div className="flex rounded-full bg-md-container p-1 text-[13px] font-medium">
        <button
          onClick={() => setInputMode('file')}
          className={`h-9 flex-1 rounded-full transition ${inputMode === 'file' ? 'bg-md-surface text-md-primary shadow-sm' : 'text-md-secondary'}`}
        >
          导入通讯录文件
        </button>
        <button
          onClick={() => setInputMode('paste')}
          className={`h-9 flex-1 rounded-full transition ${inputMode === 'paste' ? 'bg-md-surface text-md-primary shadow-sm' : 'text-md-secondary'}`}
        >
          粘贴邮箱列表
        </button>
      </div>

      {inputMode === 'file' ? (
        <div className="mt-3">
          <input
            ref={fileInputRef}
            type="file"
            accept=".vcf,.csv,.txt,text/vcard,text/csv"
            className="hidden"
            aria-label="选择通讯录文件"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              handleFile(f);
            }}
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full flex-col items-center justify-center gap-1.5 rounded-2xl border border-dashed border-md-outline bg-md-card py-5 transition hover:bg-md-container/60"
          >
            <Icon name="upload" size={24} className="text-md-primary" />
            <span className="text-[14px] font-medium text-md-on-surface">{fileName || '点击选择 .vcf / .csv 通讯录文件'}</span>
            <span className="text-[11px] text-md-tertiary">QQ邮箱：设置 → 通讯录 → 导出联系人（vCard/CSV）</span>
          </button>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          <textarea
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={3}
            placeholder={'直接粘贴邮箱，支持任意分隔符：\nfriend1@qq.com, friend2@gmail.com'}
            aria-label="粘贴邮箱列表"
            className="w-full rounded-2xl border border-md-outline bg-md-bg px-3.5 py-2.5 text-[13px] text-md-on-surface focus:border-md-primary focus:outline-none"
          />
          <button
            onClick={handlePasteMatch}
            disabled={matching}
            className="h-9 w-full rounded-full bg-md-primary-bg text-[13px] font-medium text-md-on-primary disabled:opacity-60"
          >
            {matching ? '匹配中…' : '开始匹配'}
          </button>
        </div>
      )}

      {emails.length > 0 && (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="rounded-full bg-md-container px-2.5 py-1 text-md-secondary">识别邮箱 {emails.length}</span>
            <span className="rounded-full bg-md-sel px-2.5 py-1 font-medium text-md-on-sel">已注册 Chat {matched?.length || 0}</span>
            <span className="rounded-full bg-md-container px-2.5 py-1 text-md-secondary">未注册 {unmatched.length}</span>
          </div>

          {matching ? (
            <div className="py-4 text-center text-[13px] text-md-secondary">正在匹配已验证的 Chat 用户…</div>
          ) : matched && matched.length > 0 ? (
            <div>
              <div className="px-1 pb-2 text-[12px] font-medium text-md-secondary">通讯录里的 Chat 用户</div>
              <div className="space-y-1.5">
                {matched.map((m) => {
                  const isFriend = friendIds.has(m.id) || !!m.is_friend;
                  const isPending = pendingIds.has(m.id) || sentIds.has(m.id);
                  return (
                    <div key={m.id} className="flex items-center gap-2.5 rounded-2xl bg-md-card px-3 py-2">
                      <Avatar name={m.username} url={m.avatar_url} size={36} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-medium text-md-on-surface">{m.username}</div>
                        <div className="truncate text-[11px] text-md-tertiary">{m.email}</div>
                      </div>
                      {isFriend ? (
                        onOpenDirect ? (
                          <button
                            onClick={() => { onClose(); onOpenDirect(m.id); }}
                            className="h-8 rounded-full bg-md-sel px-3 text-[12px] font-medium text-md-on-sel"
                          >
                            发消息
                          </button>
                        ) : (
                          <span className="text-[11px] text-md-secondary">已是好友</span>
                        )
                      ) : (
                        <button
                          disabled={busyPeer === m.id || isPending}
                          onClick={() => handleAddFriend(m)}
                          className="h-8 rounded-full bg-md-sel px-3 text-[12px] font-medium text-md-on-sel disabled:opacity-50"
                        >
                          {busyPeer === m.id ? '发送中' : isPending ? '已申请' : '加好友'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="rounded-2xl bg-md-card px-4 py-3 text-center text-[12px] text-md-secondary">暂时没有匹配到已注册且验证过邮箱的联系人</div>
          )}

          {unmatched.length > 0 && !matching && (
            <div className="rounded-2xl border border-md-outline-variant bg-md-card p-3">
              <div className="flex items-center justify-between">
                <span className="text-[12px] font-medium text-md-on-surface">未注册好友（{unmatched.length}）</span>
                <button
                  onClick={() => copyText(unmatched.join(', '), '已复制未注册好友的邮箱')}
                  className="text-[12px] font-medium text-md-primary"
                >
                  复制邮箱
                </button>
              </div>
              <div className="mt-2 max-h-24 overflow-y-auto break-all text-[11px] leading-relaxed text-md-tertiary">
                {unmatched.slice(0, 40).join('、')}{unmatched.length > 40 ? ` 等 ${unmatched.length} 个` : ''}
              </div>
              <button
                onClick={() =>
                  copyText(
                    `我在用 Chat 聊天，发消息很方便～ 点击这个链接就能找到我并加我好友：${inviteUrl}`,
                    '已复制邀请文案，可直接粘贴发给好友',
                  )
                }
                className="mt-2.5 h-9 w-full rounded-full border border-md-outline text-[12px] font-medium text-md-primary hover:bg-md-container"
              >
                复制邀请文案去邀请他们
              </button>
            </div>
          )}
        </div>
      )}

      <div className="mt-4 rounded-2xl bg-md-sel/60 p-3.5">
        <div className="text-[13px] font-medium text-md-on-surface">我的专属邀请链接</div>
        <p className="mt-1 text-[11px] leading-relaxed text-md-secondary">
          好友点开链接注册或登录后，会自动向你发起好友申请；若你此前已向对方发过申请，则自动成为好友。
        </p>
        <div className="mt-2.5 flex items-center gap-2">
          <input readOnly value={inviteUrl} className="h-9 min-w-0 flex-1 rounded-xl border border-md-outline-variant bg-md-surface px-2.5 text-[11px] text-md-secondary" />
          <button
            onClick={() => copyText(inviteUrl, '邀请链接已复制')}
            className="h-9 shrink-0 whitespace-nowrap rounded-xl bg-md-primary-bg px-3.5 text-[12px] font-medium text-md-on-primary"
          >
            复制链接
          </button>
        </div>
      </div>
    </CommunityModal>
  );
};

// ---------------------------------------------------------------------------
// GitHub 好友拉取与邀请
// ---------------------------------------------------------------------------
export const GithubFriendsModal: React.FC<{
  open: boolean;
  onClose: () => void;
  backend: ChatBackend;
  myId: string;
  onOpenDirect?: (peerId: string) => void;
  onToast?: (msg: string) => void;
}> = ({ open, onClose, backend, myId, onOpenDirect, onToast }) => {
  const [data, setData] = useState<GithubFriendsResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [friendIds, setFriendIds] = useState<Set<string>>(new Set());
  const [sentIds, setSentIds] = useState<Set<string>>(new Set());
  const [busyPeer, setBusyPeer] = useState<string | null>(null);

  const load = async (tok?: string) => {
    setLoading(true);
    setError(null);
    try {
      const [res, fd] = await Promise.all([backend.githubFriends(tok), backend.loadFriends()]);
      setData(res);
      setFriendIds(new Set(fd.friendIds));
    } catch (e: any) {
      setError(e?.message || '拉取失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setData(null);
    setError(null);
    setToken('');
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const copyText = async (text: string, tip: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast?.(tip);
    } catch {
      onToast?.('复制失败，请手动复制');
    }
  };

  const inviteUrl = buildInviteUrl(myId);

  const addFriend = async (uid: string) => {
    setBusyPeer(uid);
    try {
      const result = await backend.sendFriendRequest(uid, '通过 GitHub 好友列表添加');
      const fd = await backend.loadFriends();
      setFriendIds(new Set(fd.friendIds));
      setSentIds((prev) => new Set(prev).add(uid));
      onToast?.(fd.friendIds.includes(uid) ? '已成为好友' : result === 'accepted' ? '对方已先申请，你们已成为好友' : '好友申请已发送');
    } catch (e: any) {
      onToast?.(e?.message || '操作失败');
    } finally {
      setBusyPeer(null);
    }
  };

  return (
    <CommunityModal
      open={open}
      onClose={onClose}
      title="邀请 GitHub 好友加入 Chat"
      subtitle="自动拉取你 GitHub 的 followers 和 following，已绑定 GitHub 的 Chat 用户可直接添加，未注册的 GitHub 好友可一键复制专属邀请。"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          onClick={() => setShowToken((s) => !s)}
          className="flex items-center gap-1 text-[12px] font-medium text-md-primary"
        >
          <Icon name="key" size={15} />
          {showToken ? '收起 Token 选项' : '拉取受限？输入 Token 提高额度'}
        </button>
        <button
          onClick={() => load(token.trim() || undefined)}
          disabled={loading}
          className="flex h-8 items-center gap-1 rounded-full bg-md-container px-3 text-[12px] font-medium text-md-on-surface disabled:opacity-50"
        >
          <Icon name="refresh" size={15} />
          刷新
        </button>
      </div>

      {showToken && (
        <div className="mt-2.5 space-y-2">
          <input
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            placeholder="GitHub Token（仅本次请求使用，不保存）"
            autoComplete="off"
            className="h-10 w-full rounded-xl border border-md-outline bg-md-bg px-3 text-[13px] text-md-on-surface focus:border-md-primary focus:outline-none"
          />
          <button
            onClick={() => load(token.trim() || undefined)}
            disabled={loading || !token.trim()}
            className="h-8 rounded-full bg-md-sel px-4 text-[12px] font-medium text-md-on-sel disabled:opacity-50"
          >
            使用 Token 重新拉取
          </button>
        </div>
      )}

      {loading && <div className="py-8 text-center text-[13px] text-md-secondary">正在从 GitHub 拉取好友并匹配 Chat 账号…</div>}
      {error && !loading && <div className="mt-3 rounded-2xl bg-md-error-container px-4 py-3 text-[13px] text-md-on-error-container">{error}</div>}

      {data && !loading && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            <span className="rounded-full bg-md-container px-2.5 py-1 text-md-secondary">GitHub 好友共 {data.total_count}</span>
            <span className="rounded-full bg-md-sel px-2.5 py-1 font-medium text-md-on-sel">已在 Chat {data.matched.length}</span>
            <span className="rounded-full bg-md-container px-2.5 py-1 text-md-secondary">待邀请（前 {data.unmatched.length} 个）</span>
          </div>

          {data.matched.length > 0 && (
            <div>
              <div className="px-1 pb-2 text-[12px] font-medium text-md-secondary">已在 Chat 的 GitHub 好友</div>
              <div className="space-y-1.5">
                {data.matched.map(({ github, profile }) => {
                  const isFriend = friendIds.has(profile.id);
                  return (
                    <div key={github.github_id} className="flex items-center gap-2.5 rounded-2xl bg-md-card px-3 py-2">
                      <Avatar name={profile.username} url={profile.avatar_url || github.avatar_url} size={36} />
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-medium text-md-on-surface">{profile.username}</div>
                        <div className="truncate font-mono text-[11px] text-md-tertiary">@{github.login}</div>
                      </div>
                      {isFriend ? (
                        onOpenDirect ? (
                          <button onClick={() => { onClose(); onOpenDirect(profile.id); }} className="h-8 rounded-full bg-md-sel px-3 text-[12px] font-medium text-md-on-sel">发消息</button>
                        ) : (
                          <span className="text-[11px] text-md-secondary">好友</span>
                        )
                      ) : (
                        <button
                          disabled={busyPeer === profile.id || sentIds.has(profile.id)}
                          onClick={() => addFriend(profile.id)}
                          className="h-8 rounded-full bg-md-sel px-3 text-[12px] font-medium text-md-on-sel disabled:opacity-50"
                        >
                          {sentIds.has(profile.id) ? '已申请' : '加好友'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {data.unmatched.length > 0 && (
            <div>
              <div className="flex items-center justify-between px-1 pb-2">
                <span className="text-[12px] font-medium text-md-secondary">尚未加入 Chat 的 GitHub 好友</span>
                <button
                  onClick={() =>
                    copyText(
                      `来 Chat 和我聊天吧！我的 GitHub 是 @${data.github_login}，点链接可直接加我为好友：${inviteUrl}`,
                      '已复制批量邀请文案',
                    )
                  }
                  className="text-[12px] font-medium text-md-primary"
                >
                  复制邀请文案
                </button>
              </div>
              <div className="space-y-1.5">
                {data.unmatched.slice(0, 25).map((u) => (
                  <div key={u.github_id} className="flex items-center gap-2.5 rounded-2xl bg-md-card px-3 py-2">
                    <img src={u.avatar_url} alt="" className="h-8 w-8 shrink-0 rounded-full bg-md-container" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-[13px] font-medium text-md-on-surface">@{u.login}</div>
                    </div>
                    <a href={u.html_url} target="_blank" rel="noreferrer" className="flex h-8 w-8 items-center justify-center rounded-full text-md-secondary hover:bg-md-container">
                      <Icon name="open_in_new" size={16} />
                    </a>
                    <button
                      onClick={() => copyText(`@${u.login} 来 Chat 和我聊天吧！点链接直接加我好友：${inviteUrl}`, `已复制给 @${u.login} 的邀请文案`)}
                      className="h-8 rounded-full border border-md-outline px-3 text-[12px] font-medium text-md-primary"
                    >
                      复制邀请
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {data.total_count === 0 && (
            <div className="rounded-2xl bg-md-card px-4 py-6 text-center text-[13px] text-md-secondary">你的 GitHub 暂时没有 followers / following 记录</div>
          )}
        </div>
      )}
    </CommunityModal>
  );
};
