import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

interface BannerItem {
  key: number;
  title: string;
  body: string;
  conversationId?: string;
}

/**
 * 应用在前台时的顶部消息横幅：不依赖系统「浮動通知」开关，QQ/微信式下拉弹出。
 * 点击横幅直达对应会话，点击右侧关闭按钮仅收起横幅。
 */
export const InAppBanner: React.FC = () => {
  const [item, setItem] = useState<BannerItem | null>(null);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onBanner = (e: Event) => {
      const detail = (e as CustomEvent).detail || {};
      const title = String(detail.title || '新消息');
      const body = String(detail.body || '');
      const conversationId = detail.conversationId ? String(detail.conversationId) : undefined;
      window.clearTimeout(timerRef.current);
      setItem({ key: Date.now(), title, body, conversationId });
      timerRef.current = window.setTimeout(() => setItem(null), 4500);
    };
    window.addEventListener('chat:inapp-banner', onBanner);
    return () => {
      window.removeEventListener('chat:inapp-banner', onBanner);
      window.clearTimeout(timerRef.current);
    };
  }, []);

  if (!item) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[120] flex justify-center px-3 pt-[calc(env(safe-area-inset-top,0px)+10px)]">
      <div
        onClick={() => {
          if (item.conversationId) {
            window.dispatchEvent(new CustomEvent('chat:open-conversation', { detail: item.conversationId }));
          }
          setItem(null);
        }}
        className="pointer-events-auto flex w-full max-w-lg cursor-pointer items-center gap-3 rounded-[22px] border border-[#dce4f5] bg-white px-3.5 py-3 text-left shadow-[0_10px_32px_rgba(15,23,42,0.18)] transition active:scale-[0.99]"
      >
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#2E52FF] text-white shadow-sm">
          <Icon name="chat_bubble" size={22} />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-[15px] font-semibold text-slate-900">{item.title}</div>
          {item.body && <div className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-slate-600">{item.body}</div>}
        </div>
        <button
          type="button"
          aria-label="关闭提示"
          onClick={(e) => {
            e.stopPropagation();
            setItem(null);
          }}
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-400 hover:bg-slate-100 active:bg-slate-200"
        >
          <Icon name="close" size={18} />
        </button>
      </div>
    </div>
  );
};
