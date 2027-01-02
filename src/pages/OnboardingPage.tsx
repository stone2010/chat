import React, { useState } from 'react';
import { PermissionCenter } from '../components/PermissionCenter';
import { Icon } from '../components/Icon';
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
      await setKeepAliveEnabled(true);
    } catch {
      // ignore
    }
    onFinish();
  };

  const skip = () => {
    localStorage.setItem(ONBOARDING_KEY, '1');
    onFinish();
  };

  const titles = ['保持在线，不漏消息', '开启消息通知', '允许自启动和后台运行', '保持后台连接'];

  return (
    <div data-onboarding-page="1" className="flex h-full w-full flex-col bg-md-bg pt-safe">
      <div className="mx-auto w-full max-w-lg shrink-0 px-5 pt-4">
        <div className="flex items-center justify-between pb-3">
          <span className="text-[13px] font-medium text-md-secondary">{step === 0 ? '首次使用设置' : `第 ${step} 步 / ${total - 1} 步`}</span>
          {step < total - 1 && (
            <button onClick={skip} className="h-9 rounded-full px-3.5 text-[13px] font-medium text-md-primary hover:bg-md-sel/40">
              跳过
            </button>
          )}
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-md-container">
          <div className="h-full rounded-full bg-md-primary transition-all duration-300" style={{ width: `${((step + 1) / total) * 100}%` }} />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
        <div className="mx-auto max-w-lg">
          <h1 className="text-[26px] font-normal tracking-tight text-md-on-surface">{titles[step]}</h1>

          {step === 0 && (
            <div className="mt-4 space-y-5">
              <p className="text-[15px] leading-relaxed text-md-secondary">
                为了保证在手机锁屏或重启后依然能收到消息，建议先完成三项系统权限设置。
              </p>
              <div className="space-y-2.5 rounded-3xl border border-md-outline-variant bg-md-card p-5">
                {['消息通知权限', '自启动与电池优化白名单', '常驻后台连接服务'].map((t, i) => (
                  <div key={t} className="flex items-center gap-3 py-1.5">
                    <span className="flex h-7 w-7 items-center justify-center rounded-full bg-md-sel text-[13px] font-medium text-md-on-sel">{i + 1}</span>
                    <span className="text-[15px] font-medium text-md-on-surface">{t}</span>
                  </div>
                ))}
              </div>
              <p className="text-[12px] leading-relaxed text-md-tertiary">大约需要 30 秒。你也可以跳过，稍后在「我的」页面中随时设置。</p>
            </div>
          )}

          {step === 1 && (
            <div className="mt-4 space-y-4">
              <p className="text-[14px] leading-relaxed text-md-secondary">允许发送系统通知后，收到新消息时会弹出提醒。</p>
              <PermissionCenter sections={['notification']} />
            </div>
          )}

          {step === 2 && (
            <div className="mt-4 space-y-4">
              <p className="text-[14px] leading-relaxed text-md-secondary">
                点击「去设置」跳转系统页面，手动打开对应开关后返回本应用。返回后状态会自动更新。
              </p>
              <PermissionCenter sections={['autostart', 'battery']} />
            </div>
          )}

          {step === 3 && (
            <div className="mt-4 space-y-4">
              <p className="text-[14px] leading-relaxed text-md-secondary">开启后会保持后台消息连接，并在手机重启后自动恢复。</p>
              <PermissionCenter sections={['service']} />
            </div>
          )}
        </div>
      </div>

      <div className="shrink-0 border-t border-md-outline-variant bg-md-surface px-5 py-4 pb-safe">
        <div className="mx-auto flex max-w-lg items-center gap-3">
          {step > 0 && (
            <button
              onClick={() => setStep(step - 1)}
              className="h-11 rounded-full border border-md-outline px-6 text-[15px] font-medium text-md-primary transition hover:bg-md-container"
            >
              上一步
            </button>
          )}
          <button
            onClick={() => (step < total - 1 ? setStep(step + 1) : finish())}
            className="flex h-11 flex-1 items-center justify-center gap-1.5 rounded-full bg-md-primary-bg px-6 text-[15px] font-medium text-md-on-primary transition hover:opacity-90"
          >
            {step === 0 ? '开始设置' : step === total - 1 ? '完成' : '下一步'}
            {step > 0 && step < total - 1 && <Icon name="chevron_right" size={18} />}
          </button>
        </div>
      </div>
    </div>
  );
};
