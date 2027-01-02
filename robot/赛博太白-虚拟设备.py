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
PORT = int(os.environ.get('CHAT_PORT') or 8767)

SR_UP = 16000
FRAME_MS = 20          # 小智标准 20ms 帧：每帧 320 样本 → 1 个 OPUS 包匀速发送，避免 60ms 帧突发 3 包造成服务端抖动
FRAME_SAMPLES = int(SR_UP * FRAME_MS / 1000)
VAD_SILENCE_MS = 480   # 本地 VAD 断句阈值：说完停顿这么久就主动让云端立即出转写
VAD_TH = 0.0012        # 本地 VAD 人声能量阈值（原始信号，高于 1.5e-5 底噪约 80 倍）
BROADCAST_INTERVAL = 25  # 消息自动播报：每 25 秒自主轻量检查一次未读（默认关闭）

# 语音开关「消息自动播报」的指令关键词（去空格标点后匹配）
BROADCAST_ON_KW = ('打开消息自动播报', '开启消息自动播报', '打开自动播报', '开启自动播报',
                   '消息自动播报打开', '自动播报打开', '开启新消息提醒', '打开新消息提醒',
                   '打开自动朗读', '开启自动朗读', '自动朗读打开', '自动朗读开启',
                   '打开自动播报消息', '打开朗读', '开启朗读')
BROADCAST_OFF_KW = ('关闭消息自动播报', '关掉消息自动播报', '关闭自动播报', '关掉自动播报',
                    '消息自动播报关闭', '消息自动播报关掉', '自动播报关闭', '自动播报关掉',
                    '停止消息自动播报', '关闭新消息提醒', '别播报消息', '不要自动播报',
                    '关闭自动朗读', '关掉自动朗读', '自动朗读关闭', '自动朗读关掉',
                    '停止自动朗读', '关闭朗读', '不要自动朗读', '别自动朗读')

# 语音「撤回消息」「标记已读」指令关键词（本地即时执行，不依赖云端理解）
RECALL_KW = ('撤回刚才发的消息', '撤回上一条消息', '撤回刚才那条', '撤回刚发的',
             '撤回刚才的消息', '撤回最后一条', '把刚才发的消息撤回', '撤回消息', '撤回一下')
MARKREAD_KW = ('标记已读', '标为已读', '都标为已读', '全部标为已读', '全部已读',
               '设为已读', '消息已读', '已读所有消息', '清除未读')

TOOLS = [
    {
        'name': 'chat_send_message',
        'description': '发送一条短消息给同学/好友。当用户说"给同学发消息""告诉某人""帮我发""转告""帮我回复一下"时调用。'
                       '收件人规则：1) 用户明确说了发给谁就填 conversation（好友昵称）；'
                       '2) 用户没说发给谁时：如果已知配置了默认回复人就直接不填 conversation（系统会发给默认回复人）；'
                       '3) 如果既没配置默认回复人、也不是在回复刚读过的消息，请先不要调用本工具，先用一句话问清楚「要发给谁」，等用户回答后再调用；'
                       '4) 如果用户刚让你读了某人的未读消息，接着说"帮我回复一下…"，不填 conversation 就会回复给刚读消息的那个人。text 不超过 200 字。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'text': {'type': 'string', 'description': '要发送的消息内容'},
                'conversation': {'type': 'string', 'description': '目标好友昵称或群名；不填表示发给默认回复人 / 刚读过消息的人 / 最近私聊'}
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
        'description': '读取聊天里最近几条消息并朗读给用户，同时把该会话标记为已读。当用户问"读一下消息""最近聊了什么""有什么新消息"时调用。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'conversation': {'type': 'string', 'description': '会话名，默认同学私聊'},
                'limit': {'type': 'integer', 'description': '最多几条，默认 5'}
            }
        }
    },
    {
        'name': 'chat_mark_read',
        'description': '把聊天消息标记为已读，清除未读。当用户说"标记已读""都读过了""清除未读"时调用；不填 conversation 表示全部会话已读。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'conversation': {'type': 'string', 'description': '会话名或 ID；不填表示全部会话已读'}
            }
        }
    },
    {
        'name': 'chat_recall_message',
        'description': '撤回刚才发出的一条消息（仅限本人 5 分钟内发出的）。当用户说"撤回刚才发的消息""撤回上一条"时调用。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'conversation': {'type': 'string', 'description': '会话名或 ID；不填表示撤回最近发出的一条'},
                'message_id': {'type': 'string', 'description': '指定要撤回的消息 ID；一般不填，默认撤回最近一条'}
            }
        }
    },
    {
        'name': 'chat_voice_to_text',
        'description': '把对方发来的最新一条语音消息转成文字并朗读。当用户说"把语音转文字""这条语音说了什么""听不清，转成文字"时调用。',
        'inputSchema': {
            'type': 'object',
            'properties': {
                'conversation': {'type': 'string', 'description': '会话名；不填默认最近私聊 / 默认回复人'}
            }
        }
    }
]


DEFAULT_PERSONA = {
    'nick': 'AI',
    'prompt': '你是 AI，一个简洁可靠的语音助手。说话自然、不啰嗦，回答尽量短，适合语音播报；'
              '用户没有手机，主要靠你帮他把话发给同学，也帮他读消息、撤回消息、把语音转成文字。'
              '发消息规则：用户明确说了发给谁，就把对方昵称填进 conversation；'
              '用户没说发给谁时，如果系统已经配置了「默认回复人」，可以直接调用 chat_send_message 不填 conversation；'
              '如果没有默认回复人，先问一句「要发给谁呀」，不要自己猜；'
              '如果刚用 chat_latest_messages 读过某个人的消息，用户接着说「帮我回复一下…」「回他…」，直接调用 chat_send_message 不填 conversation，系统会自动发给刚读消息的那个人。'
              '当用户说「给同学/朋友发消息」「告诉他…」「转告…」时调用 chat_send_message，把要说的话完整放进 text，发送后简短确认即可。'
              '当用户说「读一下消息」「有什么新消息」时调用 chat_latest_messages（会自动标记已读）；'
              '说「撤回刚才发的消息」时调用 chat_recall_message；说「标记已读」时调用 chat_mark_read；'
              '说「把语音转文字」时调用 chat_voice_to_text。',
    'voice': 'zh-CN-XiaoxiaoNeural',
}
PERSONA_PRESETS = {
    'AI（默认）': DEFAULT_PERSONA,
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
                'openai_model': 'gpt-4o-mini', 'auto_broadcast': False, 'default_reply': ''}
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


def publish_pairing(device_token, code):
    """把 xiaozhi 6 位配对码发布到云端（chat_devices.xiaozhi_pairing_code），
    网页 Live 聊天在本地服务不可达时也能从 Supabase 读到码引导用户去 xiaozhi.me 配对。
    code 传空表示清除（配对成功后调用）。失败静默，不影响语音主流程。"""
    tok = (device_token or '').strip()
    if not tok:
        return
    try:
        payload = json.dumps({'p_token': tok, 'p_code': code or ''}).encode()
        req = urllib.request.Request(SUPABASE + '/rest/v1/rpc/chat_device_set_pairing', data=payload, headers={
            'apikey': ANON_KEY, 'Authorization': 'Bearer ' + ANON_KEY, 'Content-Type': 'application/json'
        }, method='POST')
        with urllib.request.urlopen(req, timeout=15) as r:
            json.loads(r.read().decode())
    except Exception:
        pass


GENERIC_CONV_WORDS = ('同学', '朋友', '好友', '对方', '他', '她', '私聊', '默认', '那个人')
GROUP_CONV_WORDS = ('群', '大厅', '公共')


def resolve_conv(tok, hint='', default_reply='', last_conv_id=''):
    """把口述的会话名/ID 解析成精确的会话 ID。
    未指明收件人时的优先级：
      1) 用户本次明确说的会话名/昵称；
      2) 刚读过消息的那个会话（用户说「帮我回复一下…」直接回给原发送者）；
      3) 配置的「默认回复人」（好友昵称）；
      4) 最近有消息的私聊会话。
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
        # 明确点名了默认回复人之外的好友/群名时，先做精确匹配
        if h and len(h) > 1:
            for c in convs:
                nm = c.get('name') or ''
                if nm and (h == nm or nm in h or h in nm):
                    return c['id'], nm
        if last_conv_id:
            for c in convs:
                if c['id'] == last_conv_id:
                    return c['id'], (c.get('name') or '会话')
        if default_reply:
            for c in direct:
                nm = c.get('name') or ''
                if nm and (nm == default_reply or default_reply in nm or nm in default_reply):
                    return c['id'], nm
        if direct:
            c = direct[0]
            return c['id'], (c.get('name') or '同学')
        if convs:
            c = convs[0]
            return c['id'], (c.get('name') or '会话')
        return '', ''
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


# 自动选麦时排除的虚拟/环回/独占设备名关键词
_BAD_MIC = ('声音映射器', '立体声混音', 'stereo mix', 'mapper', 'loopback')


def auto_pick_mic():
    """脚本自动挑最可用的麦克风，无需用户操作：
    优先真实物理麦克风与有信号的设备，选中的 id 写回配置持久化。
    返回 (device_id 或 None, 说明文字)。"""
    devs = list_input_devices()
    if not devs:
        return None, '未找到输入设备'
    # 只探测可打开、非虚拟混音的设备；WDM-KS 独占设备常打不开，靠 probe 排除
    cands = [d for d in devs if not any(k in d['name'].lower() for k in _BAD_MIC)]
    best = None
    for d in cands[:12]:
        p = probe_input(d['id'], dur=0.16)
        if not p.get('ok'):
            continue
        rms = p.get('rms', 0.0)
        nm = d['name'].lower()
        api = d['api'].lower()
        score = 0.0
        if rms > 0.0005:
            score += 10 + min(20, rms * 500)      # 有真实信号最优先
        elif rms > 0.00002:
            score += 2                             # 非纯零底噪
        if '麦克风' in nm or 'mic' in nm:
            score += 3
        if 'wasapi' in api or 'mme' in api:
            score += 2                             # 共享模式稳定
        if d['sr'] == SR_UP:
            score += 1
        if best is None or score > best[0]:
            best = (score, d['id'], d['name'], rms)
    if best is None:
        return None, '没有可打开的输入设备，请检查系统麦克风权限'
    _, dev_id, name, rms = best
    cfg = load_cfg()
    cfg['input_device'] = dev_id
    try:
        with open(CFG_PATH, 'w', encoding='utf-8') as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
    except Exception:
        pass
    tag = '有信号' if rms > 0.0005 else '待对着麦克风说话'
    return dev_id, '已自动选麦：%s（%s）' % (name[:30], tag)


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
            if kind in ('conn', 'status', 'call', 'mute', 'activation', 'persona', 'broadcast', 'face', 'transcript', 'chat'):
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
        self.auto_broadcast = bool(cfg.get('auto_broadcast', False))  # 消息自动播报（默认关闭）
        self.last_broadcast_unread = 0  # 上次已播报的未读数，用于识别"新到达"消息
        self.last_broadcast_check = 0.0 # 上次检查时间戳
        self.broadcasting = False     # 正在本地播报提醒，避免与云端 TTS 争抢扬声器
        self.last_level = 0.0        # 电平事件节流时间戳
        self.activation = ''
        self.published_code = ''      # 已发布到云端的配对码（去重 + 定期续期）
        self.pairing_published_at = 0.0
        self.last_read_conv_id = ''   # 最近一次朗读/查看的会话（「帮我回复一下」默认回给它）
        self.asr_capture = False      # 正在把一段音频走官方云转写（/asr 与语音转文字工具）
        self.asr_text = ''
        self.asr_event = None
        self.input_open = False       # 麦克风采集是否已打开（仅通话/聆听时打开）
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
        self.want_stop = False      # 休眠请求：断开云端并释放音频后保留本地 HTTP 监听

    # ---------- 音频 ----------
    def start_audio(self):
        """建立音频输出（扬声器）与 OPUS 编解码；麦克风在真正开始聆听/通话时才打开。"""
        self.codec = OpusCodec(self.down_sr)
        self.stream_out = sd.OutputStream(samplerate=self.down_sr, channels=1, dtype='float32',
                                         blocksize=int(self.down_sr * FRAME_MS / 1000),
                                         callback=self._spk_cb)
        self.stream_out.start()

    def open_input(self):
        """按需打开麦克风采集（通话/流式聆听期间才占用麦克风）。"""
        if self.input_open and self.stream_in is not None:
            return
        in_dev = self.cfg.get('input_device')
        if in_dev is None:
            in_dev, note = auto_pick_mic()
            self.cfg['input_device'] = in_dev
            self.hub.push('status', text=note)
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
        self.input_open = True

    def close_input(self):
        try:
            if self.stream_in:
                self.stream_in.stop()
                self.stream_in.close()
        except Exception:
            pass
        self.stream_in = None
        self.input_open = False
        self.vad_speaking = False
        self.vad_sent = False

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
        self.close_input()
        try:
            if self.stream_out:
                self.stream_out.stop()
                self.stream_out.close()
        except Exception:
            pass
        self.stream_out = None

    # ---------- MCP ----------
    def _resolve_target(self, hint=''):
        return resolve_conv(self.cfg['device_token'], hint,
                            default_reply=self.cfg.get('default_reply') or '',
                            last_conv_id=self.last_read_conv_id)

    def exec_tool(self, name, arguments):
        tok = self.cfg['device_token']
        try:
            if name == 'chat_send_message':
                text = str(arguments.get('text', '')).strip()
                conv_id, conv_name = self._resolve_target(arguments.get('conversation') or '')
                if not text:
                    return '消息内容为空'
                if not conv_id:
                    return '还没有可发送的好友会话，请先在网页端添加好友并发起私聊'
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
                conv_id, conv_name = self._resolve_target(arguments.get('conversation') or '')
                lim = min(8, max(1, int(arguments.get('limit', 5))))
                r = bridge_call(tok, 'messages', {'conversation': conv_id, 'limit': lim})
                msgs = r.get('messages', []) if r.get('ok') else []
                if not msgs:
                    return '「%s」里暂时没有消息' % conv_name
                if r.get('conversation_id'):
                    self.last_read_conv_id = r.get('conversation_id')
                # 朗读后即视为已读：同步水位，避免网页/语音都读过却仍全是未读
                try:
                    bridge_call(tok, 'mark_read', {'conversation': conv_id})
                except Exception:
                    pass
                parts = []
                last_audio = ''
                for m in msgs:
                    who = m.get('from', '对方')
                    if m.get('type') == 'audio':
                        last_audio = m.get('url') or last_audio
                        tr = (m.get('text') or '').strip()
                        parts.append('%s发来一条语音消息%s' % (who, ('：' + tr) if tr and tr != '[语音消息]' else ''))
                    else:
                        parts.append('%s说：%s' % (who, m.get('text', '')))
                if last_audio:
                    # 语音消息在云端朗读结束后自动播放原声（不重复朗读文字）
                    self._play_audio_later(last_audio)
                return '；'.join(parts)
            elif name == 'chat_voice_to_text':
                conv_id, conv_name = self._resolve_target(arguments.get('conversation') or '')
                r = bridge_call(tok, 'messages', {'conversation': conv_id, 'limit': 6})
                msgs = r.get('messages', []) if r.get('ok') else []
                audio_msg = next((m for m in reversed(msgs) if m.get('type') == 'audio' and m.get('url')), None)
                if not audio_msg:
                    return '「%s」里没有可转文字的语音消息' % conv_name
                if r.get('conversation_id'):
                    self.last_read_conv_id = r.get('conversation_id')
                text = self.transcribe_url(audio_msg.get('url'))
                if not text:
                    return '这条语音没有识别出文字（可能太短或音质不清）'
                try:
                    if audio_msg.get('id'):
                        bridge_call(tok, 'set_transcript', {'message_id': audio_msg['id'], 'text': text})
                except Exception:
                    pass
                self.hub.push('status', text='语音转文字：' + text)
                return '语音转文字结果是：' + text
            elif name == 'chat_mark_read':
                conv = str(arguments.get('conversation') or '').strip()
                args = {'conversation': conv} if conv else {}
                r = bridge_call(tok, 'mark_read', args)
                if r.get('ok'):
                    self.hub.push('status', text='已标记为已读' + ('：' + conv if conv else '（全部会话）'))
                    return '已标记为已读' + ('：' + conv if conv else '，全部会话未读已清零')
                return '标记已读失败：' + str(r.get('error'))
            elif name == 'chat_recall_message':
                args = {}
                for k in ('conversation', 'message_id'):
                    v = str(arguments.get(k) or '').strip()
                    if v:
                        args[k] = v
                r = bridge_call(tok, 'recall', args)
                if r.get('ok'):
                    self.hub.push('status', text='已撤回刚才发出的消息')
                    return '已撤回刚才发出的消息'
                return '撤回失败：' + str(r.get('error'))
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
        while not self.want_stop:
            try:
                cfg = ota(self.cfg)
                ws_url = (cfg.get('websocket') or {}).get('url') or WS_URL_FALLBACK
                token = (cfg.get('websocket') or {}).get('token')
                act = cfg.get('activation')
                if act:
                    # 未绑定：官方云返回 6 位配对码，等待用户在 xiaozhi.me 添加设备
                    self.activation = act.get('code', '')
                    self.hub.push('activation', code=self.activation, paired=False)
                    # 同步发布到云端：网页 Live 聊天无需本地服务也能看到配对码
                    if self.activation and self.activation != self.published_code:
                        self.published_code = self.activation
                        self.pairing_published_at = time.monotonic()
                        asyncio.create_task(asyncio.to_thread(
                            publish_pairing, self.cfg.get('device_token'), self.activation))
                else:
                    # 已绑定：配对码消失，设备正式连上用户自己的智能体
                    was_unbound = bool(self.activation)
                    self.activation = ''
                    self.hub.push('activation', code='', paired=True)
                    if was_unbound:
                        self.hub.push('status', text='配对成功！已连上你的 xiaozhi.me 智能体')
                        self.published_code = ''
                        asyncio.create_task(asyncio.to_thread(
                            publish_pairing, self.cfg.get('device_token'), ''))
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
                        self.open_input()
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
            if self.want_stop:
                break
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
                    if self.asr_capture:
                        # 语音转文字（/asr 或 chat_voice_to_text）：只取转写结果，不进入对话
                        self.asr_text = str(txt or '')
                        if self.asr_event:
                            self.asr_event.set()
                        continue
                    cmd = self._check_broadcast_cmd(txt)
                    if cmd is not None:
                        # 语音开/关「消息自动播报」：本地即时生效，无需云端理解该指令
                        from_text = self.text_input_expect is not None
                        self.text_input_expect = None
                        self.set_auto_broadcast(cmd)
                        if not from_text:
                            self.hub.push('chat', who='我(语音)', text=txt)
                        self.hub.push('status', text=('官方云已收到文字：' if from_text else '官方云识别：') + txt)
                    elif self._is_local_cmd(txt):
                        # 语音「撤回消息 / 标记已读」：本地即时执行，结果直接播报，避免云端误判
                        from_text = self.text_input_expect is not None
                        self.text_input_expect = None
                        if not from_text:
                            self.hub.push('chat', who='我(语音)', text=txt)
                        self.hub.push('status', text=('官方云已收到文字：' if from_text else '官方云识别：') + txt)
                        self._run_local_cmd(txt)
                    elif self.text_input_expect is not None:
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
                            self.hub.push('chat', who='AI', text=st_txt)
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
                # 每 10 分钟续期一次云端配对码，保证网页端 30 分钟新鲜窗口内可见
                if self.activation and time.monotonic() - self.pairing_published_at > 600:
                    self.pairing_published_at = time.monotonic()
                    asyncio.create_task(asyncio.to_thread(
                        publish_pairing, self.cfg.get('device_token'), self.activation))
                try:
                    cfg = await asyncio.to_thread(ota, self.cfg)
                    if not cfg.get('activation'):
                        self.activation = ''
                        self.hub.push('activation', code='', paired=True)
                        self.hub.push('status', text='检测到配对成功，正在重连你的智能体…')
                        self.published_code = ''
                        asyncio.create_task(asyncio.to_thread(
                            publish_pairing, self.cfg.get('device_token'), ''))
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

    # ---------- 消息自动播报（默认关闭，语音开/关） ----------
    def set_auto_broadcast(self, on):
        """打开/关闭消息自动播报并持久化；开启时把未读基线清零，立即检查一次。"""
        on = bool(on)
        self.auto_broadcast = on
        cfg = load_cfg()
        cfg['auto_broadcast'] = on
        save_cfg(cfg)
        self.cfg['auto_broadcast'] = on
        if on:
            self.last_broadcast_unread = 0
            self.last_broadcast_check = 0.0
        hub.push('broadcast', on=on)
        hub.push('status', text='消息自动播报已' + ('打开，有新消息会主动提醒你' if on else '关闭'))
        return on

    @staticmethod
    def _norm_cmd(txt):
        s = ''.join(str(txt or '').split())
        for k in ('，', '。', '！', '？', '?', '、', '~', '～', ':', '：', '吧', '呀', '啊', '一下', '帮我', '帮我把'):
            s = s.replace(k, '')
        return s

    def _check_broadcast_cmd(self, txt):
        """识别语音里的「打开/关闭消息自动播报」指令；返回 True/False/None。"""
        s = self._norm_cmd(txt)
        if any(k in s for k in BROADCAST_OFF_KW):
            return False
        if any(k in s for k in BROADCAST_ON_KW):
            return True
        return None

    def _is_local_cmd(self, txt):
        s = self._norm_cmd(txt)
        return any(k in s for k in RECALL_KW) or any(k in s for k in MARKREAD_KW)

    def _run_local_cmd(self, txt):
        """本地即时执行「撤回消息 / 标记已读」，并语音播报结果。"""
        tok = (self.cfg.get('device_token') or '').strip()
        if not tok:
            self.hub.push('status', text='未配置 Chat 设备凭据')
            return
        s = self._norm_cmd(txt)
        try:
            if any(k in s for k in RECALL_KW):
                r = bridge_call(tok, 'recall', {})
                tip = ('已撤回刚才发出的消息' if r.get('ok')
                       else '撤回失败：' + str(r.get('error', '未知错误')))
            elif any(k in s for k in MARKREAD_KW):
                r = bridge_call(tok, 'mark_read', {})
                tip = ('已标记为已读，未读已清零' if r.get('ok')
                       else '标记已读失败：' + str(r.get('error', '未知错误')))
            else:
                return
            self.hub.push('chat', who='AI', text=tip)
            self.hub.push('status', text=tip)
            self._speak_local(tip)
        except Exception as e:
            msg = '指令执行出错：' + str(e)[:80]
            self.hub.push('status', text=msg)
            self._speak_local(msg)

    def _play_pcm_blocking(self, pcm):
        """把 16kHz float32 单声道 PCM 直接推到扬声器播放并等待播完。"""
        sr = self.down_sr or SR_UP
        if sr != SR_UP:
            af = av.AudioFrame.from_ndarray(pcm.reshape(1, -1).astype(np.float32), format='fltp', layout='mono')
            af.sample_rate = SR_UP
            rs = av.AudioResampler(format='fltp', layout='mono', rate=sr)
            pcm = np.concatenate([rf.to_ndarray().reshape(-1).astype(np.float32) for rf in rs.resample(af)])
        self.broadcasting = True
        self.speaking = True
        while not self.play_q.empty():
            try: self.play_q.get_nowait()
            except queue.Empty: break
        self.play_q.put_nowait(pcm)
        self.hub.push('face', face='talk')
        time.sleep(len(pcm) / float(sr) + 0.35)
        self.broadcasting = False
        self.speaking = False
        while not self.audio_q.empty():
            try: self.audio_q.get_nowait()
            except queue.Empty: break
        if self.stream_on and self.ws and self.loop and self.running:
            async def _resume():
                try:
                    await self.ws.send(json.dumps({'type': 'listen', 'session_id': self.sid,
                                                   'state': 'start', 'mode': 'auto'}))
                    self.hub.push('face', face='listen')
                    self.hub.push('status', text='随时开口，继续说话…')
                except Exception:
                    pass
            self.loop.call_soon_threadsafe(lambda: asyncio.create_task(_resume()))
        else:
            self.hub.push('face', face='idle')

    def _speak_local(self, text):
        """本地合成并直接推扬声器播报短提醒（不经云端、不依赖麦克风）。"""
        voice = (self.cfg.get('persona') or {}).get('voice') or 'zh-CN-XiaoxiaoNeural'
        def run():
            try:
                pcm = self._tts_to_pcm(text, voice)  # 16kHz float32
                self._play_pcm_blocking(pcm)
            except Exception as e:
                self.broadcasting = False
                self.speaking = False
                self.hub.push('status', text='播报合成失败：' + str(e)[:80])
        threading.Thread(target=run, daemon=True).start()

    @staticmethod
    def _decode_audio_bytes(data):
        """把 webm/opus、mp4/aac、ogg 等任意常见音频解码成 16kHz float32 单声道 PCM。"""
        import io
        out = []
        with av.open(io.BytesIO(data)) as container:
            stream = next((s for s in container.streams if s.type == 'audio'), None)
            if stream is None:
                return np.zeros(0, dtype=np.float32)
            rs = av.AudioResampler(format='fltp', layout='mono', rate=SR_UP)
            for frame in container.decode(stream):
                frame.pts = None
                for rf in rs.resample(frame):
                    out.append(rf.to_ndarray().reshape(-1).astype(np.float32))
        if not out:
            return np.zeros(0, dtype=np.float32)
        return np.concatenate(out)

    def _play_audio_url(self, url):
        """下载聊天里的语音消息并在本机扬声器播放原声。"""
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'cyber-taibai/1.0'})
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read()
            pcm = self._decode_audio_bytes(data)
            if pcm.size == 0:
                self.hub.push('status', text='语音消息为空，无法播放')
                return False
            self.hub.push('status', text='正在播放对方的语音消息…')
            self._play_pcm_blocking(pcm)
            return True
        except Exception as e:
            self.hub.push('status', text='语音播放失败：' + str(e)[:80])
            return False

    def _play_audio_later(self, url):
        """等当前云端 TTS 朗读结束后再播放语音原声，避免两个声音叠在一起。"""
        def run():
            t0 = time.monotonic()
            while (self.speaking or self.text_busy) and time.monotonic() - t0 < 20:
                time.sleep(0.15)
            time.sleep(0.35)
            self._play_audio_url(url)
        threading.Thread(target=run, daemon=True).start()

    def _transcribe_pcm(self, pcm, timeout=15.0):
        """把 16kHz PCM 通过官方云 ASR 转成文字（复用设备正常上行链路）。"""
        if not self.connected or not self.ws or not self.sid or not self.loop:
            return ''
        if pcm is None or len(pcm) < int(SR_UP * 0.2):
            return ''
        ev = threading.Event()
        self.asr_event = ev
        self.asr_text = ''
        self.asr_capture = True
        prev_stream = self.stream_on
        def send(msg):
            if self.ws and self.loop:
                asyncio.run_coroutine_threadsafe(self.ws.send(json.dumps(msg)), self.loop).result(timeout=3)
        try:
            send({'type': 'listen', 'session_id': self.sid, 'state': 'start', 'mode': 'auto'})
            for i in range(0, len(pcm), FRAME_SAMPLES):
                chunk = pcm[i:i + FRAME_SAMPLES]
                if len(chunk) < FRAME_SAMPLES:
                    chunk = np.pad(chunk, (0, FRAME_SAMPLES - len(chunk)))
                self.audio_q.put_nowait(chunk)
                time.sleep(FRAME_MS / 1000.0)
            send({'type': 'listen', 'session_id': self.sid, 'state': 'stop'})
            ev.wait(timeout)
            try:
                send({'type': 'abort', 'session_id': self.sid})
            except Exception:
                pass
            text = (self.asr_text or '').strip()
            if prev_stream and self.ws and self.running:
                try:
                    send({'type': 'listen', 'session_id': self.sid, 'state': 'start', 'mode': 'auto'})
                except Exception:
                    pass
            return text
        except Exception:
            return ''
        finally:
            self.asr_capture = False
            self.asr_event = None
            self.pending_finalize = False
            self.text_input_expect = None

    def transcribe_url(self, url):
        """下载聊天语音消息并转写成文字；设备未连上官方云或解码失败返回空字符串。"""
        try:
            req = urllib.request.Request(url, headers={'User-Agent': 'cyber-taibai/1.0'})
            with urllib.request.urlopen(req, timeout=20) as resp:
                data = resp.read()
            pcm = self._decode_audio_bytes(data)
            if pcm.size == 0:
                return ''
            return self._transcribe_pcm(pcm)
        except Exception as e:
            self.hub.push('status', text='语音转文字失败：' + str(e)[:80])
            return ''

    def broadcast_tick(self):
        """自主检查新消息（单次轻量 RPC）：只在「自动朗读已打开且有未读」时出声，
        其余时间完全静默。有新消息时朗读来源与内容，语音消息直接播放原声。"""
        if not self.auto_broadcast or not self.connected or self.broadcasting:
            return {'ok': True, 'announced': False}
        tok = (self.cfg.get('device_token') or '').strip()
        if not tok:
            return {'ok': False, 'error': '未配置设备凭据'}
        if self.speaking or self.text_busy or self.selftest_busy:
            return {'ok': True, 'announced': False, 'busy': True}
        try:
            st = bridge_call(tok, 'status')
            if not st.get('ok'):
                return {'ok': False, 'error': st.get('error')}
            unread = int(st.get('unread') or 0)
            if unread < self.last_broadcast_unread:
                self.last_broadcast_unread = unread  # 用户已读，基线回落
            if unread <= self.last_broadcast_unread:
                return {'ok': True, 'unread': unread, 'announced': False}
            self.last_broadcast_unread = unread
            # 取有未读的会话，朗读其中的新消息
            conv_id, conv_name, preview = '', '', ''
            audio_url = ''
            try:
                cv = bridge_call(tok, 'conversations').get('conversations', [])
                target = next((c for c in cv if int(c.get('unread') or 0) > 0), None)
                if target:
                    conv_id, conv_name = target['id'], target.get('name') or '对方'
                    rr = bridge_call(tok, 'messages', {'conversation': conv_id, 'limit': 4})
                    msgs = [m for m in rr.get('messages', []) if m.get('from') != '我'] or rr.get('messages', [])
                    parts = []
                    for m in msgs:
                        if m.get('type') == 'audio':
                            audio_url = m.get('url') or audio_url
                            tr = (m.get('text') or '').strip()
                            parts.append('一条语音消息' + ('：' + tr if tr and tr != '[语音消息]' else ''))
                        else:
                            parts.append(str(m.get('text') or ''))
                    preview = '，'.join(parts)[:120]
                    try:
                        bridge_call(tok, 'mark_read', {'conversation': conv_id})
                    except Exception:
                        pass
                    self.last_read_conv_id = conv_id
            except Exception:
                pass
            tip = '叮，%s发来新消息' % (conv_name or '好友')
            if preview:
                tip += '：' + preview
            self.hub.push('chat', who='AI', text=tip)  # 主动消息样式，无任何提问气泡
            self.hub.push('status', text='消息自动朗读：' + tip)
            if audio_url:
                # 语音消息：直接播放原声
                threading.Thread(target=self._play_audio_url, args=(audio_url,), daemon=True).start()
            else:
                self._speak_local(tip)
            return {'ok': True, 'unread': unread, 'announced': True, 'tip': tip}
        except Exception as e:
            return {'ok': False, 'error': str(e)[:120]}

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
                if e['kind'] == 'chat' and e.get('who') == 'AI':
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
            self.open_input()
            self.set_stream(True)
            self.hub.push('call', on=True)
        else:
            self.muted = False
            self._play_tone([587.33, 440.0])   # D5→A4 下行，挂断感
            self.set_stream(False)
            self.close_input()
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
        if on:
            try:
                self.open_input()
            except Exception as e:
                self.hub.push('status', text='麦克风打开失败：' + str(e)[:80])
        elif not self.call_mode:
            self.close_input()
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
HTML = r'''<!DOCTYPE html><html lang="zh-CN"><head>
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>AI</title>
<style>
:root{--paper:#F7F6F2;--card:#fff;--ink:#18181B;--muted:#71717A;--line:#E6E5E0;--brand:#2563EB;--oled:#0C1116;--glow:#7CE0C3}
*{box-sizing:border-box}html,body{margin:0;height:100%}
body{background:var(--paper);color:var(--ink);font-family:-apple-system,"Microsoft YaHei UI","PingFang SC",sans-serif;display:flex;align-items:center;justify-content:center;padding:20px}
.app{width:100%;max-width:440px;height:min(560px,94vh);background:var(--card);border:1px solid var(--line);border-radius:24px;box-shadow:0 14px 44px rgba(24,24,27,.08);overflow:hidden;display:flex;flex-direction:column}
.head{display:flex;align-items:center;justify-content:center;gap:8px;padding:14px 18px 6px;font-weight:700;font-size:15px}
.head .dot{width:9px;height:9px;border-radius:50%;background:#D4D4D8;transition:.2s}
.head .dot.on{background:#16A34A;box-shadow:0 0 0 4px rgba(22,163,74,.16)}
.stage{flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:10px 22px 0}
.shell{width:100%;max-width:300px;background:#fff;border:1px solid #E8E6E0;border-radius:26px;padding:20px 18px;box-shadow:0 8px 24px rgba(24,24,27,.05);text-align:center;transition:transform .25s}
.shell.nod{transform:rotate(-3deg) translateY(2px)}
.oled{background:var(--oled);border-radius:16px;height:170px;display:flex;align-items:center;justify-content:center;position:relative;overflow:hidden;box-shadow:inset 0 0 40px rgba(124,224,195,.08)}
.oled svg{width:140px;height:108px;filter:drop-shadow(0 0 7px rgba(124,224,195,.45))}
.oled-label{position:absolute;bottom:8px;left:0;right:0;text-align:center;font:9px Consolas,monospace;letter-spacing:.12em;color:#6EE7C8}
.oled-ticker{position:absolute;left:0;right:0;bottom:24px;height:20px;overflow:hidden;pointer-events:none;white-space:nowrap}
.oled-ticker span{display:inline-block;white-space:nowrap;padding-left:100%;font:12px/20px -apple-system,"Microsoft YaHei UI",sans-serif;color:#7CE0C3;animation:oledScroll 8s linear infinite}
@keyframes oledScroll{0%{transform:translateX(0)}100%{transform:translateX(-100%)}}
.mike{width:86px;height:86px;border-radius:50%;border:none;cursor:pointer;margin:18px auto 6px;background:var(--brand);color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;box-shadow:0 10px 26px rgba(37,99,235,.3);font-size:12px;font-weight:700;transition:.18s}
.mike:hover{transform:translateY(-2px)}.mike.rec{background:#EF4444;box-shadow:0 0 0 12px rgba(239,68,68,.14),0 10px 26px rgba(239,68,68,.3)}
.mike:disabled{background:#D4D4D8;cursor:not-allowed;box-shadow:none}
.mike svg{width:24px;height:24px}
.status{font-size:12px;color:var(--muted);line-height:1.5;min-height:36px;padding:0 8px}
.paircode{display:none;font:700 30px/1.1 Consolas,monospace;letter-spacing:.16em;color:#B45309;background:#FFFBEB;border:1px dashed #F59E0B;border-radius:10px;padding:9px 16px;margin:0 auto}
.paircode.show{display:inline-block}
.pairhint{display:none;font-size:11px;color:#92400E;line-height:1.6;margin-top:8px}
.pairhint.show{display:block}
.bcast{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px 0 5px;border-radius:999px;border:1px solid var(--line);background:#F4F4F5;color:var(--muted);font:600 10.5px/1 inherit;cursor:pointer;transition:.18s;margin-left:4px}
.bcast .knob{width:12px;height:12px;border-radius:50%;background:#A1A1AA;transition:.18s}
.bcast.on{background:#EFF6FF;border-color:#BFDBFE;color:#1D4ED8}
.bcast.on .knob{background:var(--brand);box-shadow:0 0 0 2px rgba(37,99,235,.18)}
</style></head><body>
<div class="app" id="app">
 <div class="head"><span class="dot" id="dot"></span><span id="brandNick">AI</span><button type="button" class="bcast" id="bcastBtn" role="switch" aria-checked="false" title="消息自动朗读开关（有新消息时主动提示并朗读）"><span class="knob"></span><span id="bcastText">自动朗读</span></button></div>
 <div class="stage">
  <div class="shell" id="shell">
   <div class="oled"><svg id="face" viewBox="0 0 120 92"></svg><div class="oled-ticker"><span id="ticker"></span></div><div class="oled-label" id="oledLabel">IDLE · 待机中</div></div>
   <button class="mike" id="mike" disabled><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/></svg><span id="mikeText">连接中…</span></button>
   <div class="status" id="status">正在连接…</div>
  </div>
  <div class="paircode" id="pairCode">------</div>
  <div class="pairhint" id="pairHint">去 xiaozhi.me 控制台 → 智能体 → 添加设备，输入上方 6 位配对码即可自动连接</div>
 </div>
</div>
<script>
const FACES={
 idle:'<rect x="26" y="28" width="16" height="16" rx="8" fill="#7CE0C3"/><rect x="78" y="28" width="16" height="16" rx="8" fill="#7CE0C3"/><path d="M46 62 Q60 74 74 62" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/>',
 listen:'<circle cx="34" cy="36" r="8" fill="#7CE0C3"/><circle cx="86" cy="36" r="8" fill="#7CE0C3"/><ellipse cx="60" cy="66" rx="9" ry="12" fill="#7CE0C3"/>',
 think:'<circle cx="34" cy="34" r="7" fill="#7CE0C3"/><circle cx="86" cy="34" r="7" fill="#7CE0C3"/><path d="M48 64 Q60 58 72 64" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><circle cx="42" cy="14" r="3" fill="#7CE0C3"/><circle cx="56" cy="9" r="3" fill="#7CE0C3"/>',
 talk:'<path d="M24 36 Q34 24 44 36" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M76 36 Q86 24 96 36" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><ellipse cx="60" cy="64" rx="13" ry="11" fill="#7CE0C3"/>',
 happy:'<path d="M24 38 Q34 26 44 38" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M76 38 Q86 26 96 36" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/><path d="M42 58 Q60 80 78 58" stroke="#7CE0C3" stroke-width="4" fill="none" stroke-linecap="round"/>'
};
const LABEL={idle:'IDLE · 待机中',listen:'LISTENING · 聆听中',think:'THINKING · 思考中',talk:'SPEAKING · 说话中',happy:'HAPPY · 完成'};
let seq=0,rec=false,connected=false,bcastOn=false;
const $=id=>document.getElementById(id);
function face(k){$('face').innerHTML=FACES[k]||FACES.idle;$('oledLabel').textContent=LABEL[k]||(k||'').toUpperCase();if(k==='happy'||k==='idle'){$('shell').classList.add('nod');setTimeout(()=>$('shell').classList.remove('nod'),260)}if(k==='idle'||k==='listen')ticker('')}
function ticker(t){const el=$('ticker');const s=String(t||'').trim();if(!s){el.textContent='';el.style.animation='none';return}if(el.textContent===s&&el.style.animation&&el.style.animation!=='none')return;el.textContent=s;el.style.animation='none';void el.offsetWidth;const dur=Math.max(4,Math.min(18,s.length*0.32));el.style.animation='oledScroll '+dur+'s linear infinite'}
async function post(p,b){return fetch(p,b===undefined?{}:b===1?{method:'POST'}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b||{})}).then(r=>r.json())}
function syncBtn(){
 $('mike').disabled=!connected;
 $('mike').classList.toggle('rec',rec);
 $('mikeText').textContent=!connected?'连接中…':(rec?'停止语音':'开始语音');
 $('dot').classList.toggle('on',connected);
}
function syncBcast(){
 $('bcastBtn').classList.toggle('on',bcastOn);
 $('bcastBtn').setAttribute('aria-checked',bcastOn?'true':'false');
 $('bcastText').textContent=bcastOn?'自动朗读 · 开':'自动朗读';
}
$('bcastBtn').onclick=async()=>{const next=!bcastOn;try{const r=await post(next?'/broadcast/on':'/broadcast/off',1);bcastOn=typeof r.on==='boolean'?r.on:next;syncBcast()}catch(e){}};
$('mike').onclick=async()=>{if(!connected)return;rec=!rec;syncBtn();await post(rec?'/call/start':'/call/end',1)};
async function poll(){
 try{
  const ev=await post('/events?since='+seq);
  for(const e of ev.events||[]){seq=e.seq;
   if(e.kind==='status')$('status').textContent=e.text;
   else if(e.kind==='face')face(e.face);
   else if(e.kind==='call'){rec=!!e.on;syncBtn()}
   else if(e.kind==='conn'){connected=!!e.ok;if(!connected)rec=false;syncBtn()}
   else if(e.kind==='activation'){
    if(e.paired||!e.code){$('pairCode').classList.remove('show');$('pairHint').classList.remove('show')}
    else{$('pairCode').textContent=e.code;$('pairCode').classList.add('show');$('pairHint').classList.add('show')}
   }
   else if(e.kind==='persona')$('brandNick').textContent=e.nick||'AI';
   else if(e.kind==='broadcast'){bcastOn=!!e.on;syncBcast()}
   else if(e.kind==='transcript')ticker(e.text||'');
   else if(e.kind==='chat'&&e.who==='AI')ticker(e.text||'');
   else if(e.kind==='vad'&&e.on)ticker('正在聆听…');
  }
 }catch(e){}
 setTimeout(poll,200);
}
poll();
</script></body></html>'''


hub = EventHub()
INSTANCE_ID = uuid.uuid4().hex  # 每次服务启动不同，网页端据此识别服务重启并重置事件序号
dev = None
dev_lock = threading.Lock()
LAST_HTTP = time.monotonic()   # 最近一次网页/接口访问时间（无人访问且不在通话时自动退出，避免后台常驻）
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
        dev.want_stop = False
        hub.push('broadcast', on=bool(dev.auto_broadcast))  # 让网页/本地页一打开就显示真实开关状态
        def run():
            loop = asyncio.new_event_loop()
            asyncio.set_event_loop(loop)
            try:
                task = loop.create_task(dev.run())
                try:
                    loop.run_until_complete(task)
                except asyncio.CancelledError:
                    pass
            except Exception as e:
                hub.push('status', text='服务异常，正在重启…（%s）' % str(e)[:150])
                hub.push('conn', ok=False, sid=None)
            finally:
                dev.alive = False
                dev.connected = False
                dev.running = False
                dev.ws = None
                try:
                    loop.close()
                except Exception:
                    pass
        threading.Thread(target=run, daemon=True).start()
        def broadcast_loop():
            """消息自动播报定时轮询线程：仅在开启时按 BROADCAST_INTERVAL 轻量检查。"""
            while dev and dev.alive:
                time.sleep(1.0)
                if not dev or not dev.alive or not dev.auto_broadcast:
                    continue
                if time.monotonic() - dev.last_broadcast_check >= BROADCAST_INTERVAL:
                    res = dev.broadcast_tick()
                    if not (isinstance(res, dict) and res.get('busy')):
                        dev.last_broadcast_check = time.monotonic()
        threading.Thread(target=broadcast_loop, daemon=True).start()


def stop_device():
    """休眠：断开官方云、关闭麦克风与音频，但保留本地 HTTP 监听；下次打开 Live 页面自动唤醒。"""
    global dev
    d = dev
    if not d or not d.alive:
        return
    d.want_stop = True
    d.call_mode = False
    d.stream_on = False
    d.speaking = False
    d.want_stream = False
    try:
        loop = d.loop
        if loop and loop.is_running():
            def _cancel():
                for t in asyncio.all_tasks(loop):
                    t.cancel()
            loop.call_soon_threadsafe(_cancel)
    except Exception:
        pass
    try:
        d.stop_audio()
    except Exception:
        pass
    hub.push('conn', ok=False, sid=None)
    hub.push('face', face='idle')


def maybe_wake_device():
    """任意本地接口访问（例如打开 Live 页面轮询 /events）都会唤醒休眠中的语音设备。"""
    if dev is None or not dev.alive:
        try:
            start_device()
        except Exception as e:
            print('[赛博太白] 唤醒语音服务失败：%s' % e, flush=True)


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
        sys_prompt = '你是%s。%s' % (persona.get('nick', 'AI'), persona.get('prompt', ''))
        # 注入自定义人设作为默认 system（若调用方未给 system）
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
    def _cors(self):
        """允许网页端「Live 聊天」从 GitHub Pages / 本地开发地址跨源访问本机设备服务。"""
        origin = self.headers.get('Origin')
        self.send_header('Access-Control-Allow-Origin', origin if origin else '*')
        if origin:
            self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Max-Age', '600')

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def _json(self, obj, code=200):
        b = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(b)))
        self.send_header('Cache-Control', 'no-store')
        self._cors()
        self.end_headers()
        self.wfile.write(b)

    def _json_start(self):
        self.send_response(200)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Connection', 'close')
        self._cors()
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
        self._cors()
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
        global LAST_HTTP
        LAST_HTTP = time.monotonic()
        maybe_wake_device()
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
            self._json({'events': hub.since(n), 'instance': INSTANCE_ID})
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
        elif self.path.startswith('/settings'):
            cfg = load_cfg()
            self._json({'default_reply': cfg.get('default_reply') or '',
                        'auto_broadcast': bool(dev.auto_broadcast) if dev else bool(cfg.get('auto_broadcast'))})
        elif self.path.startswith('/broadcast'):
            cfg = load_cfg()
            self._json({'on': bool(dev.auto_broadcast) if dev else bool(cfg.get('auto_broadcast')),
                        'interval': BROADCAST_INTERVAL,
                        'last_unread': dev.last_broadcast_unread if dev else 0})
        else:
            b = HTML.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(b)))
            self._cors()
            self.end_headers()
            self.wfile.write(b)

    def do_POST(self):
        global LAST_HTTP
        LAST_HTTP = time.monotonic()
        maybe_wake_device()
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
        elif p == '/broadcast/on':
            on = dev.set_auto_broadcast(True) if dev else True
            self._json({'ok': True, 'on': on})
        elif p == '/broadcast/off':
            on = dev.set_auto_broadcast(False) if dev else False
            self._json({'ok': True, 'on': on})
        elif p == '/broadcast/check':
            # 手动触发一次检查（便于验证开关行为，不改变开关状态）
            self._json(dev.broadcast_tick() if dev else {'ok': False, 'error': '设备未启动'})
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
        elif p == '/settings':
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
            except Exception:
                body = {}
            cfg = load_cfg()
            if 'default_reply' in body:
                cfg['default_reply'] = str(body.get('default_reply') or '').strip()[:24]
                save_cfg(cfg)
                if dev:
                    dev.cfg['default_reply'] = cfg['default_reply']
                hub.push('status', text=('默认回复人已设为「%s」' % cfg['default_reply']) if cfg['default_reply'] else '已清除默认回复人')
            self._json({'ok': True, 'default_reply': cfg.get('default_reply') or ''})
        elif p == '/asr':
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
            except Exception:
                body = {}
            url = str(body.get('url') or '').strip()
            if not url.startswith('http'):
                self._json({'ok': False, 'error': '缺少语音地址'})
                return
            text = dev.transcribe_url(url) if dev else ''
            self._json({'ok': bool(text), 'text': text, 'error': '' if text else '转写失败（需设备已连接官方云）'})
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
                if dev:
                    conv_id, conv_name = dev._resolve_target(conv)
                else:
                    conv_id, conv_name = resolve_conv(tok, conv, default_reply=load_cfg().get('default_reply') or '')
                if not conv_id:
                    self._json({'ok': False, 'error': '没有可发送的会话'})
                    return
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
        elif p == '/bridge/read':
            # 标记已读（缺省全部会话；可传 conversation）
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
            except Exception:
                body = {}
            tok = (load_cfg().get('device_token') or '').strip()
            if not tok:
                self._json({'ok': False, 'error': '未配置 Chat 设备凭据'})
                return
            conv = str(body.get('conversation') or '').strip()
            args = {'conversation': conv} if conv else {}
            try:
                r = bridge_call(tok, 'mark_read', args)
                if r.get('ok'):
                    hub.push('status', text='已标记为已读' + ('：' + conv if conv else '（全部会话）'))
                self._json(r)
            except Exception as e:
                self._json({'ok': False, 'error': str(e)[:120]})
        elif p == '/bridge/recall':
            # 撤回最近发出的一条消息（可传 conversation / message_id，仅限 5 分钟内）
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', '0'))).decode('utf-8'))
            except Exception:
                body = {}
            tok = (load_cfg().get('device_token') or '').strip()
            if not tok:
                self._json({'ok': False, 'error': '未配置 Chat 设备凭据'})
                return
            args = {}
            for k in ('conversation', 'message_id'):
                v = str(body.get(k) or '').strip()
                if v:
                    args[k] = v
            try:
                r = bridge_call(tok, 'recall', args)
                if r.get('ok'):
                    hub.push('status', text='已撤回刚才发出的消息')
                    hub.push('chat', who='AI', text='已撤回刚才发出的消息')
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


IDLE_EXIT_SECONDS = int(os.environ.get('CHAT_IDLE_SECONDS') or 45)  # 无网页访问且不在通话时，空闲这么久进入休眠


def _idle_watchdog():
    """按需运行：Live 页面开着时每 300ms 轮询一次 /events，空闲计时不断刷新，设备保持在线；
    页面关闭或离开 Live 后 IDLE_EXIT_SECONDS 秒无访问且不在通话/播报中，设备进入休眠：
    断开官方云、关闭麦克风与音频（不占麦克风、不连云、不朗读），只保留本地 HTTP 监听，
    下次打开 Live 页面时自动唤醒。"""
    while True:
        time.sleep(2)
        if time.monotonic() - LAST_HTTP < IDLE_EXIT_SECONDS:
            continue
        d = dev
        if d and (d.call_mode or d.stream_on or d.broadcasting or d.text_busy or d.selftest_busy):
            continue
        if d and d.alive:
            try:
                stop_device()
                print('[赛博太白] 空闲超过 %d 秒，语音服务进入休眠（不占麦克风、不连云）' % IDLE_EXIT_SECONDS, flush=True)
            except Exception as e:
                print('[赛博太白] 进入休眠失败：%r' % e, flush=True)


def _service_already_running():
    import socket
    try:
        with socket.create_connection(('127.0.0.1', PORT), timeout=0.6):
            return True
    except OSError:
        return False


if __name__ == '__main__':
    # 单实例：开机自启与手动运行同时存在时，只保留先启动的那一个
    if _service_already_running():
        print('[赛博太白] 语音服务已在运行（127.0.0.1:%d），无需重复启动' % PORT, flush=True)
        os._exit(0)
    # 启动后不主动连接官方云：首次有页面/接口访问（如打开 Live 聊天）时才唤醒设备；
    # 进程常驻仅提供本地 HTTP 接口，空闲时休眠（不占麦克风、不连云、不朗读）。
    threading.Thread(target=_idle_watchdog, daemon=True).start()
    print('[赛博太白] 虚拟设备服务就绪 http://127.0.0.1:%d（打开 Live 页面自动唤醒）' % PORT, flush=True)
    ThreadingHTTPServer(('127.0.0.1', PORT), Handler).serve_forever()
