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

语音算力全在官方云，本机只做 OPUS 编解码与音频采集/播放（走本机声卡，**不经过浏览器，无需网页麦克风权限**）。无需部署 Edge Function，也无需激活码——OTA 会自动下发 WebSocket 地址与 token。

## 快速开始

1. 安装依赖（Python 3.10+，需本机可用麦克风与扬声器）：
   ```bash
   pip install -r requirements.txt
   ```
2. 复制配置模板并填入设备 Token：
   ```bash
   cp 赛博太白-设备配置.example.json 赛博太白-设备配置.json
   ```
   Token 获取：打开 Chat 网页版或 Android App → **账号与设置 → 桌面机器人接入 → 生成新设备凭据**，一次性明文 Token 仅显示一次，填入 `device_token`。

   > `赛博太白-设备配置.json` 含设备明文 Token，**已加入 .gitignore，切勿提交到公开仓库**。

3. 启动：
   ```bash
   python 赛博太白-虚拟设备.py
   ```
   浏览器打开 `http://127.0.0.1:8767/`，点「开启语音」后即可**连续流式对话**（`listen mode=auto`，云端 VAD 自动断句，无需每次按键；TTS 朗读时自动暂停上行避免回声，读完自动恢复聆听）：
   - 「帮我发个消息，说我到家了」→ 官方云 ASR → LLM 调 `chat_send_message` → 写入聊天
   - 「有没有新消息」/「读一下最近的消息」→ 调 `chat_get_unread` / `chat_latest_messages` → TTS 朗读

   实测延时（2.88s 语音）：说完约 1.1s 出 STT，TTS 首帧几乎同步，工具调用约 +7s 完成。
   再点「关闭语音」停止流式聆听。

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

## 协议依据

遵循 `78/xiaozhi-esp32` 的 `docs/websocket.md` 与 `docs/ota.md`：
- OTA：`POST https://api.tenclass.net/xiaozhi/ota/`，带 `Device-Id` / `Client-Id` / `Activation-Version: 1` 等身份头，返回 `websocket.url` 与 `websocket.token`。
- WebSocket：`wss://api.tenclass.net/xiaozhi/v1/`，握手带 `Authorization: Bearer <token>`、`Protocol-Version: 1`、`Device-Id`、`Client-Id`；二进制帧为裸 OPUS（上行 16kHz/60ms，下行 24kHz）。
- 控制消息：`hello` / `listen` / `stt` / `llm` / `tts` / `mcp`（`payload` 为 JSON-RPC 2.0）。`listen state=detect` + `text` 仅用于唤醒词，长文本会被官方云拒绝；文字聊天改用本地 TTS 合成语音后走真实 OPUS 上行链路。
- 上行 OPUS 帧固定 16kHz/20ms（320 样本，1 帧 1 包匀速发送）；下行通常为 24kHz/20ms。
- 设备端 MCP 工具：`chat_send_message`、`chat_get_unread`、`chat_latest_messages`，通过已上线的 `chat_device_bridge` SQL RPC 以绑定用户身份收发，限量短文本（会话 ≤12、消息 ≤8、预览 ≤60 字、发送 ≤200 字）。

## 已知注意

- PyAV 的 libopus 会把 60ms（960 样本）编码拆成 3 个 20ms 包，必须全部逐个发送；只取第一个会造成音频缺损、识别错乱。
- 上行编码器固定 16kHz/960 样本，下行解码用服务器下发的采样率（通常 24kHz），二者不可共用帧长，否则上行音频被 pad 拉伸、识别变慢失真。
- 上行按真实 60ms 节奏发送，勿一次性突发推完，否则云端 ASR 断句失准；流式 `auto` 模式依赖语句后的静音做 VAD 断句。
