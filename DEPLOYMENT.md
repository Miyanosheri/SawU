# SawU 安全部署清单

本源码包不会自动覆盖线上目录。先在服务器确认当前服务进程、systemd unit 与数据目录，再执行部署。

## 1. 备份

```bash
sudo tar -czf /opt/sawu-backup-$(date +%Y%m%d-%H%M%S).tar.gz \
  /opt/sawu
```

如果 `SAWU_DATA_DIR` / `CALL_DATA_DIR` 指向 `/opt/sawu` 之外，必须把那个实际数据目录单独备份。不要删除或覆盖 `.env`、`data/`、`data/rooms/`。

## 2. 配置 Rain Direct

在 `/opt/sawu/.env` 中增加或核对：

```dotenv
ARU_HOST_URL=http://127.0.0.1:8787
ARU_DEVICE_TOKEN=在服务端填写有效的device credential
ARU_COLLABORATOR_ID=hostcol_your_collaborator_id
ARU_RAIN_ROOM=your-private-room-id
ARU_SAVE_SUMMARIES_TO_COGNITION=true
ARU_POLL_MS=150
ARU_TIMEOUT_MS=120000
```

若 Aru 不在同一台服务器，将 `ARU_HOST_URL` 改为 `https://your-aru-host.example.com`，并使用 `/aru/v1/pair` 签发的 device credential。不要把 `local-operator` 凭证用于公网请求，也不要把 `ARU_DEVICE_TOKEN` 放进网页设置或前端代码。

`ARU_RAIN_ROOM` 必须等于 SawU 实际房间 ID。公网部署不要使用容易猜到的 `default`，建议使用高熵随机房间 ID，并通过 `?room=你的私有房间ID` 打开 SawU、只私下分享该链接。当前 SawU 通话 API 没有完整用户登录鉴权，房间 ID 只是隔离边界，不是强身份认证。若不希望把每次通话的精简摘要写入 Aru Cognition references，将 `ARU_SAVE_SUMMARIES_TO_COGNITION=false`。完整逐句记录由 SawU 记录及 Webhook 保存，避免把大段逐字稿注入每次 Aru system prompt。

```bash
sudo chmod 600 /opt/sawu/.env
```

## 3. 部署网页后端文件

先把新包解压到临时目录，再只替换对应文件；保留原 `.env`、`data/`、Caddyfile 和现有服务定义：

```bash
node --check /opt/sawu/server.mjs
```

将本包的 `server.mjs` 和 `public/index.html` 复制到 `/opt/sawu` 对应位置后，再次运行上面的语法检查。不要用 `.env.example` 覆盖现有 `.env`。

确认实际 Node 服务 unit 名称后再重启（不要猜 unit 名）：

```bash
systemctl list-units --type=service | grep -i sawu
systemctl status <实际的SawU服务unit>
```

重启后检查：

```bash
curl -fsS 'https://your-sawu-domain.example.com/health?room=default'
```

Aru 副本配置完整且房间匹配时应返回 `rainDirectConfigured: true`。否则先检查 `.env`、Token、collaborator ID 和 Aru Host 可达性。Caddy 继续反代 `127.0.0.1:8796`，本次不要求更换域名或端口。

## 4. iOS 云端构建

在 GitHub 仓库提交 `ios/`、`project.yml` 和 `.github/workflows/ios-ipa.yml`，进入 Actions 手动运行 **Build SawU iOS IPA**，下载 `SawU-unsigned-ipa` artifact。用 Sideloadly / AltStore 使用 Apple ID 签名安装。未签名 IPA 本身不能直接安装。

本机目前没有 Xcode.app，且剩余空间约 28GB，因此优先使用 GitHub macOS Runner。免费 Apple ID 的个人签名通常需要约每 7 天重新签名/刷新；Live Activity 和扩展必须与主 App 一起签名。

## 5. 验收

- 桌面浏览器：direct、backend 流式、Aru direct 流式、MCP turnId 打断、Webhook/Cognition 摘要。
- iPhone Safari 前台：轻声 VAD、空识别提示、手动插话、外放回声、逐句音频排队。
- iOS 壳子：首次摄像头/麦克风权限、Cookie/localStorage 重启持久性、Live Activity 开始/状态/结束、灵动岛挂断和静音按钮。
- 锁屏：记录是否暂停及解锁后是否恢复。当前壳子还没有原生 AVAudioEngine 麦克风桥与 CallKit，因此锁屏双向通话仍不得标为可靠完成。
