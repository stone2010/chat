import React, { useEffect, useState } from 'react';
import type { ChatBackend } from '../lib/chatApi';
import { Icon } from '../components/Icon';

interface Props {
  backend: ChatBackend;
  onAuthed: () => void;
  onOpenConfig: () => void;
  onBackHome?: () => void;
}

type AuthMode = 'login' | 'register' | 'verify' | 'forgot' | 'forgot_reset';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const AuthPage: React.FC<Props> = ({ backend, onAuthed, onOpenConfig, onBackHome }) => {
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [username, setUsername] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [cooldown, setCooldown] = useState(0);

  useEffect(() => {
    if (cooldown <= 0) return;
    const t = window.setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => window.clearTimeout(t);
  }, [cooldown]);

  const resetFeedback = () => {
    setMessage(null);
    setInfo(null);
  };

  const switchMode = (m: AuthMode) => {
    setMode(m);
    setCode('');
    resetFeedback();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    resetFeedback();

    const cleanEmail = email.trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      setMessage('请输入有效的邮箱地址');
      return;
    }

    if (mode === 'login' || mode === 'register') {
      if (password.length < 6) {
        setMessage('密码至少 6 位');
        return;
      }
      setBusy(true);
      const res =
        mode === 'login'
          ? await backend.authSignIn(cleanEmail, password)
          : await backend.authSignUp(cleanEmail, password, username.trim());
      setBusy(false);

      if (res.ok) {
        onAuthed();
        return;
      }
      if (res.needEmailConfirm) {
        setMode('verify');
        setInfo(res.message || '验证邮件已发送，请查收');
        setCooldown(30);
        return;
      }
      setMessage(res.message || '操作失败，请稍后重试');
      return;
    }

    if (mode === 'verify') {
      if (code.trim().length < 6) {
        setMessage('请输入邮件中的验证码（6 位数字）');
        return;
      }
      setBusy(true);
      const res = await backend.authVerifyEmailOtp(cleanEmail, code);
      setBusy(false);
      if (res.ok) onAuthed();
      else setMessage(res.message || '验证失败，请检查验证码');
      return;
    }

    if (mode === 'forgot') {
      setBusy(true);
      const res = await backend.authRequestPasswordReset(cleanEmail);
      setBusy(false);
      if (!res.ok) {
        setMessage(res.message || '发送失败，请稍后重试');
        return;
      }
      setMode('forgot_reset');
      setInfo(`${res.message || '重置邮件已发送'}\n如果邮件内只有确认链接，直接点击链接跳回 Chat 后也可直接设置新密码。`);
      setCooldown(30);
      return;
    }

    if (mode === 'forgot_reset') {
      if (code.trim().length < 6) {
        setMessage('请输入邮件中的验证码');
        return;
      }
      if (password.length < 6) {
        setMessage('新密码至少 6 位');
        return;
      }
      setBusy(true);
      try {
        const res = await backend.authVerifyRecoveryOtp(cleanEmail, code);
        if (!res.ok) {
          setBusy(false);
          setMessage(res.message || '验证失败');
          return;
        }
        await backend.changePassword(password);
        setBusy(false);
        setInfo('密码已重置成功，正在进入 Chat…');
        window.setTimeout(() => onAuthed(), 600);
      } catch (err: any) {
        setBusy(false);
        setMessage(err?.message || '密码重置失败');
      }
    }
  };

  const resendVerifyCode = async () => {
    if (busy || cooldown > 0) return;
    setBusy(true);
    resetFeedback();
    const res = await backend.authResendSignupOtp(email.trim().toLowerCase());
    setBusy(false);
    setCooldown(30);
    if (res.ok) setInfo(res.message || '验证邮件已重新发送');
    else setMessage(res.message || '发送失败');
  };

  const anonymous = async () => {
    setBusy(true);
    resetFeedback();
    const res = await backend.authSignInAnonymous();
    setBusy(false);
    if (res.ok) onAuthed();
    else setMessage(res.message || '匿名登录失败');
  };

  const titleMap: Record<AuthMode, string> = {
    login: '登录',
    register: '创建账号',
    verify: '验证你的邮箱',
    forgot: '找回密码',
    forgot_reset: '设置新密码',
  };
  const subtitleMap: Record<AuthMode, string> = {
    login: '使用邮箱账号继续你的对话',
    register: '使用真实邮箱注册，完成验证后即可与好友聊天',
    verify: `验证码或确认链接已发往 ${email}`,
    forgot: '输入注册邮箱，我们将发送密码重置邮件',
    forgot_reset: '输入邮件中的验证码并设置新密码',
  };

  const inputClass =
    'h-12 w-full rounded-xl border border-md-outline bg-md-surface px-4 text-[15px] text-md-on-surface transition placeholder:text-md-tertiary focus:border-md-primary focus:ring-2 focus:ring-md-primary/20';

  return (
    <div className="h-full w-full overflow-y-auto bg-md-bg pt-safe">
      <div className="mx-auto flex min-h-full w-full max-w-[420px] flex-col justify-center px-4 py-8">
        {onBackHome && (
          <div className="mb-3 flex justify-start">
            <button
              type="button"
              data-testid="auth-back-home"
              onClick={onBackHome}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-md-card px-3.5 text-[13px] font-medium text-md-secondary shadow-sm ring-1 ring-md-outline-variant transition hover:text-md-on-surface"
            >
              <span aria-hidden="true">←</span> 返回首页
            </button>
          </div>
        )}
        <div className="rounded-3xl border border-md-outline-variant bg-md-card p-6 shadow-[0_1px_3px_rgba(0,0,0,0.04)] sm:p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-md-primary-bg text-md-on-primary">
              <Icon name="chat_bubble" size={24} filled />
            </div>
            <span className="text-[20px] font-medium tracking-tight text-md-on-surface">Chat</span>
          </div>

          <h1 className="mt-6 text-[28px] font-normal tracking-tight text-md-on-surface">{titleMap[mode]}</h1>
          <p className="mt-1.5 break-all text-[14px] text-md-secondary">{subtitleMap[mode]}</p>

          {(mode === 'login' || mode === 'register') && (
            <div className="mt-6 flex rounded-full bg-md-container p-1">
              <button
                type="button"
                onClick={() => switchMode('login')}
                className={`h-10 flex-1 rounded-full text-[14px] font-medium transition ${
                  mode === 'login' ? 'bg-md-sel text-md-on-sel shadow-sm' : 'text-md-secondary hover:text-md-on-surface'
                }`}
              >
                登录
              </button>
              <button
                type="button"
                onClick={() => switchMode('register')}
                className={`h-10 flex-1 rounded-full text-[14px] font-medium transition ${
                  mode === 'register' ? 'bg-md-sel text-md-on-sel shadow-sm' : 'text-md-secondary hover:text-md-on-surface'
                }`}
              >
                注册
              </button>
            </div>
          )}

          {mode === 'verify' && (
            <div className="mt-5 rounded-2xl bg-md-container px-4 py-3 text-[12px] leading-relaxed text-md-secondary">
              <div className="flex items-start gap-2">
                <Icon name="mark_email_read" size={18} className="mt-0.5 shrink-0 text-md-primary" />
                <span>方式一：在下方输入邮件里的验证码（支持跨设备验证）。</span>
              </div>
              <div className="mt-1.5 flex items-start gap-2">
                <Icon name="link" size={18} className="mt-0.5 shrink-0 text-md-primary" />
                <span>方式二：直接点击邮件中的确认按钮，跳回 Chat 页面后会自动完成登录。</span>
              </div>
            </div>
          )}

          <form onSubmit={submit} className="mt-6 space-y-4">
            {mode === 'register' && (
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">昵称（选填）</label>
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="昵称（选填）"
                  maxLength={24}
                  className={inputClass}
                />
              </div>
            )}

            {(mode === 'login' || mode === 'register' || mode === 'forgot') && (
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-md-secondary">邮箱</label>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  autoCapitalize="off"
                  autoCorrect="off"
                  autoComplete="email"
                  className={inputClass}
                />
              </div>
            )}

            {(mode === 'verify' || mode === 'forgot_reset') && (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[12px] font-medium text-md-secondary">邮件验证码</label>
                  <button
                    type="button"
                    onClick={async () => {
                      if (mode === 'verify') {
                        await resendVerifyCode();
                      } else {
                        if (cooldown > 0 || busy) return;
                        setBusy(true);
                        const res = await backend.authRequestPasswordReset(email.trim().toLowerCase());
                        setBusy(false);
                        if (res.ok) {
                          setCooldown(30);
                          setInfo(res.message || '邮件已重新发送');
                          setMessage(null);
                        } else setMessage(res.message || '发送失败');
                      }
                    }}
                    disabled={busy || cooldown > 0}
                    className="text-[12px] font-medium text-md-primary disabled:opacity-50"
                  >
                    {cooldown > 0 ? `${cooldown}s 后可重发` : '重新发送邮件'}
                  </button>
                </div>
                <input
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 8))}
                  placeholder="输入邮件验证码"
                  aria-label="邮件验证码"
                  className={`${inputClass} font-mono text-[20px] tracking-[0.3em]`}
                />
              </div>
            )}

            {(mode === 'login' || mode === 'register' || mode === 'forgot_reset') && (
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-[12px] font-medium text-md-secondary">{mode === 'forgot_reset' ? '新密码' : '密码'}</label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-[12px] font-medium text-md-primary hover:opacity-80"
                    >
                      忘记密码？
                    </button>
                  )}
                </div>
                <div className="relative">
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'forgot_reset' ? '新密码（至少 6 位）' : '密码（至少 6 位）'}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    className={`${inputClass} pr-12`}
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
            )}

            {info && (
              <div className="rounded-2xl border border-[#1e8e3e]/25 bg-[#1e8e3e]/10 px-4 py-3 text-[13px] leading-relaxed text-[#137333] dark:text-[#6dd58c] whitespace-pre-line">
                {info}
              </div>
            )}
            {message && (
              <div className="rounded-2xl bg-md-error-container px-4 py-3 text-[13px] leading-relaxed text-md-on-error-container whitespace-pre-line">
                {message}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="h-11 w-full rounded-full bg-md-primary-bg text-[15px] font-medium text-md-on-primary transition hover:opacity-90 disabled:opacity-60"
            >
              {busy
                ? '请稍候…'
                : mode === 'login'
                  ? '登录'
                  : mode === 'register'
                    ? '注册并发送验证邮件'
                    : mode === 'verify'
                      ? '验证并登录'
                      : mode === 'forgot'
                        ? '发送重置邮件'
                        : '确认重置并登录'}
            </button>
          </form>

          {mode === 'login' && message && message.includes('尚未完成验证') && (
            <button
              onClick={() => {
                setMode('verify');
                setMessage(null);
                setInfo('点击下方「重新发送邮件」获取新的验证邮件，或直接点击旧邮件中的链接。');
              }}
              className="mt-3 h-10 w-full rounded-full border border-md-primary text-[14px] font-medium text-md-primary hover:bg-md-container"
            >
              前往验证邮箱（{email}）
            </button>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-md-outline-variant pt-4">
            {mode === 'login' || mode === 'register' ? (
              <button
                onClick={anonymous}
                disabled={busy}
                className="h-10 rounded-full px-4 text-[14px] font-medium text-md-primary transition hover:bg-md-sel/40 disabled:opacity-60"
              >
                匿名体验
              </button>
            ) : (
              <button
                onClick={() => switchMode('login')}
                className="h-10 rounded-full px-3 text-[14px] font-medium text-md-primary transition hover:bg-md-sel/40"
              >
                ← 返回登录
              </button>
            )}
            <button onClick={onOpenConfig} className="h-10 rounded-full px-3 text-[13px] text-md-secondary transition hover:text-md-on-surface">
              服务器设置
            </button>
          </div>
        </div>

        <p className="mt-5 text-center text-[12px] text-md-tertiary">支持网页与 Android 客户端实时互通 · 邮箱验证保障账号安全</p>
      </div>
    </div>
  );
};
