import { useCallback, useEffect, useRef, useState } from 'react';

export interface VoiceRecorderResult {
  file: File;
  /** 浏览器语音识别在录音期间同步得到的文字（不可用时为空字符串） */
  transcript: string;
  durationMs: number;
}

function pickMime(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  for (const m of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(m)) return m;
    } catch {
      // ignore
    }
  }
  return '';
}

function extOf(mime: string): string {
  if (mime.includes('mp4')) return 'm4a';
  if (mime.includes('ogg')) return 'ogg';
  return 'webm';
}

function getSpeechRecognition(): any {
  if (typeof window === 'undefined') return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/**
 * 语音消息录制：MediaRecorder 录音频（webm/opus，兼容 Android Chrome / 桌面 Chrome / Edge / Safari），
 * 同时尽量用浏览器 Web Speech API 实时转写（Chrome 可用），转写文字随语音消息一起保存。
 */
export function useVoiceRecorder(opts: {
  onDone: (res: VoiceRecorderResult) => Promise<void> | void;
  onToast?: (msg: string) => void;
  maxSeconds?: number;
}) {
  const { onDone, onToast, maxSeconds = 60 } = opts;
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [liveText, setLiveText] = useState('');
  const [busy, setBusy] = useState(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recognitionRef = useRef<any>(null);
  const finalTextRef = useRef('');
  const interimRef = useRef('');
  const startedAtRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  const discardRef = useRef(false);
  const stopResolveRef = useRef<((r: VoiceRecorderResult | null) => void) | null>(null);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;

  const cleanup = useCallback(() => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = undefined;
    try {
      recognitionRef.current?.stop?.();
    } catch {
      // ignore
    }
    recognitionRef.current = null;
    streamRef.current?.getTracks().forEach((t) => {
      try {
        t.stop();
      } catch {
        // ignore
      }
    });
    streamRef.current = null;
    recorderRef.current = null;
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const finishStop = useCallback(() => {
    const rec = recorderRef.current;
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
  }, []);

  const start = useCallback(async () => {
    if (recording || busy) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      onToastRef.current?.('当前浏览器不支持录音，请用 Chrome / Edge 或手机浏览器');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      const mime = pickMime();
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      recorderRef.current = rec;
      chunksRef.current = [];
      finalTextRef.current = '';
      interimRef.current = '';
      discardRef.current = false;
      startedAtRef.current = Date.now();
      setLiveText('');
      setSeconds(0);

      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = async () => {
        const durationMs = Date.now() - startedAtRef.current;
        const type = rec.mimeType || mime || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type });
        cleanup();
        setRecording(false);
        setSeconds(0);
        setLiveText('');
        if (discardRef.current || durationMs < 500 || blob.size === 0) {
          if (!discardRef.current) onToastRef.current?.('说话时间太短，请重试');
          stopResolveRef.current?.(null);
          stopResolveRef.current = null;
          return;
        }
        const file = new File([blob], `voice-${Date.now()}.${extOf(type)}`, { type });
        const transcript = (finalTextRef.current + interimRef.current).replace(/\s+/g, '').trim().slice(0, 400);
        const result: VoiceRecorderResult = { file, transcript, durationMs };
        stopResolveRef.current?.(result);
        stopResolveRef.current = null;
        setBusy(true);
        try {
          await onDoneRef.current(result);
        } finally {
          setBusy(false);
        }
      };

      // 浏览器实时转写（可选能力：不支持或失败都不影响录音发送）
      const SR = getSpeechRecognition();
      if (SR) {
        try {
          const r = new SR();
          r.lang = 'zh-CN';
          r.continuous = true;
          r.interimResults = true;
          r.onresult = (ev: any) => {
            let interim = '';
            for (let i = ev.resultIndex; i < ev.results.length; i += 1) {
              const res = ev.results[i];
              const t = String(res[0]?.transcript || '');
              if (res.isFinal) finalTextRef.current += t;
              else interim += t;
            }
            interimRef.current = interim;
            setLiveText((finalTextRef.current + interim).trim());
          };
          r.onerror = () => undefined;
          r.onend = () => undefined;
          r.start();
          recognitionRef.current = r;
        } catch {
          recognitionRef.current = null;
        }
      }

      rec.start();
      setRecording(true);
      timerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setSeconds(sec);
        if (sec >= maxSeconds) finishStop();
      }, 250);
    } catch (e: any) {
      cleanup();
      setRecording(false);
      onToastRef.current?.(e?.name === 'NotAllowedError' ? '没有麦克风权限，无法发送语音' : '无法开始录音，请检查麦克风');
    }
  }, [recording, busy, maxSeconds, cleanup, finishStop]);

  const stop = useCallback(() => {
    if (!recording) return;
    finishStop();
  }, [recording, finishStop]);

  const cancel = useCallback(() => {
    discardRef.current = true;
    finishStop();
  }, [finishStop]);

  return { recording, seconds, liveText, busy, start, stop, cancel, supported: typeof MediaRecorder !== 'undefined' };
}

/** 把语音消息音频地址交给本机设备服务转写成文字（设备服务未运行时返回空字符串）。 */
export async function transcribeViaDevice(url: string, timeoutMs = 25000): Promise<string> {
  const override = typeof window !== 'undefined' ? (window as any).__CHAT_LIVE_BASE__ : '';
  const base = (typeof override === 'string' && override.trim() ? override.trim() : 'http://127.0.0.1:8767').replace(/\/+$/, '');
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/asr`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
      signal: ctrl.signal,
      cache: 'no-store',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return typeof data?.text === 'string' ? data.text.trim() : '';
  } finally {
    window.clearTimeout(timer);
  }
}
