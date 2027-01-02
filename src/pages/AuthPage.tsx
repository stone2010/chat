import React, { useEffect, useState } from 'react';
import type { ChatBackend } from '../lib/chatApi';
import { Icon } from '../components/Icon';
import { GitHubMark } from '../components/GithubCard';

interface Props {
  backend: ChatBackend;
  onAuthed: () => void;
  onOpenConfig: () => void;
  onBackHome?: () => void;
  appVersion?: string;
}

type AuthMode = 'login' | 'register' | 'verify' | 'forgot' | 'forgot_reset';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const AuthPage: React.FC<Props> = ({ backend, onAuthed, onOpenConfig, onBackHome, appVersion = '1.6.0' }) => {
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

  const githubLogin = async () => {
    if (busy) return;
    setBusy(true);
    resetFeedback();
    const res = await backend.authSignInWithGithub();
    if (!res.ok) {
      setBusy(false);
      setMessage(res.message || 'GitHub 登录暂不可用，请确认已在 Supabase 控制台启用 GitHub 登录方式');
    }
    // 成功时页面会跳转到 GitHub 授权，无需处理后续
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
    login: '用 GitHub 一键进入，或使用邮箱账号继续你的对话',
    register: '用 GitHub 一键注册，或使用真实邮箱完成验证',
    verify: `验证码或确认链接已发往 ${email}`,
    forgot: '输入注册邮箱，我们将发送密码重置邮件',
    forgot_reset: '输入邮件中的验证码并设置新密码',
  };

  const inputClass =
    'h-12 w-full rounded-xl border border-[#DADCE0] bg-white px-4 text-[15px] text-[#1F1F1F] transition placeholder:text-[#9aa0a6] focus:border-[#4D6BFE] focus:ring-2 focus:ring-[#4D6BFE]/20';

  return (
    <div className="h-full w-full overflow-y-auto bg-[#F7F6F2] pt-safe text-[#1F1F1F] antialiased selection:bg-[#D3E3FD]">
      <div className="mx-auto flex min-h-full w-full max-w-[440px] flex-col justify-center px-4 py-8">
        {onBackHome && (
          <div className="mb-3 flex justify-start">
            <button
              type="button"
              data-testid="auth-back-home"
              onClick={onBackHome}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-3.5 text-[13px] font-medium text-[#5F6368] shadow-sm ring-1 ring-[#1F1F1F]/[0.08] transition hover:text-[#1F1F1F]"
            >
              <span aria-hidden="true">←</span> 返回首页
            </button>
          </div>
        )}
        <div className="rounded-[32px] border border-[#1F1F1F]/[0.06] bg-white p-6 shadow-[0_20px_50px_-24px_rgba(31,31,31,0.16)] sm:p-8">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#4D6BFE] text-white shadow-sm">
                <Icon name="chat_bubble" size={20} filled />
              </span>
              <span className="text-[22px] font-semibold tracking-tight text-[#1F1F1F]">Chat</span>
            </div>
            <span className="rounded-full border border-[#1F1F1F]/15 px-2.5 py-0.5 font-mono text-[10px] font-medium tracking-wider text-[#5F6368]">
              LAB · v{appVersion}
            </span>
          </div>

          <p className="mt-6 font-serif text-[15px] italic tracking-tight text-[#4D6BFE]">Less noise. More connection.</p>
          <h1 className="mt-1.5 text-[30px] font-semibold leading-tight tracking-[-0.03em] text-[#1F1F1F]">{titleMap[mode]}</h1>
          <p className="mt-1.5 break-all text-[14px] leading-relaxed text-[#5F6368]">{subtitleMap[mode]}</p>

          {(mode === 'login' || mode === 'register') && (
            <>
              {/* GitHub 直接登录：无需邮箱、密码或验证码 */}
              <button
                type="button"
                data-testid="auth-github-btn"
                onClick={githubLogin}
                disabled={busy}
                className="mt-7 flex h-[52px] w-full items-center justify-center gap-2.5 rounded-full bg-[#1F1F1F] text-[15px] font-medium text-white shadow-sm transition hover:bg-[#3c4043] active:scale-[0.99] disabled:opacity-60"
              >
                <GitHubMark size={20} />
                <span>使用 GitHub 一键登录</span>
              </button>
              <p className="mt-2 text-center text-[12px] text-[#8a8f98]">无需邮箱、密码或验证码，授权后即刻进入</p>

              <div className="my-5 flex items-center gap-3">
                <span className="h-px flex-1 bg-[#1F1F1F]/[0.08]" />
                <span className="text-[11px] font-medium tracking-wider text-[#9aa0a6]">或使用邮箱</span>
                <span className="h-px flex-1 bg-[#1F1F1F]/[0.08]" />
              </div>

              <div className="flex rounded-full bg-[#F3F4F6] p-1">
                <button
                  type="button"
                  onClick={() => switchMode('login')}
                  className={`h-9 flex-1 rounded-full text-[13px] font-medium transition ${
                    mode === 'login' ? 'bg-[#1F1F1F] text-white shadow-sm' : 'text-[#5F6368] hover:text-[#1F1F1F]'
                  }`}
                >
                  登录
                </button>
                <button
                  type="button"
                  onClick={() => switchMode('register')}
                  className={`h-9 flex-1 rounded-full text-[13px] font-medium transition ${
                    mode === 'register' ? 'bg-[#1F1F1F] text-white shadow-sm' : 'text-[#5F6368] hover:text-[#1F1F1F]'
                  }`}
                >
                  注册
                </button>
              </div>
            </>
          )}

          {mode === 'verify' && (
            <div className="mt-5 rounded-2xl bg-[#E8F0FE] px-4 py-3 text-[12px] leading-relaxed text-[#3c4043]">
              <div className="flex items-start gap-2">
                <Icon name="mark_email_read" size={18} className="mt-0.5 shrink-0 text-[#4D6BFE]" />
                <span>方式一：在下方输入邮件里的验证码（支持跨设备验证）。</span>
              </div>
              <div className="mt-1.5 flex items-start gap-2">
                <Icon name="link" size={18} className="mt-0.5 shrink-0 text-[#4D6BFE]" />
                <span>方式二：直接点击邮件中的确认按钮，跳回 Chat 页面后会自动完成登录。</span>
              </div>
            </div>
          )}

          <form onSubmit={submit} className="mt-5 space-y-4">
            {mode === 'register' && (
              <div>
                <label className="mb-1.5 block text-[12px] font-medium text-[#5F6368]">昵称（选填）</label>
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
                <label className="mb-1.5 block text-[12px] font-medium text-[#5F6368]">邮箱</label>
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
                  <label className="text-[12px] font-medium text-[#5F6368]">邮件验证码</label>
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
                    className="text-[12px] font-medium text-[#4D6BFE] disabled:opacity-50"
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
                  <label className="text-[12px] font-medium text-[#5F6368]">{mode === 'forgot_reset' ? '新密码' : '密码'}</label>
                  {mode === 'login' && (
                    <button
                      type="button"
                      onClick={() => switchMode('forgot')}
                      className="text-[12px] font-medium text-[#4D6BFE] hover:opacity-80"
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
                    className="absolute top-1/2 right-2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-[#5F6368] hover:bg-[#F3F4F6]"
                  >
                    <Icon name={showPassword ? 'visibility_off' : 'visibility'} size={20} />
                  </button>
                </div>
              </div>
            )}

            {info && (
              <div className="rounded-2xl border border-[#1e8e3e]/25 bg-[#E6F4EA] px-4 py-3 text-[13px] leading-relaxed text-[#137333] whitespace-pre-line">
                {info}
              </div>
            )}
            {message && (
              <div className="rounded-2xl border border-[#C5221F]/20 bg-[#FCE8E6] px-4 py-3 text-[13px] leading-relaxed text-[#8c1d18] whitespace-pre-line">
                {message}
              </div>
            )}

            <button
              type="submit"
              disabled={busy}
              className="h-[50px] w-full rounded-full bg-[#4D6BFE] text-[15px] font-medium text-white shadow-[0_10px_24px_-10px_rgba(77,107,254,0.55)] transition hover:bg-[#3b59eb] disabled:opacity-60"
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
              className="mt-3 h-10 w-full rounded-full border border-[#4D6BFE] text-[14px] font-medium text-[#4D6BFE] hover:bg-[#E8F0FE]"
            >
              前往验证邮箱（{email}）
            </button>
          )}

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[#1F1F1F]/[0.07] pt-4">
            {mode === 'login' || mode === 'register' ? (
              <button
                onClick={anonymous}
                disabled={busy}
                className="h-10 rounded-full px-4 text-[14px] font-medium text-[#4D6BFE] transition hover:bg-[#E8F0FE] disabled:opacity-60"
              >
                匿名体验
              </button>
            ) : (
              <button
                onClick={() => switchMode('login')}
                className="h-10 rounded-full px-3 text-[14px] font-medium text-[#4D6BFE] transition hover:bg-[#E8F0FE]"
              >
                ← 返回登录
              </button>
            )}
            <button onClick={onOpenConfig} className="h-10 rounded-full px-3 text-[13px] text-[#5F6368] transition hover:text-[#1F1F1F]">
              服务器设置
            </button>
          </div>
        </div>

        <p className="mt-5 text-center text-[12px] text-[#8a8f98]">支持网页与 Android 客户端实时互通 · GitHub 一键登录 / 邮箱验证</p>
      </div>
    </div>
  );
};
