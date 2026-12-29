# SawU 全面审查与修改记录

## 审查基线

审查对象为用户上传的 `SawU-audit-fixed2.zip`，原始包包含 `server.mjs`、`public/index.html`、PWA 资源和 README。没有提供生产服务器文件系统、真实 `.env`、Caddyfile、Aru 运行实例或 iPhone 实机访问权限。因此本次修改均在独立源码副本完成；没有连接、覆盖或重启 `/opt/sawu` 生产服务。

## 原始代码真实状态

- 四种模式 `direct` / `backend` / `room_mcp` / `aru_mcp` 已有基础实现。
- `askStandalone()` 原先非流式；`synthTTS()` 的 MiniMax 请求原先 `stream:false`，整段返回音频。
- `/api/call/events` 原先是房间级事件广播 SSE，不是 LLM token / TTS 音频分句 SSE。
- 前端已有 Blob URL 音频队列、MediaSession、Screen Wake Lock 尝试、ScriptProcessor VAD、MediaRecorder 兜底及 Face Landmarker。
- 原始包没有静音 WAV 循环 keepAliveAudio；`SILENT_WAV` 只用于用户手势下解锁音频，不是后台循环。
- 前端 `direct` 模式的语音输入依赖 SawU 后端 `/api/call/transcribe`，因此不是完全脱离 SawU 后端的纯浏览器语音链路。
- 原始代码没有 Aru hosted-collaborator 直连模式，也没有 iOS 原生工程、ActivityKit 或 XcodeGen 配置。

## 本次已落地到源码包的修改

### 1. Aru 副本直连

- 新增 `rain_direct` 模式和 `/api/call/rain-stream`。
- 使用 `ARU_HOST_URL`、`ARU_DEVICE_TOKEN`、`ARU_COLLABORATOR_ID`、`ARU_RAIN_ROOM`；Token 仅由 SawU 服务端读取，不进入浏览器状态或 HTML。
- 按用户提供的 Aru Self-Hosted 协议创建并复用 conversationId；会话映射保存到 `data/rain-conversations.json`；挂断后的精简摘要可按 `ARU_SAVE_SUMMARIES_TO_COGNITION` 写入 Cognition references，并支持 revision 冲突重试；避免把整段长逐字稿写入每轮 system prompt。完整逐句记录仍保存在 SawU 记录与 Webhook payload。
- 消息使用 `POST /conversations/{id}/messages`，通过 `/events?after=...` 读取 `assistant.delta` / `turn.completed`。
- 图片按申请附件、SHA-256、PUT 原始二进制、绑定 attachmentIds 的三步协议上传。
- 用户打断时尝试调用 Aru `turns/{turnId}/cancel`。
- Aru 副本模式限制在 `ARU_RAIN_ROOM`，并对每个房间做单飞锁，避免并发请求撞上 Aru `activeTurn`。设备凭证不会暴露给浏览器。**注意：现有 SawU 通话 API 没有完整用户登录鉴权，房间限制不是强身份认证；公网部署应给 `ARU_RAIN_ROOM` 使用高熵私有房间 ID，只私下分享该房间链接。**

### 2. LLM 流式与逐句 TTS

- 新增 `/api/call/stream`：OpenAI-compatible Chat Completions 使用 `stream:true` 读取 SSE delta。
- 新增保护语音标签的句子切分器，尽量避免把 `(breath)`、`(chuckle)`、`<#0.3#>` 标签切成半截。
- 每句立即发字幕事件，并按序进入 TTS Promise 队列；合成完成后通过 SSE 发送带 `turnId`、`seq` 的音频事件。
- `direct` 浏览器模式也改为读取 LLM SSE，并逐句调用 `/api/call/tts`。
- 前端收到音频事件后进入 Blob URL 播放队列；播放开始时更新该句字幕，播放完成后释放 URL。
- Aru `/events` 的 `assistant.delta` 同样被分句并送 TTS。
- **边界说明：** MiniMax `speech-2.8-hd` 仍按句请求，当前 `synthTTS()` 仍使用 `stream:false`。因此实现的是“LLM 增量 + 逐句 TTS + SSE 逐句音频”，不是 TTS 音频字节级实时传输。

### 3. 打断与待处理状态

- MCP pending turn 增加 `queued` / `processing` / `answered` / `cancelled` 状态语义。
- MCP `sawu_reply` 现在强制要求回传 `sawu_get_pending_turn` 返回的 turnId；迟到或已取消的回复会在 TTS 完成后再次校验并丢弃。
- 新 turn 若发现已有活动 pending，返回 409；用户主动打断会取消本地 pending，随后新 turn 可继续。
- 被取消的 turn 不再接受迟到的 `sawu_reply`。
- 前端手动插话会终止当前流式 fetch、清理播放队列；对方音频播放期间增加高阈值 VAD 插话检测，降低外放回声自触发风险。

### 4. 服务端与安全

- 移除 Node HTTPS 请求中 `rejectUnauthorized:false` 的证书校验绕过，统一使用默认 TLS 验证的 `fetch`。
- `/health` 增加 Aru 副本配置与句子流式能力状态。
- 通话总结 Webhook 不再错误地依赖 `canWakeForRoom()` 才会发送。
- `.env.example` 增加 Aru Host 配置，并预填用户提供的 collaborator ID；设备 Token 留空由部署者填写。

### 5. iOS 原生壳子骨架

新增：
- `ios/SawU/SawUApp.swift`
- `ios/SawU/SawUWebView.swift`
- `ios/SawU/SawUAppModel.swift`
- `ios/SawU/Shared/SawUActivityAttributes.swift`
- `ios/SawU/LiveActivity/SawULiveActivity.swift`
- `ios/SawU/Info.plist`
- `project.yml`
- `.github/workflows/ios-ipa.yml`

配置包括：
- App Bundle ID `com.example.sawu`
- Live Activity Extension Bundle ID `com.example.sawu.LiveActivity`
- 最低 iOS 17.0
- WKWebView 持久化默认网站数据存储、内联播放、网页媒体权限桥接
- AVAudioSession `.playAndRecord` / `.voiceChat` / `.defaultToSpeaker` / `.allowBluetooth` / `.mixWithOthers`
- `UIBackgroundModes=audio`，未滥用 `voip`
- ActivityKit Dynamic Island 和 Live Activity；挂断、静音 LiveActivityIntent 更新 ActivityKit command，App 观察后调用网页 JS
- XcodeGen 工程生成与 GitHub Actions 未签名 IPA 打包

## 仍然不能宣称完成的事项

1. **iOS 锁屏双向通话：** 当前原生层只配置 AVAudioSession，没有用 AVAudioEngine 接管麦克风采集并把 PCM 桥接给网页，也没有 CallKit / PushKit。WKWebView 的 getUserMedia、JS、定时器和网络连接仍可能在锁屏/后台被 iOS 挂起。`UIBackgroundModes=audio` 不是通用进程保活保证。若目标是 FaceTime 级锁屏双向通话，下一阶段必须实现原生音频采集/播放桥或原生 WebRTC，并接入 CallKit 生命周期。
2. **AudioWorklet：** 已改为优先尝试 AudioWorklet（1024 样本块回传主线程），不支持或模块加载失败时回退 ScriptProcessor；PCM 回调过期时再用 Analyser VAD 与 MediaRecorder 兜底。AudioWorklet 仍不能突破 iOS 后台挂起限制。
3. **MCP/站长唤醒流式：** `room_mcp` / `aru_mcp` 仍通过 MCP 工具完整回复后再播报；本次没有把 Aru Wake Bridge 的输出协议改造成 token 流。Aru direct 和独立 LLM / direct 模式有逐句流式路径。
4. **情绪识别：** Face Landmarker blendshape 是启发式映射，不应视为医学或高准确度情绪识别。SenseVoice 情绪标签取决于服务端真实返回内容。
5. **真实环境验证：** 没有真实 SiliconFlow、MiniMax、Aru Host、Caddy 生产配置或 iPhone 实机，所以这些端到端路径仍需按部署清单验收。
6. **Xcode 编译：** 当前容器没有 Xcode.app / XcodeGen，已做 Swift 语法解析和 YAML 结构检查，但没有完成 iOS SDK 编译、签名或实机安装。

## 本次执行的验证

- `node --check server.mjs`：通过。
- `public/index.html` 内联 JavaScript `node --check`：通过。
- Swift 文件 `swiftc -frontend -parse`：通过（仅语法解析，不代表 iOS SDK 类型检查/链接成功）。
- `project.yml` YAML 解析：通过。
- SawU 服务启动、`/health`、首页 HTTP：通过。
- `/api/call/stream`：使用本地模拟 OpenAI SSE 服务，验证 caption / audio_skipped / done 事件顺序。
- Aru direct：使用本地模拟 Aru Host，验证会话创建、消息提交、events delta 解析和完成响应。
- Aru stream：使用本地模拟 Aru Host，验证多句 delta 分句及 seq 顺序。
- MCP：模拟 turn 创建、pending 查询、turnId 回复、打断及迟到回复拒绝。
- Cognition：模拟 revision 读取与 references 写入，验证通话摘要同步。

## 推荐部署顺序

1. 在服务器备份 `/opt/sawu` 和实际数据目录，确认 `.env` 权限为 `600`。
2. 将本包 `server.mjs`、`public/index.html`、`ios/`、`project.yml`、`.github/` 等合并到源码仓库；保留现有 `.env`、`data/`、Caddy 配置。
3. 在 `.env` 设置 `ARU_HOST_URL`、`ARU_DEVICE_TOKEN`、`ARU_COLLABORATOR_ID`、`ARU_RAIN_ROOM`。
4. `node --check /opt/sawu/server.mjs`，再重启 SawU 服务。
5. 先在桌面浏览器验证独立流式、Aru direct、MCP 单轮和 Webhook；再用 iPhone Safari 前台验证 STT、插话、顺序播报。
6. 在 GitHub Actions 生成未签名 IPA，再用 Sideloadly / AltStore 使用 Apple ID 签名安装。
7. 最后测试锁屏与后台行为；未完成原生音频采集桥前，不把锁屏双向通话标为可靠支持。


## iOS native lock-screen duplex audio follow-up

- Added `SawUCallAudioManager.swift`: user-initiated CXProvider/CXCallController outgoing call, microphone permission request, `.playAndRecord` + `.voiceChat`, AVAudioEngine input tap, interruption handling, and CallKit activation/deactivation lifecycle.
- Added native Float32 PCM bridge in `SawUWebView.swift` (`receiveNativePCM` -> `sawuHandleNativePCM`).
- The web app switches to native PCM capture inside the WKWebView wrapper and routes frames into the existing `handlePcmFrame` path. PTT, VAD, pre-roll, STT upload and barge-in continue to use the existing code paths.
- Fixed the playing-audio barge-in branch so once recording starts it can collect subsequent PCM frames.
- Kept MiniMax sentence-level TTS and SSE audio queue unchanged. No MediaSource implementation.
- No PushKit entitlement or `voip` background mode added. `UIBackgroundModes=audio` remains.
- Real-device testing is still required; CallKit is not a guarantee against OS termination, network loss, or WebKit process suspension.

## GitHub Actions / iOS packaging audit

- Fixed missing `callRequested` and `isMuted` stored properties in `SawUCallAudioManager`.
- Made microphone-permission and CallKit request failure state updates return to the main queue; reset the pending-call flag on setup/transaction failure.
- Added a JS fallback to the webpage microphone path if native CallKit/audio activation reports a startup failure.
- Added target-specific Release xcconfig files for the app and Live Activity extension so Ad Hoc signing can use distinct provisioning profiles.
- Replaced the unsigned-only workflow with a dual-mode workflow: unsigned IPA for Sideloadly/AltStore, or paid-team Ad Hoc signed IPA.
- CI validates app and embedded extension bundle IDs, executable presence, native manager marker, and (for Ad Hoc) deep code signature before uploading.
- CI build has not been run on GitHub in this environment; the first Actions run remains the authoritative Xcode compile/export check.

## Follow-up: Live Activity plist, native PTT, and room switching

- Added `ios/SawU/LiveActivity/Info.plist` with display name, `NSSupportsLiveActivities`, and the WidgetKit extension point identifier.
- Updated `SawULiveActivity` in `project.yml` to use that plist explicitly and exclude it from copied sources; removed the ineffective generated `INFOPLIST_KEY_NSExtension_*` settings.
- Fixed `toggleManualRecord()` to treat `nativePcmActive` as an available microphone source and to re-check native capture after asynchronous pipeline setup.
- Reviewed microphone-stream checks: native PCM recording is handled by `startRecorder()` / `stopRecorderAndSend()`; `MediaRecorder` and `getUserMedia` paths remain web-capture-only. The mic toggle still updates native mute state through the existing bridge.
- Added a generic Settings room panel showing `ROOM_ID` and allowing a validated room ID to be applied as the `room` query parameter. No room ID or room-specific parameter is hard-coded in `SawUWebView.swift`; same-origin navigation already allows query-string navigation.
- Removed stale duplicated text after the document's closing `</html>` tag.
- Validation: project/workflow YAML parsed, Live Activity plist parsed, and the page's inline JavaScript passed `node --check`. Full XcodeGen generation / iOS SDK compilation requires a macOS runner with Xcode.
