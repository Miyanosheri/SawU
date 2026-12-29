# SawU iOS wrapper

- App bundle: `com.example.sawu`
- Live Activity extension: `com.example.sawu.LiveActivity`
- Minimum iOS: 17.0
- Web origin: `https://your-sawu-domain.example.com`

## Native call architecture

- A user-started web call sends `callStarted` over the `sawu` WKScriptMessageHandler.
- `SawUCallAudioManager` requests microphone permission, configures `.playAndRecord` / `.voiceChat`, and requests an outgoing CallKit transaction. PushKit is not used.
- CallKit's `didActivate` callback starts `AVAudioEngine`. The input tap batches mono Float32 PCM (about 85 ms per bridge message) and forwards it to the WKWebView through `receiveNativePCM`.
- The page feeds those frames into the existing `handlePcmFrame` VAD / pre-roll / manual-record / interruption pipeline. The existing `/api/call/turn`, SSE, sentence TTS, and ordered Blob audio queue are unchanged.
- CallKit owns activation/deactivation. The app does not manually deactivate the audio session while a CallKit call is active.
- Web/PWA mode still uses getUserMedia + AudioWorklet / ScriptProcessor fallback. Native PCM is enabled only inside the WKWebView wrapper.

## Generate

```bash
brew install xcodegen
xcodegen generate
open SawU.xcodeproj
```

## Important limitations and production checks

CallKit does not itself keep a WebKit process or network socket alive forever. The audio background mode plus an active native audio engine supports a user-initiated, ongoing audio call; iOS can still interrupt it for system events, memory pressure, device restart, network loss, or app termination. This implementation intentionally does not declare PushKit or the `voip` background mode.

The PCM bridge currently sends base64 Float32 frames from native to JavaScript. It is a compatibility bridge into SawU's existing STT/VAD state machine, not a native WebRTC transport. Validate CPU, latency, echo cancellation, and behavior while the device is locked on physical iPhones. If WKWebView JavaScript is suspended on a target iOS release, the production-hardening step is to move STT upload and/or WebSocket transport into native URLSession while keeping the same turn IDs and server protocol.

The webpage must be loaded from the trusted SawU HTTPS origin. Camera/microphone permission still requires the user's iOS permission grant. `requestMediaCapturePermissionFor` cannot override a denied system privacy permission.

MiniMax remains sentence-based: LLM text is segmented, each sentence is synthesized, and audio is delivered through the existing SSE event queue. No MediaSource / MSE byte-stream playback was introduced.
