import React, { useState } from 'react';
import { ArrowRight, Database, Loader2, Lock, Mail, User as UserIcon, UserRound } from 'lucide-react';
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
  const [message, setMessage] = useState<{ type: 'error' | 'info'; text: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setMessage(null);
    if (!email.trim() || password.length < 6) {
      setMessage({ type: 'error', text: '请输入有效邮箱，密码至少 6 位' });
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
      setMessage({ type: res.needEmailConfirm ? 'info' : 'error', text: res.message || '操作失败' });
    }
  };

  const anonymous = async () => {
    setBusy(true);
    setMessage(null);
    const res = await backend.authSignInAnonymous();
    setBusy(false);
    if (res.ok) onAuthed();
    else setMessage({ type: 'error', text: res.message || '匿名登录失败' });
  };

  return (
    <div className="relative h-full w-full overflow-y-auto bg-app">
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-80"
        style={{
          background: 'radial-gradient(60% 60% at 50% 0%, rgba(46,82,255,0.13) 0%, rgba(46,82,255,0) 100%)',
        }}
      />
      <div className="relative z-10 mx-auto flex min-h-full max-w-sm flex-col justify-center px-6 py-10">
        <div className="animate-fadeUp">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-500 text-white shadow-xl shadow-brand-500/25">
            <svg width="30" height="30" viewBox="0 0 48 48" fill="none">
              <path
                d="M12 17.5C12 14.46 14.46 12 17.5 12h13c3.04 0 5.5 2.46 5.5 5.5v9c0 3.04-2.46 5.5-5.5 5.5H22l-6.8 4.9c-.82.59-1.95 0-1.95-1V31"
                stroke="white"
                strokeWidth="3"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <h1 className="mt-6 text-3xl font-bold tracking-tight text-primary">登录 Chat</h1>
          <p className="mt-2 text-sm text-secondary">和好友一起，享受纯粹实时的对话。</p>

          <div className="mt-8 grid grid-cols-2 rounded-2xl bg-surface-2 p-1 ring-1 ring-[var(--border)]">
            <button
              onClick={() => {
                setMode('login');
                setMessage(null);
              }}
              className={`rounded-xl py-2.5 text-sm font-semibold transition ${
                mode === 'login' ? 'bg-surface text-primary shadow-sm' : 'text-secondary'
              }`}
            >
              登录
            </button>
            <button
              onClick={() => {
                setMode('register');
                setMessage(null);
              }}
              className={`rounded-xl py-2.5 text-sm font-semibold transition ${
                mode === 'register' ? 'bg-surface text-primary shadow-sm' : 'text-secondary'
              }`}
            >
              注册账号
            </button>
          </div>

          <form onSubmit={submit} className="mt-5 space-y-3">
            {mode === 'register' && (
              <div className="flex items-center gap-2.5 rounded-2xl border border-hairline bg-surface px-4 py-3 focus-within:border-brand-500">
                <UserIcon size={16} className="text-tertiary" />
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="昵称（可选）"
                  className="w-full bg-transparent text-sm text-primary placeholder:text-tertiary"
                />
              </div>
            )}
            <div className="flex items-center gap-2.5 rounded-2xl border border-hairline bg-surface px-4 py-3 focus-within:border-brand-500">
              <Mail size={16} className="text-tertiary" />
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="邮箱地址"
                autoCapitalize="off"
                autoCorrect="off"
                className="w-full bg-transparent text-sm text-primary placeholder:text-tertiary"
              />
            </div>
            <div className="flex items-center gap-2.5 rounded-2xl border border-hairline bg-surface px-4 py-3 focus-within:border-brand-500">
              <Lock size={16} className="text-tertiary" />
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="密码（至少 6 位）"
                className="w-full bg-transparent text-sm text-primary placeholder:text-tertiary"
              />
            </div>

            {message && (
              <div
                className={`rounded-2xl px-4 py-3 text-xs leading-relaxed whitespace-pre-line ${
                  message.type === 'error'
                    ? 'bg-rose-500/10 text-rose-600 dark:text-rose-300'
                    : 'bg-brand-500/10 text-brand-600 dark:text-blue-300'
                }`}
              >
                {message.text}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="flex w-full items-center justify-center gap-2 rounded-2xl bg-brand-500 py-4 text-sm font-semibold text-white shadow-[0_10px_28px_-8px_rgba(46,82,255,0.6)] transition hover:bg-brand-600 active:scale-[0.99] disabled:opacity-60"
            >
              {busy ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />}
              {mode === 'login' ? '登录并继续' : '注册并进入'}
            </button>
          </form>

          <div className="my-6 flex items-center gap-3 text-[11px] text-tertiary">
            <div className="h-px flex-1 bg-[var(--border)]" />
            或者
            <div className="h-px flex-1 bg-[var(--border)]" />
          </div>

          <button
            onClick={anonymous}
            disabled={busy}
            className="flex w-full items-center justify-center gap-2 rounded-2xl border border-hairline bg-surface py-3.5 text-sm font-medium text-primary transition hover:bg-surface-2 disabled:opacity-60"
          >
            <UserRound size={16} className="text-secondary" />
            匿名快速体验
          </button>

          <button
            onClick={onOpenConfig}
            className="mt-6 flex w-full items-center justify-center gap-1.5 text-xs text-secondary transition hover:text-primary"
          >
            <Database size={12} />
            切换 Supabase 连接 / 进入 Demo 模式
          </button>
        </div>
      </div>
    </div>
  );
};
