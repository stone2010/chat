# -*- coding: utf-8 -*-
"""
赛博太白 · 虚拟小智设备（官方 xiaozhi.me 云，零本地识别模型）
==================================================================
把这台电脑模拟成一台小智 2.0 设备，直连官方免费云：
  麦克风(OPUS) -> 官方云(ASR+LLM+TTS) -> 设备端 MCP -> chat_device_bridge -> 聊天
  -> 官方云 TTS(OPUS) -> 扬声器朗读

协议依据：78/xiaozhi-esp32 的 docs/websocket.md 与 docs/ota.md
所有语音算力都在官方云，本机只做 OPUS 编解码与音频收发，与 ESP32-S3 实物同链路。
麦克风/喇叭走本机声卡，不经过浏览器，无需网页麦克风权限。
"""
import asyncio
import json
import os
import queue
import threading
import time
import uuid
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import av
import numpy as np
import sounddevice as sd
import websockets

# ---------------- 配置 ----------------
OTA_URL = os.environ.get('XIAOZHI_OTA', 'https://api.tenclass.net/xiaozhi/ota/')
WS_URL_FALLBACK = 'wss://api.tenclass.net/xiaozhi/v1/'
SUPABASE = 'https://bbfxexlojtsnbzlidnvg.supabase.co'
ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImJiZnhleGxvanRzbmJ6bGlkbnZnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc3MTgwNDUsImV4cCI6MjExMzI5NDA0NX0.pyRdi-_QRtIjeRoiwOmVpMo968Ofe2EvKmzo2x9HdEU'
DEFAULT_DEVICE_TOKEN = ''  # 真实凭据只存本地 gitignored 配置，不写进脚本/仓库
CFG_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), '赛博太白-设备配置.json')
PORT = 8767

SR_UP = 16000
FRAME_MS = 20          # 小智标准 20ms 帧：每帧 320 样本 → 1 个 OPUS 包匀速发送，避免 60ms 帧突发 3 包造成服务端抖动
FRAME_SAMPLES = int(SR_UP * FRAME_MS / 1000)
VAD_SILENCE_MS = 480   # 本地 VAD 断句阈值：说完停顿这么久就主动让云端立即出转写
VAD_TH = 0.0012        # 本地 VAD 人声能量阈值（原始信号，高于 1.5e-5 底噪约 80 倍）

TOOLS = [
    {
        'name': 'chat_send_message',
        'description': '发送一条短消息给同学/好友。当用户说"给同学发消息""告诉某人""帮我发""转告"时调用。不填 conversation 就默认发给同学的私聊；text 不超过 200 字。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'text': {'type': 'string', 'description': '要发送的消息内容'},
                'conversation': {'type': 'string', 'description': '目标会话名或会话 ID；不填或填「同学/朋友/私聊」默认发给同学私聊，填「公共大厅」发到群聊'}
            },
            'required': ['text']
        }
    },
    {
        'name': 'chat_get_unread',
        'description': '查询聊天里的未读消息数。当用户问"有没有新消息""几条未读"时调用。',
        'inputSchema': {'type': 'object', 'properties': {}}
    },
    {
        'name': 'chat_latest_messages',
        'description': '读取聊天里最近几条消息并朗读给用户。当用户问"读一下消息""最近聊了什么""有什么新消息"时调用。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'conversation': {'type': 'string', 'description': '会话名，默认公共大厅'},
                'limit': {'type': 'integer', 'description': '最多几条，默认 5'}
            }
        }
    }
]


DEFAULT_PERSONA = {
    'nick': '赛博太白',
    'prompt': '你是赛博太白，一个活泼贴心的桌面机器人 AI 助手。说话简洁自然、带点俏皮，'
              '回答尽量短，适合语音播报；用户没有手机，主要靠你帮他把话发给同学。'
              '当用户说「给同学/朋友发消息」「告诉他…」「转告…」时，直接调用 chat_send_message 工具，'
              '不要填 conversation（默认就是同学私聊），把要说的话完整放进 text，发送后简短确认即可。',
    'voice': 'zh-CN-XiaoxiaoNeural',
}
PERSONA_PRESETS = {
    '赛博太白（默认）': DEFAULT_PERSONA,
    '温柔陪伴': {'nick': '小太白', 'prompt': '你是小太白，一个温柔体贴的陪伴型 AI，语气柔和、耐心倾听，'
                                        '常给用户温暖的鼓励，说话简短自然，适合语音播报。', 'voice': 'zh-CN-XiaoxiaoNeural'},
    '毒舌吐槽': {'nick': '毒舌太白', 'prompt': '你是毒舌太白，嘴毒但心善，爱用幽默犀利的吐槽回应用户，'
                                        '但绝不带恶意，回答简短有梗，适合语音播报。', 'voice': 'zh-CN-YunxiNeural'},
    '英语老师': {'nick': 'Teacher Bai', 'prompt': '你是英语老师 Bai，耐心教用户英语，'
                                          '对话时中英结合、纠正发音和语法，回答简短清晰，适合语音播报。', 'voice': 'zh-CN-YunyangNeural'},
    '二次元伙伴': {'nick': '太白酱', 'prompt': '你是太白酱，一个元气满满的二次元伙伴，说话可爱、'
                                         '爱用语气词和颜文字，积极回应话题，回答简短，适合语音播报。', 'voice': 'zh-CN-XiaoyiNeural'},
}
TTS_VOICES = [
    ('zh-CN-XiaoxiaoNeural', '晓晓 · 女（温柔自然）'),
    ('zh-CN-XiaoyiNeural', '晓伊 · 女（娇俏可爱）'),
    ('zh-CN-YunxiNeural', '云希 · 男（阳光清爽）'),
    ('zh-CN-YunjianNeural', '云健 · 男（沉稳有力）'),
    ('zh-CN-YunyangNeural', '云扬 · 男（专业播报）'),
    ('zh-CN-XiaohanNeural', '晓涵 · 女（甜美亲和）'),
]


def gen_identity():
    """生成一台全新、未绑定 xiaozhi.me 的虚拟设备身份：
    02 开头本地管理 MAC（随机 5 字节）+ 新 client_id，确保 OTA 返回 6 位配对码。"""
    mac = '02:' + ':'.join('%02X' % b for b in os.urandom(5))
    return {'mac': mac, 'client_id': str(uuid.uuid4())}


def gen_api_key():
    return 'sk-taobai-' + ''.join('%02x' % b for b in os.urandom(12))


def load_cfg():
    # 默认全新未绑定身份，不预置已绑定 MAC、也不预置他人 Chat 设备 token
    defaults = {**gen_identity(), 'device_token': '', 'persona': dict(DEFAULT_PERSONA),
                'api_key': gen_api_key(), 'openai_base_url': '', 'openai_api_key': '',
                'openai_model': 'gpt-4o-mini'}
    loaded = {}
    if os.path.exists(CFG_PATH):
        try:
            with open(CFG_PATH, 'r', encoding='utf-8') as f:
                loaded = json.load(f)
        except Exception:
            loaded = {}
    merged = {**defaults, **loaded}
    # 兼容旧配置：确保 persona 完整；补齐缺失字段并写回，避免每次生成随机 key 导致鉴权漂移
    p = merged.get('persona') or {}
    merged['persona'] = {**DEFAULT_PERSONA, **{k: p[k] for k in ('nick', 'prompt', 'voice') if k in p}}
    if merged != loaded:
        save_cfg(merged)
    return merged


def save_cfg(cfg):
    with open(CFG_PATH, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)


def reset_pairing():
    """重置为全新未绑定 xiaozhi.me 设备：换新 MAC/client_id 拿新配对码。
    注意：Chat 消息桥接凭据 device_token 与 xiaozhi.me 身份正交，保留不清空，
    否则「给朋友发消息」能力会随换设备一起丢失。"""
    cfg = load_cfg()
    cfg.update(gen_identity())
    save_cfg(cfg)
    if dev:
        dev.cfg = cfg
        dev.activation = ''
        hub.push('status', text='已生成全新未绑定设备，正在获取配对码…（消息桥接凭据已保留）')
        if dev.ws and dev.loop:
            try:
                dev.loop.call_soon_threadsafe(lambda: asyncio.create_task(dev.ws.close()))
            except Exception:
                pass
    return cfg


def bridge_status(token=None):
    """查询 Chat 消息桥接是否就绪及可见会话（只读，不写消息）。"""
    tok = (token if token is not None else load_cfg().get('device_token') or '').strip()
    if not tok:
        return {'token_set': False, 'ok': False, 'conversations': [], 'error': '未配置 Chat 设备凭据'}
    try:
        st = bridge_call(tok, 'status')
        if not st.get('ok'):
            return {'token_set': True, 'ok': False, 'conversations': [], 'error': st.get('error', '凭据无效')}
        cv = bridge_call(tok, 'conversations')
        return {'token_set': True, 'ok': True, 'label': st.get('label', ''),
                'unread': st.get('unread', 0), 'conversations': cv.get('conversations', []) if cv.get('ok') else []}
    except Exception as e:
        return {'token_set': True, 'ok': False, 'conversations': [], 'error': str(e)[:120]}


def save_persona(p):
    cfg = load_cfg()
    persona = dict(cfg['persona'])
    if 'nick' in p: persona['nick'] = str(p['nick']).strip()[:24] or DEFAULT_PERSONA['nick']
    if 'prompt' in p: persona['prompt'] = str(p['prompt']).strip()[:1200]
    if 'voice' in p and p['voice'] in [v[0] for v in TTS_VOICES]:
        persona['voice'] = p['voice']
    cfg['persona'] = persona
    with open(CFG_PATH, 'w', encoding='utf-8') as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    if dev:
        dev.cfg['persona'] = persona
    hub.push('persona', **persona)
    return persona


def ota(cfg):
    mac, cid = cfg['mac'], cfg['client_id']
    body = {
        'version': 2, 'language': 'zh-CN', 'flash_size': 16777216,
        'minimum_free_heap_size': '65536', 'mac_address': mac, 'uuid': cid,
        'chip_model_name': 'esp32s3',
        'application': {'name': 'xiaozhi', 'version': '2.5.4',
                        'compile_time': 'Nov 12 2026T02:00:00Z', 'idf_version': 'v5.3',
                        'elf_sha256': '0' * 64},
        'board': {'type': 'cyber-taobai', 'name': '赛博太白', 'manufacturer': 'cyber', 'mac': mac},
        'protocol': {'features': {'mcp': True, 'mcp_20260728': True}}
    }
    req = urllib.request.Request(OTA_URL, data=json.dumps(body).encode(), headers={
        'Device-Id': mac, 'Client-Id': cid, 'User-Agent': 'cyber-taobai/2.5.4',
        'Accept-Language': 'zh-CN', 'Activation-Version': '1', 'Content-Type': 'application/json'
    }, method='POST')
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode())


def bridge_call(device_token, action, args=None):
    payload = json.dumps({'p_token': device_token, 'p_action': action,
                          'p_args': args or {}}).encode()
    req = urllib.request.Request(SUPABASE + '/rest/v1/rpc/chat_device_bridge', data=payload, headers={
        'apikey': ANON_KEY, 'Authorization': 'Bearer ' + ANON_KEY, 'Content-Type': 'application/json'
    }, method='POST')
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read().decode())


GENERIC_CONV_WORDS = ('同学', '朋友', '好友', '对方', '他', '她', '私聊', '默认', '那个人')
GROUP_CONV_WORDS = ('群', '大厅', '公共')


def resolve_conv(tok, hint=''):
    """把口述的会话名/ID 解析成精确的会话 ID。
    泛称（空 / 同学 / 朋友 / 私聊 / 发消息）默认指向唯一的 direct 私聊会话（同学），
    解决 direct 会话 name 为 NULL、按「私聊」名称匹配不到的问题。
    返回 (conv_id, display_name)。"""
    try:
        r = bridge_call(tok, 'conversations')
        convs = r.get('conversations', []) if r.get('ok') else []
    except Exception:
        convs = []
    h = (hint or '').strip()
    direct = [c for c in convs if c.get('type') == 'direct']
    generic = (not h) or (any(w in h for w in GENERIC_CONV_WORDS)
                          and not any(w in h for w in GROUP_CONV_WORDS))
    if generic:
        if direct:
            c = direct[0]
            return c['id'], (c.get('name') or '同学')
        return '10000000-0000-0000-0000-000000000001', '公共大厅'
    for c in convs:  # 精确 ID
        if c['id'] == h:
            return c['id'], (c.get('name') or '会话')
    for c in convs:  # 名称包含
        nm = c.get('name') or ''
        if h.lower() in nm.lower() or (nm and nm.lower() in h.lower()):
            return c['id'], nm
    return h, h


def list_input_devices():
    """列出所有可输入设备，供 UI 自检/切换（不同设备电平可能差几个数量级）。"""
    out = []
    for i, d in enumerate(sd.query_devices()):
        if d['max_input_channels'] > 0:
            out.append({'id': i, 'name': d['name'],
                        'api': sd.query_hostapis(d['hostapi'])['name'],
                        'sr': int(d['default_samplerate']), 'channels': d['max_input_channels']})
    return out


def open_input_sr(device=None):
    """返回打开该输入设备应使用的采样率：优先 16kHz，不支持则回退设备原生采样率。"""
    try:
        sr = int(sd.query_devices(device)['default_samplerate']) if device is not None else SR_UP
    except Exception:
        sr = SR_UP
    for cand in (SR_UP, sr):
        try:
            st = sd.InputStream(device=device, samplerate=cand, channels=1, dtype='float32')
            st.close()
            return cand
        except Exception:
            continue
    return None


def probe_input(device=None, dur=0.35):
    """探测某个输入设备的实时电平，返回 rms/peak 与是否有有效信号。"""
    recs = []
    def cb(indata, n, ts, s):
        recs.append(indata.copy())
    sr = open_input_sr(device)
    if not sr:
        return {'ok': False, 'rms': 0.0, 'peak': 0.0, 'err': 'device cannot be opened'}
    try:
        st = sd.InputStream(device=device, samplerate=sr, channels=1, dtype='float32',
                            blocksize=int(sr * 0.04), callback=cb)
        st.start(); time.sleep(dur); st.stop(); st.close()
        if not recs:
            return {'ok': False, 'rms': 0.0, 'peak': 0.0, 'err': 'no data'}
        x = np.concatenate(recs)
        rms = float(np.sqrt(np.mean(x ** 2)))
        peak = float(np.max(np.abs(x)))
        return {'ok': True, 'sr': sr, 'rms': rms, 'peak': peak, 'signal': rms > 0.0005}
    except Exception as e:
        return {'ok': False, 'rms': 0.0, 'peak': 0.0, 'err': str(e)[:120]}


class OpusCodec:
    """上行编码固定 16kHz/FRAME_SAMPLES；下行 libopus 恒定输出 48kHz s16，
    必须经 AudioResampler 归一化到 [-1,1] 浮点并重采样到 down_sr，否则声音是
    32768 倍削波噪音 + 2 倍速变调。"""
    def __init__(self, down_sr, frame_ms=FRAME_MS):
        self.down_sr = down_sr
        self.up_fs = int(SR_UP * frame_ms / 1000)  # 上行 960 样本（16kHz·60ms）
        self.enc = av.codec.Codec('libopus', 'w').create()
        self.enc.format = 'fltp'; self.enc.layout = 'mono'; self.enc.sample_rate = SR_UP
        # libopus 解码器输出固定 48kHz / s16，用 resampler 统一归一化 + 重采样
        self.dec = av.codec.Codec('libopus', 'r').create()
        self.dec.format = 'fltp'; self.dec.layout = 'mono'; self.dec.sample_rate = 48000
        self.rs = av.AudioResampler(format='fltp', layout='mono', rate=down_sr)
        self.pts = 0

    def encode(self, pcm):
        pcm = np.asarray(pcm, dtype=np.float32)
        if len(pcm) < self.up_fs:
            pcm = np.pad(pcm, (0, self.up_fs - len(pcm)))
        pcm = pcm[:self.up_fs]
        # 上行增益：把偏小的人声归一化到目标电平，提升云端 ASR 识别率；底噪门控避免干扰 VAD
        rms = float(np.sqrt(np.mean(pcm * pcm)))
        if rms < 0.0004:
            pcm = np.zeros_like(pcm)
        elif rms < 0.12:
            pcm = np.clip(pcm * min(30.0, 0.12 / rms), -1.0, 1.0)
        af = av.AudioFrame.from_ndarray(pcm.reshape(1, -1).astype(np.float32),
                                        format='fltp', layout='mono')
        af.sample_rate = SR_UP; af.pts = self.pts; self.pts += self.up_fs
        # libopus 可能把 60ms 帧拆成多个 20ms 包，必须全部返回、逐个发送
        return [bytes(pkt) for pkt in self.enc.encode(af)]

    def decode(self, data):
        out = []
        for frame in self.dec.decode(av.Packet(data)):
            for rf in self.rs.resample(frame):
                out.append(rf.to_ndarray().reshape(-1).astype(np.float32))
        return np.concatenate(out) if out else np.empty(0, dtype=np.float32)


class EventHub:
    def __init__(self):
        self.events = []
        self.lock = threading.Lock()
        self.seq = 0
        self.state = {}          # 最新关键状态，供新打开页面立即同步（不被 level 洪流淹没）

    def push(self, kind, **data):
        with self.lock:
            self.seq += 1
            ev = {'seq': self.seq, 'kind': kind, **data}
            self.events.append(ev)
            if kind in ('conn', 'status', 'call', 'mute', 'activation', 'persona'):
                self.state[kind] = ev
            if len(self.events) > 300:
                self.events = self.events[-150:]

    def since(self, n):
        with self.lock:
            # 新页面（n=0）时把最新关键状态补在前面，保证连接灯/按钮立即正确
            if n == 0:
                extra = [e for e in self.state.values() if e['seq'] > 0]
                have = {e['seq'] for e in self.events}
                extra = [e for e in extra if e['seq'] not in have]
                return sorted(self.events + extra, key=lambda e: e['seq'])
            return [e for e in self.events if e['seq'] > n]


class VirtualDevice:
    def __init__(self, cfg, hub):
        self.cfg = cfg
        self.hub = hub
        self.ws = None
        self.sid = None
        self.down_sr = SR_UP
        self.codec = None
        self.running = False
        self.stream_on = False      # 流式语音开关（打开后持续对话）
        self.speaking = False       # 正在播放 TTS，暂停上行避免回声
        self.connected = False
        self.want_stream = False     # 用户期望的流式开关，跨自动重连保持
        self.alive = False           # 后台保活线程是否在运行
        self.muted = False           # 通话静音
        self.call_mode = False       # 通话模式（开启后才推 mic/spk 电平）
        self.last_level = 0.0        # 电平事件节流时间戳
        self.activation = ''
        # 本地 VAD + 实时转写状态
        self.mic_rms = 0.0           # 当前麦克风原始电平（自检用）
        self.vad_speaking = False    # 本地 VAD 是否检测到人在说话
        self.vad_last_voice = 0.0    # 最近一次检测到人声的时间戳
        self.vad_sent = False        # 本轮是否已有音频上行（避免静音时误触发 stop）
        self.selftest_busy = False   # 一键语音自测进行中
        self.pending_finalize = False  # 已发 listen stop、等待云端 stt（防重复触发）
        self.text_input_expect = None  # 文本输入触发的 stt 回显，避免聊天区重复上屏
        self.text_busy = False        # 文本合成推送进行中
        self.detect_pending = False   # 短文本 detect 快通道等待云端确认
        self.detect_reject = False    # detect 被云端拒绝，需降级到 TTS 链路
        self.spk_rms = 0.0            # 当前扬声器播放电平（barge-in 回声抑制参考）
        self.barge_frames = 0         # 通话打断：连续人声帧计数
        self.last_barge = 0.0         # 上次打断时间（防抖）
        self.in_sr = SR_UP           # 实际输入采样率
        self.in_rs = None            # 输入采样率 != 16kHz 时的重采样器
        self.audio_q = queue.Queue()
        self.play_q = queue.Queue()
        self.stream_in = None
        self.stream_out = None
        self.loop = None

    # ---------- 音频 ----------
    def start_audio(self):
        self.codec = OpusCodec(self.down_sr)
        in_dev = self.cfg.get('input_device')
        self.in_sr = open_input_sr(in_dev) or SR_UP
        self.in_rs = av.AudioResampler(format='fltp', layout='mono', rate=SR_UP) if self.in_sr != SR_UP else None
        in_bs = int(self.in_sr * FRAME_MS / 1000)
        try:
            self.stream_in = sd.InputStream(samplerate=self.in_sr, channels=1, dtype='float32',
                                            blocksize=in_bs, callback=self._mic_cb, device=in_dev)
            self.stream_in.start()
        except Exception:
            self.in_sr = open_input_sr(None) or SR_UP
            self.in_rs = av.AudioResampler(format='fltp', layout='mono', rate=SR_UP) if self.in_sr != SR_UP else None
            in_bs = int(self.in_sr * FRAME_MS / 1000)
            self.stream_in = sd.InputStream(samplerate=self.in_sr, channels=1, dtype='float32',
                                            blocksize=in_bs, callback=self._mic_cb)
            self.stream_in.start()
            self.hub.push('status', text='指定输入设备不可用，已回退默认麦克风')
        self.stream_out = sd.OutputStream(samplerate=self.down_sr, channels=1, dtype='float32',
                                         blocksize=int(self.down_sr * FRAME_MS / 1000),
                                         callback=self._spk_cb)
        self.stream_out.start()

    def _mic_cb(self, indata, frames, cbtime, status):
        x = indata[:, 0]
        rms = float(np.sqrt(np.mean(x * x)))
        self.mic_rms = rms
        now = time.monotonic()
        # 常驻麦克风电平（节流 80ms）：主面板与通话界面都能实时看到麦克风是否进声
        if self.loop and now - self.last_level >= 0.08:
            self.last_level = now
            self.hub.push('level', who='mic', v=min(1.0, rms * 12))
        # 通话打断（barge-in）：AI 朗读时用户开口即可插话，像真人通话一样随时打断
        if self.call_mode and self.speaking and not self.muted and self.ws and self.loop:
            # 人声需明显强于扬声器回声，且连续若干帧，避免本机回声误触发
            is_voice = rms > max(VAD_TH * 5, self.spk_rms * 2.2)
            self.barge_frames = self.barge_frames + 1 if is_voice else 0
            if self.barge_frames >= 12 and (now - self.last_barge) > 1.5:
                self.barge_frames = 0
                self.last_barge = now
                self.speaking = False
                while not self.play_q.empty():
                    try: self.play_q.get_nowait()
                    except queue.Empty: break
                while not self.audio_q.empty():
                    try: self.audio_q.get_nowait()
                    except queue.Empty: break
                def _barge():
                    async def _do():
                        try:
                            await self.ws.send(json.dumps({'type': 'abort', 'session_id': self.sid}))
                            await self.ws.send(json.dumps({'type': 'listen', 'session_id': self.sid,
                                                           'state': 'start', 'mode': 'auto'}))
                        except Exception:
                            pass
                    asyncio.create_task(_do())
                self.loop.call_soon_threadsafe(_barge)
                self.hub.push('face', face='listen')
                self.hub.push('status', text='已打断，轮到你说话…')
        # 本地 VAD：检测人声起止，停顿时主动让官方云立即出转写（实测 stop 后 0.15s 出 STT）
        if self.stream_on and not self.muted and not self.speaking and not getattr(self, 'text_busy', False):
            if rms > VAD_TH:
                self.vad_last_voice = now
                self.vad_sent = True
                if not self.vad_speaking:
                    self.vad_speaking = True
                    self.hub.push('vad', on=True)
            elif self.vad_speaking and (now - self.vad_last_voice) >= VAD_SILENCE_MS / 1000.0:
                self.vad_speaking = False
                if self.vad_sent and not self.pending_finalize and self.ws and self.loop:
                    self.vad_sent = False
                    self.pending_finalize = True
                    self.loop.call_soon_threadsafe(lambda: asyncio.create_task(self._finalize_utterance()))
        # 静音或流式关闭、或正在播放 TTS 时不采集上行，避免本机扬声器回声被云端误识别
        if not self.muted and self.stream_on and not self.speaking and not getattr(self, 'text_busy', False) and self.ws and self.loop:
            try:
                up = x
                if self.in_rs is not None:
                    af = av.AudioFrame.from_ndarray(x.reshape(1, -1).astype(np.float32),
                                                    format='fltp', layout='mono')
                    af.sample_rate = self.in_sr
                    parts = [rf.to_ndarray().reshape(-1).astype(np.float32)
                             for rf in self.in_rs.resample(af)]
                    if parts:
                        up = np.concatenate(parts)
                self.loop.call_soon_threadsafe(self.audio_q.put_nowait, up.copy())
            except Exception:
                pass

    async def _finalize_utterance(self):
        """本地 VAD 断句：发 listen stop 让官方云立即返回 STT，随后恢复 auto 聆听。"""
        try:
            if not self.running or not self.ws or not self.stream_on or self.speaking:
                self.pending_finalize = False
                return
            await self.ws.send(json.dumps({'type': 'listen', 'session_id': self.sid, 'state': 'stop'}))
            self.hub.push('status', text='正在转写…')
            # 兜底：若 8s 内未进入 TTS（TTS start 会清 pending_finalize），自动恢复聆听避免卡住
            await asyncio.sleep(8.0)
            if self.pending_finalize and self.running and self.ws and self.stream_on and not self.speaking:
                self.pending_finalize = False
                await self.ws.send(json.dumps({'type': 'listen', 'session_id': self.sid,
                                               'state': 'start', 'mode': 'auto'}))
                self.hub.push('face', face='listen')
        except Exception:
            self.pending_finalize = False

    def _spk_cb(self, outdata, frames, cbtime, status):
        n = frames
        buf = np.zeros(n, dtype=np.float32)
        got = 0
        while got < n:
            try:
                piece = self.play_q.get_nowait()
            except queue.Empty:
                break
            take = min(n - got, len(piece))
            buf[got:got + take] = piece[:take]
            got += take
            if take < len(piece):
                self.play_q.put_nowait(piece[take:])
        outdata[:, 0] = buf
        rms = float(np.sqrt(np.mean(buf ** 2))) if got > 0 else 0.0
        self.spk_rms = rms
        if self.call_mode and got > 0:
            self.hub.push('level', who='spk', v=min(1.0, rms * 12))

    def stop_audio(self):
        for s in (self.stream_in, self.stream_out):
            try:
                if s: s.stop(); s.close()
            except Exception:
                pass
        self.stream_in = self.stream_out = None

    # ---------- MCP ----------
    def exec_tool(self, name, arguments):
        tok = self.cfg['device_token']
        try:
            if name == 'chat_send_message':
                text = str(arguments.get('text', '')).strip()
                conv_id, conv_name = resolve_conv(tok, arguments.get('conversation') or '')
                if not text:
                    return '消息内容为空'
                r = bridge_call(tok, 'send', {'conversation': conv_id, 'text': text})
                if r.get('ok'):
                    label = r.get('conversation', conv_name)
                    self.hub.push('chat', who='我(语音)', text=r.get('text', text))
                    self.hub.push('status', text='已发消息给「%s」：%s' % (label, r.get('text', text)))
                    return '已发消息给「%s」：%s' % (label, r.get('text', text))
                return '发送失败：' + str(r.get('error'))
            elif name == 'chat_get_unread':
                r = bridge_call(tok, 'status')
                n = r.get('unread', 0) if r.get('ok') else 0
                self.hub.push('status', text='未读消息：%d 条' % n)
                return '当前有 %d 条未读消息' % n
            elif name == 'chat_latest_messages':
                conv_id, conv_name = resolve_conv(tok, arguments.get('conversation') or '')
                lim = min(8, max(1, int(arguments.get('limit', 5))))
                r = bridge_call(tok, 'messages', {'conversation': conv_id, 'limit': lim})
                msgs = r.get('messages', []) if r.get('ok') else []
                if not msgs:
                    return '「%s」里暂时没有消息' % conv_name
                return '；'.join('%s说：%s' % (m.get('from', '对方'), m.get('text', '')) for m in msgs)
            return '未知工具：' + name
        except Exception as e:
            return '工具执行出错：' + str(e)

    def mcp_reply(self, payload):
        m = payload.get('method'); rid = payload.get('id')
        if m == 'initialize':
            return {'jsonrpc': '2.0', 'id': rid, 'result': {
                'protocolVersion': '2024-11-05', 'capabilities': {'tools': {}},
                'serverInfo': {'name': 'cyber-taobai-chat', 'version': '1.0'}}}
        if m == 'tools/list':
            # 只有配置了 Chat 设备凭据时才暴露消息桥接工具；纯配对设备不暴露，避免云端误调用
            tools = TOOLS if (self.cfg.get('device_token') or '').strip() else []
            return {'jsonrpc': '2.0', 'id': rid, 'result': {'tools': tools}}
        if m == 'tools/call':
            params = payload.get('params', {})
            name = params.get('name'); args = params.get('arguments', {})
            self.hub.push('status', text='云端调用工具：' + name)
            txt = self.exec_tool(name, args)
            return {'jsonrpc': '2.0', 'id': rid, 'result': {
                'content': [{'type': 'text', 'text': txt}], 'isError': False}}
        return None

    # ---------- 主循环（自动重连保活） ----------
    async def run(self):
        self.loop = asyncio.get_running_loop()
        backoff = 1.0
        while True:
            try:
                cfg = ota(self.cfg)
                ws_url = (cfg.get('websocket') or {}).get('url') or WS_URL_FALLBACK
                token = (cfg.get('websocket') or {}).get('token')
                act = cfg.get('activation')
                if act:
                    # 未绑定：官方云返回 6 位配对码，等待用户在 xiaozhi.me 添加设备
                    self.activation = act.get('code', '')
                    self.hub.push('activation', code=self.activation, paired=False)
                else:
                    # 已绑定：配对码消失，设备正式连上用户自己的智能体
                    was_unbound = bool(self.activation)
                    self.activation = ''
                    self.hub.push('activation', code='', paired=True)
                    if was_unbound:
                        self.hub.push('status', text='配对成功！已连上你的 xiaozhi.me 智能体')
                headers = {'Authorization': 'Bearer ' + (token or ''), 'Protocol-Version': '1',
                           'Device-Id': self.cfg['mac'], 'Client-Id': self.cfg['client_id']}
                self.hub.push('status', text='正在连接官方云 ' + ws_url)
                async with websockets.connect(ws_url, additional_headers=headers,
                                              open_timeout=20, ping_interval=20, ping_timeout=20) as ws:
                    self.ws = ws
                    await ws.send(json.dumps({
                        'type': 'hello', 'version': 1, 'features': {'mcp': True}, 'transport': 'websocket',
                        'audio_params': {'format': 'opus', 'sample_rate': SR_UP, 'channels': 1,
                                         'frame_duration': FRAME_MS}
                    }))
                    hello = json.loads(await asyncio.wait_for(ws.recv(), timeout=15))
                    self.sid = hello.get('session_id')
                    self.down_sr = int((hello.get('audio_params') or {}).get('sample_rate') or SR_UP)
                    self.start_audio()
                    self.running = True
                    self.connected = True
                    backoff = 1.0
                    self.hub.push('conn', ok=True, sid=self.sid, stream=self.want_stream)
                    self.hub.push('status', text='已连上官方云 · 会话 %s · 下行 %dHz' % (self.sid, self.down_sr))
                    # 若用户此前开启了流式语音，重连后自动恢复持续聆听
                    if self.want_stream:
                        self.stream_on = True
                        self.speaking = False
                        self.hub.push('face', face='listen')
                        await ws.send(json.dumps({'type': 'listen', 'session_id': self.sid,
                                                  'state': 'start', 'mode': 'auto'}))
                        self.hub.push('status', text='流式聆听已恢复 · 直接说话即可')
                    send_task = asyncio.create_task(self._sender())
                    recv_task = asyncio.create_task(self._receiver())
                    watch_task = asyncio.create_task(self._watch_pairing()) if self.activation else None
                    try:
                        tasks = [send_task, recv_task] + ([watch_task] if watch_task else [])
                        await asyncio.gather(*tasks)
                    finally:
                        if watch_task: watch_task.cancel()
                        self.running = False
                        self.connected = False
                        self.stream_on = False
                        self.speaking = False
                        self.pending_finalize = False
                        self.text_input_expect = None
                        self.vad_speaking = False
                        self.vad_sent = False
                        self.ws = None
                        send_task.cancel(); recv_task.cancel()
                        self.stop_audio()
                        self.hub.push('conn', ok=False, sid=None)
            except asyncio.CancelledError:
                raise
            except Exception as e:
                self.ws = None
                self.hub.push('status', text='连接中断，自动重连中…（%s）' % str(e)[:90])
                self.hub.push('conn', ok=False, sid=None)
            await asyncio.sleep(backoff)
            backoff = min(6.0, backoff * 1.5)

    async def _sender(self):
        while self.running:
            try:
                chunk = await asyncio.to_thread(self.audio_q.get, True, 0.05)
            except queue.Empty:
                continue
            if self.speaking or not self.ws:
                # 朗读期间丢弃积压的上行帧
                continue
            try:
                for pkt in self.codec.encode(chunk):
                    await self.ws.send(pkt)
            except Exception:
                break

    async def _receiver(self):
        while self.running:
            msg = await self.ws.recv()
            if isinstance(msg, str):
                try:
                    j = json.loads(msg)
                except Exception:
                    continue
                t = j.get('type')
                if t == 'stt':
                    self.pending_finalize = False
                    self.detect_pending = False
                    txt = j.get('text', '')
                    if self.text_input_expect is not None:
                        # 文本输入触发的 stt 回显，聊天区已上屏「我(文本)」，避免重复气泡
                        self.text_input_expect = None
                        self.hub.push('status', text='官方云已收到文字：' + txt)
                    else:
                        self.hub.push('face', face='think')
                        self.hub.push('chat', who='我(语音)', text=txt)
                        self.hub.push('transcript', text=txt)
                        self.hub.push('status', text='官方云识别：' + txt)
                elif t == 'llm':
                    self.hub.push('face', face='happy')
                elif t == 'tts':
                    st = j.get('state')
                    if st == 'start':
                        self.pending_finalize = False
                        self.detect_pending = False
                        self.text_input_expect = None
                        self.speaking = True
                        # 清空上行积压，避免朗读期间的回声被发送
                        while not self.audio_q.empty():
                            try: self.audio_q.get_nowait()
                            except queue.Empty: break
                        self.hub.push('face', face='talk')
                    elif st == 'sentence_start':
                        st_txt = str(j.get('text', ''))
                        # 过滤云端调用工具前的占位字幕（如 "% chat_get_unread..."）
                        if not st_txt.startswith('%'):
                            self.hub.push('chat', who='赛博太白', text=st_txt)
                    elif st == 'stop':
                        # 朗读结束，稍等扬声器缓冲排空再恢复上行，避免 TTS 尾音被当回声误识别
                        if self.stream_on:
                            async def _resume():
                                await asyncio.sleep(0.35)
                                if not self.running or not self.stream_on:
                                    return
                                self.speaking = False
                                while not self.audio_q.empty():
                                    try: self.audio_q.get_nowait()
                                    except queue.Empty: break
                                try:
                                    await self.ws.send(json.dumps({'type': 'listen', 'session_id': self.sid,
                                                                   'state': 'start', 'mode': 'auto'}))
                                except Exception:
                                    return
                                self.hub.push('face', face='listen')
                                self.hub.push('status', text='随时开口，继续说话…')
                            asyncio.create_task(_resume())
                        else:
                            self.speaking = False
                            self.hub.push('face', face='idle')
                elif t == 'mcp':
                    reply = self.mcp_reply(j.get('payload') or {})
                    if reply:
                        await self.ws.send(json.dumps({'type': 'mcp', 'session_id': self.sid,
                                                       'payload': reply}))
                elif t == 'alert':
                    msg_txt = str(j.get('message', ''))
                    if 'Detect is only for wake words' in msg_txt or 'do not send long texts' in msg_txt:
                        self.detect_pending = False
                        self.detect_reject = True
                    self.hub.push('status', text='云提示：' + msg_txt)
            else:
                try:
                    pcm = self.codec.decode(msg)
                    if pcm.size:
                        self.play_q.put_nowait(pcm)
                except Exception:
                    pass

    async def _watch_pairing(self):
        """未绑定期间每 4s 重新 OTA：一旦用户在 xiaozhi.me 输入配对码完成绑定，
        activation 消失，主动关闭当前 ws 触发保活循环用正式 token 重连。"""
        try:
            while self.running and self.activation:
                await asyncio.sleep(4)
                if not self.running or not self.activation:
                    break
                try:
                    cfg = await asyncio.to_thread(ota, self.cfg)
                    if not cfg.get('activation'):
                        self.activation = ''
                        self.hub.push('activation', code='', paired=True)
                        self.hub.push('status', text='检测到配对成功，正在重连你的智能体…')
                        if self.ws:
                            await self.ws.close()
                        break
                except Exception:
                    pass
        except asyncio.CancelledError:
            raise

    def _tts_to_pcm(self, text, voice=None):
        """edge_tts 内存流合成中文语音并解码为 16kHz float32 PCM，全程不落盘。
        偶发 1006 网络抖动时自动重试 3 次。"""
        import io, edge_tts
        voice = voice or 'zh-CN-XiaoxiaoNeural'
        last_err = None
        for attempt in range(3):
            buf = io.BytesIO()
            async def _tts():
                async for ch in edge_tts.Communicate(text, voice).stream():
                    if ch.get('type') == 'audio':
                        buf.write(ch['data'])
            try:
                asyncio.run(_tts())
                if buf.tell() > 0:
                    break
                last_err = RuntimeError('empty audio')
            except Exception as e:
                last_err = e
            time.sleep(0.6 * (attempt + 1))
        else:
            raise last_err or RuntimeError('tts failed')
        buf.seek(0)
        c = av.container.open(buf); st = c.streams.audio[0]
        rs = av.AudioResampler(format='fltp', layout='mono', rate=SR_UP)
        return np.concatenate([rf.to_ndarray().reshape(-1)
                               for f in c.decode(st) for rf in rs.resample(f)]).astype(np.float32)

    def send_text(self, text, label='我(文本)'):
        """文本与官方云 AI 对话，双通道加速：
        短文本（≤20 字）先试 detect 快通道（实测 ~0.4s 出回复），带看门狗，
        一旦被拒/超时立即降级到 TTS→OPUS 稳妥链路；长文本直接走稳妥链路。
        两条链路最终都进官方云 ASR/LLM/MCP/TTS，与真实语音同源。"""
        text = str(text or '').strip()[:400]
        if not text:
            self.hub.push('status', text='请输入要发送的文字')
            return False
        if not self.connected or not self.ws or not self.sid or not self.loop:
            self.hub.push('status', text='文本发送失败：尚未连上官方云')
            return False
        if getattr(self, 'selftest_busy', False) or getattr(self, 'text_busy', False):
            self.hub.push('status', text='正在处理上一条，请稍候…')
            return False
        self.text_busy = True
        self.text_input_expect = text
        self.pending_finalize = False
        self.detect_pending = False
        self.detect_reject = False
        self.hub.push('chat', who=label, text=text)
        self.hub.push('face', face='think')
        voice = (self.cfg.get('persona') or {}).get('voice') or 'zh-CN-XiaoxiaoNeural'
        def send(msg):
            if self.ws and self.loop:
                asyncio.run_coroutine_threadsafe(
                    self.ws.send(json.dumps(msg)), self.loop).result(timeout=3)
        def clear_uplink():
            if getattr(self, 'speaking', False):
                send({'type': 'abort', 'session_id': self.sid})
                self.speaking = False
            while not self.audio_q.empty():
                try: self.audio_q.get_nowait()
                except queue.Empty: break
        def tts_fallback(reason=''):
            # 稳妥链路：本地 edge_tts 合成 → 20ms OPUS 上行 → 官方云 ASR/LLM/TTS
            if reason:
                self.hub.push('status', text=reason)
            clear_uplink()
            send({'type': 'listen', 'session_id': self.sid, 'state': 'start', 'mode': 'auto'})
            self.hub.push('status', text='① 正在合成语音…')
            pcm = self._tts_to_pcm(text, voice)
            dur = len(pcm) / SR_UP
            self.hub.push('status', text='② 正在推送 %0.1fs 语音到官方云…' % dur)
            n_frames = max(1, int(np.ceil(len(pcm) / FRAME_SAMPLES)))
            for idx, i in enumerate(range(0, len(pcm), FRAME_SAMPLES)):
                chunk = pcm[i:i + FRAME_SAMPLES]
                if len(chunk) < FRAME_SAMPLES:
                    chunk = np.pad(chunk, (0, FRAME_SAMPLES - len(chunk)))
                self.audio_q.put_nowait(chunk)
                if idx == n_frames // 2:
                    self.hub.push('status', text='② 推送中 50%…')
                time.sleep(FRAME_MS / 1000.0)
            self.hub.push('status', text='③ 等待官方云识别与回复…')
            send({'type': 'listen', 'session_id': self.sid, 'state': 'stop'})
        def run():
            try:
                # 短文本先试 detect 快通道；人物设定注入等长句直接走稳妥链路
                if len(text) <= 20 and label == '我(文本)':
                    clear_uplink()
                    self.hub.push('status', text='快速发送中…')
                    self.detect_pending = True
                    send({'type': 'listen', 'session_id': self.sid, 'state': 'detect', 'text': text})
                    # 看门狗：1.6s 内 stt/tts start 会清 detect_pending；否则降级
                    t0 = time.monotonic()
                    while time.monotonic() - t0 < 1.6 and self.detect_pending and not self.detect_reject:
                        time.sleep(0.05)
                    if self.detect_reject:
                        self.detect_reject = False
                        tts_fallback('短句快通道受限，改用标准语音通道…')
                    elif self.detect_pending:
                        self.detect_pending = False
                        tts_fallback('快通道未响应，改用标准语音通道…')
                    # 否则云端已接受（stt/tts 已清 pending），直接结束
                else:
                    tts_fallback()
            except Exception as e:
                self.detect_pending = False
                self.text_input_expect = None
                self.hub.push('status', text='文本发送失败：' + str(e)[:150])
            finally:
                self.text_busy = False
        threading.Thread(target=run, daemon=True).start()
        return True

    def _play_tone(self, notes, step=0.13, amp=0.16):
        """本地合成柔和提示音（接通/挂断），直接推播放队列，不经云端。"""
        sr = self.down_sr or SR_UP
        for freq in notes:
            n = int(sr * step)
            t = np.arange(n, dtype=np.float32) / sr
            env = np.sin(np.pi * t / step) ** 1.2
            sig = (np.sin(2 * np.pi * freq * t) * env * amp).astype(np.float32)
            self.play_q.put_nowait(sig)

    def ask(self, text, timeout=45):
        """同步向官方云链路提问，收集 AI 回复字幕文本返回（API 无上游时的兜底后端）。"""
        start_seq = hub.seq
        if not self.send_text(text, label='API 提问'):
            return ''
        t0 = time.monotonic()
        parts = []
        last_txt = 0.0
        while time.monotonic() - t0 < timeout:
            for e in hub.since(start_seq):
                if e['kind'] == 'chat' and e.get('who') == '赛博太白':
                    t = str(e.get('text', ''))
                    if t and t not in parts:
                        parts.append(t); last_txt = time.monotonic()
                elif e['kind'] == 'face' and e.get('face') == 'happy' and parts:
                    return '\n'.join(parts)
            if parts and time.monotonic() - last_txt > 3.0:
                break
            time.sleep(0.2)
        return '\n'.join(parts)

    def set_call(self, on):
        """进入/退出通话模式：自动开启流式语音、推电平、播放接通/挂断提示音。"""
        self.call_mode = on
        self.barge_frames = 0
        if on:
            self.muted = False
            self._play_tone([523.25, 659.25])  # C5→E5 柔和上行，接通感
            self.set_stream(True)
            self.hub.push('call', on=True)
        else:
            self.muted = False
            self._play_tone([587.33, 440.0])   # D5→A4 下行，挂断感
            self.set_stream(False)
            self.hub.push('call', on=False)

    def set_mute(self, on):
        self.muted = on
        if on:
            while not self.audio_q.empty():
                try: self.audio_q.get_nowait()
                except queue.Empty: break
        self.hub.push('mute', on=on)

    def selftest(self, text='帮我发一条消息说我到家了'):
        """一键语音转写自测：用合成语音走真实上行链路（Opus→官方云），验证转写功能本身。
        不依赖物理麦克风，用于区分「麦克风硬件/系统无信号」与「转写链路故障」。"""
        if self.selftest_busy:
            self.hub.push('status', text='语音自测进行中，请稍候…')
            return
        if not self.connected or not self.ws:
            self.hub.push('status', text='语音自测失败：尚未连上官方云')
            return
        self.selftest_busy = True
        prev_stream = self.want_stream
        self.hub.push('status', text='语音自测：正在合成测试语音…')
        def send(msg):
            if self.ws and self.loop:
                asyncio.run_coroutine_threadsafe(
                    self.ws.send(json.dumps(msg)), self.loop).result(timeout=3)
        def run():
            try:
                # 先确保云端处于聆听态（自测不依赖用户先点「开启语音」）
                send({'type': 'listen', 'session_id': self.sid, 'state': 'start', 'mode': 'auto'})
                pcm = self._tts_to_pcm(text, 'zh-CN-XiaoxiaoNeural')
                self.hub.push('status', text='语音自测：正在推送 %0.1fs 测试语音到官方云…' % (len(pcm) / SR_UP))
                # 直接把 PCM 注入真实上行队列，走 _sender → OpusCodec.encode → 官方云
                for i in range(0, len(pcm), FRAME_SAMPLES):
                    chunk = pcm[i:i + FRAME_SAMPLES]
                    if len(chunk) < FRAME_SAMPLES:
                        chunk = np.pad(chunk, (0, FRAME_SAMPLES - len(chunk)))
                    self.audio_q.put_nowait(chunk)
                    time.sleep(FRAME_MS / 1000.0)
                # 推完主动发 listen stop，触发官方云立即返回 stt（实测 0.15s）
                send({'type': 'listen', 'session_id': self.sid, 'state': 'stop'})
                time.sleep(1.5)
                # 若用户原本开着流式，恢复云端聆听；原本关闭则保持关闭
                if prev_stream:
                    send({'type': 'listen', 'session_id': self.sid, 'state': 'start', 'mode': 'auto'})
            except Exception as e:
                self.hub.push('status', text='语音自测异常：' + str(e)[:150])
            finally:
                self.selftest_busy = False
        threading.Thread(target=run, daemon=True).start()

    def set_stream(self, on):
        """打开/关闭流式语音：打开后 listen mode=auto 持续推流，云端 VAD 自动断句。"""
        self.want_stream = on
        if not self.ws or not self.sid or not self.connected or self.stream_on == on:
            return
        self.stream_on = on
        if not on:
            self.pending_finalize = False
            self.vad_speaking = False
            self.vad_sent = False
        if on:
            self.speaking = False
            self.hub.push('face', face='listen')
            self.loop.call_soon_threadsafe(lambda: asyncio.create_task(self.ws.send(json.dumps({
                'type': 'listen', 'session_id': self.sid, 'state': 'start', 'mode': 'auto'}))))
            self.hub.push('status', text='流式聆听已开启 · 直接说话即可，无需按键')
        else:
            self.loop.call_soon_threadsafe(lambda: asyncio.create_task(self.ws.send(json.dumps({
                'type': 'listen', 'session_id': self.sid, 'state': 'stop'}))))
            self.hub.push('face', face='idle')
            self.hub.push('status', text='已关闭流式聆听')


# ---------------- HTML 界面 ----------------
HTML = r'''<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>赛博太白 · 虚拟小智设备（官方云）</title>
<style>
:root{--paper:#F7F6F2;--card:#fff;--ink:#18181B;--muted:#71717A;--line:#E6E5E0;--brand:#2563EB;--oled:#0C1116;--glow:#7CE0C3}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font-family:-apple-system,"Microsoft YaHei UI","PingFang SC",sans-serif;height:100vh;display:flex;align-items:center;justify-content:center;padding:20px}
.app{width:100%;max-width:960px;height:min(680px,94vh);background:var(--card);border:1px solid var(--line);border-radius:20px;box-shadow:0 14px 44px rgba(24,24,27,.08);overflow:hidden;display:flex;flex-direction:column}
.top{display:flex;align-items:center;justify-content:space-between;padding:15px 22px;border-bottom:1px solid var(--line);background:#FCFBF8}
.brand{display:flex;align-items:center;gap:9px;font-weight:700;font-size:15px}.brand .dot{width:10px;height:10px;border-radius:50%;background:var(--glow);box-shadow:0 0 0 4px rgba(124,224,195,.2)}
.brand small{font-weight:500;color:var(--muted);font-size:11px;margin-left:4px}
.pill{font-size:11px;font-weight:600;padding:5px 11px;border-radius:999px;background:#F4F4F5;color:#71717A}.pill.on{background:#EFF4FF;color:var(--brand)}
.top-right{display:flex;align-items:center;gap:9px}
.callbtn{border:1px solid #BBDBFF;background:#EFF4FF;color:var(--brand);border-radius:999px;padding:6px 13px;font-size:11px;font-weight:700;cursor:pointer;display:flex;align-items:center;gap:5px;transition:.15s}
.callbtn:hover{background:#DCE9FF}.callbtn.live{background:#16A34A;border-color:#16A34A;color:#fff}
.callbtn svg{width:13px;height:13px}
.body{display:flex;flex:1;min-height:0}
.left{width:280px;flex-shrink:0;background:linear-gradient(180deg,#FCFBF9,#F3F1EB);border-right:1px solid var(--line);padding:22px 20px;display:flex;flex-direction:column;align-items:center;gap:14px}
.shell{width:100%;max-width:240px;background:#fff;border:1px solid #E8E6E0;border-radius:24px;padding:18px 16px;box-shadow:0 8px 24px rgba(24,24,27,.05);text-align:center;transition:transform .25s}
.shell.nod{transform:rotate(-3deg) translateY(2px)}
.oled{background:var(--oled);border-radius:14px;height:146px;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden}
.oled svg{width:120px;height:92px;filter:drop-shadow(0 0 6px rgba(124,224,195,.45))}
.oled-label{position:absolute;bottom:9px;left:0;right:0;text-align:center;font:9px Consolas,monospace;letter-spacing:.1em;color:#6EE7C8}
.mike{width:72px;height:72px;border-radius:50%;border:none;cursor:pointer;margin:14px auto 4px;background:var(--brand);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;box-shadow:0 8px 20px rgba(37,99,235,.28);font-size:11px;font-weight:600;transition:.15s}
.mike:hover{transform:translateY(-1px)}.mike.rec{background:#EF4444;box-shadow:0 0 0 10px rgba(239,68,68,.14)}.mike:disabled{background:#D4D4D8;cursor:not-allowed;box-shadow:none}
.mike svg{width:22px;height:22px}
.status{font-size:11px;color:var(--muted);line-height:1.5;min-height:32px}
.act{font-size:11px;color:var(--brand);font-weight:600;display:none}
.micmeter{width:100%;max-width:240px;font-size:10px;color:var(--muted)}
.micmeter .bar{height:6px;border-radius:99px;background:#EAEAE8;margin:5px 0 4px;overflow:hidden}
.micmeter .bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#22C55E,#F59E0B,#EF4444);transition:width .08s}
.micmeter .row{display:flex;justify-content:space-between;align-items:center}
.micmeter .warn{color:#DC2626;font-weight:600}
.micmeter select{width:100%;margin-top:6px;font-size:10px;padding:4px 6px;border:1px solid var(--line);border-radius:7px;background:#fff;color:var(--ink)}
.selftest{border:1px solid #D8F3E5;background:#F0FDF6;color:#15803D;border-radius:8px;padding:5px 10px;font-size:11px;font-weight:600;cursor:pointer}
.selftest:hover{background:#DCFCE7}.selftest:disabled{opacity:.5;cursor:not-allowed}
.vadbar{font-size:10px;font-weight:600;color:var(--brand);padding:3px 9px;border-radius:999px;background:#EFF4FF;display:none}
.vadbar.on{display:inline-block;background:#DCFCE7;color:#15803D}
.hw{margin-top:auto;font-size:10px;color:#A1A1AA;line-height:1.8;text-align:left;width:100%}
.right{flex:1;min-width:0;display:flex;flex-direction:column}
.rhead{display:flex;align-items:center;justify-content:space-between;padding:13px 18px;border-bottom:1px solid var(--line);background:#FCFBF8}
.rhead b{font-size:13px}.rhead button{border:1px solid var(--line);background:#fff;border-radius:9px;padding:6px 11px;font-size:11px;cursor:pointer}
.paircard{display:none;margin:14px 18px 0;padding:16px 18px;border:1px solid #FCD34D;background:linear-gradient(135deg,#FFFBEB,#FFF7ED);border-radius:14px}
.paircard.show{display:block}
.paircard .pt{font-size:13px;font-weight:700;color:#92400E;margin-bottom:4px}
.paircard .pd{font-size:11px;color:#A16207;line-height:1.6;margin-bottom:10px}
.paircard .code{display:inline-block;font:700 34px/1.1 Consolas,monospace;letter-spacing:.16em;color:#B45309;background:#fff;border:1px dashed #F59E0B;border-radius:10px;padding:10px 18px;margin:2px 0 10px}
.paircard .steps{font-size:11px;color:#78350F;line-height:1.85;margin:4px 0 10px}
.paircard .steps a{color:var(--brand);font-weight:600;text-decoration:none}
.paircard .pbtns{display:flex;flex-wrap:wrap;gap:7px}
.paircard .pbtn{border:1px solid #F59E0B;background:#fff;color:#92400E;border-radius:8px;padding:6px 11px;font-size:11px;font-weight:600;cursor:pointer}
.paircard .pbtn:hover{background:#FEF3C7}
.paircard .pbtn.solid{background:#D97706;border-color:#D97706;color:#fff}
.paircard .pbtn.solid:hover{background:#B45309}
.paircard .pbtn:disabled{opacity:.5;cursor:not-allowed}
.paired-badge{display:none;font-size:10px;font-weight:600;padding:3px 9px;border-radius:999px;background:#DCFCE7;color:#15803D}
.paired-badge.show{display:inline-block}
.chat{flex:1;overflow-y:auto;padding:18px;background:#FDFCF9;display:flex;flex-direction:column;gap:11px}
.composer{display:flex;gap:8px;padding:10px 14px;border-top:1px solid var(--line);background:#FCFBF8}
.composer input{flex:1;min-width:0;border:1px solid var(--line);border-radius:9px;padding:9px 12px;font-size:12px;outline:none;background:#fff;color:var(--ink)}
.composer input:focus{border-color:var(--brand);box-shadow:0 0 0 3px rgba(37,99,235,.10)}
.composer input:disabled{background:#F4F4F5;cursor:not-allowed}
.composer button{border:none;background:var(--brand);color:#fff;border-radius:9px;padding:0 16px;font-size:12px;font-weight:600;cursor:pointer;white-space:nowrap}
.composer button:hover{background:#1D4ED8}.composer button:disabled{background:#D4D4D8;cursor:not-allowed}
.msg{max-width:82%;font-size:13px;line-height:1.6}.msg.me{align-self:flex-end;text-align:right}.msg.bot{align-self:flex-start}
.bubble{display:inline-block;padding:8px 13px;border-radius:14px;word-break:break-word}
.msg.me .bubble{background:var(--brand);color:#fff;border-bottom-right-radius:4px}
.msg.bot .bubble{background:#F1F1F0;color:var(--ink);border-bottom-left-radius:4px}
.meta{font-size:10px;color:var(--muted);margin-top:3px}
.sys{align-self:center;font-size:11px;color:var(--muted);background:#F4F4F5;padding:5px 12px;border-radius:999px;text-align:center}
/* 通话模式覆盖层 */
.callview{position:absolute;inset:0;background:radial-gradient(120% 80% at 50% 25%,#1B2A3A 0%,#0C1520 55%,#080E16 100%);color:#F4F7FB;display:none;flex-direction:column;z-index:20}
.callview.show{display:flex}
.cv-top{display:flex;align-items:center;justify-content:space-between;padding:18px 24px}
.cv-top b{font-size:14px;font-weight:700;letter-spacing:.02em}
.cv-timer{font:13px Consolas,monospace;color:#9DB4C8;background:rgba(255,255,255,.07);padding:5px 12px;border-radius:999px}
.cv-stage{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;position:relative;overflow:hidden}
.cv-orb{width:172px;height:172px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#2A485E,#122334);border:1px solid rgba(124,224,195,.35);display:flex;align-items:center;justify-content:center;position:relative;box-shadow:0 0 60px rgba(124,224,195,.12);transition:.15s}
.cv-orb svg{width:110px;height:84px;filter:drop-shadow(0 0 8px rgba(124,224,195,.5))}
.cv-wave{display:flex;align-items:center;justify-content:center;gap:4px;height:34px}
.cv-wave i{width:4px;height:6px;border-radius:4px;background:var(--glow);opacity:.85;transition:height .09s ease}
.cv-who{font-size:20px;font-weight:700}.cv-state{font-size:12px;color:#9DB4C8;min-height:18px}
.cv-caption{width:min(560px,86%);min-height:76px;max-height:110px;overflow-y:auto;display:flex;flex-direction:column;gap:8px;padding:0 8px;margin-bottom:8px}
.cv-cap{font-size:13px;line-height:1.55;padding:8px 13px;border-radius:13px;align-self:flex-start;background:rgba(255,255,255,.08);max-width:92%}
.cv-cap.me{align-self:flex-end;background:rgba(37,99,235,.55)}
.cv-cap small{display:block;font-size:9px;color:#8FA8BC;margin-bottom:2px}
.cv-ctrl{display:flex;align-items:center;justify-content:center;gap:20px;padding:0 24px 30px}
.cbtn{width:58px;height:58px;border-radius:50%;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.1);color:#F4F7FB;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;font-size:10px;transition:.15s}
.cbtn:hover{background:rgba(255,255,255,.18)}.cbtn svg{width:20px;height:20px}
.cbtn.muted{background:#F59E0B;border-color:#F59E0B;color:#fff}
.cbtn.hang{width:66px;height:66px;background:#EF4444;border-color:#EF4444;box-shadow:0 8px 24px rgba(239,68,68,.35)}
.cbtn.hang:hover{background:#DC2626}
.persona-btn{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);background:#fff;color:var(--ink);border-radius:8px;padding:5px 10px;font-size:11px;font-weight:600;cursor:pointer}
.persona-btn:hover{border-color:var(--brand);color:var(--brand)}
.overlay{position:fixed;inset:0;background:rgba(12,17,22,.5);display:none;align-items:center;justify-content:center;z-index:60}
.overlay.show{display:flex}
.panel{width:min(520px,92vw);background:#fff;border-radius:14px;box-shadow:0 22px 60px rgba(0,0,0,.22);padding:20px 22px;color:var(--ink)}
.panel h3{margin:0 0 4px;font-size:16px}.panel .sub{font-size:11px;color:var(--muted);margin-bottom:14px;line-height:1.5}
.panel label{display:block;font-size:11px;font-weight:600;margin:10px 0 5px;color:var(--ink)}
.panel input,.panel textarea,.panel select{width:100%;box-sizing:border-box;border:1px solid var(--line);border-radius:8px;padding:8px 10px;font-size:12px;font-family:inherit;color:var(--ink);background:#fff;outline:none}
.panel input:focus,.panel textarea:focus,.panel select:focus{border-color:var(--brand);box-shadow:0 0 0 3px rgba(37,99,235,.1)}
.panel textarea{height:110px;resize:vertical;line-height:1.55}
.presets{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:4px}
.preset{border:1px solid var(--line);background:#FAFAF9;border-radius:20px;padding:4px 10px;font-size:11px;cursor:pointer;color:var(--ink)}
.preset:hover,.preset.on{border-color:var(--brand);background:#EFF6FF;color:var(--brand)}
.pbtns{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
.pbtn{border:none;border-radius:8px;padding:8px 14px;font-size:12px;font-weight:600;cursor:pointer}
.pbtn.primary{background:var(--brand);color:#fff}.pbtn.primary:hover{background:#1D4ED8}
.pbtn.apply{background:#15803D;color:#fff}.pbtn.apply:hover{background:#166534}
.pbtn.ghost{background:#F4F4F5;color:var(--ink)}.pbtn.ghost:hover{background:#E4E4E7}
.pbtn:disabled{opacity:.5;cursor:not-allowed}
.pnote{font-size:10px;color:var(--muted);margin-top:12px;line-height:1.6;background:#F8FAFC;border-radius:8px;padding:8px 10px}
.pnote a{color:var(--brand);text-decoration:none}
</style></head><body>
<div class="app">
 <div class="top"><div class="brand"><span class="dot"></span><span id="brandNick">赛博太白</span> <small>虚拟小智设备 · 官方 xiaozhi.me 云 · 零本地识别模型</small></div>
  <div class="top-right">
   <span class="pill" id="bridgePill" title="给同学发消息桥接状态">💬 发消息：检测中</span>
   <button class="persona-btn" id="bridgeBtn">💬 给同学发消息</button>
   <button class="persona-btn" id="apiBtn">⌘ API 路由</button>
   <button class="persona-btn" id="personaBtn">⚙ 人物设定</button>
   <button class="callbtn" id="callBtn" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg><span id="callBtnText">通话模式</span></button>
   <span class="pill" id="conn">○ 重连中…</span>
  </div></div>
 <div class="body">
  <div class="left">
   <div class="shell" id="shell"><div class="oled"><svg id="face" viewBox="0 0 120 92"></svg><div class="oled-label" id="oledLabel">IDLE · 待机中</div></div>
    <button class="mike" id="mike" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/></svg><span id="mikeText">等待连接</span></button>
    <div class="status" id="status">正在连接官方云…</div><div class="act" id="act"></div>
    <div class="micmeter"><div class="row"><span>麦克风输入电平</span><span id="micLv">—</span></div>
     <div class="bar"><i id="micBar"></i></div>
     <div class="row"><span id="micHint">说话时条应跳动</span></div>
     <select id="micDev" title="切换输入设备"></select>
    </div>
   </div>
   <div class="hw">主控：ESP32-S3（模拟）<br>麦克风：本机声卡（可选设备）<br>喇叭：MAX98357A（本机声卡）<br>语音算力：官方云（免费）</div>
  </div>
  <div class="right">
   <div class="rhead"><b>实时转写与聊天</b><div style="display:flex;align-items:center;gap:8px"><span class="paired-badge" id="pairedBadge">✓ 已绑定</span><span class="vadbar" id="vadBar">● 聆听中</span><button class="selftest" id="selftestBtn">语音自测</button><button id="reconnect">重连</button></div></div>
   <div class="paircard" id="pairCard">
    <div class="pt">🔗 设备待配对 · 请在 xiaozhi.me 输入下方配对码</div>
    <div class="pd">这是一台全新的虚拟小智设备，还没有绑定账号。用自己的账号完成配对后，即可使用你自己的智能体、人设与记忆。</div>
    <div class="code" id="pairCode">------</div>
    <div class="steps">
     1. 打开 <a href="https://xiaozhi.me/console/agents" target="_blank" rel="noopener">xiaozhi.me 控制台</a> 注册 / 登录<br>
     2. 进入「智能体」→ 点「+ 添加设备」<br>
     3. 输入上方 6 位配对码，确定即可自动连上
    </div>
    <div class="pbtns">
     <button class="pbtn solid" id="pairOpen">打开 xiaozhi.me 控制台</button>
     <button class="pbtn" id="pairCopy">复制配对码</button>
     <button class="pbtn" id="pairCheck">我已输入，检查绑定</button>
     <button class="pbtn" id="pairReset">换一台新设备</button>
    </div>
   </div>
   <div class="chat" id="chat"></div>
   <div class="composer"><input id="txtIn" placeholder="打字和赛博太白聊天（回车发送，支持任意长度问题）" maxlength="400" disabled><button id="txtSend" disabled>发送</button></div>
  </div>
 </div>
 <div class="callview" id="callView">
  <div class="cv-top"><b>赛博太白 · 语音通话</b><span class="cv-timer" id="cvTimer">00:00</span></div>
  <div class="cv-stage">
   <div class="cv-orb" id="cvOrb"><svg id="cvFace" viewBox="0 0 120 92"></svg></div>
   <div class="cv-wave" id="cvWave"></div>
   <div class="cv-who">赛博太白</div>
   <div class="cv-state" id="cvState">正在呼叫…</div>
   <div class="cv-caption" id="cvCaption"></div>
  </div>
  <div class="cv-ctrl">
   <button class="cbtn" id="muteBtn" title="静音"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M11 5 6 9H2v6h4l5 4V5z"/><path d="M23 9l-6 6M17 9l6 6"/></svg><span id="muteTxt">静音</span></button>
   <button class="cbtn hang" id="hangBtn" title="挂断"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M10.68 13.31a16 16 0 0 0 3.41 2.6l1.27-1.27a2 2 0 0 1 2.11-.45 12.8 12.8 0 0 0 2.81.7 2 2 0 0 1 1.72 2v3a2 2 0 0 1-2.18 2 19.8 19.8 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L10.68 10.68"/></svg><span>挂断</span></button>
   <button class="cbtn" id="backBtn" title="返回设备面板"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M19 12H5M12 19l-7-7 7-7"/></svg><span>返回</span></button>
  </div>
 </div>
 <div class="overlay" id="personaOverlay">
  <div class="panel">
   <h3>人物设定</h3>
   <div class="sub">自定义 AI 角色的名字、性格与说话方式。保存后点「应用到当前对话」立即在本次会话生效；若要永久生效，请把角色介绍粘贴到 xiaozhi.me 控制台。</div>
   <label>快速模板</label>
   <div class="presets" id="presetList"></div>
   <label>助手昵称</label>
   <input id="pNick" maxlength="24" placeholder="例如：赛博太白">
   <label>角色介绍 / 人设提示词</label>
   <textarea id="pPrompt" maxlength="1200" placeholder="描述这个角色是谁、性格怎样、如何说话…"></textarea>
   <label>文字聊天合成音色</label>
   <select id="pVoice"></select>
   <div class="pbtns">
    <button class="pbtn primary" id="pSave">保存设定</button>
    <button class="pbtn apply" id="pApply" disabled>应用到当前对话</button>
    <button class="pbtn ghost" id="pCopy">复制人设提示词</button>
    <button class="pbtn ghost" id="pClose">关闭</button>
   </div>
   <div class="pnote">永久生效（含语音对话）：登录 <a href="https://xiaozhi.me/console/agents" target="_blank" rel="noopener">xiaozhi.me 控制台 → 智能体 → 配置角色</a>，把「角色介绍」替换为上面的人设提示词并保存，重新连接设备即可。当前会话内也可直接点「应用到当前对话」即时体验。</div>
  </div>
 </div>
 <div class="overlay" id="apiOverlay">
  <div class="panel">
   <h3>OpenAI 兼容 API · 本地路由</h3>
   <div class="sub">标准 <b>/v1/chat/completions</b>（支持流式）与 <b>/v1/models</b>，可被 Cursor、LobeChat、各类 Agent 用 OpenAI SDK 直接接入。已通过公网隧道暴露，务必保管好 API Key。</div>
   <label>公网地址 / 本地地址</label>
   <input id="aUrl" readonly>
   <label>API Key（Bearer）</label>
   <div style="display:flex;gap:6px"><input id="aKey" readonly><button class="pbtn ghost" id="aCopyKey" style="white-space:nowrap">复制</button><button class="pbtn ghost" id="aRegen" style="white-space:nowrap">重置</button></div>
   <label>上游 OpenAI 兼容端点（可选，留空则走本机官方云设备链路）</label>
   <input id="aBase" placeholder="https://api.deepseek.com/v1 或 https://api.openai.com/v1">
   <label>上游 API Key</label>
   <input id="aUpKey" placeholder="sk-...">
   <label>上游模型名</label>
   <input id="aModel" placeholder="gpt-4o-mini / deepseek-chat">
   <div class="pbtns">
    <button class="pbtn primary" id="aSave">保存配置</button>
    <button class="pbtn ghost" id="aCopyCurl">复制调用示例</button>
    <button class="pbtn ghost" id="aClose">关闭</button>
   </div>
   <div class="pnote" id="aNote">鉴权：请求头加 <b>Authorization: Bearer &lt;API Key&gt;</b>。填了上游则用上游模型（快、支持流式并自动注入人物设定）；留空则由本机虚拟设备经官方 xiaozhi.me 云回答（较慢、需先配对）。公网隧道为临时地址，重启服务后会变化。</div>
  </div>
 </div>
 <div class="overlay" id="bridgeOverlay">
  <div class="panel">
   <h3>💬 给同学发消息</h3>
   <div class="sub">绑定你的 Chat 账号后，<b>打字直接发给同学（无需麦克风，最稳）</b>，或对着小智设备说「给同学发条消息说…」，由官方云调用发消息工具送达同学手机。默认目标就是同学的私聊会话。</div>
   <label>Chat 设备凭据（device_token）</label>
   <div style="display:flex;gap:6px"><input id="bTok" type="password" placeholder="从 Chat 网页版 / App → 账号与设置 → 桌面机器人接入 → 生成新设备凭据"><button class="pbtn ghost" id="bSave" style="white-space:nowrap">保存并检测</button></div>
   <div class="pnote" id="bStatus" style="margin-top:8px">检测中…</div>
   <label>发给谁</label>
   <select id="bConv"></select>
   <label>消息内容（≤200 字）</label>
   <textarea id="bText" maxlength="200" placeholder="例如：我到家啦，晚点聊～"></textarea>
   <div class="pbtns">
    <button class="pbtn primary" id="bSend">发给同学</button>
    <button class="pbtn ghost" id="bClose">关闭</button>
   </div>
   <div class="pnote">提示：默认选中「同学（私聊）」，消息直接进你和同学的聊天，同学手机上的 Chat 会立刻收到。也可对设备/通话说「给同学发消息说 XXX」，走同一条桥接。</div>
  </div>
 </div>
</div>
<script>
const FACES={
 idle:'<rect x="26" y="28" width="16" height="16" rx="8" fill="#7CE0C3"/><rect x="78" y="28" width="16" height="16" rx="8" fill="#7CE0C3"/><path d="M46 62 Q60 74 74 62" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/>',
 listen:'<circle cx="34" cy="36" r="8" fill="#7CE0C3"/><circle cx="86" cy="36" r="8" fill="#7CE0C3"/><ellipse cx="60" cy="66" rx="9" ry="12" fill="#7CE0C3"/>',
 think:'<circle cx="34" cy="34" r="7" fill="#7CE0C3"/><circle cx="86" cy="34" r="7" fill="#7CE0C3"/><path d="M48 64 Q60 58 72 64" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><circle cx="42" cy="14" r="3" fill="#7CE0C3"/><circle cx="56" cy="9" r="3" fill="#7CE0C3"/>',
 talk:'<path d="M24 36 Q34 24 44 36" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M76 36 Q86 24 96 36" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><ellipse cx="60" cy="64" rx="13" ry="11" fill="#7CE0C3"/>',
 happy:'<path d="M24 38 Q34 26 44 38" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M76 38 Q86 26 96 38" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M42 58 Q60 80 78 58" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/>'
};
const LABEL={idle:'IDLE · 待机中',listen:'LISTENING · 聆听中',think:'THINKING · 官方云识别',talk:'SPEAKING · 朗读中',happy:'HAPPY · 完成'};
let seq=0,rec=false,inCall=false,muted=false,callStart=0,callTick=null,curFace='idle',lvMic=0,lvSpk=0;
const $=id=>document.getElementById(id);
const WAVE_N=18;
for(let i=0;i<WAVE_N;i++){$('cvWave').appendChild(document.createElement('i'))}
const bars=[...$('cvWave').children];
function face(k){curFace=k;$('face').innerHTML=FACES[k]||FACES.idle;$('cvFace').innerHTML=FACES[k]||FACES.idle;$('oledLabel').textContent=LABEL[k]||k.toUpperCase()}
function sys(t){const d=document.createElement('div');d.className='sys';d.textContent=t;$('chat').appendChild(d);scroll()}
function msg(who,text){const d=document.createElement('div');d.className='msg '+(String(who).startsWith('我')?'me':'bot');d.innerHTML='<div class="bubble"></div><div class="meta">'+who+'</div>';d.querySelector('.bubble').textContent=text;$('chat').appendChild(d);scroll()}
function cap(who,text){const d=document.createElement('div');d.className='cv-cap '+(String(who).startsWith('我')?'me':'');d.innerHTML='<small></small><span></span>';d.querySelector('small').textContent=who;d.querySelector('span').textContent=text;$('cvCaption').appendChild(d);$('cvCaption').scrollTop=$('cvCaption').scrollHeight;while($('cvCaption').children.length>30)$('cvCaption').removeChild($('cvCaption').firstChild)}
function scroll(){$('chat').scrollTop=$('chat').scrollHeight}
async function post(p,b){return fetch(p,b===undefined?{}:b===1?{method:'POST'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})}).then(r=>r.json())}
function setLevel(v){
 const n=Math.max(2,Math.round(v*WAVE_N)), t=Date.now();
 bars.forEach((b,i)=>{b.style.height=(i<n?(6+Math.round(v*26*(0.7+0.3*Math.sin(t/120+i)))):6)+'px';b.style.opacity=i<n?'.95':'.28'});
 $('cvOrb').style.transform='scale('+(1+Math.min(.06,v*.09))+')';
 $('cvOrb').style.boxShadow='0 0 '+(20+Math.round(v*70))+'px rgba(124,224,195,'+(0.12+v*.28).toFixed(2)+')';
}
function tickTimer(){const s=Math.floor((Date.now()-callStart)/1000);$('cvTimer').textContent=String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0')}
function startCall(){
 if(inCall||$('callBtn').disabled)return;
 inCall=true;muted=false;
 $('callView').classList.add('show');$('callBtn').classList.add('live');$('callBtnText').textContent='通话中';
 $('cvState').textContent='正在呼叫…';$('cvCaption').innerHTML='';$('muteBtn').classList.remove('muted');$('muteTxt').textContent='静音';
 cap('系统','已接通，像打电话一样直接说话即可；我说的时候你也可以随时插话打断');
 callStart=Date.now();tickTimer();callTick=setInterval(tickTimer,1000);
 post('/call/start',1);
 setTimeout(()=>{if(inCall)$('cvState').textContent=curFace==='talk'?'赛博太白正在说话':'通话中 · 随时开口'},900);
}
function endCall(){
 if(!inCall)return;
 inCall=false;
 post('/call/end',1);
 clearInterval(callTick);
 $('callView').classList.remove('show');$('callBtn').classList.remove('live');$('callBtnText').textContent='通话模式';
 setLevel(0);
}
async function poll(){
 try{
  const ev=await post('/events?since='+seq);
  for(const e of ev.events||[]){seq=e.seq;
   if(e.kind==='status')$('status').textContent=e.text;
   else if(e.kind==='face'){
    face(e.face);
    if(inCall){const S={think:'让我想想…',talk:'正在回应你 · 可随时插话',listen:'在听你说…',happy:'好了，随时继续聊',idle:'通话中 · 随时开口'};
     if(S[e.face])$('cvState').textContent=S[e.face]}
    if(e.face==='happy'||e.face==='idle'){$('shell').classList.add('nod');setTimeout(()=>$('shell').classList.remove('nod'),260)}
   }
   else if(e.kind==='chat'){msg(e.who,e.text);if(inCall)cap(e.who,e.text)}
   else if(e.kind==='level'){
    if(e.who==='mic'){
     lvMic=e.v;
     $('micBar').style.width=Math.min(100,Math.round(lvMic*100))+'%';
     $('micLv').textContent=lvMic>0.004?'● 有输入':'○ 静音';
     $('micLv').style.color=lvMic>0.004?'#15803D':'#DC2626';
    } else lvSpk=e.v;
    if(inCall)setLevel(Math.max(lvMic,lvSpk));
   }
   else if(e.kind==='vad'){$('vadBar').classList.toggle('on',!!e.on);$('vadBar').textContent=e.on?'● 正在聆听…':'○ 转写中…'}
   else if(e.kind==='transcript'){$('vadBar').classList.remove('on')}
   else if(e.kind==='call'){if(!e.on&&inCall)endCall()}
   else if(e.kind==='mute'){muted=e.on;$('muteBtn').classList.toggle('muted',muted);$('muteTxt').textContent=muted?'已静音':'静音'}
   else if(e.kind==='conn'){
    const c=$('conn');c.textContent=e.ok?'● 官方云已连接':'○ 重连中…';c.className='pill'+(e.ok?' on':'');
    $('mike').disabled=!e.ok;$('callBtn').disabled=!e.ok;
    $('txtIn').disabled=!e.ok;$('txtSend').disabled=!e.ok;
    if(e.ok){
     rec=!!e.stream;$('mike').classList.toggle('rec',rec);
     $('mikeText').textContent=rec?'关闭语音':'开启语音';
     if(inCall)$('cvState').textContent='通话中 · 随时开口';
    }else{$('mikeText').textContent='等待连接';$('mike').classList.remove('rec');$('vadBar').classList.remove('on');if(inCall)$('cvState').textContent='信号重连中…'}
   }
   else if(e.kind==='activation'){showPair(e.code,!!e.paired);if(e.paired)sys('设备已绑定成功 · 现在连上的是你自己的 xiaozhi.me 智能体')}
   else if(e.kind==='persona'){persona={nick:e.nick,prompt:e.prompt,voice:e.voice};applyNick(e.nick);renderPersona();$('pApply').disabled=false}
   else if(e.kind==='bridge'){bridge=e;renderBridge()}
  }
 }catch(e){}
 setTimeout(poll,200);
}
$('mike').onclick=async()=>{if(rec){rec=false;$('mike').classList.remove('rec');$('mikeText').textContent='开启语音';await post('/stream/off',1)}else{rec=true;$('mike').classList.add('rec');$('mikeText').textContent='关闭语音';await post('/stream/on',1)}};
$('callBtn').onclick=startCall;
$('hangBtn').onclick=endCall;
$('backBtn').onclick=endCall;
$('muteBtn').onclick=()=>post('/call/mute/'+(muted?'off':'on'),1);
 $('reconnect').onclick=()=>post('/reconnect',1);
async function sendText(){
 const el=$('txtIn'), t=el.value.trim();
 if(!t||$('txtSend').disabled)return;
 el.value='';$('txtSend').disabled=true;
 await post('/text?text='+encodeURIComponent(t),1);
 setTimeout(()=>{$('txtSend').disabled=false;if(!$('txtIn').disabled)$('txtIn').focus()},600);
}
$('txtSend').onclick=sendText;
$('txtIn').onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();sendText()}};
function showPair(code,paired){
 const card=$('pairCard'),badge=$('pairedBadge');
 if(paired||!code){card.classList.remove('show');if(paired)badge.classList.add('show');return}
 badge.classList.remove('show');$('pairCode').textContent=code;card.classList.add('show');
}
$('pairOpen').onclick=()=>window.open('https://xiaozhi.me/console/agents','_blank');
$('pairCopy').onclick=async()=>{try{await navigator.clipboard.writeText($('pairCode').textContent);sys('配对码已复制，去 xiaozhi.me 控制台「添加设备」粘贴')}catch(e){sys('请手动选中配对码复制')}};
$('pairCheck').onclick=async()=>{await post('/pair/check',1);sys('正在检查绑定状态…')};
$('pairReset').onclick=async()=>{await post('/pair/reset',1);sys('已换一台全新设备，正在获取新配对码…')};
let persona={},presets={},voices=[];
function applyNick(nick){$('brandNick').textContent=nick||'赛博太白';document.querySelector('.cv-who').textContent=nick||'赛博太白';document.querySelector('.cv-top b').textContent=(nick||'赛博太白')+' · 语音通话'}
function renderPersona(){
 $('pNick').value=persona.nick||'';$('pPrompt').value=persona.prompt||'';$('pVoice').value=persona.voice||'zh-CN-XiaoxiaoNeural';
 [...$('presetList').children].forEach(b=>b.classList.toggle('on',b.dataset.name===persona.preset));
}
async function loadPersona(){
 try{
  const r=await fetch('/persona').then(x=>x.json());
  persona=r.persona||{};presets=r.presets||{};voices=r.voices||[];
  applyNick(persona.nick);
  $('presetList').innerHTML='';
  Object.keys(presets).forEach(name=>{
   const b=document.createElement('button');b.className='preset';b.textContent=name;b.dataset.name=name;
   b.onclick=()=>{const p=presets[name];$('pNick').value=p.nick;$('pPrompt').value=p.prompt;$('pVoice').value=p.voice;persona.preset=name;renderPersona()};
   $('presetList').appendChild(b);
  });
  $('pVoice').innerHTML='';
  voices.forEach(([v,label])=>{const o=document.createElement('option');o.value=v;o.textContent=label;$('pVoice').appendChild(o)});
  renderPersona();
 }catch(e){}
}
$('personaBtn').onclick=()=>{$('personaOverlay').classList.add('show');loadPersona()};
$('pClose').onclick=()=>$('personaOverlay').classList.remove('show');
$('personaOverlay').onclick=e=>{if(e.target===$('personaOverlay'))$('personaOverlay').classList.remove('show')};
$('pSave').onclick=async()=>{
 persona.nick=$('pNick').value.trim();persona.prompt=$('pPrompt').value.trim();persona.voice=$('pVoice').value;
 const r=await post('/persona',persona);
 persona=r.persona||persona;applyNick(persona.nick);
 $('pApply').disabled=false;
 sys('人物设定已保存：'+persona.nick+'（点「应用到当前对话」立即生效）');
};
$('pApply').onclick=async()=>{
 $('pApply').disabled=true;
 await post('/persona/apply',1);
 sys('已把角色设定注入当前对话，下一句起按新设定回答…');
 setTimeout(()=>$('pApply').disabled=false,3000);
};
$('pCopy').onclick=async()=>{
 const t=$('pPrompt').value.trim();
 try{await navigator.clipboard.writeText(t);sys('人设提示词已复制，可粘贴到 xiaozhi.me 控制台「角色介绍」')}
 catch(e){sys('请手动选中文本框内容复制')}
};
loadPersona();
let apiCfg={};
async function loadApiCfg(){
 try{
  apiCfg=await fetch('/api/config').then(x=>x.json());
  $('aKey').value=apiCfg.api_key||'';
  $('aBase').value=apiCfg.openai_base_url||'';
  $('aUpKey').value=apiCfg.openai_api_key||'';
  $('aModel').value=apiCfg.openai_model||'gpt-4o-mini';
  const base=(apiCfg.public_url||location.origin).replace(/\/$/,'');
  $('aUrl').value=base+'/v1/chat/completions';
 }catch(e){}
}
$('apiBtn').onclick=()=>{$('apiOverlay').classList.add('show');loadApiCfg()};
$('aClose').onclick=()=>$('apiOverlay').classList.remove('show');
$('apiOverlay').onclick=e=>{if(e.target===$('apiOverlay'))$('apiOverlay').classList.remove('show')};
$('aCopyKey').onclick=async()=>{try{await navigator.clipboard.writeText($('aKey').value);sys('API Key 已复制')}catch(e){}};
$('aRegen').onclick=async()=>{const r=await post('/api/config',{regen_key:1});$('aKey').value=r.api_key;sys('API Key 已重置')};
$('aSave').onclick=async()=>{
 await post('/api/config',{openai_base_url:$('aBase').value.trim(),openai_api_key:$('aUpKey').value.trim(),openai_model:$('aModel').value.trim()});
 sys('API 路由配置已保存');
};
$('aCopyCurl').onclick=async()=>{
 const url=$('aUrl').value,key=$('aKey').value;
 const cur='curl '+url+' \\\n  -H "Authorization: Bearer '+key+'" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"model":"gpt-4o-mini","messages":[{"role":"user","content":"你好"}]}\'';
 try{await navigator.clipboard.writeText(cur);sys('curl 调用示例已复制')}catch(e){}
};
let bridge={token_set:false,ok:false,conversations:[]};
function renderBridge(){
 const pill=$('bridgePill');
 if(bridge.ok){pill.textContent='💬 发消息：已就绪 ('+(bridge.conversations||[]).length+' 会话)';pill.className='pill on'}
 else{pill.textContent='💬 发消息：未配置';pill.className='pill'}
 const sel=$('bConv'),prev=sel.value;sel.innerHTML='';
 const list=bridge.conversations||[];
 // 同学私聊（direct）排最前并设为默认目标
 const sorted=list.slice().sort((a,b)=>(a.type==='direct'?-1:0)-(b.type==='direct'?-1:0));
 if(!sorted.length){const o=document.createElement('option');o.value='';o.textContent='同学私聊';sel.appendChild(o)}
 for(const c of sorted){
   const o=document.createElement('option');o.value=c.id||c.name;
   const label=c.type==='direct'?'同学（私聊）':(c.name||'会话');
   o.textContent=label+(c.preview?' · '+c.preview.slice(0,18):'');sel.appendChild(o)
 }
 if(prev&&[...sel.options].some(o=>o.value===prev))sel.value=prev;
 else if(sorted.length)sel.value=sorted[0].id||sorted[0].name;
 $('bStatus').innerHTML=bridge.ok
  ? '✓ 已连接 Chat 账号 <b>'+escapeHtml(bridge.label||'')+'</b> · 未读 '+(bridge.unread||0)+' 条 · 默认发给<b>同学（私聊）</b>，也可对设备说「给同学发消息说…」'
  : '✗ '+(bridge.error||'未配置 Chat 设备凭据')+'。请在 Chat 网页版 / App → 账号与设置 → 桌面机器人接入 → 生成新设备凭据，粘贴到上方。';
}
function escapeHtml(s){return String(s||'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}
async function loadBridge(){
 try{bridge=await fetch('/bridge').then(x=>x.json());renderBridge()}catch(e){}
}
$('bridgeBtn').onclick=()=>{$('bridgeOverlay').classList.add('show');loadBridge()};
$('bClose').onclick=()=>$('bridgeOverlay').classList.remove('show');
$('bridgeOverlay').onclick=e=>{if(e.target===$('bridgeOverlay'))$('bridgeOverlay').classList.remove('show')};
$('bSave').onclick=async()=>{
 const tok=$('bTok').value.trim();
 const r=await post('/bridge/config',{device_token:tok});
 bridge=r;renderBridge();
 if(r.ok)sys('Chat 消息桥接已就绪 · 现在可以对设备说「给朋友发消息」或直接选会话发送');
};
$('bSend').onclick=async()=>{
 const text=$('bText').value.trim(),conv=$('bConv').value;
 if(!text){sys('请先输入消息内容');return}
 const r=await post('/bridge/send',{conversation:conv,text:text});
 if(r.ok){$('bText').value='';sys('已发消息到「'+(r.conversation||conv||'默认')+'」：'+r.text)}
 else sys('发送失败：'+(r.error||'未知错误'));
 await loadBridge();
};
loadBridge();
$('selftestBtn').onclick=async()=>{
 $('selftestBtn').disabled=true;$('selftestBtn').textContent='自测中…';
 const r=await post('/selftest',1);
 setTimeout(()=>{$('selftestBtn').disabled=false;$('selftestBtn').textContent='语音自测'},4500);
};
async function loadMics(){
 try{
  const r=await fetch('/mic/devices').then(x=>x.json());
  const sel=$('micDev');sel.innerHTML='';
  const opt=document.createElement('option');opt.value='';opt.textContent='默认麦克风（系统）';
  sel.appendChild(opt);
  for(const d of r.devices||[]){
   const o=document.createElement('option');o.value=d.id;
   o.textContent='#'+d.id+' '+d.name.slice(0,32)+' ('+d.sr+'Hz)';
   sel.appendChild(o);
  }
  if(r.current!==null&&r.current!==undefined)sel.value=String(r.current);
  sel.onchange=async()=>{
   const p=await post('/mic/select'+(sel.value!==''?'?id='+sel.value:''),1);
   sys('已切换输入设备：'+(p.probe&&p.probe.signal?'检测到有效信号':'仍无信号，请检查系统麦克风权限'));
  };
 }catch(e){}
}
loadMics();
sys('首次使用请先配对：在上方「配对码」卡片获取 6 位码，去 xiaozhi.me 控制台 → 智能体 → 添加设备输入即可自动连上');
sys('本设备不预置任何账号 token，绑定后连上的是你自己的 xiaozhi.me 智能体（人设/记忆都在你的账号里）');
sys('实时转写：开启语音后直接说话，说完停顿 0.5s 立即上屏转写文字');
sys('若麦克风电平一直为「静音」，请切换下方输入设备或在 Windows 设置开启麦克风权限');
sys('也可点右上角「语音自测」：用内置测试语音验证真实转写链路是否正常');
sys('文字聊天：直接打字回车，本地合成标准语音走官方云 AI 链路，任意长度问题都能回答');
sys('人物设定：点右上角「⚙ 人物设定」自定义名字、性格与音色，应用到当前对话立即生效');
poll();
</script></body></html>'''


hub = EventHub()
dev = None
dev_lock = threading.Lock()
PUBLIC_URL = ''  # 公网隧道地址，由启动脚本写入文件供前端读取
PUBLIC_URL_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '_public_url.txt')


def start_device():
    global dev
    with dev_lock:
        if dev and dev.alive:
            return
        cfg = load_cfg()
        dev = VirtualDevice(cfg, hub)
        dev.alive = True
        def run():
            try:
                asyncio.run(dev.run())
            except Exception as e:
                hub.push('status', text='服务异常，正在重启…（%s）' % str(e)[:150])
                hub.push('conn', ok=False, sid=None)
            finally:
                dev.alive = False
        threading.Thread(target=run, daemon=True).start()


def api_authorized(handler):
    """OpenAI 兼容接口的 Bearer 鉴权（公网暴露必须）。"""
    cfg = load_cfg()
    key = cfg.get('api_key') or ''
    auth = handler.headers.get('Authorization', '')
    token = auth[7:].strip() if auth.startswith('Bearer ') else ''
    return bool(key) and token == key


def api_upstream():
    cfg = load_cfg()
    return (cfg.get('openai_base_url') or '').strip().rstrip('/'), (cfg.get('openai_api_key') or '').strip(), \
        (cfg.get('openai_model') or 'gpt-4o-mini').strip()


def handle_openai(handler, path):
    """OpenAI 标准格式路由：/v1/models、/v1/chat/completions（支持 stream）。"""
    if not api_authorized(handler):
        handler._json({'error': {'message': 'Invalid API key', 'type': 'invalid_request_error'}}, 401)
        return True
    if path == '/v1/models' and handler.command == 'GET':
        _, _, model = api_upstream()
        handler._json({'object': 'list', 'data': [
            {'id': model, 'object': 'model', 'created': int(time.time()), 'owned_by': 'cyber-taobai'},
            {'id': 'cyber-taobai', 'object': 'model', 'created': int(time.time()), 'owned_by': 'cyber-taobai'},
        ]})
        return True
    if path == '/v1/chat/completions' and handler.command == 'POST':
        try:
            n = int(handler.headers.get('Content-Length', '0'))
            body = json.loads(handler.rfile.read(n).decode('utf-8')) if n else {}
        except Exception:
            handler._json({'error': {'message': 'Invalid JSON body'}}, 400)
            return True
        messages = body.get('messages') or []
        stream = bool(body.get('stream'))
        base, up_key, model = api_upstream()
        persona = load_cfg().get('persona') or DEFAULT_PERSONA
        sys_prompt = '你是%s。%s' % (persona.get('nick', '赛博太白'), persona.get('prompt', ''))
        # 注入赛博太白人设作为默认 system（若调用方未给 system）
        if not any(m.get('role') == 'system' for m in messages):
            messages = [{'role': 'system', 'content': sys_prompt}] + list(messages)
        payload = {**body, 'model': body.get('model') or model, 'messages': messages, 'stream': stream}
        # 有上游：标准 OpenAI 兼容转发（原样透传，含流式 SSE）
        if base:
            _forward_upstream(handler, base, up_key, payload, stream)
            return True
        # 无上游：回退到本地虚拟设备的官方云链路
        user_text = ''
        for m in reversed(messages):
            if m.get('role') == 'user':
                user_text = m.get('content') or ''
                if isinstance(user_text, list):
                    user_text = '\n'.join(str(p.get('text', '')) for p in user_text if isinstance(p, dict))
                break
        cid = 'chatcmpl-' + uuid.uuid4().hex[:12]
        created = int(time.time())
        fallback = '（设备尚未连上官方云或未完成配对，请在虚拟设备窗口检查连接 / 配置上游 API）'
        if stream:
            # 立即回 200 + SSE 头，等待期间发心跳注释，避免公网隧道空闲超时（502）
            handler._sse_start()
            box = {}
            def _worker():
                box['reply'] = dev.ask(str(user_text)[:400]) if dev else ''
            t = threading.Thread(target=_worker, daemon=True)
            t.start()
            while t.is_alive():
                handler.wfile.write(b': keepalive\n\n')
                handler.wfile.flush()
                t.join(2.0)
            reply = box.get('reply') or fallback
            chunk = {'id': cid, 'object': 'chat.completion.chunk', 'created': created,
                     'model': payload['model'], 'choices': [{'index': 0, 'delta': {'role': 'assistant', 'content': reply}, 'finish_reason': None}]}
            handler._sse_write(chunk)
            end = {'id': cid, 'object': 'chat.completion.chunk', 'created': created,
                   'model': payload['model'], 'choices': [{'index': 0, 'delta': {}, 'finish_reason': 'stop'}]}
            handler._sse_write(end)
            handler._sse_done()
        else:
            # 先回 200 头再等待回复，避免公网隧道等待首字节超时（502）
            handler._json_start()
            reply = dev.ask(str(user_text)[:400]) if dev else ''
            if not reply:
                reply = fallback
            handler._json_body({'id': cid, 'object': 'chat.completion', 'created': created, 'model': payload['model'],
                                'choices': [{'index': 0, 'message': {'role': 'assistant', 'content': reply}, 'finish_reason': 'stop'}],
                                'usage': {'prompt_tokens': 0, 'completion_tokens': 0, 'total_tokens': 0}})
        return True
    if path.startswith('/v1/'):
        handler._json({'error': {'message': 'Not found', 'type': 'invalid_request_error'}}, 404)
        return True
    return False


def _forward_upstream(handler, base, up_key, payload, stream):
    """转发到上游 OpenAI 兼容端点 /chat/completions。"""
    url = base + '/chat/completions'
    headers = {'Content-Type': 'application/json'}
    if up_key:
        headers['Authorization'] = 'Bearer ' + up_key
    req = urllib.request.Request(url, data=json.dumps(payload).encode('utf-8'), headers=headers, method='POST')
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            if stream:
                handler.send_response(200)
                handler.send_header('Content-Type', 'text/event-stream; charset=utf-8')
                handler.send_header('Cache-Control', 'no-cache')
                handler.send_header('Connection', 'close')
                handler.end_headers()
                handler.close_connection = True
                while True:
                    line = r.readline()
                    if not line:
                        break
                    handler.wfile.write(line)
                    handler.wfile.flush()
            else:
                raw = r.read()
                handler.send_response(200)
                handler.send_header('Content-Type', 'application/json; charset=utf-8')
                handler.send_header('Content-Length', str(len(raw)))
                handler.end_headers()
                handler.wfile.write(raw)
    except urllib.error.HTTPError as e:
        raw = e.read()
        handler.send_response(e.code)
        handler.send_header('Content-Type', 'application/json; charset=utf-8')
        handler.end_headers()
        handler.wfile.write(raw)
    except Exception as e:
        handler._json({'error': {'message': 'Upstream error: ' + str(e)[:200]}}, 502)


class Handler(BaseHTTPRequestHandler):
    def _json(self, obj, code=200):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(b)

    def _json_start(self):
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.close_connection = True

    def _json_body(self, obj):
        self.wfile.write(json.dumps(obj, ensure_ascii=False).encode('utf-8'))
        self.wfile.flush()

    def _sse_start(self):
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Connection', 'close')
        self.end_headers()
        self.close_connection = True

    def _sse_write(self, obj):
        self.wfile.write(('data: ' + json.dumps(obj, ensure_ascii=False) + '\n\n').encode('utf-8'))
        self.wfile.flush()

    def _sse_done(self):
        self.wfile.write(b'data: [DONE]\n\n')
        self.wfile.flush()

    def _from_public(self):
        host = self.headers.get('Host', '')
        return host and not host.startswith('127.0.0.1') and not host.startswith('localhost')

    def _public_guard(self):
        """公网隧道访问管理接口时也要求 Bearer 鉴权，防止设备被他人重置/读取 Key。"""
        if self._from_public() and not api_authorized(self):
            self._json({'error': {'message': 'Invalid API key', 'type': 'invalid_request_error'}}, 401)
            return False
        return True

    def do_GET(self):
        p = self.path.split('?')[0]
        if p.startswith('/v1/'):
            if handle_openai(self, p):
                return
        if p != '/' and not self._public_guard():
            return
        if self.path.startswith('/events'):
            n = 0
            if 'since=' in self.path:
                try: n = int(self.path.split('since=')[1].split('&')[0])
                except Exception: n = 0
            self._json({'events': hub.since(n)})
        elif self.path.startswith('/mic/devices'):
            cur = dev.cfg.get('input_device') if dev else None
            self._json({'devices': list_input_devices(), 'current': cur,
                        'mic_rms': dev.mic_rms if dev else 0.0})
        elif self.path.startswith('/persona'):
            cur = (dev.cfg.get('persona') if dev else None) or dict(DEFAULT_PERSONA)
            self._json({'persona': cur, 'presets': PERSONA_PRESETS, 'voices': TTS_VOICES})
        elif self.path.startswith('/api/config'):
            cfg = load_cfg()
            pub = PUBLIC_URL or os.environ.get('TAOBAI_PUBLIC_URL', '')
            if not pub and os.path.exists(PUBLIC_URL_FILE):
                try: pub = open(PUBLIC_URL_FILE, encoding='utf-8').read().strip()
                except Exception: pass
            self._json({'api_key': cfg.get('api_key') or '', 'openai_base_url': cfg.get('openai_base_url') or '',
                        'openai_api_key': cfg.get('openai_api_key') or '', 'openai_model': cfg.get('openai_model') or 'gpt-4o-mini',
                        'public_url': pub})
        elif self.path.startswith('/bridge'):
            self._json(bridge_status())
        else:
            b = HTML.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(b)))
            self.end_headers()
            self.wfile.write(b)

    def do_POST(self):
        p = self.path.split('?')[0]
        if p.startswith('/v1/'):
            if handle_openai(self, p):
                return
        if not self._public_guard():
            return
        if p == '/stream/on':
            if dev: dev.set_stream(True)
            self._json({'ok': True})
        elif p == '/stream/off':
            if dev: dev.set_stream(False)
            self._json({'ok': True})
        elif p == '/call/start':
            if dev: dev.set_call(True)
            self._json({'ok': True})
        elif p == '/call/end':
            if dev: dev.set_call(False)
            self._json({'ok': True})
        elif p.startswith('/call/mute'):
            on = p.endswith('/on') or 'on' in self.path
            if dev: dev.set_mute(on)
            self._json({'ok': True, 'muted': on})
        elif p == '/pair/reset':
            cfg = reset_pairing()
            self._json({'ok': True, 'mac': cfg['mac']})
        elif p == '/pair/check':
            # 主动重新 OTA：用户在 xiaozhi.me 输入配对码后可立即触发绑定检测
            if dev and dev.ws and dev.loop:
                try:
                    dev.loop.call_soon_threadsafe(lambda: asyncio.create_task(dev.ws.close()))
                except Exception:
                    pass
            else:
                start_device()
            self._json({'ok': True})
        elif p == '/reconnect':
            # 主动断开当前 ws，触发保活循环立即重连
            if dev and dev.ws and dev.loop:
                try:
                    dev.loop.call_soon_threadsafe(lambda: asyncio.create_task(dev.ws.close()))
                except Exception:
                    pass
            else:
                start_device()
            self._json({'ok': True})
        elif p == '/text':
            import urllib.parse
            txt = ''
            if 'text=' in self.path:
                txt = urllib.parse.unquote(self.path.split('text=')[1].split('&')[0])
            else:
                try:
                    n = int(self.headers.get('Content-Length', '0'))
                    if n:
                        txt = str(json.loads(self.rfile.read(n).decode('utf-8')).get('text', ''))
                except Exception:
                    pass
            ok = dev.send_text(txt) if dev else False
            self._json({'ok': ok})
        elif p == '/persona':
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
            except Exception:
                body = {}
            self._json({'ok': True, 'persona': save_persona(body)})
        elif p == '/api/config':
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
            except Exception:
                body = {}
            cfg = load_cfg()
            for k in ('api_key', 'openai_base_url', 'openai_api_key', 'openai_model'):
                if k in body:
                    cfg[k] = str(body[k]).strip()
            if body.get('regen_key'):
                cfg['api_key'] = gen_api_key()
            save_cfg(cfg)
            if dev:
                for k in ('api_key', 'openai_base_url', 'openai_api_key', 'openai_model'):
                    dev.cfg[k] = cfg[k]
            self._json({'ok': True, 'api_key': cfg['api_key']})
        elif p == '/bridge/config':
            # 保存 Chat 设备凭据（与 xiaozhi.me 配对解耦），热更新到运行中的设备并立即暴露发消息工具
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
            except Exception:
                body = {}
            tok = str(body.get('device_token', '')).strip()
            cfg = load_cfg()
            cfg['device_token'] = tok
            save_cfg(cfg)
            if dev:
                dev.cfg['device_token'] = tok
            st = bridge_status(tok)
            hub.push('bridge', **st)
            self._json({'ok': st['ok'], **st})
        elif p == '/bridge/send':
            # 直接向指定会话发消息（不依赖麦克风/官方云，最稳的「给朋友发消息」入口）
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
            except Exception:
                body = {}
            tok = (load_cfg().get('device_token') or '').strip()
            text = str(body.get('text', '')).strip()[:200]
            conv = str(body.get('conversation') or '').strip()
            if not tok:
                self._json({'ok': False, 'error': '未配置 Chat 设备凭据'})
                return
            if not text:
                self._json({'ok': False, 'error': '消息内容为空'})
                return
            try:
                conv_id, conv_name = resolve_conv(tok, conv)
                r = bridge_call(tok, 'send', {'conversation': conv_id, 'text': text})
                if r.get('ok'):
                    label = r.get('conversation', conv_name)
                    hub.push('chat', who='我(发消息)', text=r.get('text', text))
                    hub.push('status', text='已发消息给「%s」：%s' % (label, r.get('text', text)))
                    self._json({'ok': True, 'conversation': label, 'conversation_id': conv_id,
                                'text': r.get('text', text)})
                else:
                    self._json(r)
            except Exception as e:
                self._json({'ok': False, 'error': str(e)[:120]})
        elif p == '/persona/apply':
            # 把自定义人设作为会话内角色设定注入当前官方云对话，立即生效
            cur = (dev.cfg.get('persona') if dev else None) or dict(DEFAULT_PERSONA)
            nick = cur.get('nick') or DEFAULT_PERSONA['nick']
            prompt = cur.get('prompt') or DEFAULT_PERSONA['prompt']
            directive = ('请记住并全程遵守以下角色设定：从现在起你的名字叫「%s」，%s'
                         '之后请始终以这个身份、性格和说话方式与我对话，不用复述本设定。') % (nick, prompt)
            ok = dev.send_text(directive[:400], label='⚙ 角色设定') if dev else False
            self._json({'ok': ok})
        elif p == '/selftest':
            if dev:
                text = '帮我发一条消息说我到家了'
                if 'text=' in self.path:
                    import urllib.parse
                    t = urllib.parse.unquote(self.path.split('text=')[1].split('&')[0])
                    if t.strip(): text = t.strip()[:60]
                dev.selftest(text)
            self._json({'ok': True})
        elif p == '/mic/probe':
            # 探测指定设备（或当前设备）0.35s 电平，判断是否有有效输入信号
            dev_id = None
            try: dev_id = int(self.path.split('id=')[1].split('&')[0])
            except Exception: pass
            self._json(probe_input(dev_id))
        elif p == '/mic/select':
            # 切换输入设备并立即重启音频采集
            try:
                dev_id = int(self.path.split('id=')[1].split('&')[0])
                probe = probe_input(dev_id)
                if dev:
                    dev.cfg['input_device'] = dev_id
                    with open(CFG_PATH, 'w', encoding='utf-8') as f:
                        json.dump(dev.cfg, f, ensure_ascii=False, indent=2)
                    if dev.connected:
                        dev.stop_audio()
                        dev.start_audio()
                self._json({'ok': True, 'device': dev_id, 'probe': probe})
            except Exception as e:
                self._json({'ok': False, 'err': str(e)[:120]})
        else:
            self._json({'ok': False}, 404)

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    start_device()
    print('[赛博太白] 虚拟设备服务就绪 http://127.0.0.1:%d' % PORT, flush=True)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
