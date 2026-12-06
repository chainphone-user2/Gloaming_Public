# Gloaming 2.0.3

Gloaming 是一款本地优先（Local-First）的 AI 对话创作工作台。资料与设置默认保存在用户自己的浏览器 IndexedDB 中，可选配自托管局域网/云端设备同步服务。

> 软件本身不内置模型账号、API 额度，所有模型请求均使用用户自行配置并保存在本地的 API 连接。

---

## 核心特性

- **双模式工作台**：
  
  - **对话剧场**：
    
    - 单人角色对话（支持分支、小剧场、多候选版本切换，可绑定用户、世界书、预设、模型）
      
    - 轻量群聊（支持成员排序/暂离/静音、各个成员可使用独立临时模型与预设、世界书按发言人隔离、 @ 点名与可选 [[@角色名]] 自动交棒）。
      
    - 导演剧场（群像人物卡及世界书，用户引导写作）
      
    - 睡前故事（“游吟诗人”文风人物卡，模型天然写作）
      
- **特色长程记忆与人物弧光**：支持按楼层总结记忆书（与人物世界书隔离）、关键词/语义检索，单人卡人物心理/状态追踪，随人物成长生成长期行为模式。
  
- **移动端体验**：PWA 离线缓存、多设备云端同步。
  
- **提示词预设与兼容层**：支持提示词段落编排、深度注入、角色卡独立覆盖（presetOverrides）、本地宏求值与受限正则显示/提示词适配。
  

---

## 快速开始

推荐直接云端部署，无需安装node.

#### 方案一：纯前端部署（最简单，只要网页能用，数据存本地浏览器）

Fork 仓库到自己的 GitHub 账号。准备一个 Cloudflare 或其它可托管 Pages 的账号，以下仅以 Cloudflare 为例。

登录 Cloudflare Dashboard → Workers & Pages → Create application→ Pages (在页面最右下非常不起眼的角落)→ Connect to Git，选择刚 Fork 的仓库。

构建设置： 
Build command：npm run build 
Build output directory：dist 
Environment variables（构建环境变量）：添加 NODE_VERSION = 22（项目依赖 Node >= 22） 
点击 Save and Deploy。
部署完成后直接打开分配的 *.pages.dev 域名（或绑自己的自定义域名）即可使用，聊天记录与 API Key 全部存在各自浏览器的 IndexedDB 中。

#### 方案二：完整部署（网页 + 多端加密云同步）

在完成「方案一」后，再多做 4 步即可启用自己的私有云同步（functions/api/sync/ 会由 Cloudflare Pages 自动托管为服务端 API）。

需要准备一套16位强密码与8位密码。

##### 1. 创建 D1 数据库并初始化表结构

进入 Cloudflare Dashboard → Storage & Databases → D1 SQL Database → Create，建一个数据库（例如命名为 【gloaming-theater-sync】）。

建表（二选一）： 网页端直接执行（最省事）：点进刚建的 D1 数据库 → Console，把仓库里 migrations/0001_init.sql 的全部 SQL 粘贴进去执行一次，再把 migrations/0002_chunk_upload_tracking.sql 的 SQL 粘贴执行一次。

命令行执行：本地复制 wrangler.example.toml 为 wrangler.toml 填入自己的 database_id，

运行：
```bash
npx wrangler d1 migrations apply gloaming-theater-sync --remote
```

##### 2. 给 Pages 项目绑定 D1

进入刚部署的 Pages 项目 → Settings → Bindings → Add → 选择 D1 database： Variable name（变量名，必须一字不差）：SYNC_DB D1 database：选择第 1 步创建的数据库（Production 必选，Preview 可选）。

##### 3. 配置环境变量 / Secret

进入 Pages 项目 → Settings → Variables and Secrets，添加： MASTER_SYNC_KEY（必填，勾选 Encrypt/Secret）：自定义一个 至少 16 位 的强密码，用来在配对设备时做身份校验。 
ALLOWED_ORIGINS（可选）：如果只在自己部署的这个域名下使用，不用填（同源默认放行）

##### 4. 重新部署一次 & 网页内配对

修改完 Binding 和 Secret 后，到 Deployments 里对最新一次部署点 Retry deployment，配置才会正式生效。
打开部署好的网页（*.pages.dev）→ 进入「云端同步」面板：同步服务地址留空（默认用当前同源域名）或填自己的 Pages 域名，输入 MASTER_SYNC_KEY 完成设备配对；

再设置一个端到端加密口令（E2EE 口令），之后就能在手机和电脑间加密同步（云端数据库里只存密文，无明文）。

两个常见避坑点 不要把 wrangler.toml 提交到 GitHub 仓库：如果仓库根目录存在 wrangler.toml，Cloudflare Pages 会优先读它并忽略你在网页 Dashboard 里配的 D1 绑定；用 Dashboard 配置时，保持仓库里只有 wrangler.example.toml 即可。

免费额度：Cloudflare Pages 和 D1 免费版即可运行（D1 免费容量 500 MB，如果长期存很多高清头像/背景图，可以在应用内的云端存储维护里定期清理冗余）。

### 本地安装：

#### 环境要求

- Node.js >= 22（推荐 Node 22/24 LTS）

#### 安装依赖与本地开发

```bash
npm ci
npm run dev
```

默认开发服务器监听 0.0.0.0:8790。

#### 类型检查、测试与构建

```bash
# TypeScript 类型检查
npm run lint

# 运行全量单元测试
npm test

# 构建生产前端产物（输出至 dist/）
npm run build

# 预览生产构建
npm run preview
```

---

## 目录概览

| 目录  | 说明  |
| --- | --- |
| src/ | 前端核心逻辑、状态模型、上下文编译与 React UI 组件 |
| server/ | 本地伴随服务与设备配对/同步运行时 |
| functions/ | Cloudflare Pages Functions 设备同步 API |
| migrations/ | 同步服务数据库迁移脚本 |
| public/ | PWA 清单、图标与静态资源 |
| scripts/ | 发布打包与本地辅助脚本 |
| tests/ | 单元测试与回归契约测试套件 |

---

## 开源协议

本项目基于 MIT License 开源。
