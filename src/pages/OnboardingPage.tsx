import React, { useState } from 'react';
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

  const titles = ['通知与后台权限', '开启消息通知', '允许自启动和后台运行', '保持后台连接'];

  return (
    <div className="flex h-full w-full flex-col bg-surface">
      <div className="px-5 pt-safe">
        <div className="flex items-center justify-between py-4">
          <span className="text-[13px] text-secondary">{step === 0 ? '首次使用设置' : `第 ${step} 步 / ${total - 1} 步`}</span>
          {step < total - 1 && (
            <button onClick={skip} className="text-[13px] text-secondary">
              跳过
            </button>
          )}
        </div>
        <div className="h-[2px] w-full bg-surface-2">
          <div className="h-full bg-brand-500 transition-all duration-300" style={{ width: `${((step + 1) / total) * 100}%` }} />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-6">
        <div className="mx-auto max-w-md">
          <h1 className="text-[24px] font-semibold tracking-tight text-primary">{titles[step]}</h1>

          {step === 0 && (
            <div className="mt-4 space-y-4">
              <p className="text-[15px] leading-relaxed text-secondary">
                为了保证在手机锁屏或重启后依然能收到消息，建议先完成三项系统权限设置。
              </p>
              <div className="mt-6 divide-y divide-[var(--border)] rounded-[10px] bg-surface-2">
                <div className="px-4 py-3.5 text-[14px] text-primary">1. 消息通知权限</div>
                <div className="px-4 py-3.5 text-[14px] text-primary">2. 自启动与电池优化白名单</div>
                <div className="px-4 py-3.5 text-[14px] text-primary">3. 常驻后台连接服务</div>
              </div>
              <p className="text-[12px] leading-relaxed text-tertiary">大约需要 30 秒。你也可以跳过，稍后在「我的」页面中随时设置。</p>
            </div>
          )}

          {step === 1 && (
            <div className="mt-5 space-y-4">
              <p className="text-[14px] leading-relaxed text-secondary">允许发送系统通知后，收到新消息时会弹出提醒。</p>
              <PermissionCenter sections={['notification']} />
            </div>
          )}

          {step === 2 && (
            <div className="mt-5 space-y-4">
              <p className="text-[14px] leading-relaxed text-secondary">
                点击「去设置」跳转系统页面，手动打开对应开关后返回本应用。返回后状态会自动更新。
              </p>
              <PermissionCenter sections={['autostart', 'battery']} />
            </div>
          )}

          {step === 3 && (
            <div className="mt-5 space-y-4">
              <p className="text-[14px] leading-relaxed text-secondary">开启后会保持后台消息连接，并在手机重启后自动恢复。</p>
              <PermissionCenter sections={['service']} />
            </div>
          )}
        </div>
      </div>

      <div className="border-t border-hairline px-5 py-4 pb-safe">
        <div className="mx-auto flex max-w-md gap-3">
          {step > 0 && (
            <button onClick={() => setStep(step - 1)} className="h-12 w-24 rounded-[8px] bg-surface-2 text-[15px] text-primary">
              上一步
            </button>
          )}
          <button
            onClick={() => (step < total - 1 ? setStep(step + 1) : finish())}
            className="h-12 flex-1 rounded-[8px] bg-brand-500 text-[15px] font-medium text-white active:bg-brand-600"
          >
            {step === 0 ? '开始设置' : step === total - 1 ? '完成' : '下一步'}
          </button>
        </div>
      </div>
    </div>
  );
};
