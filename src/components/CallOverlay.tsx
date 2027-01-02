import React, { useEffect, useState } from 'react';
import { Icon } from './Icon';
import type { CallSnapshot } from '../lib/call';

interface CallOverlayProps {
  call: CallSnapshot | null;
  myName?: string;
  onAccept: () => void;
  onReject: () => void;
  onHangUp: () => void;
  onToggleMute: () => void;
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export const CallOverlay: React.FC<CallOverlayProps> = ({ call, onAccept, onReject, onHangUp, onToggleMute }) => {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!call || call.phase !== 'active') return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [call?.phase, call?.callId]);

  if (!call) return null;

  const active = call.phase === 'active';
  const incoming = call.phase === 'incoming';
  const elapsed = active && call.startedAt ? Math.max(0, Math.floor((now - call.startedAt) / 1000)) : 0;

  const title = incoming
    ? `来自 ${call.peerName} 的语音通话`
    : call.direction === 'out' && !active
      ? `正在呼叫 ${call.peerName}…`
      : call.peerName;

  const subtitle = incoming
    ? '对方正在等待你接听'
    : call.phase === 'outgoing'
      ? '等待对方接听…'
      : call.phase === 'connecting'
        ? call.transport === 'relay'
          ? '正在连接小智设备语音通道…'
          : '正在建立加密语音连接…'
        : `${formatDuration(elapsed)} · ${call.transport === 'relay' ? '小智设备通话中' : '语音通话中'}`;

  const initial = (call.peerName || '好').trim().slice(0, 1);

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/55 px-5 backdrop-blur-sm">
      <div className="animate-fadeIn w-full max-w-[340px] overflow-hidden rounded-[28px] bg-gradient-to-b from-[#1b2233] to-[#0c1018] text-white shadow-2xl ring-1 ring-white/10">
        <div className="flex flex-col items-center px-6 pb-7 pt-9">
          <div className="relative mb-5 flex h-24 w-24 items-center justify-center">
            {(incoming || call.phase === 'outgoing') && (
              <span className="absolute inset-0 animate-ping rounded-full bg-[#34c38f]/25" />
            )}
            <span className="relative flex h-20 w-20 items-center justify-center rounded-full bg-gradient-to-br from-[#4d6bfe] to-[#7a5cff] text-[30px] font-semibold text-white shadow-lg">
              {initial}
            </span>
          </div>

          <div className="max-w-full truncate text-[19px] font-semibold tracking-tight">{title}</div>
          <div className="mt-1.5 text-[13px] text-white/65">{subtitle}</div>

          <div className="mt-8 flex w-full items-center justify-center gap-7">
            {incoming ? (
              <>
                <button
                  onClick={onReject}
                  aria-label="拒绝"
                  className="flex h-16 w-16 items-center justify-center rounded-full bg-[#e5484d] text-white shadow-lg transition active:scale-95 hover:bg-[#d63c41]"
                >
                  <Icon name="call_end" size={26} />
                </button>
                <button
                  onClick={onAccept}
                  aria-label="接听"
                  className="flex h-16 w-16 items-center justify-center rounded-full bg-[#34c38f] text-white shadow-lg transition active:scale-95 hover:bg-[#2eae7f]"
                >
                  <Icon name="call" size={26} />
                </button>
              </>
            ) : (
              <>
                {(active || call.phase === 'connecting') && (
                  <button
                    onClick={onToggleMute}
                    aria-label={call.muted ? '取消静音' : '静音'}
                    title={call.muted ? '取消静音' : '静音'}
                    className={`flex h-12 w-12 items-center justify-center rounded-full transition active:scale-95 ${
                      call.muted ? 'bg-white text-[#1b2233]' : 'bg-white/12 text-white hover:bg-white/20'
                    }`}
                  >
                    <Icon name={call.muted ? 'mic_off' : 'mic'} size={22} />
                  </button>
                )}
                <button
                  onClick={onHangUp}
                  aria-label="挂断"
                  title="挂断"
                  className="flex h-16 w-16 items-center justify-center rounded-full bg-[#e5484d] text-white shadow-lg transition active:scale-95 hover:bg-[#d63c41]"
                >
                  <Icon name="call_end" size={26} />
                </button>
                {(active || call.phase === 'connecting') && (
                  <div className="h-12 w-12 opacity-0" aria-hidden />
                )}
              </>
            )}
          </div>
          {call.muted && active && <div className="mt-4 text-[12px] text-white/60">麦克风已静音</div>}
        </div>
      </div>
    </div>
  );
};
