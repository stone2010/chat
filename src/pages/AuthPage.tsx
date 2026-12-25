import React, { useState } from 'react';
import type { ChatBackend } from '../lib/chatApi';
import { Icon } from '../components/Icon';

interface Props {
  backend: ChatBackend;
  onAuthed: () => void;
  onOpenConfig: () => void;
}

export const AuthPage: React.FC<Props> = ({ backend, onAuthed, onOpenConfig }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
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
    <div className="h-full w-full overflow-y-auto bg-md-bg pt-safe">
      <div className="mx-auto flex min-h-full w-full max-w-[420px] flex-col justify-center px-4 py-8">
        <div className="rounded-3xl border border-md-outline-variant bg-md-card p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-md-primary-bg text-md-on-primary">
              <Icon name="chat_bubble" size={24} filled />
            </div>
            <span className="text-[20px] font-medium tracking-tight text-md-on-surface">Chat</span>
          </div>

          <h1 className="mt-6 text-[28px] font-normal tracking-tight text-md-on-surface">
            {mode === 'login' ? '登录' : '创建账号'}
          </h1>
          <p className="mt-1.5 text-[14px] text-md-secondary">
            {mode === 'login' ? '使用邮箱账号继续你的对话' : '注册后即可与好友实时聊天'}
          </p>

          <div className="mt-6 flex rounded-full bg-md-container p-1">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setMessage(null);
              }}
              className={`h-10 flex-1 rounded-full text-[14px] font-medium transition ${
                mode === 'login' ? 'bg-md-sel text-md-on-sel shadow-sm' : 'text-md-secondary hover:text-md-on-surface'
              }`}
            >
              登录
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setMessage(null);
              }}
              className={`h-10 flex-1 rounded-full text-[14px] font-medium transition ${
                mode === 'register' ? 'bg-md-sel text-md-on-sel shadow-sm' : 'text-md-secondary hover:text-md-on-surface'
              }`}
            >
              注册
            </button>
          </div>

          <form onSubmit={submit} className="mt-6 space-y-4">
            {mode === 'register' && (
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">昵称（选填）</label>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="昵称（选填）"
                  className="h-12 w-full rounded-xl border border-md-outline bg-md-surface px-4 text-[15px] text-md-on-surface transition placeholder:text-md-tertiary focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
                />
              </div>
            )}
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">邮箱</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="邮箱"
                autoCapitalize="off"
                autoCorrect="off"
                className="h-12 w-full rounded-xl border border-md-outline bg-md-surface px-4 text-[15px] text-md-on-surface transition placeholder:text-md-tertiary focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
              />
            </div>
            <div>
              <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">密码</label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="密码（至少 6 位）"
                  className="h-12 w-full rounded-xl border border-md-outline bg-md-surface px-4 pr-12 text-[15px] text-md-on-surface transition placeholder:text-md-tertiary focus:border-md-primary focus:ring-2 focus:ring-md-primary/20"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? '隐藏密码' : '显示密码'}
                  className="absolute top-1/2 right-2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-md-secondary hover:bg-md-container"
                >
                  <Icon name={showPassword ? 'visibility_off' : 'visibility'} size={20} />
                </button>
              </div>
            </div>

            {message && (
              <div className="rounded-2xl bg-md-error-container px-4 py-3 text-[13px] leading-relaxed text-md-on-error-container whitespace-pre-line">
                {message}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="h-11 w-full rounded-full bg-md-primary-bg pt-0 text-[15px] font-medium text-md-on-primary transition hover:opacity-90 disabled:opacity-60"
            >
              {busy ? '请稍候…' : mode === 'login' ? '登录' : '注册并登录'}
            </button>
          </form>

          <div className="mt-4 flex items-center justify-between border-t border-md-outline-variant pt-4">
            <button
              onClick={anonymous}
              disabled={busy}
              className="h-10 rounded-full px-4 text-[14px] font-medium text-md-primary transition hover:bg-md-sel/40 disabled:opacity-60"
            >
              匿名体验
            </button>
            <button onClick={onOpenConfig} className="h-10 rounded-full px-3 text-[13px] text-md-secondary transition hover:text-md-on-surface">
              服务器设置
            </button>
          </div>
        </div>

        <p className="mt-5 text-center text-[12px] text-md-tertiary">支持网页与 Android 客户端实时互通</p>
      </div>
    </div>
  );
};
