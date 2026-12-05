### 方案一：纯前端部署（最简单，只要网页能用，数据存本地浏览器）
Fork 仓库 到自己的 GitHub 账号。
登录 Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git，选择刚 Fork 的仓库。
构建设置：
Build command：npm run build
Build output directory：dist
Environment variables（构建环境变量）：添加 NODE_VERSION = 22（项目依赖 Node >= 22）
点击 Save and Deploy。部署完成后直接打开分配的 *.pages.dev 域名（或绑自己的自定义域名）即可使用，聊天记录与 API Key 全部存在各自浏览器的 IndexedDB 中。

### 方案二：完整部署（网页 + 多端加密云同步）
在完成「方案一」后，再多做 4 步即可启用自己的私有云同步（functions/api/sync/ 会由 Cloudflare Pages 自动托管为服务端 API）：
#### 1. 创建 D1 数据库并初始化表结构
进入 Cloudflare Dashboard → Storage & Databases → D1 SQL Database → Create，建一个数据库（例如命名为 gloaming-theater-sync）。
建表（二选一）：
网页端直接执行（最省事）：点进刚建的 D1 数据库 → Console，把仓库里 migrations/0001_init.sql 的全部 SQL 粘贴进去执行一次，再把 migrations/0002_chunk_upload_tracking.sql 的 SQL 粘贴执行一次。
命令行执行：本地复制 wrangler.example.toml 为 wrangler.toml 填入自己的 database_id，运行：
Bash
npx wrangler d1 migrations apply gloaming-theater-sync --remote
#### 2. 给 Pages 项目绑定 D1
进入刚部署的 Pages 项目 → Settings → Bindings → Add → 选择 D1 database：
Variable name（变量名，必须一字不差）：SYNC_DB
D1 database：选择第 1 步创建的数据库（Production 必选，Preview 可选）。
#### 3. 配置环境变量 / Secret
进入 Pages 项目 → Settings → Variables and Secrets，添加：
MASTER_SYNC_KEY（必填，勾选 Encrypt/Secret）：自定义一个 至少 16 位 的强密码，用来在配对设备时做身份校验。
ALLOWED_ORIGINS（可选）：如果只在自己部署的这个域名下使用，不用填（同源默认放行）；如果以后要让本地桌面端（如 http://localhost:8790）或其他域名跨域连这个同步服务，再填逗号分隔的来源地址（如 http://localhost:8790,http://127.0.0.1:8790）。
####  4. 重新部署一次 & 网页内配对
修改完 Binding 和 Secret 后，到 Deployments 里对最新一次部署点 Retry deployment，配置才会正式生效。
打开部署好的网页 → 进入 云端同步 面板：
同步服务地址留空（默认用当前同源域名）或填自己的 Pages 域名；
输入 MASTER_SYNC_KEY 完成设备配对；
再设置一个端到端加密口令（E2EE 口令），之后就能在手机和电脑间加密同步（D1 里只存密文）。

两个常见避坑点
不要把 wrangler.toml 提交到 GitHub 仓库：如果仓库根目录存在 wrangler.toml，Cloudflare Pages 会优先读它并忽略你在网页 Dashboard 里配的 D1 绑定；用 Dashboard 配置时，保持仓库里只有 wrangler.example.toml 即可。
免费额度：Cloudflare Pages 和 D1 免费版即可运行（D1 免费容量 500 MB，如果长期存很多高清头像/背景图，可以在应用内的云端存储维护里定期清理冗余）。
