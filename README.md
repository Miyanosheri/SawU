# SawU

人机恋视频与语音通话前端，支持 **直连模型 API**、**独立通话后端**、**房间 MCP**、**站长唤醒** 与 **Aru 副本直连**。

网址：https://sawu.xiaojiluntan.xyz/

## 功能
- 极简自定义资料：支持双方显示名字、双方头像与自定义壁纸背景，无内置私人信息。
- 视频与表情捕捉：前置/后置摄像头实时画面、Face Landmarker 468 关键点表情识别、情绪胶囊、字幕、AudioWorklet/ScriptProcessor VAD 与挂机陪伴。
- Aru 副本直连（`rain_direct`）：服务端使用 `ARU_HOST_URL`、`ARU_DEVICE_TOKEN`、`ARU_COLLABORATOR_ID` 连接 Aru Self-Hosted，复用独立会话并按官方附件协议上传图片。凭证仅保存在服务端 `.env`。
- 独立后端流式通话：`/api/call/stream` 使用 LLM SSE 增量生成、句子切分、逐句 TTS 与 SSE 音频推送；MiniMax 当前按句返回完整音频，不宣称字节级音频流。
- Aru MCP 联动 (`/mcp`)：
  - `sawu_status`：查看通话与在线状态
  - `sawu_get_pending_turn`：读取待回复语音/文字、情绪与实时画面帧
  - `sawu_reply`：必须带回 pending turnId，将回复推回 SawU 并现场合成语音播报
  - `sawu_get_snapshot`：获取当前通话实时画面
  - `sawu_ring_call`：向在线网页发起呼入来电与响铃
  - `sawu_end_call`：结束通话并归档
  - `sawu_get_call_logs`：查看近期通话摘要与逐句记录

## 自己部署并接入 MCP 教程
1. 准备 Node.js >= 20 环境，进入本目录并复制配置：`cp .env.example .env`。
2. 编辑 `.env`：修改 `MCP_TOKEN` 为随机密钥，按需填写 STT / TTS Key；若希望关闭公网其他房间 MCP 仅留专属房间，可设置 `WAKE_ROOM=你的房间名` 与 `PUBLIC_MCP_ENABLED=false`。
3. 运行 `node server.mjs`（默认端口 8796），配置 HTTPS 域名反代。
4. 在 AI 客户端（如 Aru / Claude）添加 Streamable HTTP MCP：`https://你的域名/mcp?token=你的MCP_TOKEN`，并在网页设置将接入模式切到「我的房间 MCP」。
5. 若启用 Aru 副本直连，在 `.env` 配置 `ARU_HOST_URL`（Aru 与 SawU 同机优先用 `http://127.0.0.1:8787`，远程用 `https://your-aru-host.example.com`）、`ARU_DEVICE_TOKEN`、`ARU_COLLABORATOR_ID`、`ARU_RAIN_ROOM` 与 `ARU_SAVE_SUMMARIES_TO_COGNITION`。挂断总结默认以精简 Cognition reference 写入 Aru 长期资料（可设为 `false` 关闭）；完整逐句记录保留在 SawU 记录及 Webhook。`ARU_DEVICE_TOKEN` 只放服务端，权限设为 `chmod 600 .env`。`ARU_RAIN_ROOM` 必须与 SawU 房间 ID 一致；公网部署不要使用容易猜到的 `default`，应改成高熵私有房间 ID，并只私下分享该房间链接。当前通话 API 没有完整用户登录鉴权，房间 ID 不是强身份认证。
6. 运行 `node --check server.mjs` 后重启服务；访问 `/health?room=default`，确认 `rainDirectConfigured:true` 才会显示 Aru 副本直连选项。
7. iOS 工程在仓库根目录执行 `brew install xcodegen && xcodegen generate`，再打开 `SawU.xcodeproj`；也可由 `.github/workflows/ios-ipa.yml` 云端生成未签名 IPA。服务器备份与安全部署步骤见 `DEPLOYMENT.md`。

## 作者与版权声明
- 作者：**小时 & 林然 (Rain)**
- 声明：本源码仅限个人学习与自部署使用，**私用随意，禁止未经授权随意二改、二传、抹除作者署名用于任何商业用途**。
\n\n## iOS CI signing\n\nSee [SIGNING-GUIDE.md](SIGNING-GUIDE.md). GitHub Actions supports an unsigned IPA for Sideloadly/AltStore and a paid-team Ad Hoc-signed IPA. The workflow verifies the embedded Live Activity extension before uploading artifacts.\n