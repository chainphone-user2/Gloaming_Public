# Gloaming 2.0.3 维护与开发说明

本文档面向项目维护者与开源贡献者，记录当前代码库（v2.0.3）的真实目录结构、开发测试命令与核心工程约束。

---

## 1. 环境与常用命令

- **Node.js**：推荐 `>= 22`（CI 使用 Node 24）
- **安装依赖**：`npm ci`

```bash
# 本地前端开发服务器（默认 0.0.0.0:8790）
npm run dev

# TypeScript 类型检查
npm run lint

# 运行全量单元测试（tsx --test tests/*.test.ts）
npm test

# 覆盖率测试
npm run test:coverage

# 生产构建（类型检查 + vite build，输出至 dist/）
npm run build

# 证书工具专项测试
npm run test:cert

# 构建 Windows 本地独立运行时与安装包（输出至上级 客户程序 目录）
npm run build:release
```

> 自动化测试全部基于仓库内最小自有夹具运行，不依赖任何外部第三方预设或参考源码目录；请勿将个人预设、私钥、真实 `.env`、`wrangler.toml` 或临时验收报告提交到仓库。

---

## 2. 核心目录与入口索引

| 位置 | 职责 |
| :--- | :--- |
| `src/ui.tsx`、`src/workspace-home.tsx` | 根应用状态编排、后台单任务生成、返回守卫注册、联系人与会话列表 |
| `src/core/` | 纯领域模型、校验与结构定义（`models.ts`、`group.ts`、`preset-adapters.ts`、`modular-preset.ts` 等） |
| `src/data/repository.ts` | IndexedDB 事务存储、乐观锁 Revision、原子命令（`repository.command`）与同步状态 |
| `src/services/` | 上下文编译（`request-context.ts`）、群聊（`group-chat.ts`）、内置卡包（`builtin-packs.ts`）、模型请求（`provider.ts`）、记忆/总结/弧光与备份恢复 |
| `src/psychology-core/` | 人物心境与属性规则引擎、提示词编译与模板适配 |
| `src/group-modals.tsx`、`src/group-speaker-bar.tsx`、`src/chat-composer.tsx` | 群聊创建/管理弹窗、点名发言条与 `@` 补全输入栏 |
| `src/workshop-panel.tsx`、`src/workshop-library-panel.tsx`、`src/workshop-bard-view.tsx` | 创作工坊与游吟诗人工作台 |
| `src/modal.tsx`、`src/use-swipe-navigation.ts`、`src/services/mobile-back-guard.ts` | Modal 堆叠栈、右滑返回手势与移动端子页分层返回守卫 |
| `src/style.css`、`src/controls.css`、`src/workbench.css`、`src/ui-polish.css` | 桌面/移动端样式与主题覆盖 |
| `server/`、`scripts/release-entry.ts`、`scripts/workbench-service.mjs` | 本地伴随服务、HTTPS 证书签发与局域网同步运行时 |
| `functions/api/sync/`、`migrations/` | Cloudflare Pages Functions 同步 API 与 D1 数据库迁移 |
| `tests/` | 单元测试与回归契约测试套件 |

---

## 3. 关键工程约束

1. **事务与数据完整性**：所有业务持久化必须通过 `Repository` 事务/命令接口完成，禁止 UI 组件直接操作 IndexedDB 或绕过 `validation.ts` / 乐观锁检查。
2. **后台生成与锁定边界**：单任务后台生成状态由 `generatingSessionId` 驱动，不可恢复全局 `generating` 锁定页面切换；删除人物卡或会话时必须校验 `isCharacterLockedByGeneration` 与跨窗口生成租约。
3. **群聊与轻剧场隔离**：群聊固定为 `theatre` 模式，不写入或注入单人主线 `psychology`、`arc`、`characterState`、`sceneState` 或 `specialMemory`；群总结单独维护群自身 `historyBookId`。
4. **内置卡包幂等与安全恢复**：`ensureBuiltinCharacterPacksSeeded` 与 `restoreBuiltinCharacterPacks` 必须通过 `repository.command` 原子执行并携带设定版本哨兵；不得覆写用户自定义编辑（包括同名预设、自定义人设与无 `builtinPackId` 的副本）。
5. **模型请求与代理**：所有外部模型请求统一走 `src/services/provider.ts` 与 `endpoints.ts`，保留 Gemini 非 8790 端口代理兼容与日志脱敏机制。
6. **正式桌面包入口**：构建独立运行时包时需以 `WORKBENCH_RUNTIME_LIBRARY="1"` 区分库模式与主入口，正式服务由 `scripts/release-entry.ts` 启动，避免与 `server/runtime.ts` 抢占默认端口。
