# V1.0 维护与 UI 调整

这是完整维护源码，不是客户运行所需依赖。客户只需解压客户程序包；后续维护使用本目录，勿修改压缩后的 app/assets。

## 基线与有意变更

基线为 `beabc019b0a76f1ff580affda2bcb772df5c33e3` 之后已验收的 R4 工作区，不把此提交误称为最终版本。Gemini 报修的 provider-fixed.ts 已包含在 R4，未用较旧 R3 覆盖 R4。V1.0 把默认的第三方网关地址改为 OpenAI 官方示例，没有附客户 Key 或连接配置。

本轮业务 UI 保持 R4，新增交付启动与证书工具；旧测试服务管理器在自定义 WORKBENCH_SERVICE_HOME 时只向该隔离目录写公开 CA，避免服务测试污染 dist 的旧问题。V1.0 正式服务从不把 CA 写进 immutable app，安装页只动态提供本机公开 CA。

打包时必须将 `process.env.WORKBENCH_RUNTIME_LIBRARY` 定义为常量 `"1"`。server/runtime.ts 仍保留开发模式的命令行入口，但正式 bundle 只允许 release-entry 启动服务；否则合并为同一文件后 import.meta.url 主入口判断会误触发，争用8790端口。独立包检查须使用正式默认8791/8790，不能仅用隔离端口掩盖此类冲突。

## 开发、验证、重新交付

Windows 使用 Node 24.21.0，首次 `npm ci`。开发：`npm run dev`；构建：`npm run build`；业务回归：`npm run test:regression`；证书测试：`npm run test:cert`；兼容服务测试：`node --import tsx --test --test-concurrency=1 tests/service-manager.test.ts`。可选本地 BGE/llama.cpp 测试需要维护者另行部署对应服务。

仓库内的自动化测试已全部基于最小自有夹具运行，不再依赖外部第三方预设或参考源码目录；不要将个人预设、私钥或客户运行备份加入源码仓库。

构建前端后运行 `npm run build:release`，在上一级客户程序目录生成 Windows 运行包；需要网络获取精确 Node 版本许可（已有则复用）。另运行 `node scripts/finish-release.mjs` 生成 HTML 手册并更新最终程序 manifest。不要把开发 node_modules、测试 references、运行日志、私有证书、客户备份、浏览器用户配置打进客户 ZIP。

## 修改 UI 从哪里入手

| 改动 | 入口 |
| --- | --- |
| 应用导航、聊天布局、手机 Writing 菜单 | src/ui.tsx |
| 外观编辑与字号设置 | src/appearance.tsx、src/theme.ts |
| 基础布局、按钮和主题覆盖 | src/style.css、workbench.css、controls.css、ui-polish.css |
| 图标 | src/icon.tsx，复用既有 Icon name，不引入图标文字占位 |
| 人物卡与联系人 | src 下 character/contact 命名的组件，先按实际类名检索 |
| Writing 和故事书 | src/writing/、src/writing/writing.css、storybook.css |
| 业务状态与持久化 | src/core/、src/services/、src/data/repository.ts |

修改前 `rg --files src` 定位实际文件，不按上表猜测创建同名替代。纯样式调整直接改现有组件/CSS，不重写整套页面。保持固定紧凑系统字号、聊天 Fontsize 与 Writing 排版分离；连续模式消息层间距紧凑；聊天操作小菜单、图标返回和模式切换；手机故事书入口；联系人上下级标题和分割线不跳动；所有主题下检查前景/背景对比。不要未经要求增加产品内说明段落。

前端数据仍由 Repository 事务管理，UI 改动不要直接写 IndexedDB 或绕过冲突守卫。模型请求统一走 provider；保留 Gemini 非8790端口的代理修复。新增导航入口可复用现有槽位，群聊和人物发展仍由另一个开发基线接续。

## 运行部署配置

正式入口 `scripts/release-entry.ts`；证书模块 `scripts/release-certificates.mjs`；构建器 `scripts/build-release.mjs`。默认 HTTPS8791，HTTP8790仅安装指南。可用 `WORKBENCH_V1_HOME` 指定隔离私有目录；`WORKBENCH_V1_PORT`、`WORKBENCH_V1_SETUP_PORT` 指定两个不同的1024–65535端口。设备URL变化相当于浏览器来源变化，应先导出资料。

证书下的 active.json 指向完整证书代次，先生成、校验、写入，再原子切换指针，前一代保留。操作锁拒绝并行修改；仅确认持有者PID已不存在时清除陈旧锁。异常损坏锁需人工检查；不要为了启动方便盲删锁或 CA。根证书与同步目录分开，避免同步暂存清理误删证书。

正常启动不会接触旧 R3 数据目录。`--reuse-old` 是用户主动的本机迁移入口，只取旧根证书与私钥，不迁移配对。`--trust` 主动调用当前用户 certutil，不在程序构建或自动化测试中安装系统信任。证书测试全部使用操作系统临时目录与自建 CA。

## 维护边界

真实付费 API、Android 实机、两台真实设备联机的客户环境验收，需要客户执行；自动化通过不能替代这些结论。签发 CA 的私钥是本机敏感资料，公开根证书不是私钥。不要把旧 AppData 离线 HTTPS 目录复制进发布包。


## V1.0.1 安装页跳转修复

仅公共根页面与index.html的GET/HEAD顶层document导航允许从HTTP安装页跨站进入。配对、同步、迁移、模型代理和跨站fetch/iframe仍按原规则拒绝。对应回归tests/setup-navigation.test.ts；分发检查脚本实际点击HTTP安装页的局域网IP及localhost HTTPS链接，记录Fetch Metadata，不再仅直接page.goto应用而漏掉安装入口。

客户补丁只替换运行文件和文档/manifest，不删除浏览器资料、不重建CA、不改V1.0私有数据目录。Windows当前用户信任安装仍需客户执行，浏览器SPKI自动化不等于真实系统信任库安装实测。

## V2.0 人物弧光候选维护

源码唯一入口为本目录，根仓库统一管理。Arc数据位于Session.arc，复用既有records事务和同步，避免新增独立存储。核心位于core/arc.ts及services/arc，页面为arc-panel.tsx；原心理JSON页面迁到psychology-config-panel.tsx，由辅助变量入口打开。兼容测试demo函数只供显式测试引用，生产页面使用emptyPsychologyConfig。

候选发布使用WORKBENCH_RELEASE_OUT指定V2目录内的独立路径；build-release在递归替换app前校验输出不得指向源码或V2以外。默认端口8891/8890、私有home为V2.0-Arc-Candidate；保留WORKBENCH_V1_*作为既有验证脚本兼容环境变量。不要与V1实际资料共用私有目录。原文来源、分支底本由记忆负责人接口提供；新的世界书记忆书关联尚待其后续交付，Arc可先直接处理新原文。

另一负责人重排ui/hub时保留ArcPanel utility入口、startArcTasks effect及暂停回调、心理/辅助配置跳转。成长任务不依赖autoMemory，默认连接跟随summary用途。同步必须保留assertArcSyncCompatible和LegacyArcSyncError暂停处理，避免旧端丢成长或复活已清数据。

固定reference下有4份位于node_modules命名路径的对照文件，不是可删缓存；根.gitignore已有精确例外。新源码复制不能机械排除这些固定资料。测试CA仍使用临时home；构建/验收不得安装系统证书或污染V1。
