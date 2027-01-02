# 赛博太白 · 虚拟小智设备（官方云，零本地识别模型）

把一台电脑模拟成小智 2.0 设备，直连官方免费云 `xiaozhi.me`，用语音收发 Chat 消息。与 ESP32-S3 实物赛博太白**同一条链路**，硬件端零算力：

```
麦克风(OPUS) ──▶ 官方 xiaozhi.me 云(ASR + LLM + TTS，免费)
                        │ WebSocket 上的设备端 MCP(JSON-RPC 2.0)
                        ▼
                 chat_device_bridge ──▶ 聊天消息收发
                        │
官方云 TTS(OPUS) ◀── 扬声器朗读
```

语音算力全在官方云，本机只做 OPUS 编解码与音频采集/播放（走本机声卡，**不经过浏览器，无需网页麦克风权限**）。无需部署 Edge Function。

**接入方式：自己注册 xiaozhi.me + 配对码绑定（不预置任何账号 token）**
- 首次启动会随机生成一台全新、未绑定的虚拟设备身份（随机 MAC + client_id），OTA 返回 6 位配对码并显示在窗口顶部卡片。
- 用户自行在 [xiaozhi.me 控制台](https://xiaozhi.me/console/agents) 注册 / 登录 →「智能体」→「+ 添加设备」→ 输入配对码，绑定后设备自动检测并重连到**用户自己的智能体**（人设、音色、记忆都在用户账号里）。
- 点「换一台新设备」可随时重新生成身份拿新配对码；「我已输入，检查绑定」可立即触发检测。

## 快速开始

1. 安装依赖（Python 3.10+，需本机可用麦克风与扬声器）：
   ```bash
   pip install -r requirements.txt
   ```
2. 启动（无需手动填 token，首次运行自动生成配置 `赛博太白-设备配置.json`）：
   ```bash
   python 赛博太白-虚拟设备.py
   ```
3. 浏览器打开 `http://127.0.0.1:8767/`，按顶部配对卡片的 6 位配对码去 xiaozhi.me 添加设备，绑定成功后点「开启语音」即可**连续流式对话**（`listen mode=auto`，云端 VAD 自动断句，无需每次按键；TTS 朗读时自动暂停上行避免回声，读完自动恢复聆听）。

   **给同学发消息（Chat 消息桥接，核心用途）**：点顶部「💬 给同学发消息」打开面板，粘贴 Chat 设备凭据（`device_token`，从 Chat 网页版 / Android App → 账号与设置 → 桌面机器人接入 → 生成新设备凭据），即可：
   - **打字直发（最稳）**：默认选中「同学（私聊）」，输入内容点「发给同学」，走 `chat_device_bridge` 直连入库，**不依赖麦克风/语音识别**，同学手机上的 Chat 立刻收到；也可下拉切到「公共大厅」等会话。
   - **语音/文字口述发送**：配好凭据后设备向官方云暴露 `chat_send_message` / `chat_get_unread` / `chat_latest_messages` 三个 MCP 工具，对着设备或通话说「给同学发条消息说我到家了」即可由官方云调用工具发出。**不填会话名时默认精准发给同学私聊**（会话解析用 ID，规避私聊会话无名称的问题）；说「发到公共大厅」才发群聊。
   - 凭据与「自助 xiaozhi.me 配对」**相互独立**：点「换一台新设备」重新配对不会清空 `device_token`，发消息能力保留。
   - 对应接口：`GET /bridge`（状态与会话列表）、`POST /bridge/config`（保存凭据）、`POST /bridge/send`（直接发消息，`conversation` 留空即发同学私聊）。凭据只存本地 gitignored 配置，不写进脚本或仓库。

   > `赛博太白-设备配置.json` 含设备身份与可选明文 Token，**已加入 .gitignore，切勿提交到公开仓库**。

   **文字聊天（无需麦克风）**：右侧聊天区底部可直接打字回车发送，支持任意长度问题。
   注意：官方云 `listen state=detect` 只接受唤醒词短文本（长文本会回 `Detect is only for wake words, do not send long texts.` 被拒），
   因此文字聊天改为**本地 edge_tts 合成标准语音 → 20ms OPUS 上行 → 官方云 ASR/LLM/MCP/TTS**，
   与真实麦克风语音同一条已验证链路，长问题也能完整回答，并同样触发设备端 MCP 工具、朗读回复。
   接口为 `POST /text?text=<内容>`（≤400 字）。

   **人物设定（自定义角色）**：点顶部「⚙ 人物设定」可自定义助手昵称、角色介绍（人设提示词）、
   文字合成音色，内置 5 个快速模板，保存到本地 `赛博太白-设备配置.json` 的 `persona` 字段。
   - 「应用到当前对话」（`POST /persona/apply`）把人设作为会话内角色设定注入官方云，立即生效；
   - 永久生效（含语音对话）：点「复制人设提示词」后粘贴到 `xiaozhi.me` 控制台 → 智能体 → 配置角色 → 角色介绍并保存
     （官方云人设只在控制台配置，设备协议不提供下发 system prompt 的消息）。
   - 接口：`GET /persona`（返回 persona/presets/voices）、`POST /persona`（保存）。

   **通话模式（原生语音通话体验）**：点「📞 通话」进入沉浸式通话界面，自动开流式语音、接通/挂断提示音、
   动态表情（思考 / 说话 / 聆听 / 开心）、实时字幕；说话时自动打断（barge-in）TTS 朗读，接近真人通话节奏。

## OpenAI 兼容 API（本地路由 / 可暴露公网）

把这台虚拟设备当作一个标准 OpenAI 兼容模型服务，任何支持 `base_url` 的客户端（OpenAI SDK、LangChain、Dify、Cursor、自定义脚本）都能直接调用：

- `GET /v1/models` — 模型列表（默认 `gpt-4o-mini` 与 `cyber-taobai`）
- `POST /v1/chat/completions` — 标准请求体，支持 `stream: true`（SSE）与 Bearer 鉴权

点窗口顶部「🔑 API 配置」可查看/复制 API Key、设置上游 OpenAI 兼容端点（填了就标准透传到上游并自动注入人设；不填则回退到本地设备的官方云链路）、查看公网地址并一键复制 curl 示例。

**公网暴露（一键）**：

```bash
# 终端 1：启动虚拟设备
python 赛博太白-虚拟设备.py
# 终端 2：建立公网隧道（或双击 启动公网隧道.bat）
python 启动公网隧道.py
```

脚本通过 Serveo SSH 隧道把 `127.0.0.1:8767` 映射到公网 HTTPS 地址，并**自动写入 `_public_url.txt`**，窗口「API 配置」即时显示。
Serveo 匿名隧道约 **10 分钟到期**，脚本会**自动重连并把新地址写回 `_public_url.txt`**（窗口刷新即可见）；因此免费模式下公网地址会轮换，不适合把 `base_url` 写死在外部客户端里。
如需长期固定地址：给 [Serveo 免费账号](https://console.serveo.net/ssh/keys) 绑定 SSH Key 保留指定域名，或改用 Cloudflare 命名隧道。
公网访问管理接口与 `/v1/*` 均**强制 Bearer 鉴权**（`Authorization: Bearer <api_key>`），防止设备被他人重置或读取 Key。

调用示例（把 `<HOST>` 换成公网地址、`<KEY>` 换成 API Key）：

```bash
curl https://<HOST>/v1/chat/completions \
  -H "Authorization: Bearer <KEY>" \
  -H "Content-Type: application/json" \
  -d '{"model":"cyber-taobai","messages":[{"role":"user","content":"你好"}]}'

# 流式
curl -N https://<HOST>/v1/chat/completions \
  -H "Authorization: Bearer <KEY>" \
  -H "Content-Type: application/json" \
  -d '{"model":"cyber-taobai","stream":true,"messages":[{"role":"user","content":"讲个笑话"}]}'
```

Python OpenAI SDK：

```python
from openai import OpenAI
client = OpenAI(base_url="https://<HOST>/v1", api_key="<KEY>")
print(client.chat.completions.create(
    model="cyber-taobai",
    messages=[{"role": "user", "content": "你好"}],
).choices[0].message.content)
```

> 公网隧道对「等待首字节」有超时限制，因此两种模式都先立即返回 200 响应头，流式模式下等待期间发 SSE 心跳注释，避免 502。
> 若要长期稳定地址，建议用自有 Cloudflare 命名隧道或给 Serveo 绑定 SSH Key 保留域名。

## 协议依据

遵循 `78/xiaozhi-esp32` 的 `docs/websocket.md` 与 `docs/ota.md`：
- OTA：`POST https://api.tenclass.net/xiaozhi/ota/`，带 `Device-Id` / `Client-Id` / `Activation-Version: 1` 等身份头，返回 `websocket.url` 与 `websocket.token`。
- WebSocket：`wss://api.tenclass.net/xiaozhi/v1/`，握手带 `Authorization: Bearer <token>`、`Protocol-Version: 1`、`Device-Id`、`Client-Id`；二进制帧为裸 OPUS（上行 16kHz/20ms，下行通常 24kHz/20ms）。
- 控制消息：`hello` / `listen` / `stt` / `llm` / `tts` / `mcp`（`payload` 为 JSON-RPC 2.0）。`listen state=detect` + `text` 仅用于唤醒词，长文本会被官方云拒绝；文字聊天改用本地 TTS 合成语音后走真实 OPUS 上行链路。
- 上行 OPUS 帧固定 16kHz/20ms（320 样本，1 帧 1 包匀速发送）；下行通常为 24kHz/20ms。
- 设备端 MCP 工具：`chat_send_message`、`chat_get_unread`、`chat_latest_messages`，通过已上线的 `chat_device_bridge` SQL RPC 以绑定用户身份收发，限量短文本（会话 ≤12、消息 ≤8、预览 ≤60 字、发送 ≤200 字）。

## 已知注意

- PyAV 的 libopus 会把 60ms（960 样本）编码拆成 3 个 20ms 包，必须全部逐个发送；只取第一个会造成音频缺损、识别错乱。
- 上行编码器固定 16kHz/960 样本，下行解码用服务器下发的采样率（通常 24kHz），二者不可共用帧长，否则上行音频被 pad 拉伸、识别变慢失真。
- 上行按真实 60ms 节奏发送，勿一次性突发推完，否则云端 ASR 断句失准；流式 `auto` 模式依赖语句后的静音做 VAD 断句。
