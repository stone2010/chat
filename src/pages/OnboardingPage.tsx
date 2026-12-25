import React, { useState } from 'react';
import { ArrowRight, Check, MessageCircle, ShieldCheck, Sparkles, Zap } from 'lucide-react';
import { PermissionCenter } from '../components/PermissionCenter';
import { setKeepAliveEnabled } from '../lib/keepAlive';

export const ONBOARDING_KEY = 'chat_onboarding_done_v1';

interface Props {
  onFinish: () => void;
}

export const OnboardingPage: React.FC<Props> = ({ onFinish }) => {
  const [step, setStep] = useState(0);
  const total = 4;

  const finish = async () => {
    localStorage.setItem(ONBOARDING_KEY, '1');
    try {
      // Ensure keep-alive service is enabled by default on finish if user didn't explicitly stop it
      await setKeepAliveEnabled(true);
    } catch {
      // ignore
    }
    onFinish();
  };

  const next = async () => {
    if (step === 1) {
      // Prompt to enable keep-alive gently after notifications step
    }
    if (step < total - 1) setStep(step + 1);
    else await finish();
  };

  return (
    <div className="relative flex h-full w-full flex-col bg-app">
      {/* Ambient top glow */}
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-72 opacity-60"
        style={{
          background: 'radial-gradient(60% 60% at 50% 0%, rgba(46,82,255,0.14) 0%, rgba(46,82,255,0) 100%)',
        }}
      />

      {/* Header */}
      <div className="relative z-10 flex items-center justify-between px-6 pt-safe">
        <div className="flex h-14 items-center gap-2">
          {step > 0 && (
            <button onClick={() => setStep(step - 1)} className="text-sm text-secondary transition hover:text-primary">
              上一步
            </button>
          )}
        </div>
        {step < total - 1 && (
          <button onClick={() => { localStorage.setItem(ONBOARDING_KEY, '1'); onFinish(); }} className="text-sm font-medium text-tertiary transition hover:text-primary">
            跳过引导
          </button>
        )}
      </div>

      {/* Content */}
      <div className="relative z-10 flex-1 overflow-y-auto px-6 pb-4">
        {step === 0 && (
          <div className="mx-auto flex min-h-[68vh] max-w-sm flex-col items-center justify-center text-center">
            <div className="animate-scaleIn flex h-24 w-24 items-center justify-center rounded-[28px] bg-brand-500 shadow-[0_20px_50px_-12px_rgba(46,82,255,0.55)]">
              <svg width="48" height="48" viewBox="0 0 48 48" fill="none">
                <path
                  d="M12 17.5C12 14.46 14.46 12 17.5 12h13c3.04 0 5.5 2.46 5.5 5.5v9c0 3.04-2.46 5.5-5.5 5.5H22l-6.8 4.9c-.82.59-1.95 0-1.95-1V31"
                  stroke="white"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="19" cy="22" r="1.8" fill="white" />
                <circle cx="24" cy="22" r="1.8" fill="white" />
                <circle cx="29" cy="22" r="1.8" fill="white" />
              </svg>
            </div>
            <h1 className="mt-8 text-3xl font-bold tracking-tight text-primary">欢迎使用 Chat</h1>
            <p className="mt-3 text-[15px] leading-relaxed text-secondary">
              简洁、克制、时刻在线。
              <br />
              花 30 秒完成两项权限设置，即可获得像 QQ 一样稳定的后台消息体验。
            </p>
            <div className="mt-10 grid w-full gap-3 text-left">
              {[
                { icon: <Zap size={17} />, title: '自启动权限', desc: '开机或重启后仍能及时收到消息' },
                { icon: <ShieldCheck size={17} />, title: '后台保活白名单', desc: '锁屏与清理后台时不轻易断开连接' },
                { icon: <MessageCircle size={17} />, title: '高优先级消息通知', desc: '横幅与铃声提醒，不遗漏重要对话' },
              ].map((f) => (
                <div key={f.title} className="flex items-center gap-3.5 rounded-2xl border border-hairline bg-surface p-4">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-brand-500/10 text-brand-500">{f.icon}</div>
                  <div>
                    <div className="text-sm font-semibold text-primary">{f.title}</div>
                    <div className="text-xs text-secondary">{f.desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {step === 1 && (
          <div className="mx-auto max-w-md animate-fadeUp pt-2">
            <div className="mb-5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-brand-500">
              <Sparkles size={13} /> 第一步 · 消息触达
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-primary">允许消息通知</h2>
            <p className="mb-6 mt-2 text-sm leading-relaxed text-secondary">
              当好友发来消息而你不正在聊天界面时，我们将第一时间通过系统通知提醒你。
            </p>
            <PermissionCenter sections={['notification']} />
          </div>
        )}

        {step === 2 && (
          <div className="mx-auto max-w-md animate-fadeUp pt-2">
            <div className="mb-5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-brand-500">
              <ShieldCheck size={13} /> 第二步 · 后台保活
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-primary">自启动与电池白名单</h2>
            <p className="mb-6 mt-2 text-sm leading-relaxed text-secondary">
              国产手机厂商默认会限制后台运行。完成以下两项设置，可大幅降低「收不到消息」的概率。
            </p>
            <PermissionCenter sections={['autostart', 'battery']} />
          </div>
        )}

        {step === 3 && (
          <div className="mx-auto max-w-md animate-fadeUp pt-2">
            <div className="mb-5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-brand-500">
              <Zap size={13} /> 第三步 · 持续在线
            </div>
            <h2 className="text-2xl font-bold tracking-tight text-primary">开启常驻连接服务</h2>
            <p className="mb-6 mt-2 text-sm leading-relaxed text-secondary">
              保持长连接在后台持续工作，重启手机后自动恢复。开启后即可进入聊天。
            </p>
            <PermissionCenter sections={['service']} />

            <div className="mt-6 rounded-2xl border border-hairline bg-surface-2 p-4 text-xs leading-relaxed text-secondary">
              小提示：如果之后更换了手机设置导致收不到推送，可在「我的 → 权限与保活」中随时回来检查状态。
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="relative z-10 bg-app/90 px-6 pb-safe backdrop-blur">
        <div className="mx-auto max-w-md pb-5 pt-3">
          <div className="mb-4 flex items-center justify-center gap-2">
            {[0, 1, 2, 3].map((i) => (
              <span
                key={i}
                className={`h-1.5 rounded-full transition-all duration-300 ${
                  i === step ? 'w-7 bg-brand-500' : i < step ? 'w-1.5 bg-brand-500/50' : 'w-1.5 bg-zinc-300 dark:bg-zinc-700'
                }`}
              />
            ))}
          </div>
          <button
            onClick={next}
            className="flex w-full items-center justify-center gap-2 rounded-2xl bg-brand-500 py-4 text-[15px] font-semibold text-white shadow-[0_10px_28px_-8px_rgba(46,82,255,0.6)] transition hover:bg-brand-600 active:scale-[0.985]"
          >
            {step === 3 ? (
              <>
                <Check size={18} /> 完成并进入 Chat
              </>
            ) : (
              <>
                {step === 0 ? '开始设置' : '下一步'}
                <ArrowRight size={18} />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
