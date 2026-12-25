import React, { useState } from 'react';
import type { ChatBackend } from '../lib/chatApi';

interface Props {
  backend: ChatBackend;
  onAuthed: () => void;
  onOpenConfig: () => void;
}

export const AuthPage: React.FC<Props> = ({ backend, onAuthed, onOpenConfig }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setMessage(null);
    if (!email.trim() || password.length < 6) {
      setMessage('请输入有效邮箱，密码至少 6 位');
      return;
    }
    setBusy(true);
    const res =
      mode === 'login'
        ? await backend.authSignIn(email.trim(), password)
        : await backend.authSignUp(email.trim(), password, username.trim());
    setBusy(false);
    if (res.ok) {
      onAuthed();
    } else {
      setMessage(res.message || '操作失败，请稍后重试');
    }
  };

  const anonymous = async () => {
    setBusy(true);
    setMessage(null);
    const res = await backend.authSignInAnonymous();
    setBusy(false);
    if (res.ok) onAuthed();
    else setMessage(res.message || '匿名登录失败');
  };

  return (
    <div className="h-full w-full overflow-y-auto bg-surface">
      <div className="mx-auto flex min-h-full max-w-[340px] flex-col px-6 pt-20 pb-10 pt-safe">
        <div className="mb-10 flex h-14 w-14 items-center justify-center rounded-[14px] bg-brand-500 text-white">
          <svg width="28" height="28" viewBox="0 0 48 48" fill="none">
            <path
              d="M12 17.5C12 14.46 14.46 12 17.5 12h13c3.04 0 5.5 2.46 5.5 5.5v9c0 3.04-2.46 5.5-5.5 5.5H22l-6.8 4.9c-.82.59-1.95 0-1.95-1V31"
              stroke="white"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        <h1 className="text-[26px] font-semibold tracking-tight text-primary">{mode === 'login' ? '登录' : '注册新账号'}</h1>
        <p className="mt-1.5 text-[14px] text-secondary">{mode === 'login' ? '登录后继续你的对话' : '注册后即可与好友聊天'}</p>

        <div className="mt-8 flex gap-6 border-b border-hairline">
          <button
            onClick={() => {
              setMode('login');
              setMessage(null);
            }}
            className={`pb-2.5 text-[15px] transition-colors ${
              mode === 'login' ? 'border-b-2 border-brand-500 font-medium text-primary' : 'text-secondary'
            }`}
          >
            登录
          </button>
          <button
            onClick={() => {
              setMode('register');
              setMessage(null);
            }}
            className={`pb-2.5 text-[15px] transition-colors ${
              mode === 'register' ? 'border-b-2 border-brand-500 font-medium text-primary' : 'text-secondary'
            }`}
          >
            注册
          </button>
        </div>

        <form onSubmit={submit} className="mt-5 space-y-3">
          {mode === 'register' && (
            <input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="昵称（选填）"
              className="h-12 w-full rounded-[8px] bg-surface-2 px-3.5 text-[15px] text-primary placeholder:text-tertiary"
            />
          )}
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="邮箱"
            autoCapitalize="off"
            autoCorrect="off"
            className="h-12 w-full rounded-[8px] bg-surface-2 px-3.5 text-[15px] text-primary placeholder:text-tertiary"
          />
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="密码（至少 6 位）"
            className="h-12 w-full rounded-[8px] bg-surface-2 px-3.5 text-[15px] text-primary placeholder:text-tertiary"
          />

          {message && (
            <div className="rounded-[8px] bg-[#FA5151]/10 px-3 py-2.5 text-[13px] leading-relaxed text-[#D94343] whitespace-pre-line">
              {message}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="mt-2 h-12 w-full rounded-[8px] bg-brand-500 text-[15px] font-medium text-white transition active:bg-brand-600 disabled:opacity-60"
          >
            {busy ? '请稍候…' : mode === 'login' ? '登录' : '注册并登录'}
          </button>
        </form>

        <div className="mt-6 text-center">
          <button onClick={anonymous} disabled={busy} className="text-[14px] text-secondary active:text-primary">
            匿名体验
          </button>
        </div>

        <div className="mt-auto pt-16 text-center">
          <button onClick={onOpenConfig} className="text-[12px] text-tertiary active:text-secondary">
            服务器设置
          </button>
        </div>
      </div>
    </div>
  );
};
