# Chat · 极简实时聊天

简洁高级风格的实时聊天应用，一套 React + Capacitor 代码同时支持 **Android 原生 APK** 与 **GitHub Pages 网页端**，后端基于 **Supabase**（Postgres + Realtime 实时订阅 + Auth 认证）。

- 网页版在线地址：**https://stone2010.github.io/chat/**
- Android APK 下载：**https://stone2010.github.io/chat/Chat.apk**

## 核心特性

- **极简高级 UI**：浅色/深色/跟随系统三种主题、细腻毛玻璃、圆角气泡、渐变首字头像、桌面端双栏 / 移动端原生单栏自适应布局。
- **实时聊天**：Supabase Realtime 实时消息推送 + Presence 在线状态（绿点）+ 未读消息角标 + 默认「公共大厅」与一键发起单聊。
- **Android 首次安装权限引导**（类 QQ 体验）：
  - 引导开启消息通知权限（Android 13+ `POST_NOTIFICATIONS` + 高优先级通知渠道）。
  - 自动识别手机制造商（小米/Redmi、华为/荣耀、OPPO/一加/realme、vivo/iQOO、三星、魅族等），一键直达系统自启动设置页。
  - 一键申请加入「忽略电池优化」白名单（`REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`）。
  - 自定义原生**前台常驻连接服务**（`foregroundServiceType="remoteMessaging"`，持 `PARTIAL_WAKE_LOCK` 与 `WifiLock` 保持 WebSocket 长连接活跃），支持开机广播自恢复（`BOOT_COMPLETED`）。
  - 新消息在后台或锁屏时触发本地高优先级通知，点击通知直接跳回对应会话。
- **内置 Supabase 配置向导**：无需写死密钥，首次打开可在应用内直接粘贴 Supabase `URL` 和 `anon public key`，一键复制完整建表 SQL；也内置了 **Demo 演示模式** 供即时预览。
- **安全 RLS**：所有表启用行级安全策略，私聊仅会话成员可见，防递归策略函数。

## 当前默认后端（已预置，可直接用）

应用已预置 Supabase 项目 `https://bbfxexlojtsnbzlidnvg.supabase.co`（公开 publishable key），**开箱即可注册/匿名登录聊天**，无需手动填写。
- 该 Supabase 实例同时存在另一个旧项目 SecureChat 的数据。为保证**并行共存互不影响**，本应用的全部表、函数、触发器统一使用 `chat_` 前缀（`chat_profiles`、`chat_messages` 等），旧项目的表与触发器保持原样未动。
- 已在该项目上开启：邮箱注册免邮件确认直接登录（`mailer_autoconfirm = true`）与匿名登录（`external_anonymous_users_enabled = true`）。
- 如需换成你自己的新 Supabase 项目，可在应用内「我的 → Supabase 连接设置」中填写新 URL 与 Key，或按下方步骤初始化新实例。

## 接入你自己的 Supabase（可选，约 2 分钟）

1. 打开 [supabase.com](https://supabase.com) 免费创建一个项目。
2. 进入 **SQL Editor → New query**，复制本仓库 [`supabase/schema.sql`](./supabase/schema.sql) 的全部内容并点击 **Run**。
   - 脚本会自动建表、配置 RLS 策略、开启 Realtime 发布、创建「公共大厅」，并自动把新注册用户加入大厅和创建资料。
3. 进入 **Project Settings → API**，复制 **Project URL** 与 **anon public** key。
4. 打开网页端或 APK，在「连接 Supabase 后端」页面粘贴并点击 **测试连接并保存**。
5. 建议配置：
   - **注册免邮箱验证直接登录**：Supabase Dashboard → **Authentication → Sign In / Providers** → 关闭 **Confirm email**（或按要求在邮件里点验证链接）。
   - **支持匿名快速体验**：在 **Authentication → Providers** 中开启 **Anonymous Sign-Ins**。
6. 让朋友也打开同一个网址或安装 APK 注册，即可在「通讯录」互相发私聊或在「公共大厅」群聊。

## 手机安装 APK 与保活说明

1. 用手机浏览器打开下载链接下载 `Chat.apk`，点击安装（如提示「未知来源」，按提示允许当前浏览器安装应用即可）。
2. 首次启动按照引导依次完成：
   - 允许消息通知
   - 自启动权限（跳转系统设置页开启 Chat 自启动）
   - 忽略电池优化（加入白名单）
   - 开启常驻后台连接服务
3. **如实说明**：Android 系统自启动页无法由 App 静默修改（厂商安全限制），所以引导页会自动识别品牌并跳转对应开关页，请你手动拨一下开关。之后可随时在「我的 → 权限与保活」查看实时状态（通知和电池白名单为系统真实状态实时读取）。在未接入 FCM 厂商推送通道的情况下，前台服务 + 自启动 + 电池白名单是实现类 QQ 长连接保活的最可靠本地方案。

## 本地开发与自行打包

环境要求：Node.js 20+、JDK 17、Android SDK（API 34）。

```bash
npm install
# 网页本地开发
npm run dev

# 构建网页并同步到 Android
npm run build
npx cap sync android

# 打包 APK（首次需按 android/keystore.properties 配置签名，或使用默认 debug 包 assembleDebug）
cd android
./gradlew assembleRelease
```

构建产物位于 `android/app/build/outputs/apk/release/app-release.apk`。

网页端部署：GitHub Pages 源分支已设置为 `gh-pages` 根目录。修改代码后执行下面命令即可一键发布更新：

```bash
npm run deploy:web
```

如需在 GitHub Actions 中自动构建部署，可在仓库 Settings → Secrets 中添加 `VITE_SUPABASE_URL` 与 `VITE_SUPABASE_ANON_KEY`（用于预填 Supabase 连接配置）。
