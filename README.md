# 雅静大王与凯文大王 · 3D 双人联机农场

一款可以在手机浏览器里玩的 3D 双人联机农场小游戏：两个人各拿一台手机，通过**房间号或邀请链接**加入同一个农场，一人控制**雅静大王**（粉色睡衣、白色荷叶边睡帽、头顶小芽），一人控制**凯文大王**（黄裤衩、头顶小橙子、浅绿色斜挎小包）。

两种部署方式，游戏逻辑一致：

- **Cloudflare Workers + Durable Objects（推荐，免费且不用绑卡）**：`src/worker.js` + `wrangler.jsonc`，农场状态持久化保存，休眠/重启后进度还在。
- **Node.js / Render**：`server.js` 一个服务同时提供游戏页面和 WebSocket 联机同步。注意 Render 免费版现在要求先绑定支付方式（选免费计划也要绑卡，页面称不启动付费服务不收费）。

## 玩法

- 🌾 **种田**：走到田边点「互动」，依次开垦 → 播种 → 浇水 → 睡觉长大 → 收获。胡萝卜 1 天、草莓 2 天、南瓜 3 天成熟；点工具栏的种子按钮可以切换种子。
- 🪙 **赚钱**：收获后走到出货箱点互动卖掉，再去种子小摊买新种子。金币和背包是两个人共享的。
- 🪓 **采集**：砍树得木材，池塘边钓鱼，灌木丛采野莓和蘑菇。
- 🏡 **睡觉**：两个人都要回小屋门口点互动睡觉，才会进入下一天；作物浇过水（或下雨）才会生长。夜里 12 点会自动休息。
- 🎯 **小目标**：播种、收获、卖钱、砍树都有累计目标，奖励自动发到共享金币。
- 😊 **互动表情**：菜单里可以开心一下、害羞一下，对方也能看到。
- 🎮 **操作**：手机用左下摇杆移动（推满是冲刺），右下按钮跳跃和互动；电脑用 WASD / 方向键移动，空格跳跃，E 互动，Shift 冲刺。

## 本地运行

需要 Node.js 18 或更高版本。

```bash
npm install
npm start
```

然后打开 http://localhost:3000 。想本地测试双人联机，用两个浏览器窗口（或一台电脑 + 一台手机连同一 Wi-Fi 访问电脑的局域网 IP）分别创建和加入同一个房间即可。

## 上传到 GitHub

1. 在 GitHub 新建一个仓库（例如 `yajing-kevin-farm-game`），不要勾选自动生成 README。
2. 在本项目目录执行：

```bash
git init
git add .
git commit -m "雅静大王与凯文大王联机农场"
git branch -M main
git remote add origin https://github.com/<你的用户名>/yajing-kevin-farm-game.git
git push -u origin main
```

> 本仓库使用 MIT 许可证（见根目录 `LICENSE`）。人物形象的权利请在公开使用前自行确认。

## 部署到 Cloudflare Workers 免费版（不用绑卡，推荐）

一个房间对应一个 Durable Object 实例，WebSocket 用 Hibernation API，农场状态存在 Durable Object 的 SQLite 存储里，休眠或重新部署后房间号和进度都不会丢。

前置条件：一个免费的 [Cloudflare 账号](https://dash.cloudflare.com/sign-up)（注册不需要绑卡），电脑装好 Node.js 18 或更高版本。

```bash
# 1. 登录 Cloudflare（会打开浏览器授权）
npx wrangler login

# 2. 在项目根目录部署（读取 wrangler.jsonc）
npx wrangler deploy
```

部署成功后会得到默认域名 `https://yajing-kevin-farm-game.<你的子域名>.workers.dev`，这就是游戏入口，邀请方式与下文一致（房间号 / `?room=` 邀请链接）。健康检查路径是 `/healthz`。

本地开发与测试：

```bash
npx wrangler dev --port 8787   # 本地跑 Cloudflare 版
node test/cloudflare-test.mjs  # 双客户端联机测试（创建/加入/种地/重连等）
```

免费版额度（两个人玩绰绰有余）：

- Workers 请求 10 万次/天；静态页面文件走 Static Assets，不占 Worker 请求额度。
- Durable Objects 免费版包含请求与存储额度；WebSocket 入站消息按 20:1 折算计费，位置上报约 12 次/秒/人，两人连续玩几小时也在额度内。
- 空闲时 Durable Object 自动休眠，不产生常驻费用；有人打开游戏会自动唤醒，农场进度保留。

注意事项：

- **国内访问**：`*.workers.dev` 默认域名在国内网络下可能不稳定（打不开或很慢）。解决办法是绑定自己的域名：在 Cloudflare 控制台把域名接入 Cloudflare 后，到 Workers & Pages → 本项目 → Settings → Domains & Routes 添加 Custom Domain，按提示完成即可；绑好后邀请链接会自动使用新域名。部署前请用两台手机在真实网络下实测。
- 客户端 Three.js 仍从 CDN 加载，网络受限时页面框架能开但 3D 可能加载慢。
- 房间在所有玩家都「离开房间」后会被删除并释放房间号；只是关页面/断线的话角色和进度会保留，刷新即可重连。

## 部署到 Render 免费版

> ⚠️ Render 免费版现在要求先绑定支付方式才能创建服务（即使选 $0 免费计划）。不想绑卡请用上面的 Cloudflare 部署。

仓库里已经带了 `render.yaml`，两种方式都可以：

**方式一：Blueprint（一键）**

1. 登录 Render，点 **New → Blueprint**。
2. 连接你的 GitHub 仓库，Render 会读取 `render.yaml` 自动创建免费版 Web Service。
3. 点 **Apply**，等待部署完成。

**方式二：手动创建 Web Service**

1. 登录 Render，点 **New → Web Service**，连接你的 GitHub 仓库。
2. 填写：
   - **Runtime**：Node
   - **Build Command**：`npm install`
   - **Start Command**：`npm start`
   - **Instance Type / Plan**：Free
3. 点 **Create Web Service**，等待部署完成。

部署成功后会得到一个 `https://<服务名>.onrender.com` 网址，这就是游戏入口。健康检查路径是 `/healthz`。

## 邀请第二位玩家

1. 你打开游戏网址，选择雅静大王或凯文大王，点「创建农场房间」，得到 6 位房间号。
2. 点右上角菜单 →「复制邀请链接」，把链接发给对方（链接里带 `?room=房间号`，打开会自动填好）。
3. 对方在自己手机上打开链接，选择另一位大王，点「加入农场」，就能进入同一个农场。
4. 已被占用的角色不能重复选；刷新页面会自动回到原来的房间和角色；对方离线时角色会留在原地并显示离线状态。

## Render 免费版注意事项

- **休眠**：免费版服务在约 15 分钟没有访问后会休眠，下次打开需要等大约 1 分钟唤醒，页面可能会先显示加载中，这是正常现象。玩的过程中有 WebSocket 连接，不会中途休眠。
- **数据不持久**：房间和农场状态保存在服务器内存中（免费版没有持久磁盘）。服务休眠、重启或重新部署后，**房间号和农场进度会重置**，需要重新创建房间。如果以后想长期保存农场，可以升级付费版并接数据库，或改用带持久存储的平台。
- **自定义域名**：可以在 Render 服务的 Settings → Custom Domains 里绑定你自己的域名，按提示在域名服务商处添加 DNS 记录即可。绑域名后邀请链接会自动使用新域名。
- **国内访问**：`*.onrender.com` 在国内网络下偶尔可能不稳定；绑定自己的域名并实测两台手机的连接情况会更稳妥。

## 项目结构

```
.
├── src/worker.js      # Cloudflare 版：Worker 入口 + 房间 Durable Object（状态持久化）
├── wrangler.jsonc     # Cloudflare 部署配置（Static Assets + Durable Objects）
├── server.js          # Node 版服务器：静态文件 + WebSocket 房间/农场同步
├── public/
│   ├── index.html     # 页面结构（大厅、HUD、抽屉、摇杆）
│   ├── style.css      # 手机优先的界面样式
│   └── game.js        # Three.js 3D 场景、人物建模、操作与同步客户端（双模式兼容）
├── test/
│   └── cloudflare-test.mjs  # Cloudflare 版双客户端联机测试
├── package.json
├── render.yaml        # Render Blueprint 配置（免费版）
└── README.md
```

技术说明：客户端通过 CDN 加载 Three.js；联机使用 WebSocket，位置约 12 次/秒上报并在对方画面插值平滑，农场动作由服务端校验（不会重复收获、重复扣钱）。Cloudflare 版创建房间走 `POST /api/create`、加入走 `/ws?room=房间号&character=&token=`，Node 版走连接后发送 create/join 消息，客户端会自动识别并兼容两种模式。

## 许可证

[MIT](LICENSE)
