# 赛博太白 · 虚拟小智设备（官方云，零本地识别模型）

把一台电脑模拟成小智 2.0 设备，直连官方免费云 `xiaozhi.me`，用语音收发 Chat 消息。与 ESP32-S3 实物赛博太白**同一条链路**，硬件端零算力。

```
麦克风(OPUS) ──▶ 官方 xiaozhi.me 云(ASR + LLM + TTS，免费)
                        │ WebSocket 上的设备端 MCP(JSON-RPC 2.0)
                        ▼
                 chat_device_bridge ──▶ 聊天消息收发
                        │
官方云 TTS(OPUS) ◀── 扬声器朗读
```

**界面和真实硬件完全一致：纯语音，只有一个「开始语音」按键，其余全部交给 AI。**
没有设置面板、没有输入框、没有文字聊天记录区、没有设备下拉——点一下开始连续语音对话，再点一下停止；
发消息给同学、查未读、读消息、改人设，全部靠说话让 AI 完成。麦克风由脚本自动挑选，连接/断线/配对都由脚本自动处理。

**网页端「Live 聊天」入口**：Chat 网页版（桌面左侧导航「消息 / 联系人 / Live 聊天」、移动端底部 Tab「Live」）提供同名功能入口。打开后网页会自动连接你电脑上的本地设备服务（固定 `http://127.0.0.1:8767`，页面不提供地址配置），显示同样的 OLED 表情面板、「消息自动朗读」开关与唯一语音按键；**配对必须由用户自己完成**：未配对时页面直接显示 6 位配对码与一个「去 xiaozhi.me 配对」按钮，用户打开 [xiaozhi.me](https://xiaozhi.me/console/agents) →「智能体 → 添加设备」输入配对码，再点「我已配对，重新检测」；未配对前语音按键保持禁用。本地服务已为跨源访问开启 CORS（含 Private Network Access 预检），支持从 GitHub Pages 直接调用本机服务。原生 Android App 内不显示 Live 入口（手机上没有本机设备服务）。

语音算力全在官方云，本机只做 OPUS 编解码与音频采集/播放（走本机声卡，**不经过浏览器，无需网页麦克风权限**）。无需部署 Edge Function。

**接入方式：自己注册 xiaozhi.me + 配对码绑定（不预置任何账号 token）**
- 首次启动会随机生成一台全新、未绑定的虚拟设备身份（随机 MAC + client_id），OTA 返回 6 位配对码并以纯文本显示在窗口中央。
- 用户自行在 [xiaozhi.me 控制台](https://xiaozhi.me/console/agents) 注册 / 登录 →「智能体」→「+ 添加设备」→ 输入配对码，脚本每 4 秒自动检测绑定，成功后自动重连到**用户自己的智能体**（人设、音色、记忆都在用户账号里）。
- 想换设备：删除本地 `赛博太白-设备配置.json` 后重启即可生成全新身份拿新配对码。配对与 Chat 发消息凭据相互独立，重新配对不会丢发消息能力。

## 快速开始

1. 安装依赖（Python 3.10+，需本机可用麦克风与扬声器）：
   ```bash
   pip install -r requirements.txt
   ```
2. 启动（无需手动填 token，首次运行自动生成配置 `赛博太白-设备配置.json`）：
   ```bash
   python 赛博太白-虚拟设备.py
   ```
3. 浏览器打开 `http://127.0.0.1:8767/`（纯语音页），或打开 Chat 网页版进入「Live 聊天」入口。若显示 6 位配对码，去 xiaozhi.me 添加设备输入即可自动连接（网页版 Live 聊天里也可查看配对码并点「我已配对，重新检测」）。
   连接成功后点唯一的「开始语音」按钮，即可**连续流式对话**（`listen mode=auto`，云端 VAD 自动断句，无需每次按键；TTS 朗读时自动暂停上行避免回声，读完自动恢复聆听；说话时可随时打断 TTS）。

   **给好友发消息（核心用途）**：在 `赛博太白-设备配置.json` 填一次 `device_token`（从 Chat 网页版 / Android App → 账号与设置 → 桌面机器人接入 → 生成新设备凭据）。只能发给已是好友的人（公共大厅已取消，群聊需自己建）。对着设备说「给 Stone 发条消息说我到家了」，官方云即调用 `chat_send_message` 发给指定好友；**没说发给谁时**：刚读过谁的消息就回复给谁（「帮我回复一下…」），否则发给 Live 页设置的「默认回复人」，都没配置时 AI 会先问「要发给谁呀」。
   - 同时暴露 `chat_get_unread`（查未读）、`chat_latest_messages`（读最近消息并自动标记已读）、`chat_voice_to_text`（把语音消息转文字）等 MCP 工具，全部靠语音口述调用。
   - 凭据只存本地 gitignored 配置，不写进脚本或仓库；与 xiaozhi.me 配对相互独立。

   > `赛博太白-设备配置.json` 含设备身份与可选明文 Token，**已加入 .gitignore，切勿提交到公开仓库**。

   麦克风由脚本启动/首次采集时自动探测挑选（避开虚拟混音与打不开的设备，优先真实物理麦克风，结果写回配置持久化）；对话中若持续无信号，可删除配置里的 `input_device` 字段重启重新自动探测。

   **人物设定（自定义角色）**：永久生效请在 `xiaozhi.me` 控制台 → 智能体 → 配置角色 → 角色介绍里填写（官方云人设只在控制台配置，设备协议不提供下发 system prompt 的消息）。本地配置里也可改 `persona` 字段，通过 `POST /persona/apply` 注入当前会话。

   **消息自动朗读（默认关闭，网页 Live 页开关 / 语音开/关）**：开启后每 25 秒自主轻量查一次未读：**没有未读时完全静默**（不显示、不朗读，模型也不会主动说话）；**有未读时**朗读发信人和内容（语音消息直接播放原声），并把该会话标为已读。说「打开/关闭消息自动朗读」也可切换，状态持久化到配置。
   **按需运行**：脚本只在有人访问 Live 页面（或本地页面）时保持运行；页面关闭且不在通话中，空闲 45 秒自动退出进程；麦克风只在点「开始语音」通话期间打开，离开页面会立刻结束通话。
   **OLED 滚动字幕**：语音输入时滚动显示识别内容，AI 输出时滚动显示回复文字（Live 页与本地页面 `http://127.0.0.1:8767/` 均支持）。
   **已读与撤回**：AI 朗读消息后自动把该会话标记为已读（网页端与语音端共享同一份 `last_read_at`，不会再「读过了还全是未读」）；说「标记已读 / 全部已读」可清零全部未读；说「撤回刚才发的消息 / 撤回上一条」可撤回本人 5 分钟内发出的最后一条消息。助手显示名统一为「AI」。

## 程序化接口（供脚本 / API 调用，界面无按键）

以下接口保留，供高级用法与自动化调用；普通使用全部通过语音 AI 完成。

- **文本/语音口述**：`POST /text?text=<内容>`（≤400 字）——本地 edge_tts 合成语音走真实 OPUS 上行链路进入官方云，同样触发 MCP 工具并朗读回复（官方云 `listen state=detect` 只接受短唤醒词，故长文本走该链路）。
- **直接发消息**：`POST /bridge/send`（JSON `{"conversation":"","text":"..."}`，`conversation` 留空即发同学私聊，不依赖麦克风）；`GET /bridge` 查会话与状态；`POST /bridge/config` 保存 `device_token`。
- **标记已读 / 撤回**：`POST /bridge/read`（JSON `{"conversation":""}`，留空即全部会话已读）、`POST /bridge/recall`（JSON `{"conversation":"","message_id":""}`，均留空即撤回本人 5 分钟内最近发出的一条）。
- **通话/语音**：`POST /call/start`、`POST /call/end`（即唯一按钮的动作）、`POST /stream/on|off`。
- **默认回复人 / 语音转文字**：`GET/POST /settings`（`{"default_reply":"好友昵称"}`）、`POST /asr`（`{"url":"语音消息地址"}` → `{"ok":true,"text":"转写文字"}`）。
- **人设**：`GET/POST /persona`、`POST /persona/apply`。
- **消息自动播报**：`GET /broadcast`（查开关状态）、`POST /broadcast/on`、`POST /broadcast/off`、`POST /broadcast/check`（手动触发一次检查，不改变开关）。

## OpenAI 兼容 API（本地路由 / 可暴露公网）

把这台虚拟设备当作一个标准 OpenAI 兼容模型服务，任何支持 `base_url` 的客户端（OpenAI SDK、LangChain、Dify、Cursor、自定义脚本）都能直接调用：

- `GET /v1/models` — 模型列表（默认 `gpt-4o-mini` 与 `cyber-taobai`）
- `POST /v1/chat/completions` — 标准请求体，支持 `stream: true`（SSE）与 Bearer 鉴权

API Key 与上游端点保存在本地 `赛博太白-设备配置.json`（`api_key` / `openai_base_url` / `openai_api_key` / `openai_model`）：填了上游就标准透传到上游并自动注入人设；不填则回退到本地设备的官方云链路。

**公网暴露（一键）**：

```bash
# 终端 1：启动虚拟设备
python 赛博太白-虚拟设备.py
# 终端 2：建立公网隧道（或双击 启动公网隧道.bat）
python 启动公网隧道.py
```

脚本通过 Serveo SSH 隧道把 `127.0.0.1:8767` 映射到公网 HTTPS 地址，并**自动写入 `_public_url.txt`**；`GET /api/config` 返回公网地址与 API Key。
Serveo 匿名隧道约 **10 分钟到期**，脚本会**自动重连并把新地址写回 `_public_url.txt`**；因此免费模式下公网地址会轮换，不适合把 `base_url` 写死在外部客户端里。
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

## 协议依据

遵循 `78/xiaozhi-esp32` 的 `docs/websocket.md` 与 `docs/ota.md`：
- OTA：`POST https://api.tenclass.net/xiaozhi/ota/`，带 `Device-Id` / `Client-Id` / `Activation-Version: 1` 等身份头，返回 `websocket.url` 与 `websocket.token`。
- WebSocket：`wss://api.tenclass.net/xiaozhi/v1/`，握手带 `Authorization: Bearer <token>`、`Protocol-Version: 1`、`Device-Id`、`Client-Id`；二进制帧为裸 OPUS（上行 16kHz/20ms，下行通常 24kHz/20ms）。
- 控制消息：`hello` / `listen` / `stt` / `llm` / `tts` / `mcp`（`payload` 为 JSON-RPC 2.0）。`listen state=detect` + `text` 仅用于唤醒词，长文本会被官方云拒绝；文字聊天改用本地 TTS 合成语音后走真实 OPUS 上行链路。
- 上行 OPUS 帧固定 16kHz/20ms（320 样本，1 帧 1 包匀速发送）；下行通常为 24kHz/20ms。
- 设备端 MCP 工具：`chat_send_message`、`chat_get_unread`、`chat_latest_messages`（朗读后自动标记已读）、`chat_mark_read`、`chat_recall_message`，通过已上线的 `chat_device_bridge` SQL RPC 以绑定用户身份收发，限量短文本（会话 ≤12、消息 ≤8、预览 ≤60 字、发送 ≤200 字、撤回窗口 5 分钟）。

## 已知注意

- PyAV 的 libopus 会把 60ms（960 样本）编码拆成 3 个 20ms 包，必须全部逐个发送；只取第一个会造成音频缺损、识别错乱。
- 上行编码器固定 16kHz/320 样本，下行解码用服务器下发的采样率（通常 24kHz），二者不可共用帧长，否则上行音频被 pad 拉伸、识别变慢失真。
- 上行按真实 20ms 节奏发送，勿一次性突发推完，否则云端 ASR 断句失准；流式 `auto` 模式依赖语句后的静音做 VAD 断句。
- 若系统没有可用的物理麦克风输入（Windows 麦克风权限关闭或无麦克风硬件），属系统外部依赖，脚本无法凭空产生信号；此时可填上游 OpenAI API 走 `/v1/chat/completions` 或 `POST /text`。
