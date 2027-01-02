import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

type FaceKey = 'idle' | 'listen' | 'think' | 'talk' | 'happy';

const DEFAULT_BASE = 'http://127.0.0.1:8767';
const LS_BASE = 'chat_live_device_url';
const LS_KEY = 'chat_live_api_key';
const XIAOZHI_URL = 'https://xiaozhi.me/console/agents';

const FACE_LABELS: Record<FaceKey, string> = {
  idle: 'IDLE · 待机中',
  listen: 'LISTENING · 聆听中',
  think: 'THINKING · 思考中',
  talk: 'SPEAKING · 说话中',
  happy: 'HAPPY · 完成',
};

const FACE_PATHS: Record<FaceKey, React.ReactNode> = {
  idle: (
    <>
      <rect x="26" y="28" width="16" height="16" rx="8" fill="#7CE0C3" />
      <rect x="78" y="28" width="16" height="16" rx="8" fill="#7CE0C3" />
      <path d="M46 62 Q60 74 74 62" stroke="#7CE0C3" strokeWidth="4" fill="none" strokeLinecap="round" />
    </>
  ),
  listen: (
    <>
      <circle cx="34" cy="36" r="8" fill="#7CE0C3" />
      <circle cx="86" cy="36" r="8" fill="#7CE0C3" />
      <ellipse cx="60" cy="66" rx="9" ry="12" fill="#7CE0C3" />
    </>
  ),
  think: (
    <>
      <circle cx="34" cy="34" r="7" fill="#7CE0C3" />
      <circle cx="86" cy="34" r="7" fill="#7CE0C3" />
      <path d="M48 64 Q60 58 72 64" stroke="#7CE0C3" strokeWidth="4" fill="none" strokeLinecap="round" />
      <circle cx="42" cy="14" r="3" fill="#7CE0C3" />
      <circle cx="56" cy="9" r="3" fill="#7CE0C3" />
    </>
  ),
  talk: (
    <>
      <path d="M24 36 Q34 24 44 36" stroke="#7CE0C3" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M76 36 Q86 24 96 36" stroke="#7CE0C3" strokeWidth="4" fill="none" strokeLinecap="round" />
      <ellipse cx="60" cy="64" rx="13" ry="11" fill="#7CE0C3" />
    </>
  ),
  happy: (
    <>
      <path d="M24 38 Q34 26 44 38" stroke="#7CE0C3" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M76 38 Q86 26 96 36" stroke="#7CE0C3" strokeWidth="4" fill="none" strokeLinecap="round" />
      <path d="M42 58 Q60 80 78 58" stroke="#7CE0C3" strokeWidth="4" fill="none" strokeLinecap="round" />
    </>
  ),
};

function normalizeFace(v: unknown): FaceKey {
  return v === 'listen' || v === 'think' || v === 'talk' || v === 'happy' ? v : 'idle';
}

function normBase(raw: string): string {
  const s = raw.trim().replace(/\/+$/, '');
  if (!s) return DEFAULT_BASE;
  return /^https?:\/\//i.test(s) ? s : `http://${s}`;
}

async function fetchJson(url: string, init: RequestInit = {}, timeoutMs = 4000): Promise<any> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * Live 聊天：全语音对话入口。
 * 真正的音频链路（麦克风 → Opus → 小智官方云 → 扬声器）跑在用户电脑上的本地虚拟设备服务，
 * 本页面通过 HTTP 事件流与它同步状态，并要求用户先在 xiaozhi.me 用配对码绑定自己的智能体。
 */
export const LiveChat: React.FC<{ desktop?: boolean }> = ({ desktop }) => {
  const [base, setBase] = useState<string>(() => normBase(localStorage.getItem(LS_BASE) || DEFAULT_BASE));
  const [apiKey, setApiKey] = useState<string>(() => localStorage.getItem(LS_KEY) || '');
  const [draftBase, setDraftBase] = useState(base);
  const [draftKey, setDraftKey] = useState(apiKey);
  const [showSettings, setShowSettings] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const [online, setOnline] = useState<boolean | null>(null);
  const [connected, setConnected] = useState(false);
  const [paired, setPaired] = useState<boolean | null>(null);
  const [code, setCode] = useState('');
  const [status, setStatus] = useState('正在连接本地语音设备…');
  const [face, setFace] = useState<FaceKey>('idle');
  const [rec, setRec] = useState(false);
  const [broadcast, setBroadcast] = useState(false);
  const [callBusy, setCallBusy] = useState(false);
  const [pairBusy, setPairBusy] = useState<'check' | 'reset' | null>(null);
  const [copied, setCopied] = useState(false);

  const seqRef = useRef(0);
  const instanceRef = useRef('');

  const applyEvents = useCallback((events: any[]) => {
    for (const e of events) {
      if (!e || typeof e !== 'object') continue;
      if (typeof e.seq === 'number' && e.seq > seqRef.current) seqRef.current = e.seq;
      if (e.kind === 'status') {
        setStatus(String(e.text || ''));
      } else if (e.kind === 'face') {
        setFace(normalizeFace(e.face));
      } else if (e.kind === 'call') {
        setRec(!!e.on);
      } else if (e.kind === 'conn') {
        setConnected(!!e.ok);
        if (!e.ok) setRec(false);
      } else if (e.kind === 'activation') {
        if (e.paired || !e.code) {
          setPaired(true);
          setCode('');
        } else {
          setPaired(false);
          setCode(String(e.code));
        }
      } else if (e.kind === 'broadcast') {
        setBroadcast(!!e.on);
      }
    }
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    seqRef.current = 0;
    instanceRef.current = '';
    setOnline(null);
    setConnected(false);
    setRec(false);
    setStatus('正在连接本地语音设备…');

    const authHeaders = (): Record<string, string> =>
      apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

    const tick = async () => {
      if (stopped) return;
      let delay = 1500;
      try {
        const data = await fetchJson(
          `${base}/events?since=${seqRef.current}`,
          { headers: authHeaders() },
          2500,
        );
        if (stopped) return;
        setOnline(true);
        const inst = typeof data.instance === 'string' ? data.instance : '';
        if (inst && instanceRef.current && inst !== instanceRef.current) {
          // 本地设备服务重启过：事件序号归零，从头同步状态
          seqRef.current = 0;
          instanceRef.current = inst;
          delay = 60;
        } else {
          if (inst) instanceRef.current = inst;
          applyEvents(Array.isArray(data.events) ? data.events : []);
          delay = 300;
        }
      } catch {
        if (stopped) return;
        setOnline(false);
        setConnected(false);
        setRec(false);
        delay = 1500;
      }
      if (!stopped) timer = window.setTimeout(tick, delay);
    };
    tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [base, apiKey, retryNonce, applyEvents]);

  const post = useCallback(
    async (path: string, body: Record<string, unknown> = {}) => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      return fetchJson(
        `${base}${path}`,
        { method: 'POST', headers, body: JSON.stringify(body) },
        6000,
      );
    },
    [base, apiKey],
  );

  const toggleCall = async () => {
    if (!online || !connected || paired === false || callBusy) return;
    setCallBusy(true);
    const next = !rec;
    try {
      await post(next ? '/call/start' : '/call/end');
      setRec(next);
    } catch {
      setStatus('操作失败，请确认本地设备服务仍在运行');
    } finally {
      setCallBusy(false);
    }
  };

  const recheckPair = async () => {
    setPairBusy('check');
    try {
      await post('/pair/check');
      setStatus('已请求重新检测配对，请在 xiaozhi.me 确认已输入配对码…');
    } catch {
      setStatus('重新检测失败，请确认本地设备服务仍在运行');
    } finally {
      setPairBusy(null);
    }
  };

  const resetPair = async () => {
    setPairBusy('reset');
    try {
      await post('/pair/reset');
      setPaired(false);
      setCode('');
      setStatus('正在生成新的配对码…');
    } catch {
      setStatus('重置配对码失败，请确认本地设备服务仍在运行');
    } finally {
      setPairBusy(null);
    }
  };

  const copyCode = async () => {
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  const saveConnection = () => {
    const nb = normBase(draftBase);
    const nk = draftKey.trim();
    setBase(nb);
    setApiKey(nk);
    setDraftBase(nb);
    localStorage.setItem(LS_BASE, nb);
    if (nk) localStorage.setItem(LS_KEY, nk);
    else localStorage.removeItem(LS_KEY);
    setShowSettings(false);
  };

  const needsPairing = paired === false;
  const canTalk = online === true && connected && paired !== false;
  const pillLabel =
    online === null
      ? '连接中…'
      : online === false
        ? '本地服务未连接'
        : needsPairing
          ? '等待配对'
          : connected
            ? '已连接'
            : '等待云端';
  const pillTone =
    online === true && connected && !needsPairing
      ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
      : online === true && (needsPairing || !connected)
        ? 'border-amber-500/25 bg-amber-500/10 text-amber-600 dark:text-amber-400'
        : online === false
          ? 'border-rose-500/25 bg-rose-500/10 text-rose-600 dark:text-rose-400'
          : 'border-dw-border bg-md-container text-md-tertiary';
  const pillDot =
    online === true && connected && !needsPairing
      ? 'bg-emerald-500'
      : online === true && (needsPairing || !connected)
        ? 'bg-amber-500'
        : online === false
          ? 'bg-rose-500'
          : 'bg-md-tertiary';

  return (
    <div className={`flex h-full min-h-0 flex-1 flex-col bg-md-bg ${desktop ? '' : ''}`}>
      {/* 标题栏 */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-dw-border bg-md-surface px-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-brand-500/10 text-brand-500">
            <Icon name="mic" size={18} />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-[14px] font-medium text-md-on-surface">Live 聊天</h1>
            <p className="truncate text-[11px] text-md-tertiary">全语音对话 · 通过你自己的 xiaozhi.me 智能体</p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${pillTone}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${pillDot}`} />
            {pillLabel}
          </span>
          <button
            type="button"
            onClick={() => {
              setDraftBase(base);
              setDraftKey(apiKey);
              setShowSettings((v) => !v);
            }}
            aria-label="连接设置"
            className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-medium text-md-secondary transition hover:bg-md-container hover:text-md-on-surface"
          >
            <Icon name="settings" size={15} />
            <span className="hidden sm:inline">设置</span>
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[540px] flex-col items-center gap-5 px-4 py-8">
          {online === null && (
            <div className="flex flex-col items-center gap-3 py-16 text-center">
              <span className="h-8 w-8 animate-spin rounded-full border-[3px] border-md-sel border-t-md-primary" />
              <p className="text-[13px] text-md-secondary">正在连接本地语音设备…</p>
              <p className="text-[11px] text-md-tertiary">默认地址 {DEFAULT_BASE}</p>
            </div>
          )}

          {online === false && (
            <div className="w-full rounded-3xl border border-dw-border bg-md-surface p-6 text-center shadow-sm">
              <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-md-container text-md-tertiary">
                <Icon name="mic" size={24} />
              </div>
              <h2 className="mt-4 text-[16px] font-semibold text-md-on-surface">未检测到本地语音设备服务</h2>
              <p className="mt-2 text-[13px] leading-relaxed text-md-secondary">
                Live 聊天使用你电脑上的麦克风和语音链路。请先在电脑上启动虚拟设备服务：
              </p>
              <pre className="mt-3 overflow-x-auto rounded-xl bg-md-container px-4 py-3 text-left font-mono text-[12px] text-md-on-surface">
                python 赛博太白-虚拟设备.py
              </pre>
              <p className="mt-2 text-[12px] leading-relaxed text-md-tertiary">
                启动后本页面会自动连接（默认 {DEFAULT_BASE}）。如果你改过端口，请在「设置」里修改设备服务地址。
              </p>
              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setRetryNonce((n) => n + 1)}
                  className="h-10 rounded-full bg-brand-500 px-5 text-[13px] font-medium text-white transition hover:bg-brand-600"
                >
                  重新连接
                </button>
                <button
                  type="button"
                  onClick={() => setShowSettings(true)}
                  className="h-10 rounded-full border border-dw-border px-5 text-[13px] font-medium text-md-secondary transition hover:bg-md-container"
                >
                  设置地址
                </button>
              </div>
            </div>
          )}

          {online === true && (
            <>
              {/* OLED 表情面板 */}
              <div className="w-full max-w-[340px] rounded-[26px] border border-dw-border bg-md-surface p-5 shadow-[0_8px_24px_rgba(24,24,27,.05)]">
                <div className="relative flex h-[170px] items-center justify-center overflow-hidden rounded-2xl bg-[#0C1116] shadow-[inset_0_0_40px_rgba(124,224,195,0.08)]">
                  <svg
                    viewBox="0 0 120 92"
                    className="h-[108px] w-[140px] drop-shadow-[0_0_7px_rgba(124,224,195,0.45)]"
                    aria-hidden="true"
                  >
                    {FACE_PATHS[face]}
                  </svg>
                  <div className="absolute bottom-2.5 left-0 right-0 text-center font-mono text-[9px] tracking-[0.12em] text-[#6EE7C8]">
                    {FACE_LABELS[face]}
                  </div>
                </div>
                <p className="mt-3 min-h-[36px] px-1 text-center text-[12px] leading-relaxed text-md-secondary">
                  {status || '等待指令…'}
                </p>
                {broadcast && (
                  <div className="mt-1 text-center text-[11px] font-medium text-brand-500">消息自动播报已开启</div>
                )}
              </div>

              {/* 配对引导：必须由用户自己在 xiaozhi.me 输入配对码 */}
              {needsPairing && (
                <div className="w-full rounded-3xl border border-amber-500/30 bg-amber-500/[0.07] p-5">
                  <div className="flex items-center gap-2 text-[13px] font-semibold text-amber-700 dark:text-amber-300">
                    <Icon name="key" size={16} />
                    请先在 xiaozhi.me 配置配对码
                  </div>
                  <div className="mt-3 flex items-center justify-center gap-2">
                    <div className="rounded-xl border border-dashed border-amber-500 bg-white px-4 py-2 font-mono text-[30px] font-bold leading-none tracking-[0.16em] text-amber-700 dark:bg-black/20 dark:text-amber-300">
                      {code || '······'}
                    </div>
                    <button
                      type="button"
                      onClick={copyCode}
                      disabled={!code}
                      className="h-9 rounded-full border border-amber-500/50 px-3 text-[12px] font-medium text-amber-700 transition hover:bg-amber-500/10 disabled:opacity-50 dark:text-amber-300"
                    >
                      {copied ? '已复制' : '复制'}
                    </button>
                  </div>
                  <ol className="mt-4 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-amber-900/90 dark:text-amber-200/90">
                    <li>打开 xiaozhi.me 并登录你自己的账号</li>
                    <li>进入「控制台 → 智能体 → 添加设备」</li>
                    <li>输入上面的 6 位配对码，完成绑定</li>
                    <li>回到这里点「我已配对，重新检测」</li>
                  </ol>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <a
                      href={XIAOZHI_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-9 items-center gap-1.5 rounded-full bg-amber-600 px-4 text-[12.5px] font-medium text-white transition hover:bg-amber-700"
                    >
                      打开 xiaozhi.me <Icon name="open_in_new" size={14} />
                    </a>
                    <button
                      type="button"
                      onClick={recheckPair}
                      disabled={pairBusy !== null}
                      className="inline-flex h-9 items-center rounded-full border border-amber-500/60 px-4 text-[12.5px] font-medium text-amber-700 transition hover:bg-amber-500/10 disabled:opacity-60 dark:text-amber-300"
                    >
                      {pairBusy === 'check' ? '检测中…' : '我已配对，重新检测'}
                    </button>
                    <button
                      type="button"
                      onClick={resetPair}
                      disabled={pairBusy !== null}
                      className="inline-flex h-9 items-center rounded-full px-3 text-[12.5px] font-medium text-amber-700/80 underline-offset-2 transition hover:underline disabled:opacity-60 dark:text-amber-300/80"
                    >
                      {pairBusy === 'reset' ? '重置中…' : '重置配对码'}
                    </button>
                  </div>
                </div>
              )}

              {/* 唯一主按键：开始 / 停止语音 */}
              <div className="flex flex-col items-center gap-3">
                <button
                  type="button"
                  onClick={toggleCall}
                  disabled={!canTalk || callBusy}
                  aria-label={rec ? '停止语音' : '开始语音'}
                  data-testid="live-mic-btn"
                  className={`flex h-[92px] w-[92px] flex-col items-center justify-center gap-1.5 rounded-full text-[12px] font-bold text-white transition ${
                    rec
                      ? 'bg-rose-500 shadow-[0_0_0_12px_rgba(244,63,94,.14),0_10px_26px_rgba(244,63,94,.3)]'
                      : 'bg-brand-500 shadow-[0_10px_26px_rgba(77,107,254,.3)] hover:-translate-y-0.5'
                  } disabled:cursor-not-allowed disabled:bg-md-container-high disabled:text-md-tertiary disabled:shadow-none`}
                >
                  <Icon name="mic" size={26} />
                  <span>{!canTalk ? (needsPairing ? '等待配对' : '等待连接') : rec ? '停止语音' : '开始语音'}</span>
                </button>
                <p className="max-w-[380px] text-center text-[12px] leading-relaxed text-md-tertiary">
                  {needsPairing
                    ? '完成 xiaozhi.me 配对后即可开始语音对话'
                    : !connected
                      ? '正在连接你的 xiaozhi.me 智能体…'
                      : rec
                        ? '正在聆听，直接说话即可；再点一次结束'
                        : '点击开始语音，AI 会帮你给同学发消息、读消息'}
                </p>
              </div>
            </>
          )}

          {/* 连接设置 */}
          {showSettings && (
            <div className="w-full rounded-2xl border border-dw-border bg-md-surface p-4">
              <div className="text-[12.5px] font-semibold text-md-on-surface">连接设置</div>
              <label className="mt-3 block text-[11.5px] text-md-secondary">本地设备服务地址</label>
              <input
                value={draftBase}
                onChange={(e) => setDraftBase(e.target.value)}
                placeholder={DEFAULT_BASE}
                className="mt-1 h-9 w-full rounded-xl border border-dw-border bg-md-bg px-3 font-mono text-[12px] text-md-on-surface outline-none focus:border-brand-500"
              />
              <label className="mt-3 block text-[11.5px] text-md-secondary">
                API Key（可选，仅当设备服务不在本机或开启了鉴权时填写）
              </label>
              <input
                value={draftKey}
                onChange={(e) => setDraftKey(e.target.value)}
                placeholder="留空即可"
                className="mt-1 h-9 w-full rounded-xl border border-dw-border bg-md-bg px-3 font-mono text-[12px] text-md-on-surface outline-none focus:border-brand-500"
              />
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <a
                  href={base}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[12px] text-brand-500 hover:underline"
                >
                  在独立窗口打开本地设备页 <Icon name="open_in_new" size={13} />
                </a>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowSettings(false)}
                    className="h-8 rounded-full px-3 text-[12px] text-md-secondary hover:bg-md-container"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    onClick={saveConnection}
                    className="h-8 rounded-full bg-brand-500 px-4 text-[12px] font-medium text-white hover:bg-brand-600"
                  >
                    保存并连接
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
