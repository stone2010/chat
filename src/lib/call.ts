/**
 * 语音通话（WebRTC P2P + Supabase Realtime 广播信令）
 *
 * - 网页端 ↔ 网页端：全程 P2P（STUN 打洞），信令走公共广播频道 `chat-call-hub`。
 * - 网页端 ↔ 小智硬件：由 voice-bridge 在信令频道上代接来电，回复 transport='relay'，
 *   浏览器改为通过 WebSocket 收发 16k PCM（bridge 负责 Opus 编解码并转发到 ESP32）。
 *
 * 信令消息均为 { callId, from, to, kind, ... }，只有 to === 自己 的消息才会被处理。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { getStoredConfig, getSupabaseClient } from './supabaseClient';

export const CALL_TOPIC = 'chat-call-hub';

export type CallPhase = 'outgoing' | 'incoming' | 'connecting' | 'active';
export type CallOutcome = 'completed' | 'declined' | 'canceled' | 'missed' | 'failed' | 'busy' | 'offline';
export type CallTransport = 'webrtc' | 'relay';

export interface CallSnapshot {
  callId: string;
  peerId: string;
  peerName: string;
  direction: 'out' | 'in';
  phase: CallPhase;
  muted: boolean;
  startedAt: number | null;
  transport: CallTransport | null;
}

export interface CallEndInfo {
  peerId: string;
  peerName: string;
  direction: 'out' | 'in';
  outcome: CallOutcome;
  durationSec: number;
  device?: boolean;
}

type SignalKind = 'invite' | 'accept' | 'reject' | 'end' | 'busy' | 'sdp' | 'ice';

interface CallSignal {
  callId: string;
  from: string;
  to: string;
  toKind?: string;
  fromName?: string;
  kind: SignalKind;
  transport?: CallTransport;
  relayUrl?: string;
  reason?: string;
  device?: boolean;
  data?: any;
}

const ICE_SERVERS: RTCIceServer[] = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
  { urls: ['stun:stun.cloudflare.com:3478'] },
  { urls: ['stun:stun.qq.com:3478'] },
];

const OUTGOING_TIMEOUT_MS = 42000;
const INCOMING_TIMEOUT_MS = 52000;

function newCallId(): string {
  try {
    if (typeof crypto !== 'undefined' && (crypto as any).randomUUID) return (crypto as any).randomUUID();
  } catch {
    // ignore
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

let sharedAudioEl: HTMLAudioElement | null = null;
function ensureAudioEl(): HTMLAudioElement {
  if (!sharedAudioEl && typeof document !== 'undefined') {
    const el = document.createElement('audio');
    el.autoplay = true;
    el.setAttribute('playsinline', 'true');
    el.style.display = 'none';
    document.body.appendChild(el);
    sharedAudioEl = el;
  }
  return sharedAudioEl as HTMLAudioElement;
}

/* ------------------------------------------------------------------ */
/* 铃声 / 回铃音                                                        */
/* ------------------------------------------------------------------ */
class Ringtone {
  private ctx: AudioContext | null = null;
  private timer: number | null = null;
  private stopped = true;

  start(incoming: boolean) {
    this.stop();
    try {
      const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      this.ctx = new Ctx();
      this.stopped = false;
      const beep = () => {
        if (this.stopped || !this.ctx) return;
        const now = this.ctx.currentTime;
        const tones = incoming ? [880, 1174] : [440];
        tones.forEach((freq, idx) => {
          const osc = this.ctx!.createOscillator();
          const gain = this.ctx!.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          const t0 = now + idx * 0.22;
          gain.gain.setValueAtTime(0.0001, t0);
          gain.gain.exponentialRampToValueAtTime(incoming ? 0.09 : 0.05, t0 + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.2);
          osc.connect(gain).connect(this.ctx!.destination);
          osc.start(t0);
          osc.stop(t0 + 0.22);
        });
      };
      beep();
      this.timer = window.setInterval(beep, incoming ? 1600 : 3000);
      this.ctx?.resume?.().catch(() => undefined);
    } catch {
      // 忽略：没有音频上下文也能来电
    }
  }

  stop() {
    this.stopped = true;
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    try {
      this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
  }
}

/* ------------------------------------------------------------------ */
/* 中转模式（小智硬件桥）浏览器端音频：WS 收发 16k 单声道 Int16 PCM      */
/* ------------------------------------------------------------------ */
function downsampleTo16k(input: Float32Array, inRate: number): Int16Array {
  const ratio = inRate / 16000;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const start = Math.floor(i * ratio);
    let end = Math.floor((i + 1) * ratio);
    if (end <= start) end = start + 1;
    if (end > input.length) end = input.length;
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += input[j];
    const s = Math.max(-1, Math.min(1, sum / Math.max(1, end - start)));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

class RelayAudio {
  private ws: WebSocket | null = null;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private srcNode: MediaStreamAudioSourceNode | null = null;
  private procNode: ScriptProcessorNode | null = null;
  private sink: GainNode | null = null;
  private pendingSources: AudioBufferSourceNode[] = [];
  private nextPlayAt = 0;
  private closed = false;
  muted = false;

  constructor(
    private relayUrl: string,
    private callId: string,
    private uid: string,
    private onOpen: () => void,
    private onFail: (msg: string) => void,
    private onRemoteEnd: () => void,
  ) {}

  async connect() {
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      });
    } catch (e: any) {
      throw new Error(e?.name === 'NotAllowedError' ? '没有麦克风权限' : '无法使用麦克风');
    }
    if (this.closed) {
      this.stopLocal();
      return;
    }
    const Ctx = (window as any).AudioContext || (window as any).webkitAudioContext;
    this.ctx = new Ctx();
    this.ctx!.resume?.().catch(() => undefined);
    const src = this.ctx!.createMediaStreamSource(this.stream);
    const proc = this.ctx!.createScriptProcessor(2048, 1, 1);
    const sink = this.ctx!.createGain();
    sink.gain.value = 0;
    proc.onaudioprocess = (ev) => {
      const out = ev.outputBuffer.getChannelData(0);
      out.fill(0);
      if (this.ws?.readyState !== 1 || this.muted) return;
      const input = ev.inputBuffer.getChannelData(0);
      const pcm = downsampleTo16k(input, this.ctx!.sampleRate);
      try {
        this.ws.send(pcm.buffer);
      } catch {
        // ignore
      }
    };
    src.connect(proc);
    proc.connect(sink);
    sink.connect(this.ctx!.destination);
    this.srcNode = src;
    this.procNode = proc;
    this.sink = sink;

    const sep = this.relayUrl.includes('?') ? '&' : '?';
    const url = `${this.relayUrl}${sep}call=${encodeURIComponent(this.callId)}&uid=${encodeURIComponent(this.uid)}`;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      if (!this.closed) this.onOpen();
    };
    ws.onmessage = (ev) => {
      if (this.closed) return;
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg?.type === 'ended') this.onRemoteEnd();
        } catch {
          // ignore
        }
        return;
      }
      if (ev.data instanceof ArrayBuffer) this.playPcm16(ev.data);
    };
    ws.onerror = () => {
      // onclose 会随后触发
    };
    ws.onclose = () => {
      if (!this.closed) this.onRemoteEnd();
    };
  }

  private playPcm16(buf: ArrayBuffer) {
    const ctx = this.ctx;
    if (!ctx || buf.byteLength < 2) return;
    const pcm = new Int16Array(buf, 0, Math.floor(buf.byteLength / 2));
    const audioBuf = ctx.createBuffer(1, pcm.length, 16000);
    const ch = audioBuf.getChannelData(0);
    for (let i = 0; i < pcm.length; i += 1) ch[i] = pcm[i] / 0x8000;
    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(ctx.destination);
    const now = ctx.currentTime;
    if (this.nextPlayAt < now + 0.02) this.nextPlayAt = now + 0.09;
    src.start(this.nextPlayAt);
    this.nextPlayAt += audioBuf.duration;
    this.pendingSources.push(src);
    src.onended = () => {
      const idx = this.pendingSources.indexOf(src);
      if (idx >= 0) this.pendingSources.splice(idx, 1);
    };
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.stream?.getAudioTracks().forEach((t) => (t.enabled = !m));
  }

  private stopLocal() {
    try {
      this.stream?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    this.stream = null;
    try {
      this.procNode?.disconnect();
      this.srcNode?.disconnect();
      this.sink?.disconnect();
    } catch {
      // ignore
    }
    this.procNode = null;
    this.srcNode = null;
    this.sink = null;
    try {
      this.pendingSources.slice().forEach((s) => {
        try {
          s.stop();
        } catch {
          // ignore
        }
      });
    } catch {
      // ignore
    }
    this.pendingSources = [];
    try {
      this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
    this.stopLocal();
  }
}

/* ------------------------------------------------------------------ */
/* 单次通话会话                                                         */
/* ------------------------------------------------------------------ */
interface Session {
  callId: string;
  peerId: string;
  peerName: string;
  direction: 'out' | 'in';
  phase: CallPhase;
  transport: CallTransport | null;
  device: boolean;
  pc: RTCPeerConnection | null;
  localStream: MediaStream | null;
  pendingIce: RTCIceCandidateInit[];
  remoteDescSet: boolean;
  startedAt: number | null;
  muted: boolean;
  relay: RelayAudio | null;
  relayUrl: string | null;
  timers: number[];
  ended: boolean;
}

export interface UseVoiceCallOptions {
  enabled: boolean;
  myId: string;
  myName: string;
  /** 我所在的会话 ID 列表：硬件呼出时邀请按会话寻址（to=会话 ID, toKind='conv'），据此判断是否找我 */
  myConvIds?: string[];
  onEnd?: (info: CallEndInfo) => void;
  onToast?: (msg: string) => void;
}

export function useVoiceCall(opts: UseVoiceCallOptions) {
  const [call, setCall] = useState<CallSnapshot | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const ringtoneRef = useRef<Ringtone>(new Ringtone());
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const handlersRef = useRef<{ signal: (p: CallSignal) => void }>({ signal: () => undefined });

  useEffect(() => {
    if (!opts.enabled || !opts.myId) return;
    let disposed = false;
    const cfg = getStoredConfig();
    if (!cfg) return;
    const client = getSupabaseClient(cfg);
    const setup = async () => {
      try {
        const { data } = await client.auth.getSession();
        const token = data.session?.access_token;
        if (token) await client.realtime.setAuth(token);
      } catch {
        // ignore
      }
      if (disposed) return;
      const ch = client.channel(CALL_TOPIC, { config: { broadcast: { self: false } } });
      ch.on('broadcast', { event: 'call' }, (msg: any) => {
        const p = msg?.payload as CallSignal | undefined;
        if (!p || !p.callId || !p.kind) return;
        const myId = optsRef.current.myId;
        const forMe =
          p.to === myId ||
          (p.toKind === 'conv' && (optsRef.current.myConvIds || []).includes(p.to));
        if (!forMe) return;
        if (p.from === myId && p.reason !== 'answered_elsewhere') return;
        try {
          handlersRef.current.signal(p);
        } catch (e) {
          console.warn('call signal handler error', e);
        }
      });
      ch.subscribe();
      channelRef.current = ch;
    };
    setup().catch(() => undefined);
    return () => {
      disposed = true;
      const ch = channelRef.current;
      channelRef.current = null;
      if (ch) client.removeChannel(ch).catch(() => undefined);
    };
  }, [opts.enabled, opts.myId]);

  useEffect(
    () => () => {
      // 卸载：静默结束会话
      const s = sessionRef.current;
      if (s && !s.ended) {
        s.ended = true;
        s.timers.forEach((t) => window.clearTimeout(t));
        ringtoneRef.current.stop();
        try {
          s.pc?.close();
        } catch {
          // ignore
        }
        s.localStream?.getTracks().forEach((t) => t.stop());
        s.relay?.close();
      }
      sessionRef.current = null;
      ringtoneRef.current.stop();
    },
    [],
  );

  const sync = useCallback(() => {
    const s = sessionRef.current;
    if (!s) {
      setCall(null);
      return;
    }
    setCall({
      callId: s.callId,
      peerId: s.peerId,
      peerName: s.peerName,
      direction: s.direction,
      phase: s.phase,
      muted: s.muted,
      startedAt: s.startedAt,
      transport: s.transport,
    });
  }, []);

  const sendSignal = useCallback((p: Omit<CallSignal, 'from' | 'fromName'>) => {
    const ch = channelRef.current;
    const me = optsRef.current;
    if (!ch) return;
    const payload: CallSignal = { ...p, from: me.myId, fromName: me.myName || undefined };
    try {
      void Promise.resolve(ch.send({ type: 'broadcast', event: 'call', payload })).catch(() => undefined);
    } catch {
      // ignore
    }
  }, []);

  const addTimer = (s: Session, fn: () => void, ms: number) => {
    const t = window.setTimeout(() => {
      if (!s.ended) fn();
    }, ms);
    s.timers.push(t);
    return t;
  };

  const clearTimers = (s: Session) => {
    s.timers.forEach((t) => window.clearTimeout(t));
    s.timers = [];
  };

  const endSession = useCallback((outcome: CallOutcome, silent = false) => {
    const s = sessionRef.current;
    if (!s || s.ended) return;
    s.ended = true;
    clearTimers(s);
    ringtoneRef.current.stop();
    const durationSec = s.startedAt ? Math.max(1, Math.round((Date.now() - s.startedAt) / 1000)) : 0;
    try {
      if (s.pc) {
        s.pc.onicecandidate = null;
        s.pc.ontrack = null;
        s.pc.onconnectionstatechange = null;
        s.pc.close();
      }
    } catch {
      // ignore
    }
    try {
      s.localStream?.getTracks().forEach((t) => t.stop());
    } catch {
      // ignore
    }
    try {
      s.relay?.close();
    } catch {
      // ignore
    }
    try {
      if (sharedAudioEl) {
        sharedAudioEl.srcObject = null;
        sharedAudioEl.pause();
      }
    } catch {
      // ignore
    }
    sessionRef.current = null;
    setCall(null);
    const me = optsRef.current;
    if (!silent) {
      me.onEnd?.({
        peerId: s.peerId,
        peerName: s.peerName,
        direction: s.direction,
        outcome,
        durationSec,
        device: s.device,
      });
    }
  }, []);

  const markActive = useCallback(
    (s: Session) => {
      if (s.ended) return;
      if (s.startedAt === null) s.startedAt = Date.now();
      if (s.phase !== 'active') {
        s.phase = 'active';
        sync();
      }
      ringtoneRef.current.stop();
    },
    [sync],
  );

  const failSession = useCallback(
    (s: Session, reason: string, msg: string) => {
      if (s.ended) return;
      sendSignal({ callId: s.callId, to: s.peerId, kind: 'end', reason: 'failed' });
      optsRef.current.onToast?.(msg);
      endSession('failed');
      void reason;
    },
    [endSession, sendSignal],
  );

  const ensurePc = useCallback(
    (s: Session): RTCPeerConnection => {
      if (s.pc) return s.pc;
      const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
      s.pc = pc;
      if (s.localStream) {
        s.localStream.getTracks().forEach((t) => pc.addTrack(t, s.localStream as MediaStream));
      }
      pc.onicecandidate = (e) => {
        if (!e.candidate) return;
        const me = optsRef.current;
        sendSignal({
          callId: s.callId,
          to: s.peerId,
          kind: 'ice',
          data: { candidate: typeof e.candidate.toJSON === 'function' ? e.candidate.toJSON() : e.candidate },
        });
        void me;
      };
      pc.ontrack = (e) => {
        const stream = e.streams[0] || new MediaStream([e.track]);
        const el = ensureAudioEl();
        el.srcObject = stream;
        el.play().catch(() => undefined);
      };
      pc.onconnectionstatechange = () => {
        if (s.ended) return;
        const st = pc.connectionState;
        if (st === 'connected') markActive(s);
        else if (st === 'failed') failSession(s, 'ice_failed', '通话连接失败，请重试');
        else if (st === 'disconnected') {
          addTimer(s, () => {
            if (!s.ended && pc.connectionState !== 'connected' && pc.connectionState !== 'closed' && s.phase === 'active') {
              failSession(s, 'signal_lost', '通话已中断');
            }
          }, 8000);
        }
      };
      return pc;
    },
    [failSession, markActive, sendSignal],
  );

  const drainIce = useCallback(async (s: Session) => {
    if (!s.pc || !s.remoteDescSet) return;
    const list = s.pendingIce.splice(0, s.pendingIce.length);
    for (const c of list) {
      try {
        await s.pc.addIceCandidate(c);
      } catch {
        // ignore
      }
    }
  }, []);

  const acquireMic = useCallback(async (s: Session) => {
    if (s.localStream) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('当前浏览器不支持麦克风');
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false,
    });
    s.localStream = stream;
    if (s.muted) stream.getAudioTracks().forEach((t) => (t.enabled = false));
    if (s.pc) stream.getTracks().forEach((t) => s.pc?.addTrack(t, stream));
  }, []);

  const createOfferFor = useCallback(
    async (s: Session) => {
      try {
        const pc = ensurePc(s);
        const offer = await pc.createOffer({ offerToReceiveAudio: true });
        await pc.setLocalDescription(offer);
        sendSignal({ callId: s.callId, to: s.peerId, kind: 'sdp', data: { type: 'offer', sdp: pc.localDescription?.sdp || offer.sdp } });
      } catch {
        failSession(s, 'offer_failed', '建立通话失败');
      }
    },
    [ensurePc, failSession, sendSignal],
  );

  const handleSignal = useCallback(
    async (p: CallSignal) => {
      const me = optsRef.current;
      const cur = sessionRef.current;

      if (p.kind === 'invite') {
        if (cur) {
          if (cur.callId !== p.callId) {
            sendSignal({ callId: p.callId, to: p.from, kind: 'busy' });
          }
          return;
        }
        const s: Session = {
          callId: p.callId,
          peerId: p.from,
          peerName: p.fromName || '好友',
          direction: 'in',
          phase: 'incoming',
          transport: null,
          device: !!p.device,
          pc: null,
          localStream: null,
          pendingIce: [],
          remoteDescSet: false,
          startedAt: null,
          muted: false,
          relay: null,
          relayUrl: typeof p.relayUrl === 'string' && p.relayUrl ? p.relayUrl : null,
          timers: [],
          ended: false,
        };
        sessionRef.current = s;
        sync();
        ringtoneRef.current.start(true);
        try {
          navigator.vibrate?.([400, 200, 400]);
        } catch {
          // ignore
        }
        addTimer(s, () => {
          if (sessionRef.current === s && s.phase === 'incoming') {
            endSession('missed');
          }
        }, INCOMING_TIMEOUT_MS);
        void me;
        return;
      }

      if (!cur || cur.callId !== p.callId) return;

      if (p.kind === 'end') {
        if (cur.direction === 'in' && cur.phase === 'incoming') {
          const silent = p.reason === 'answered_elsewhere' || p.reason === 'failed';
          endSession(silent ? 'canceled' : 'missed', silent);
          if (!silent) optsRef.current.onToast?.(`未接来电：${cur.peerName}`);
          return;
        }
        const wasActive = !!cur.startedAt;
        if (wasActive) optsRef.current.onToast?.('对方已挂断');
        endSession(wasActive ? 'completed' : 'canceled', false);
        return;
      }

      if (cur.direction === 'out') {
        if (p.kind === 'accept') {
          if (cur.phase !== 'outgoing') return;
          clearTimers(cur);
          ringtoneRef.current.stop();
          cur.transport = p.transport === 'relay' ? 'relay' : 'webrtc';
          cur.device = !!p.device;
          cur.phase = 'connecting';
          sync();
          if (cur.transport === 'relay') {
            if (!p.relayUrl) {
              failSession(cur, 'no_relay', '硬件桥接地址无效');
              return;
            }
            const relay = new RelayAudio(
              p.relayUrl,
              cur.callId,
              optsRef.current.myId,
              () => markActive(cur),
              (m) => failSession(cur, 'relay_failed', m),
              () => {
                if (cur.ended) return;
                const wasActive = !!cur.startedAt;
                endSession(wasActive ? 'completed' : 'failed');
              },
            );
            cur.relay = relay;
            try {
              await relay.connect();
            } catch (e: any) {
              failSession(cur, 'relay_failed', e?.message || '无法连接硬件语音通道');
            }
          } else {
            void createOfferFor(cur);
            addTimer(cur, () => {
              if (!cur.ended && cur.phase === 'connecting') failSession(cur, 'connect_timeout', '连接超时，请重试');
            }, 20000);
          }
          return;
        }
        if (p.kind === 'reject' || p.kind === 'busy') {
          clearTimers(cur);
          const offline = p.kind === 'reject' && p.reason === 'offline';
          optsRef.current.onToast?.(
            p.kind === 'busy'
              ? '对方正在通话中'
              : offline
                ? '小智设备不在线，请先唤醒板子或按一下对话键'
                : '对方已拒绝',
          );
          endSession(p.kind === 'busy' ? 'busy' : offline ? 'offline' : 'declined');
          return;
        }
        if (p.kind === 'sdp') {
          const pc = cur.pc;
          const desc = p.data;
          if (!pc || !desc || desc.type !== 'answer' || cur.transport !== 'webrtc') return;
          try {
            await pc.setRemoteDescription({ type: 'answer', sdp: desc.sdp });
            cur.remoteDescSet = true;
            await drainIce(cur);
          } catch {
            failSession(cur, 'answer_failed', '建立通话失败');
          }
          return;
        }
        if (p.kind === 'ice') {
          const cand = p.data?.candidate as RTCIceCandidateInit | undefined;
          if (!cand) return;
          if (cur.pc && cur.remoteDescSet) {
            try {
              await cur.pc.addIceCandidate(cand);
            } catch {
              // ignore
            }
          } else {
            cur.pendingIce.push(cand);
          }
          return;
        }
        return;
      }

      // 接听方（in）：等待 caller 的 offer / ice
      if (p.kind === 'sdp') {
        const desc = p.data;
        if (!desc || desc.type !== 'offer' || cur.transport !== 'webrtc') return;
        try {
          const pc = ensurePc(cur);
          await pc.setRemoteDescription({ type: 'offer', sdp: desc.sdp });
          cur.remoteDescSet = true;
          await drainIce(cur);
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          sendSignal({ callId: cur.callId, to: cur.peerId, kind: 'sdp', data: { type: 'answer', sdp: pc.localDescription?.sdp || answer.sdp } });
        } catch {
          failSession(cur, 'answer_failed', '建立通话失败');
        }
        return;
      }
      if (p.kind === 'ice') {
        const cand = p.data?.candidate as RTCIceCandidateInit | undefined;
        if (!cand) return;
        if (cur.pc && cur.remoteDescSet) {
          try {
            await cur.pc.addIceCandidate(cand);
          } catch {
            // ignore
          }
        } else {
          cur.pendingIce.push(cand);
        }
      }
    },
    [createOfferFor, drainIce, endSession, ensurePc, failSession, sendSignal, sync],
  );

  handlersRef.current.signal = (p: CallSignal) => {
    handleSignal(p).catch(() => undefined);
  };

  const startCall = useCallback(
    async (peerId: string, peerName: string) => {
      const me = optsRef.current;
      if (!me.enabled || !me.myId) return;
      if (!peerId || peerId === me.myId) return;
      if (sessionRef.current) {
        me.onToast?.('当前正在通话中');
        return;
      }
      const ch = channelRef.current;
      if (!ch || (ch as any).state !== 'joined') {
        me.onToast?.('通话服务连接中，请稍后再试');
        return;
      }
      const s: Session = {
        callId: newCallId(),
        peerId,
        peerName: peerName || '好友',
        direction: 'out',
        phase: 'outgoing',
        transport: null,
        device: false,
        pc: null,
        localStream: null,
        pendingIce: [],
        remoteDescSet: false,
        startedAt: null,
        muted: false,
        relay: null,
        relayUrl: null,
        timers: [],
        ended: false,
      };
      try {
        await acquireMic(s);
      } catch (e: any) {
        me.onToast?.(e?.name === 'NotAllowedError' ? '没有麦克风权限，无法通话' : e?.message || '无法使用麦克风');
        return;
      }
      if (sessionRef.current) {
        s.localStream?.getTracks().forEach((t) => t.stop());
        return;
      }
      sessionRef.current = s;
      sync();
      ringtoneRef.current.start(false);
      const invite = () => {
        if (s.ended) return;
        sendSignal({ callId: s.callId, to: s.peerId, kind: 'invite' });
      };
      invite();
      const repeat = window.setInterval(() => {
        if (s.ended || s.phase !== 'outgoing') {
          window.clearInterval(repeat);
          return;
        }
        invite();
      }, 4500);
      s.timers.push(repeat);
      addTimer(s, () => {
        if (sessionRef.current === s && s.phase === 'outgoing') {
          sendSignal({ callId: s.callId, to: s.peerId, kind: 'end', reason: 'timeout' });
          endSession('missed');
        }
      }, OUTGOING_TIMEOUT_MS);
    },
    [acquireMic, endSession, sendSignal, sync],
  );

  const acceptCall = useCallback(async () => {
    const s = sessionRef.current;
    if (!s || s.phase !== 'incoming' || s.direction !== 'in') return;
    ringtoneRef.current.stop();
    if (s.relayUrl) {
      // 硬件呼出的来电（中转模式）：直接连语音桥 /relay 收发 16k PCM
      s.transport = 'relay';
      s.device = true;
      s.phase = 'connecting';
      sync();
      sendSignal({ callId: s.callId, to: s.peerId, kind: 'accept', transport: 'relay' });
      const relay = new RelayAudio(
        s.relayUrl,
        s.callId,
        optsRef.current.myId,
        () => markActive(s),
        (m) => failSession(s, 'relay_failed', m),
        () => {
          if (s.ended) return;
          const wasActive = !!s.startedAt;
          endSession(wasActive ? 'completed' : 'failed');
        },
      );
      s.relay = relay;
      try {
        await relay.connect();
      } catch (e: any) {
        failSession(s, 'relay_failed', e?.message || '无法连接语音通道');
      }
      return;
    }
    try {
      await acquireMic(s);
    } catch (e: any) {
      optsRef.current.onToast?.(e?.name === 'NotAllowedError' ? '没有麦克风权限，无法接听' : '无法使用麦克风');
      sendSignal({ callId: s.callId, to: s.peerId, kind: 'reject' });
      endSession('declined');
      return;
    }
    if (sessionRef.current !== s || s.ended) {
      s.localStream?.getTracks().forEach((t) => t.stop());
      return;
    }
    s.transport = 'webrtc';
    s.phase = 'connecting';
    sync();
    sendSignal({ callId: s.callId, to: s.peerId, kind: 'accept', transport: 'webrtc' });
    // 其它标签页如果还响着，通知它们停掉
    sendSignal({ callId: s.callId, to: optsRef.current.myId, kind: 'end', reason: 'answered_elsewhere' });
    addTimer(s, () => {
      if (!s.ended && s.phase === 'connecting') failSession(s, 'offer_timeout', '连接超时，请重试');
    }, 20000);
  }, [acquireMic, endSession, failSession, sendSignal, sync]);

  const rejectCall = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    if (s.phase === 'incoming') {
      sendSignal({ callId: s.callId, to: s.peerId, kind: 'reject' });
      endSession('declined', true);
      optsRef.current.onToast?.('已拒绝通话');
    }
  }, [endSession, sendSignal]);

  const hangUp = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    if (s.phase === 'incoming') {
      rejectCall();
      return;
    }
    if (s.phase === 'outgoing') {
      sendSignal({ callId: s.callId, to: s.peerId, kind: 'end', reason: 'canceled' });
      endSession('canceled', true);
      return;
    }
    sendSignal({ callId: s.callId, to: s.peerId, kind: 'end', reason: 'hangup' });
    endSession(s.startedAt ? 'completed' : 'canceled');
  }, [endSession, rejectCall, sendSignal]);

  const toggleMute = useCallback(() => {
    const s = sessionRef.current;
    if (!s) return;
    s.muted = !s.muted;
    try {
      s.localStream?.getAudioTracks().forEach((t) => (t.enabled = !s.muted));
      s.relay?.setMuted(s.muted);
    } catch {
      // ignore
    }
    sync();
  }, [sync]);

  return { call, startCall, acceptCall, rejectCall, hangUp, toggleMute };
}
