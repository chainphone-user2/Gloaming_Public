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
  {id: 'quickstart', label: '快速上手与存储', description: '数据存储位置、备份恢复与安全边界'},
  {id: 'models', label: '模型与提速配置', description: '添加模型与模型分配双抽屉、思考强度与检索模型'},
  {id: 'chat', label: '聊天与世界书', description: '主线/小剧场、候选回复、人物卡与 ST 世界书'},
  {id: 'memory', label: '记忆、性格与弧光', description: '楼层总结、记忆书、特别记忆、人物弧光与属性'},
  {id: 'writing', label: '写作区与助手', description: '章节、语义标签、大纲、便签、宏与写作助手'},
  {id: 'sync', label: '局域网同步与排障', description: '电脑/手机配对、增量同步、大文件传输与排障'}
];

export const APP_MANUAL_SECTIONS: readonly ManualSection[] = [
  {
    id: 'storage-and-backup',
    category: 'quickstart',
    title: '数据存在哪里？如何备份与恢复',
    summary: '所有资料存在当前浏览器 IndexedDB；API Key 不进普通备份。',
    keywords: ['存储', '数据', 'IndexedDB', 'PWA', '备份', '恢复', '导出', '快照', '丢失', 'API Key', '浏览器'],
    content: [
      '1. 存储架构：聊天记录、人物卡、世界书、记忆、书稿与设置保存在每台设备各自浏览器的 IndexedDB 中；电脑端随包启动的 Node 服务负责托管网页、代理本地模型/官方 Gemini 以及局域网多端同步中转。',
      '2. 来源隔离：电脑访问 localhost 与手机访问局域网 IP 属于不同站点来源，数据库互不共享；请固定使用各自地址，不要清理浏览器站点数据。',
      '3. 定期备份：在「设置 → 数据备份与恢复」中导出完整快照（.json），换浏览器或升级前务必先导出并确认文件已保存。',
      '4. 凭据安全：普通备份与同步包不包含 API Key，在新设备恢复后需到「模型 → API」重新填写密钥。'
    ].join('\n')
  },
  {
    id: 'model-hub-and-reasoning',
    category: 'models',
    title: '模型管理双抽屉与「思考/推理强度」提速',
    summary: '在「模型 → API」通过「添加模型」与「模型分配」两个抽屉统一管理全部连接与用途分配。',
    keywords: ['模型', 'API', '抽屉', '添加模型', '模型分配', '思考', '推理强度', 'reasoningEffort', '总结慢', '提速', 'Embedding', 'Rerank', '检索模型', 'none', 'minimal'],
    content: [
      '1. 入口：「模型 → API」标签内收束为两个折叠抽屉，统一管理聊天与写作全部模型：',
      '   - 「添加模型」：新建、编辑、测试、同 Key 复制模型连接，并设置「思考 / 推理强度」（默认 / 关闭 none / 极低 minimal / 低 / 中 / 高）。',
      '   - 「模型分配」：集中为主聊天、楼层总结与属性校准、记忆提炼、场景状态、人物弧光、写作助手、写作分析与导演、故事书以及检索与重排分配模型。',
      '2. 从其他页面跳转：各功能页不再保留零散模型下拉框，点击「模型分配」即可直达总控对应项，保存或取消后返回原页并保留未保存草稿。',
      '3. 提速技巧：若总结/场景提取偏慢，可在「添加模型」中复制已有连接（复用同 Key）并把「思考 / 推理强度」设为「关闭 (none)」或「极低 (minimal)」，再在「模型分配」中指定给后台任务。',
      '4. 协议映射：OpenAI 兼容接口发送 reasoning_effort；Gemini 原生接口映射为 generationConfig.thinkingConfig.thinkingBudget（none=0, minimal=128）；设为「默认」时不附带额外字段。'
    ].join('\n')
  },
  {
    id: 'chat-sessions-and-candidates',
    category: 'chat',
    title: '聊天主线、小剧场、分支与候选回复',
    summary: '区分主世界线与小剧场，支持气泡下直接切换候选回复。',
    keywords: ['聊天', '主线', '小剧场', '分支', '候选', '重生成', '重新生成', '继续', '批量', '隐藏楼层', '气泡', '阅读模式', 'Prompt预览'],
    content: [
      '1. 会话类型：每个人物可建立唯一「主世界线对话」（承载主线记忆与成长），也可新建多个「小剧场」或「快速对话」；分支成长默认不自动写回主线。',
      '2. 候选回复与重生成：同一条 AI 回复重生成后会保留多个候选版本，可直接在消息气泡下方点击「‹ 1 / 2 ›」快速切换，或在消息菜单「⋯」查看全部版本。',
      '3. 输入扩展菜单（+）：提供继续回复、重新生成、批量处理（删除/导出摘录/导入追加）、附加文件、Prompt 预览与本次生成参数覆盖。',
      '4. 已总结/隐藏楼层：被按楼层总结隐藏的旧楼层会显示带斜杠的眼睛图标，不再计入常规聊天上下文，但仍可随时查看或通过记忆检索召回。'
    ].join('\n')
  },
  {
    id: 'worldbook-and-st-compat',
    category: 'chat',
    title: '世界书管理与 SillyTavern 原生规则兼容',
    summary: '支持主/次级关键词、扫描深度、互斥组、@D 深度插入与合并进主线记忆。',
    keywords: ['世界书', 'Lorebook', 'ST', 'SillyTavern', '关键词', '次级关键词', 'selectiveLogic', '扫描深度', 'scanDepth', '互斥组', 'group', '@D', '深度插入', '并入主线'],
    content: [
      '1. 绑定方式：世界书可设为「手动在会话选择」「绑定角色的所有会话」或「只绑定指定会话」。导入 ST 角色卡或世界书 JSON 时自动保留兼容规则。',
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
    summary: '总结楼层自动归档并可隐藏原文；特别记忆始终以原文参与检索。',
    keywords: ['记忆', '总结', '按楼层总结', '记忆书', '特别记忆', '隐藏', '脱敏', '摘要', '校准', '楼层'],
    content: [
      '1. 按楼层总结：在「记忆 → 按楼层总结」选择楼层范围（有隐藏楼层时可一键定位当前可见楼层），生成可编辑草稿，确认写书后会写入该会话的记忆书并可选择隐藏已总结楼层。',
      '2. 摘要排列顺序：已保存摘要按楼层由早到晚自然递增排列，方便顺着剧情时间线查阅与回溯。',
      '3. 特别记忆：在任意消息的「⋯」菜单中点击「标记特别记忆」，即使该楼层已被总结隐藏，系统仍会保留原文并在检索命中时注入 Prompt。',
      '4. 安全脱敏：系统在发起记忆总结、场景提取和弧光提炼时内置三层安全脱敏机制，减少上游模型误触发审核拦截。'
    ].join('\n')
  },
  {
    id: 'arc-attributes-and-psychology',
    category: 'memory',
    title: '人物弧光、属性状态与人物性格',
    summary: '沉浸式记录角色成长节点，支持人工审核与覆盖。',
    keywords: ['人物弧光', '弧光', '成长', '属性', '亲密', '性格', '心理状态', '场景状态', '审核', '角色心境与成长', '补提'],
    content: [
      '1. 人物弧光：在会话右上角「⋯ → 角色心境与成长」切换到「长期目标与成长」并开启自动分析后，系统会分析后续完整回复，仅在出现实质性格/关系变化时创建成长节点；不会改写原始人物卡。',
      '2. 人工审核与保护：可选择「自动记录（生效前确认）」逐条确认；人工覆盖始终优先于系统提议。当聊天界面上方出现待审核横幅时，可直接点击查看并审核。',
      '3. 范围补提：点击「从旧历史补提」可按原文楼层范围分批补提历史成长节点（每批最多 20 条，可暂停/继续）。',
      '4. 场景状态与模型分配：场景状态记录当前时间、地点、在场人物与行为；所有模块模型均在「模型 → API → 模型分配」统一指定。'
    ].join('\n')
  },
  {
    id: 'writing-editor-tags-and-outline',
    category: 'writing',
    title: '写作区：章节、语义标签、大纲、便签与导出',
    summary: '书籍与 Chat 数据完全隔离，支持语义标签、结构化大纲与多格式导出。',
    keywords: ['写作', '章节', '语义标签', '标签', 'foreshadow', 'cut', '伏笔', '废稿', '大纲', '章纲', '便签', '宏', '变量', '导出', '历史版本', '专注'],
    content: [
      '1. 数据隔离：写作区每本书的章节、大纲、便签、助手对话和记忆都按书籍独立存放，与 Chat 人物卡和聊天记录完全隔离。',
      '2. 语义标签：工具栏提供语义标签按钮（如 <foreshadow> 伏笔、<cut> 废稿等）。标记为废稿（cut）的内容不计入正文字数，写作助手也会自动忽略它。',
      '3. 历史版本：保存正文后自动保留本机历史（每 30 分钟至多一份自动快照，恢复前自动备份当前版），提纲与便签不随正文回滚。',
      '4. 便签与大纲：选中正文后可一键「存便签」或「问助手」；右侧抽屉可维护全书大纲、章纲与伏笔台账。',
      '5. 导出与宏：右上角「⋯」菜单支持导出 .txt / .md / .html，以及管理写作宏与变量。'
    ].join('\n')
  },
  {
    id: 'writing-assistant-usage',
    category: 'writing',
    title: '写作助手：常用功能、书本记忆与独立模型',
    summary: '常用功能集中在下拉菜单；助手可邀请 Chat 角色或自定义责编人设。',
    keywords: ['写作助手', '助手', '常用功能', '改错字', '改错别字', '总结进大纲', '大纲扩正文', '梳理伏笔', '逻辑核查', 'Diff', '邀请助手', '压缩记忆', '建索引', '写作模型'],
    content: [
      '1. 常用功能下拉菜单：点击助手区「常用功能 ▾」可直接触发五大技能——改错别字、总结进大纲、大纲扩正文、梳理伏笔、逻辑核查；所有正文/大纲修改均先弹出 Diff 审阅窗，确认后才写入。',
      '2. 助手人设：可在「⋯ → 邀请/更换助手」中只读引用现有 Chat 人物卡（绝不写回原卡），或为本书新建专属责编人设。',
      '3. 长期记忆与索引：可在「记忆」页手动添加「长期约束」（如文风禁忌），或在「⋯」菜单点击「压缩记忆」归档早期对话、「建索引」更新本书独立检索索引。',
      '4. 独立模型：写作区在「⋯ → 写作模型」独立配置模型连接，与 Chat 模型互不干扰。',
      '5. 程序问答：向助手询问本软件的用法、配置或故障排查时，助手会自动检索内置说明库据实回答。'
    ].join('\n')
  },
  {
    id: 'lan-sync-and-troubleshooting',
    category: 'sync',
    title: '局域网多端同步、大文件传输与常见排障',
    summary: '基于 HTTP/HTTPS 的配对增量同步与分块传输，不使用 WebSocket。',
    keywords: ['局域网', '同步', '配对', '配对码', '手机', 'HTTPS', 'HTTP', '证书', '传输码', '分块', '大资料', '端口', '8790', '8891', '报错', '排障', '防火墙'],
    content: [
      '1. 同步原理：电脑端启动服务后，手机连接同一 Wi-Fi 通过局域网地址访问。同步基于标准 HTTP/HTTPS 接口（非 WebSocket）：本机改动防抖 1.5 秒推送，前台空闲每 10 秒轮询拉取增量。',
      '2. 设备配对：在电脑端「设置 → 同步与设备配对」生成 6 位配对码（5 分钟有效），在手机端输入配对码领取设备令牌后开启自动同步。',
      '3. 一次性传输与大资料迁移：≤25MB 可生成 8 位传输码（领取一次即焚）；超过 25MB 自动走分块传输（每块 ≤5MB 带 SHA-256 校验，30 分钟有效）。',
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
