export type ManualCategoryId =
  | 'quickstart'
  | 'models'
  | 'chat'
  | 'memory'
  | 'writing'
  | 'sync';

export interface ManualCategory {
  id: ManualCategoryId;
  label: string;
  description: string;
}

export interface ManualSection {
  id: string;
  category: ManualCategoryId;
  title: string;
  summary: string;
  keywords: readonly string[];
  content: string;
}

export const APP_MANUAL_CATEGORIES: readonly ManualCategory[] = [
  {id: 'quickstart', label: '快速上手与存储', description: '内置卡包、数据存储位置、备份恢复与安全边界'},
  {id: 'models', label: '模型与提速配置', description: '添加模型与模型分配、思考强度与检索模型'},
  {id: 'chat', label: '单人对话、群聊与世界书', description: '单人分支、轻量接力群聊、后台生成与世界书隔离'},
  {id: 'memory', label: '记忆、性格与弧光', description: '楼层总结、记忆书、特别记忆、人物弧光与属性'},
  {id: 'writing', label: '创作工坊与卡包', description: '工坊制作、资料库装配、游吟诗人卡与角色覆盖'},
  {id: 'sync', label: '移动端、同步与排障', description: '微信式右滑返回、设备配对同步、大文件传输与排障'}
];

export const APP_MANUAL_SECTIONS: readonly ManualSection[] = [
  {
    id: 'storage-and-backup',
    category: 'quickstart',
    title: '内置人物卡包、数据存储与备份恢复',
    summary: '首次启动自动初始化内置卡包；所有资料存在当前浏览器 IndexedDB，API Key 不进普通备份。',
    keywords: ['存储', '数据', 'IndexedDB', 'PWA', '备份', '恢复', '导出', '快照', '丢失', 'API Key', '浏览器', '内置', '恢复内置', '于连', '托尔金', '玛蒂尔德'],
    content: [
      '1. 内置人物卡包与恢复：首次在空白浏览器打开时，系统会自动初始化「于连·索黑尔」「托尔金」、用户人设「玛蒂尔德·德·拉莫尔」与工坊常用模板。若你后续删除或修改了这些默认资料，重启不会强制覆盖；需要找回缺失项时，可到「设置 → 恢复内置人物卡与资料」一键补全，且不会覆盖你已有的自定义角色、同名预设或自定义人设。',
      '2. 存储架构：聊天记录、人物卡、世界书、记忆与设置保存在每台设备各自浏览器的 IndexedDB 中；本地伴随服务负责托管网页、代理模型请求以及局域网同步中转。',
      '3. 来源隔离：电脑访问 localhost、局域网 IP 与公网域名属于不同站点来源，数据库互不共享；请固定使用同一地址，不要清理浏览器站点数据。',
      '4. 定期备份与凭据安全：在「设置 → 数据备份与恢复」可导出完整 JSON 快照。普通备份与同步包不包含 API Key，在新设备恢复后需到「模型 → API」重新填写密钥。'
    ].join('\n')
  },
  {
    id: 'model-hub-and-reasoning',
    category: 'models',
    title: '模型管理、独立任务模型与「思考/推理强度」提速',
    summary: '在「模型 → API」统一管理连接并为主聊天、总结、场景与弧光等后台任务分配低成本模型。',
    keywords: ['模型', 'API', '抽屉', '添加模型', '模型分配', '思考', '推理强度', 'reasoningEffort', '总结慢', '提速', 'Embedding', 'Rerank', '检索模型', 'none', 'minimal'],
    content: [
      '1. 入口：「模型 → API」统一管理所有连接与用途分配：',
      '   - 「添加模型」：新建、编辑、测试、同 Key 复制模型连接，并设置「思考 / 推理强度」（默认 / 关闭 none / 极低 minimal / 低 / 中 / 高）。',
      '   - 「模型分配」：为主聊天、按楼层总结与属性校准、记忆提炼、场景状态、人物弧光以及检索与重排分别指定模型。',
      '2. 从其他页面跳转：各功能页点击「模型分配」可直达总控对应项，保存或取消后返回原页并保留未保存草稿。',
      '3. 提速技巧：若总结/场景提取偏慢，可在「添加模型」中复制已有连接（复用同 Key）并把「思考 / 推理强度」设为「关闭 (none)」或「极低 (minimal)」，再在「模型分配」中指定给后台任务。',
      '4. 协议映射：OpenAI 兼容接口发送 reasoning_effort；Gemini 原生接口映射为 generationConfig.thinkingConfig.thinkingBudget（none=0, minimal=128）；设为「默认」时不附带额外字段。'
    ].join('\n')
  },
  {
    id: 'chat-sessions-and-candidates',
    category: 'chat',
    title: '单人对话、轻量接力群聊与单任务后台生成',
    summary: '支持单人主线/分支、多角色 @ 点名接力群聊，以及生成期间自由切换浏览其他会话。',
    keywords: ['聊天', '主线', '小剧场', '群聊', '拉人转群聊', '@', '接力', '后台生成', '分支', '候选', '重生成', '重新生成', '继续', '批量', '隐藏楼层', '气泡', '阅读模式', 'Prompt预览'],
    content: [
      '1. 单人会话类型与候选版本：每个人物可建立「主世界线对话」（承载主线记忆与成长），也可新建多个「小剧场」或分支；重生成保留多个候选版本，可在气泡下方点击「‹ 1 / 2 ›」切换或查看断点草稿。',
      '2. 轻量接力群聊：在联系人「群聊」分类可新建 2 位及以上角色（含游吟诗人/旁白卡）的群聊，也可从单聊通过「拉人转群聊」无损派生新群聊（保留原单聊，仅继承纯对话与纯总结）。在「群管理」可调整发言顺序、暂离/静音或设置群内临时模型与预设覆盖。发送消息后可通过 @角色名 点名、点击底部头像条、点「全员一轮」，或开启可选「[[@角色名]] 自动交棒」。',
      '3. 单任务后台生成：发起回复生成后无需干等，可自由切换到其他会话、人物卡或设置页浏览；离开期间会显示浮动后台状态条与「生成中」标记，点「返回查看」即可回填实时流式正文。为保障数据一致，同时仅运行一个生成任务，且生成期间锁定涉及角色卡的删除操作。',
      '4. 输入扩展菜单（+）与已总结楼层：支持继续回复、重新生成、批量处理、附加文件与 Prompt 预览（含 Token 构成透视）；被总结隐藏的旧楼层带斜杠眼睛图标，可通过记忆检索召回。'
    ].join('\n')
  },
  {
    id: 'worldbook-and-st-compat',
    category: 'chat',
    title: '世界书管理与 SillyTavern 原生规则兼容',
    summary: '支持主/次级关键词、扫描深度、互斥组、@D 深度插入、合并主线以及群聊按发言人隔离。',
    keywords: ['世界书', 'Lorebook', 'ST', 'SillyTavern', '关键词', '次级关键词', 'selectiveLogic', '扫描深度', 'scanDepth', '互斥组', 'group', '@D', '深度插入', '并入主线', '群聊隔离'],
    content: [
      '1. 绑定与群聊隔离：世界书可设为「手动在会话选择」「绑定角色的所有会话」或「只绑定指定会话」。群聊模式下只加载「群公共世界书 + 当前发言人绑定世界书」，不同成员的私有世界书严格隔离。',
      '2. 原生支持的高级触发规则（在条目编辑页可配置）：',
      '   - 调用方式：固定加入（always）/ 关键词触发（keyword）/ 语义检索（semantic）。',
      '   - 次级关键词与逻辑：支持 AND ANY（与任一）、AND ALL（与全部）、NOT ANY（非任一）、NOT ALL（非全部）。',
      '   - 独立扫描深度（scanDepth，1~100）：指定往回扫描最近几条消息。',
      '   - 互斥组（group）：同组条目同时命中时仅保留优先级（Order）最高的一条。',
      '   - 插入位置：前置（Before Char）、后置（After Char）或按深度插入聊天记录（@D，0 为最末尾）。',
      '3. 并入主线检索记忆池：导入的记忆书若无关键词，可在世界书详情页点击「并入主线检索记忆池」，将其转化为可按语义/词法检索的主线记忆条目。'
    ].join('\n')
  },
  {
    id: 'memory-summary-and-desensitize',
    category: 'memory',
    title: '按楼层总结、记忆书与特别记忆',
    summary: '总结楼层自动归档并可隐藏原文；群聊维护独立总结书，单人支持特别记忆召回。',
    keywords: ['记忆', '总结', '按楼层总结', '记忆书', '特别记忆', '隐藏', '脱敏', '摘要', '校准', '楼层', '群总结'],
    content: [
      '1. 按楼层总结：在「记忆 → 按楼层总结」选择楼层范围（有隐藏楼层时可一键定位当前可见楼层），生成可编辑草稿，确认写书后会写入该会话的独立历史总结书并可选择隐藏已总结楼层。',
      '2. 摘要排列顺序：已保存摘要按楼层由早到晚自然递增排列，方便顺着剧情时间线查阅与回溯；派生群聊同样沿用独立群总结书，不与原单聊互相污染。',
      '3. 特别记忆（单人会话）：在单人对话任意消息的「⋯」菜单中点击「标记特别记忆」，即使该楼层已被总结隐藏，系统仍会保留原文并在检索命中时注入 Prompt。',
      '4. 安全脱敏：系统在发起记忆总结、场景提取和弧光提炼时内置三层安全脱敏机制，减少上游模型误触发审核拦截。'
    ].join('\n')
  },
  {
    id: 'arc-attributes-and-psychology',
    category: 'memory',
    title: '人物弧光、属性状态与人物性格',
    summary: '沉浸式记录单人角色成长节点与心境属性，支持人工审核与覆盖（群聊保持轻剧场模式不启用）。',
    keywords: ['人物弧光', '弧光', '成长', '属性', '亲密', '性格', '心理状态', '场景状态', '审核', '角色心境与成长', '补提'],
    content: [
      '1. 人物弧光：在单人会话右上角「⋯ → 角色心境与成长」切换到「长期目标与成长」并开启自动分析后，系统会分析后续完整回复，仅在出现实质性格/关系变化时创建成长节点；不会改写原始人物卡。',
      '2. 人工审核与保护：可选择「自动记录（生效前确认）」逐条确认；人工覆盖始终优先于系统提议。当聊天界面上方出现待审核横幅时，可直接点击查看并审核。',
      '3. 范围补提：点击「从旧历史补提」可按原文楼层范围分批补提历史成长节点（每批最多 20 条，可暂停/继续）。',
      '4. 轻剧场边界与模型分配：多角色群聊为轻剧场模式，不启用弧光、心境/属性追踪与场景状态；所有分析模块模型均在「模型 → API → 模型分配」统一指定。'
    ].join('\n')
  },
  {
    id: 'writing-editor-tags-and-outline',
    category: 'writing',
    title: '创作工坊：角色包、世界书与文风预设制作',
    summary: '在「工坊」页签快速生成或打磨人物卡、世界书与预设草稿，并一键装配到联系人列表。',
    keywords: ['工坊', '创作工坊', 'Workshop', '资料库', '文风预设', '人物卡制作', '装配', '游吟诗人', '旁白'],
    content: [
      '1. 工坊定位：「工坊」用于辅助构建与打磨人物卡、世界书和文风预设模板；在写入联系人之前都在工坊工作区内预览、调整与保存，不会污染现有聊天数据。',
      '2. 工坊资料库：可将常用的角色模板、世界观设定与文风预设存入「工坊资料库」反复复用，或随时一键装配生成新的可对话人物卡与主线会话。',
      '3. 游吟诗人（Bard）卡：支持创建或导入侧重叙事、旁白与群聊氛围描写的游吟诗人角色，并在单聊或群聊中与其他人物卡同台演出。'
    ].join('\n')
  },
  {
    id: 'writing-assistant-usage',
    category: 'writing',
    title: '角色卡预设覆盖、本地变量宏与正则适配',
    summary: '支持在不改写共享预设的前提下为单个角色定制覆盖段，并在预览时检查变量宏与正则效果。',
    keywords: ['预设覆盖', 'presetOverrides', '宏', '变量', '正则', 'adapters', '模板', '导入导出'],
    content: [
      '1. 角色独立预设覆盖：在人物卡编辑页可开启「角色预设覆盖」，只替换指定启用段落的文本内容，不会污染全局共享预设或绕过启用开关。',
      '2. 群内临时覆盖：在群聊「群管理」中还可为单个成员临时指定群内专用模型与预设，仅在当前群聊生效，不影响原人物卡配置。',
      '3. 本地变量宏与受限正则：支持在受控沙箱内执行提示词变量宏（getvar/setvar/if 等）与仅面向显示/提示词层的正则适配；预览后的随机种子与时间帧会在正式发送时复用，确保所见即所得。'
    ].join('\n')
  },
  {
    id: 'lan-sync-and-troubleshooting',
    category: 'sync',
    title: '移动端手势导航、设备同步与常见排障',
    summary: '支持微信式右滑返回与防误退守卫；支持局域网伴随服务与云端配对增量同步。',
    keywords: ['局域网', '同步', '配对', '配对码', '手机', 'HTTPS', 'HTTP', '证书', '传输码', '分块', '大资料', '端口', '8790', '8891', '报错', '排障', '防火墙', '右滑', '返回手势', '防误退'],
    content: [
      '1. 移动端手势与防误退：对话与二级弹窗支持微信式从左向右滑动返回（已禁用左滑退出以防误触）；系统返回手势按「忙碌拦截 → 关闭弹窗 → 返回首页 → 回到主标签」逐级回退并始终留在应用内部。',
      '2. 局域网同步原理：电脑端启动本地服务后，手机连接同一 Wi-Fi 通过局域网地址访问。同步基于标准 HTTP/HTTPS 接口：本机改动防抖 1.5 秒推送，前台空闲每 10 秒轮询拉取增量（也支持在同步面板配置 Cloudflare Pages Functions 云端同步端点）。',
      '3. 设备配对与一次性大资料传输：在电脑端「设置 → 同步与设备配对」生成 6 位配对码（5 分钟有效），手机端领取令牌后开启自动同步；≤25MB 可生成 8 位传输码，超过 25MB 自动分块传输（每块 ≤5MB 带 SHA-256 校验）。',
      '4. 常见排障：',
      '   - 手机打不开电脑地址：检查是否同一 Wi-Fi，以及 Windows 防火墙是否放行了专用网络访问。',
      '   - 提示「需要 HTTPS」：默认要求 HTTPS 访问；内网 HTTP 联调需在启动环境设置 MOBILE_ALLOW_LAN_HTTP_SYNC=true。',
      '   - 提示「资料已变化，请刷新后重试」：说明多窗口或同步刚更新了同一条记录，刷新界面或重试即可。'
    ].join('\n')
  }
];

const EXPLICIT_APP_PATTERNS = [
  /这个程序|本程序|这个软件|本软件|这软件|小手机|叙事工作台|工作台怎么|程序怎么|软件怎么/,
  /使用说明|功能说明|操作说明|帮助文档|新手指南|说明书/,
  /怎么配置|怎么设置|在哪里设置|在哪设置|入口在哪|在哪打开|怎么开启|怎么关闭/
];

const QUESTION_INTENT_PATTERN =
  /怎么|如何|在哪|哪里|为什么|为啥|干嘛|干什么|有什么用|是什么|能不能|支持吗|报错|失败|打不开|慢|卡|找不到|丢失|教程|步骤|方法|\?|？/;

const APP_FEATURE_TERMS = [
  '同步', '配对', '配对码', '备份', '快照', '恢复', 'indexeddb', 'pwa', '证书', '防火墙', '局域网',
  '模型', 'api', '思考强度', '推理强度', 'reasoning', 'embedding', 'rerank', 'ollama', '抽屉',
  '世界书', 'lorebook', '次级关键词', '扫描深度', '互斥组', '@d', '深度插入', '并入主线', 'sillytavern',
  '记忆书', '按楼层总结', '特别记忆', '脱敏', '隐藏楼层',
  '人物弧光', '人物属性', '心理状态', '场景状态', '沉浸式成长', '补提',
  '预设', 'prompt', '候选回复', '小剧场', '分支', '人设',
  '语义标签', '<foreshadow>', '<cut>', '废稿', '便签库', '宏', '变量', '导出', '历史版本',
  '常用功能', '改错别字', '总结进大纲', '大纲扩正文', '梳理伏笔', '逻辑核查', 'diff', '建索引', '压缩记忆', '写作模型', '邀请助手'
];

export function isAppHelpQuestion(query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return false;
  if (EXPLICIT_APP_PATTERNS.some(pattern => pattern.test(normalized))) {
    return true;
  }
  const hasQuestionIntent = QUESTION_INTENT_PATTERN.test(normalized);
  if (!hasQuestionIntent) return false;
  return APP_FEATURE_TERMS.some(term => normalized.includes(term));
}

function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const ascii = lower.match(/[a-z0-9_@<>-]+/g) ?? [];
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) ?? [];
  const tokens = new Set<string>(ascii.filter(t => t.length >= 2));
  for (const run of cjkRuns) {
    if (run.length <= 4) {
      tokens.add(run);
    }
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
  }
  return [...tokens];
}

export function searchAppManual(
  query: string,
  options?: {category?: ManualCategoryId | 'all'; limit?: number}
): ManualSection[] {
  const category = options?.category ?? 'all';
  const pool = category === 'all'
    ? APP_MANUAL_SECTIONS
    : APP_MANUAL_SECTIONS.filter(section => section.category === category);

  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return options?.limit ? pool.slice(0, options.limit) : [...pool];
  }

  const tokens = tokenize(trimmed);
  const scored = pool
    .map(section => {
      let score = 0;
      const titleLower = section.title.toLowerCase();
      const summaryLower = section.summary.toLowerCase();
      const contentLower = section.content.toLowerCase();
      const keywordsLower = section.keywords.map(k => k.toLowerCase());

      if (titleLower.includes(trimmed)) score += 20;
      if (summaryLower.includes(trimmed)) score += 12;
      if (contentLower.includes(trimmed)) score += 8;

      for (const kw of keywordsLower) {
        if (trimmed.includes(kw)) score += 14;
        else if (kw.includes(trimmed)) score += 10;
      }

      for (const token of tokens) {
        if (titleLower.includes(token)) score += 4;
        if (keywordsLower.some(kw => kw.includes(token))) score += 5;
        if (summaryLower.includes(token)) score += 2;
        if (contentLower.includes(token)) score += 1;
      }

      return {section, score};
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score);

  const results = scored.map(item => item.section);
  return options?.limit ? results.slice(0, options.limit) : results;
}

export function buildManualContextForAssistant(query: string): {
  matched: boolean;
  sections: ManualSection[];
  promptBlock: string;
} {
  if (!isAppHelpQuestion(query)) {
    return {matched: false, sections: [], promptBlock: ''};
  }
  let sections = searchAppManual(query, {limit: 3});
  if (sections.length === 0) {
    sections = APP_MANUAL_SECTIONS.slice(0, 2);
  }
  const promptBlock = [
    '【程序内置使用说明（权威资料库）】',
    '用户当前的问题涉及本程序的功能、配置或排障。请严格依据以下内置说明作答，给出准确路径与步骤；若说明中未提及某功能，请如实告知，不要编造不存在的菜单或按钮：',
    ...sections.map(sec => `### ${sec.title}\n${sec.content}`)
  ].join('\n\n');

  return {matched: true, sections, promptBlock};
}
