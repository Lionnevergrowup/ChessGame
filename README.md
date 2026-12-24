# 两个人的国际象棋

发一条链接给对方，就能边下棋边视频。不用注册、不用装软件、没有服务器，全部免费。

## 怎么玩

1. 打开网页，点 **创建房间**，允许使用摄像头和麦克风。
2. 点 **复制邀请链接**，发给对方。
3. 对方打开链接，点 **加入对局**，就可以开始了。创建房间的人先执白，之后每局换先。

下完或临时有事，点棋盘右上角的 **退出**（要点两下），视频和摄像头就关了。棋局会留着，在首页点 **回到上次的房间** 可以接着下。

这条链接可以一直用：关掉网页后再打开，会回到同一局。房间只能进两个人，只有拿到链接的人能进来。

在微信里收到链接时，请点右上角“···”选择 **在浏览器打开**，微信自带的浏览器可能无法视频。

## 发布成网页（只需做一次）

仓库的 **Settings → Pages → Build and deployment**：Source 选 `Deploy from a branch`，Branch 选 `main`，目录选 `/docs`，点 Save。
一两分钟后网址就是 `https://<用户名>.github.io/ChessGame/`。

**万一在中国打不开**，有两个办法。两个人用的网址不必相同，只要房间码一样就能连上：

- 把 `docs/index.html` 上传到其他免费托管，例如 Cloudflare Pages。
- 直接把 `docs/index.html` 这个文件发给对方，用电脑上的 Chrome 或 Edge 打开，粘贴房间码加入。

## 规则

合法着法、王车易位、吃过路兵、兵升变（后、车、象、马）、将军、将死、逼和都按国际象棋规则执行。

| 和棋 | 方式 |
| --- | --- |
| 逼和、子力不足、同一局面五次、七十五回合无进展 | 自动判和 |
| 同一局面三次、五十回合无进展 | 轮到自己走时可以点“判和” |
| 协议和棋 | 一方提和，另一方同意 |
| 悔棋 | 一方请求，另一方同意后退回到他走那一步之前；对方已经应了就两步一起收回 |

对局中走出特殊走法时，会当场给一句解释。不会下的人可以看网页里的 **国际象棋入门**（`docs/rules.html`），里面的棋盘都能动手试。

没有计时。走法判断使用 [chess.js](https://github.com/jhlywa/chess.js)。

## 视频要多快的网

画面和声音都由浏览器压缩：640×480，每秒约 24 帧，网速好时每个方向不到 1 Mbps。网慢时自动降低清晰度，先保证声音。模拟中美线路（往返约 250 毫秒）测得：

| 每个方向的网速 | 画面 | 声音 | 棋步送达 |
| --- | --- | --- | --- |
| 1 Mbps 以上 | 640×480，24 帧 | 正常 | 约 0.15 秒 |
| 300 kbps | 320×240，约 23 帧 | 正常 | 约 0.2 秒 |
| 150 kbps | 320×240，约 5 帧 | 完整，但延迟多约半秒 | 约 0.2 秒 |

线路丢包时，声音用带冗余的编码保护：丢 5% 的包，声音缺损约 0.6%。下棋的提示音很轻很短，不经过通话；不想听可以关。

## 视频连不上怎么办

视频是两台设备直接相连的，不经过任何服务器。有些网络不允许直连，常见于手机流量和公司网络。**这时棋局照常进行**，只是没有画面。

1. 先换成家里的 Wi-Fi，刷新页面再试。
2. 还不行，由其中一人注册一个免费的 TURN 中继，点网页上的 **视频帮助** 填进去。另一人不用做任何事。
   - [Cloudflare Realtime TURN](https://developers.cloudflare.com/realtime/turn/)：每月 1000 GB 免费。
   - [ExpressTURN](https://www.expressturn.com/)：免费档每月 1000 GB。

## 工作原理

- **网页**：`docs/index.html` 一个文件包含全部内容，不引用任何外部资源。入门介绍是另一个独立文件 `docs/rules.html`。
- **碰头与走棋**：同时连接三个公共 MQTT 中继，任意一个通就能玩。消息用 AES-256-GCM 加密，密钥由链接 `#` 后面的房间码生成，中继只能看到密文。
- **视频**：WebRTC 点对点。连上之后棋步也会走直连，中继断了也不影响。
- **同步**：双方各存一份完整棋局并互相合并，丢包、乱序、同时操作、刷新页面都能恢复一致。

服务器是按中国大陆的实测结果选的。2026-12-23 用 [Globalping](https://globalping.io) 从大陆十几个家用和移动网络节点测试：

| 用途 | 地址 | 连通 |
| --- | --- | --- |
| 网页 | `*.github.io` | 13/14 |
| 网页（备用） | `*.pages.dev` | 14/14 |
| 中继 | `broker.emqx.io` | 12/12 |
| 中继 | `public.cloud.shiftr.io` | 11/12 |
| 中继（备用，不太稳定） | `mqtt-dashboard.com` | 12/12 |
| STUN | `stun.miwifi.com`、`stun.chat.bilibili.com` | 12/12 |
| 未采用 | `*.vercel.app` | 0/14 |
| 未采用 | `broker.hivemq.com`、`test.mosquitto.org` | 0/12 |

同一天又从 GitHub 的服务器实际建立连接：前两个中继各 10 次全部成功，`mqtt-dashboard.com` 10 次只成功 4 次，所以只当备用；之后又测了 9 轮，每轮每个中继 12 对连接，全部双向畅通。四个 STUN 都正常。`broker.emqx.io` 还出现过连接正常、消息却只能单向送达的情况，网页检测到后会自动换一条连接，先接上新的再断开旧的，不丢消息。

这只说明测试当时能连上，各地网络会有差别，以后也可能变化。要换服务器，改 `src/config.js` 即可。

## 开发

```sh
npm install
npm run dev        # http://localhost:8000，改完自动重建
npm run build      # 生成 docs/ 下的网页，需要一起提交
npm test           # 规则、同步、网络
npm run test:e2e   # 两个真实浏览器对弈，需要 Playwright
npm run test:live  # 用真实的公网中继测试
SITE_URL=网址 node test/safari.mjs  # 真正的 Safari 对 Chrome，需要 macOS
```

棋子图案来自 [Wikimedia Commons](https://commons.wikimedia.org/wiki/Category:SVG_chess_pieces/Standard)，作者 Cburnett 与 Rfc1394，经 [cm-chessboard](https://github.com/shaack/cm-chessboard) 修改，许可为 CC BY-SA 3.0。
