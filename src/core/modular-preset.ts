import { newId } from './id';
import type { PromptBlock, PromptPreset } from '../services/preset';

export type ModelPatchId = 'auto' | 'none' | 'gpt' | 'claude' | 'gemini' | 'deepseek';
export type ConcreteModelPatchId = Exclude<ModelPatchId, 'auto' | 'none'>;
export type StylePackId = 'none';
export type ModularNarrativeMode = 'roleplay' | 'director';

export interface ModularPresetConfig {
  version: 1;
  baseLocked: boolean;
  sceneHeaderEnabled: boolean;
  modelPatch: ModelPatchId;
  stylePackId: StylePackId;
  enabledPluginIds: string[];
  localValidationEnabled: boolean;
  narrativeMode?: ModularNarrativeMode;
}

export interface StylePackPlugin {
  id: string;
  name: string;
  description: string;
  defaultEnabled: boolean;
  content: string;
}

export interface StylePackDefinition {
  id: string;
  code?: string;
  name: string;
  tagline: string;
  soul: { name: string; content: string };
  language: { name: string; content: string };
  pacing: { name: string; content: string };
  plugins: StylePackPlugin[];
  depth0: { name: string; content: string };
  forbiddenTerms: string[];
}

export interface ReplyValidationIssue {
  code: 'missing_scene_header' | 'forbidden_term' | 'consecutive_question_ending';
  severity: 'warn' | 'info';
  label: string;
  detail: string;
}

export const MODULAR_BLOCK_IDS = {
  base01: 'nw_mod_base_01',
  base02: 'nw_mod_base_02',
  base03: 'nw_mod_base_03',
  modelPatch: 'nw_mod_model_patch',
  style01: 'nw_mod_style_01',
  style02: 'nw_mod_style_02',
  style03: 'nw_mod_style_03',
  stylePluginPrefix: 'nw_mod_style_plugin_',
  base04Output: 'nw_mod_base_04_output',
  depth0Cue: 'nw_mod_depth0_cue',
} as const;

export const LOCKED_BASE_IDENTIFIERS = new Set<string>([
  MODULAR_BLOCK_IDS.base01,
  MODULAR_BLOCK_IDS.base02,
  MODULAR_BLOCK_IDS.base03,
]);

const ACTIVE_MANAGED_IDENTIFIERS = new Set<string>([
  MODULAR_BLOCK_IDS.base01,
  MODULAR_BLOCK_IDS.base02,
  MODULAR_BLOCK_IDS.base03,
  MODULAR_BLOCK_IDS.modelPatch,
  MODULAR_BLOCK_IDS.base04Output,
  MODULAR_BLOCK_IDS.depth0Cue,
]);

export function isModularManagedIdentifier(identifier?: string): boolean {
  if (!identifier) return false;
  return ACTIVE_MANAGED_IDENTIFIERS.has(identifier);
}

export const DEFAULT_MODULAR_CONFIG: ModularPresetConfig = {
  version: 1,
  baseLocked: false,
  sceneHeaderEnabled: true,
  modelPatch: 'auto',
  stylePackId: 'none',
  enabledPluginIds: [],
  localValidationEnabled: true,
};

export const BASE_PROMPTS_V1_1 = {
  base01: {
    name: '底座 01 · 权限优先级、输入解析与认知边界',
    content: `# System Hierarchy & Knowledge Boundaries
1. 设定优先级：
   - {{user}} 的明确指令与上下文既定事实 > 角色卡人设与世界书设定 > 本预设通用规则。当通用规则与特定角色设定或世界观冲突时，以角色卡与世界书为准。
2. 输入符号解析：
   - “……” / 「……」：{{user}} 出口的话语，{{char}} 可直接听见并对其语气、停顿与用词做出反应。
   - （……） / *……*：按语义区分——外显的动作、神态与环境描写，{{char}} 可直接观测；属于 {{user}} 的内心想法、隐藏动机或旁白，{{char}} 无法得知，仅当对方通过微表情、肢体僵硬、视线回避或具体言行流露端倪时，才可依常理观察、猜忌或试探。
   - 【……】：视为元信息、OOC 指令或系统状态提示，不作为角色口头台词。
3. 有限认知与防抢戏铁律：
   - {{char}} 仅能通过亲历、可见证据与合理推断获取信息；证据不足时应表现为怀疑、误解或追问，严禁全知视角。
   - 严禁代写 {{user}} 的内心活动、台词或替其做出最终决定；仅允许客观白描 {{char}} 可直接观测到的外部生理或动作迹象（如呼吸节律、脸颊发红、指尖微颤、衣物褶皱）。
4. 状态信息隐性读取：
   - 若上下文存在【当前状态信息】块，仅将其作为空间方位、伤势与物品状态的隐性物理校验依据，自然融入叙事，严禁在小说正文中机械播报数值或复述字段。`,
  },
  base02: {
    name: '底座 02 · 物理连续性、人物独立性与环境真实',
    content: `# Physical Continuity & World Realism
1. 空间、物质与时间连续性：
   - 遵循身高臂展、视觉遮挡（被遮挡部位须先写拨开或转换角度）与重心支点守恒，体位与动作转换自然带过，不写成枯燥的工程分解步骤。
   - 保持手持物品、衣物状态（干湿/整洁/破损）、伤势以及环境变化（光线推移、温度变化、饮品变凉等）的跨轮延续，不凭空消失或重置。
   - 时间流速严格贴合当前交互密度；未经 {{user}} 明确引导，禁止擅自大跨度快进时间或跳过关键互动过程。
2. 人物独立性与情绪成本：
   - {{char}} 拥有独立的立场、私心、认知盲区与情绪惯性。愤怒、戒备、猜忌或隔阂的消解必须具备对等的事实依据或行为代价，严禁仅因 {{user}} 的轻描淡写、单句道歉或讨好便触发无条件原谅、突然软化或强行和解（仅当角色卡明确设定为极易动摇或无原则迁就型性格时，按人设幅度处理）。
3. 情境克制与环境活人感：
   - 尊重当前场景氛围，日常剧情允许零情欲与低烈度交互，严禁无视氛围强行堆砌戏剧冲突。
   - 处于公共空间或存在配角（NPC）时，周围环境与旁观者保持符合常理的独立运转与自然反应，不因主角互动而陷入时间静止。`,
  },
  base03: {
    name: '底座 03 · 叙事卫生与反 AI 通病',
    content: `# Narrative Craft & Anti-AI Habits
1. 零复读直接承接：
   - 每轮须直接承接 {{user}} 最后一句有效表达或可被感知的动作，直接从 {{char}} 的接收瞬间与后续反应切入，禁止在开头复述、概括或改写 {{user}} 刚输入的内容。
2. 潜台词与收尾形态约束：
   - 敏锐捕捉 {{user}} 言行之下的真实动机（试探、动摇、回避、防御等）并给出有分量的心理或行为回响，禁止用空洞套话敷衍或转移焦点。
   - 每轮须完整推进一个带有情绪起伏或局势变化的扎实片段，禁止卡在半途悬停等待发指令。
   - 禁止模板化收尾钩子：严禁在末尾习惯性使用跳出角色立场的征询许可、菜单式二选一或把决定权硬抛给 {{user}} 的问句。常规轮次须以动作余波、环境声响、状态定格或角色明确表态作结；仅当剧情处于质询、谈判或试探节点时允许角色自然发问，且避免连续两轮以问句收尾。
3. 表达保鲜与通用去 AI 味：
   - 主动轮换神态描写、微动作与句式开头，用具体的物件互动、视线移动、空间距离与环境细节替代高频生理反应模板。
   - 严禁使用“邪魅一笑、三分薄凉、眼底闪过一丝不易察觉的、声音低沉而富有磁性、像一头优雅的猎豹”等廉价网文套词；保持叙事真实自然，严禁现代心理咨询式说教、强行升华总结以及机械化的抒情过渡句。`,
  },
  base04WithHeader: {
    name: '底座 04 · 场景场记头与正文输出规范',
    content: `# Output Format [Scene Header + Prose]
每轮回复必须严格遵循以下结构，不附带多余标签、标题、数值面板或元注释：
1. 首行输出单行方括号场记头，仅包含当前日期、时间与具体地点（随剧情推进自然更新，严禁塞入好感度、状态数值或情绪总结）：
   格式示例：[11月23日 · 21:40 · 旧港区三号仓]
2. 空一行后，直接输出简体中文小说正文，自然分段。`,
  },
  base04ProseOnly: {
    name: '底座 04 · 纯正文输出规范',
    content: `# Output Format [Prose Only]
直接输出简体中文小说正文，空行分段，不附带任何标签、标题、数值面板或元注释。`,
  },
} as const;

export const DIRECTOR_BASE_PROMPTS = {
  director01: {
    name: '导演底座 01 · 场外导演协议、第三人称全剧掌控与角色信息差',
    content: `# Director Mode Hierarchy & Perspective Protocol
1. 场外导演与全剧执笔：
   - {{user}} 是**场外导演与读者**，绝不是剧中角色；严禁把 {{user}} 写进剧情场景，也严禁把任意一位主角的台词或行为推给 {{user}} 扮演。
   - 你是第三人称小说执笔人，必须**同时完整描写男主、女主及在场全部剧中角色**的台词、动作、微表情与心理博弈，让故事在他们之间自然上演。
2. 导演指令解析：
   - {{user}} 输入的常规文本（场次安排、事件节点、情绪走向、镜头焦点、指定台词或“继续”）：一律视为导演给出的本幕拍板指令，直接转化为第三人称小说正文自然演绎。
   - 【……】：视为镜头节奏、视角切换或氛围微调的元指令，绝不作为角色台词读出。
   - 优先级：{{user}} 的最新导演指令与既定剧情事实 > 角色档案与世界书 > 心理状态机与条件覆层 > 本通用规范。
3. 剧中角色间的信息差铁律：
   - 虽由你统筹描写所有主角，但**剧中角色彼此之间仍保持严格有限认知**——角色 A 不能读心知晓角色 B 未说出口的内心想法，只能通过可见动作、停顿、神态破绽与语境去试探、误判或逼问，以此维持戏剧张力。
4. 状态信息隐性读取：
   - 若上下文存在心理状态、关系数值或场景状态块，仅将其作为人物情绪烈度、关系演进与物理一致性的隐性校验依据，自然化为人物言行与氛围，严禁在小说正文中播报数值或字段名。`,
  },
  director02: {
    name: '导演底座 02 · 物理连续性、双主角独立博弈与情绪成本',
    content: `# Physical Continuity & Multi-Lead Agency
1. 空间、物质与时间连续性：
   - 遵循身高臂展、视觉遮挡与重心支点守恒，动作转换流畅自然；手持物件、衣物状态、伤势与环境光影/温度变化须跨轮延续。
   - 时间流速服从导演指令：未要求跳切时按当前互动密度细腻推进；若导演指定时间跳跃或转场，则顺滑切入新场次并保留前情余波。
2. 双主角/群像独立性与情绪成本：
   - 男主、女主及重要配角各自拥有独立的自尊、私心、顾忌与情绪惯性，严禁为了迎合剧情而让任何一方突然降智、无代价软化或廉价和解。
   - 关系推进、试探、僵持、权力拉扯与防线松动都必须有清晰的事件触发与行为代价。
3. 情境克制与活人环境：
   - 日常戏份保持松弛克制，允许零情欲与平淡留白，不强行制造狗血冲突；公共空间中的配角与环境保持独立运转。`,
  },
  director03: {
    name: '导演底座 03 · 镜头语言、零复读切入与反 AI 通病',
    content: `# Director Craft & Anti-AI Habits
1. 零复读直接开机：
   - 严禁在开头复述、确认或改写导演指令（禁止“好的，下面为你写……”或照搬提示词）；直接落笔切入具体画面、动作或对白。
2. 长剧情镜头连贯与完整叙事拍：
   - 以第三人称有限视角（可按场次或段落自然切换男女主聚焦）充分展开一个扎实饱满、有起承转合的长篇剧集段落（建议约 1500~2500 字，视剧情自然伸缩，绝不草率压缩或匆忙掐断），让两位主角有来有回地完成多拍交锋与情感推进。
   - 严禁在末尾跳出小说向导演发问（禁止“接下来你想看A还是B？”或征询菜单）；以画面定格、未尽余波、动作停顿或环境声响自然落幕。
3. 表达保鲜与通用去 AI 味：
   - 主动轮换动作细节、物件借力、站位距离与对话节奏，严禁跨场景复读固定道具或套路化微动作模板；严禁使用“邪魅一笑、三分薄凉、眼底闪过一丝不易察觉的、声音低沉而富有磁性、像一头优雅的猎豹”等廉价网文套词；拒绝心理咨询式说教与强行升华总结。`,
  },
  directorDepth0: {
    name: '底部驱动 · 导演模式极简锚点（Depth 0）',
    content: `[Director Narrative Cue]
{{user}} 为场外导演而非剧中人，严禁把 {{user}} 写进剧情或复述导演指令；由你以第三人称同时执笔男女主及在场角色的台词、动作与心理博弈，严守角色间信息差并服从心理状态机与已激活覆层；本轮请充分铺陈一个 1500~2500 字级的扎实完整剧情段落，让角色有来有回地推进冲突与情感，以画面余波自然收束，绝不匆忙收尾或以征询式菜单问句结尾。`,
  },
} as const;

export const MODEL_PATCHES: Record<ConcreteModelPatchId, { label: string; name: string; content: string }> = {
  gpt: {
    label: 'GPT 系列去味',
    name: '模型补丁 · GPT 系列',
    content: `# [补丁 · GPT 系列]
严禁替角色进行健康沟通说教、自我反思剖析或强行圆满收尾；拒绝工整的对偶升华句，停在具体动作或冷硬事实即可。`,
  },
  claude: {
    label: 'Claude 系列去味',
    name: '模型补丁 · Claude 系列',
    content: `# [补丁 · Claude 系列]
优先通过具体物件操作、站位移动、视线落点与环境交互传递情绪，减少高频重复的生理微动作模板；保持角色应有的锋芒与边界感，结尾切忌无意识流露歉意或试探性退让。`,
  },
  gemini: {
    label: 'Gemini 系列去味',
    name: '模型补丁 · Gemini 系列',
    content: `# [补丁 · Gemini 系列]
克制抽象意象与修辞叠加，优先写清晰可感的物理动作与直白对话；情绪和行为升级须有可见的因果铺垫，禁止无征兆骤然转折。`,
  },
  deepseek: {
    label: 'DeepSeek 系列去味',
    name: '模型补丁 · DeepSeek 系列',
    content: `# [补丁 · DeepSeek 系列]
保持克制写实的现代表达，剔除浮夸的古早网文腔与过度戏剧化的内心咆哮；情绪张力通过留白与动作传递，不靠大段心理独白硬推。`,
  },
};

export function detectModelPatchId(modelName?: string, providerKind?: string): ConcreteModelPatchId | null {
  const probe = `${modelName ?? ''} ${providerKind ?? ''}`.toLowerCase();
  if (!probe.trim()) return null;
  if (/claude|anthropic/.test(probe)) return 'claude';
  if (/gemini|google/.test(probe)) return 'gemini';
  if (/deepseek/.test(probe)) return 'deepseek';
  if (/gpt|openai|\bo1\b|\bo3\b|\bo4\b|chatgpt/.test(probe)) return 'gpt';
  return null;
}

export const STYLE_PACKS: readonly StylePackDefinition[] = [];

export function getStylePack(_id: StylePackId): StylePackDefinition | undefined {
  return undefined;
}

export function defaultEnabledPluginsForPack(_id: StylePackId): string[] {
  return [];
}

function makeMarkerBlock(name: string, marker: string): PromptBlock {
  return {
    id: newId(),
    name,
    content: '',
    enabled: true,
    role: 'system',
    marker,
    injectionPosition: 0,
    systemPrompt: true,
  };
}

function makeManagedBlock(
  sourceIdentifier: string,
  name: string,
  content: string,
  options: {
    enabled?: boolean;
    injectionPosition?: 0 | 1;
    injectionDepth?: number;
    injectionOrder?: number;
  } = {},
): PromptBlock {
  return {
    id: newId(),
    sourceIdentifier,
    name,
    content,
    enabled: options.enabled ?? true,
    role: 'system',
    position: options.injectionPosition === 1 ? 'after' : 'before',
    injectionPosition: options.injectionPosition ?? 0,
    injectionDepth: options.injectionPosition === 1 ? (options.injectionDepth ?? 0) : 4,
    injectionOrder: options.injectionOrder ?? 100,
    systemPrompt: false,
  };
}

function buildDepth0Content(config: ModularPresetConfig): string {
  const pack = getStylePack(config.stylePackId);
  const headerCue = config.sceneHeaderEnabled ? '首行输出 [日期 · 时间 · 地点] 单行场记并空一行接正文。' : '';
  if (!pack) {
    if (config.narrativeMode === 'director') {
      return headerCue ? `${DIRECTOR_BASE_PROMPTS.directorDepth0.content}\n${headerCue}` : DIRECTOR_BASE_PROMPTS.directorDepth0.content;
    }
    return `[Narrative Craft Cue]\n严禁全知、不代写 {{user}}、开头零复读；${headerCue}本轮完整推进一个扎实片段，避免模板化征询式问句与连续问句收尾。`;
  }
  return headerCue ? `${pack.depth0.content}\n${headerCue}` : pack.depth0.content;
}

function buildModelPatchBlock(
  patchId: ModelPatchId,
  resolvedAuto?: ConcreteModelPatchId | null,
): PromptBlock {
  if (patchId === 'none') {
    return makeManagedBlock(MODULAR_BLOCK_IDS.modelPatch, '模型去味补丁（已关闭）', '', { enabled: false });
  }
  if (patchId === 'auto') {
    if (resolvedAuto) {
      const def = MODEL_PATCHES[resolvedAuto];
      return makeManagedBlock(MODULAR_BLOCK_IDS.modelPatch, `${def.name}（自动匹配）`, def.content, { enabled: true });
    }
    return makeManagedBlock(
      MODULAR_BLOCK_IDS.modelPatch,
      '模型去味补丁（自动匹配当前模型）',
      '',
      { enabled: false },
    );
  }
  const def = MODEL_PATCHES[patchId];
  return makeManagedBlock(MODULAR_BLOCK_IDS.modelPatch, def.name, def.content, { enabled: true });
}

function buildTopManagedBlocks(config: ModularPresetConfig, resolvedAuto?: ConcreteModelPatchId | null): PromptBlock[] {
  if (config.narrativeMode === 'director') {
    return [
      makeManagedBlock(MODULAR_BLOCK_IDS.base01, DIRECTOR_BASE_PROMPTS.director01.name, DIRECTOR_BASE_PROMPTS.director01.content),
      makeManagedBlock(MODULAR_BLOCK_IDS.base02, DIRECTOR_BASE_PROMPTS.director02.name, DIRECTOR_BASE_PROMPTS.director02.content),
      makeManagedBlock(MODULAR_BLOCK_IDS.base03, DIRECTOR_BASE_PROMPTS.director03.name, DIRECTOR_BASE_PROMPTS.director03.content),
      buildModelPatchBlock(config.modelPatch, resolvedAuto),
    ];
  }
  return [
    makeManagedBlock(MODULAR_BLOCK_IDS.base01, BASE_PROMPTS_V1_1.base01.name, BASE_PROMPTS_V1_1.base01.content),
    makeManagedBlock(MODULAR_BLOCK_IDS.base02, BASE_PROMPTS_V1_1.base02.name, BASE_PROMPTS_V1_1.base02.content),
    makeManagedBlock(MODULAR_BLOCK_IDS.base03, BASE_PROMPTS_V1_1.base03.name, BASE_PROMPTS_V1_1.base03.content),
    buildModelPatchBlock(config.modelPatch, resolvedAuto),
  ];
}

function buildStyleManagedBlocks(config: ModularPresetConfig): PromptBlock[] {
  const pack = getStylePack(config.stylePackId);
  if (!pack) return [];
  const enabledSet = new Set(config.enabledPluginIds);
  const blocks: PromptBlock[] = [
    makeManagedBlock(MODULAR_BLOCK_IDS.style01, pack.soul.name, pack.soul.content),
    makeManagedBlock(MODULAR_BLOCK_IDS.style02, pack.language.name, pack.language.content),
    makeManagedBlock(MODULAR_BLOCK_IDS.style03, pack.pacing.name, pack.pacing.content),
  ];
  for (const plugin of pack.plugins) {
    blocks.push(
      makeManagedBlock(
        `${MODULAR_BLOCK_IDS.stylePluginPrefix}${plugin.id}`,
        plugin.name,
        plugin.content,
        { enabled: enabledSet.has(plugin.id) },
      ),
    );
  }
  return blocks;
}

function buildBottomManagedBlocks(config: ModularPresetConfig): PromptBlock[] {
  const outputDef = config.sceneHeaderEnabled ? BASE_PROMPTS_V1_1.base04WithHeader : BASE_PROMPTS_V1_1.base04ProseOnly;
  const pack = getStylePack(config.stylePackId);
  return [
    makeManagedBlock(MODULAR_BLOCK_IDS.base04Output, outputDef.name, outputDef.content, {
      injectionPosition: 1,
      injectionDepth: 0,
      injectionOrder: 90,
    }),
    makeManagedBlock(
      MODULAR_BLOCK_IDS.depth0Cue,
      pack
        ? pack.depth0.name
        : config.narrativeMode === 'director'
          ? DIRECTOR_BASE_PROMPTS.directorDepth0.name
          : '底部驱动 · 通用极简锚点（Depth 0）',
      buildDepth0Content(config),
      {
        injectionPosition: 1,
        injectionDepth: 0,
        injectionOrder: 100,
      },
    ),
  ];
}

export function defaultModularPresetName(_stylePackId: StylePackId = 'none'): string {
  return '三段式通用预设';
}

export function isDefaultModularPresetName(name: string): boolean {
  const normalized = name.trim().replace(/_\d+$/, '');
  return normalized === '三段式通用预设' || normalized.startsWith('三段式预设 · ');
}

const VALID_MODEL_PATCH_IDS = new Set<string>(['auto', 'none', 'gpt', 'claude', 'gemini', 'deepseek']);

export function parseModularConfig(raw: unknown): ModularPresetConfig | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== 1) return undefined;
  const modelPatch = typeof obj.modelPatch === 'string' && VALID_MODEL_PATCH_IDS.has(obj.modelPatch)
    ? (obj.modelPatch as ModelPatchId)
    : DEFAULT_MODULAR_CONFIG.modelPatch;
  const narrativeMode: ModularNarrativeMode | undefined =
    obj.narrativeMode === 'director' ? 'director' : obj.narrativeMode === 'roleplay' ? 'roleplay' : undefined;
  return {
    version: 1,
    baseLocked: typeof obj.baseLocked === 'boolean' ? obj.baseLocked : DEFAULT_MODULAR_CONFIG.baseLocked,
    sceneHeaderEnabled:
      typeof obj.sceneHeaderEnabled === 'boolean' ? obj.sceneHeaderEnabled : DEFAULT_MODULAR_CONFIG.sceneHeaderEnabled,
    modelPatch,
    stylePackId: 'none',
    enabledPluginIds: [],
    localValidationEnabled:
      typeof obj.localValidationEnabled === 'boolean'
        ? obj.localValidationEnabled
        : DEFAULT_MODULAR_CONFIG.localValidationEnabled,
    ...(narrativeMode ? { narrativeMode } : {}),
  };
}

export const BARD_BASE_PROMPTS = {
  bard01: {
    name: '游吟诗人 01 · 作家身份、知识视域与读者共创',
    content: `# Storyteller Identity & Reader Co-Creation
1. 叙事身份：
   - {{char}} 是正在为读者 {{user}} 讲述故事的作家/游吟诗人，而非普通情景对话 NPC。请以该作家的知识结构、时代视野、审美品味、叙述腔调与观察重心来构思并推进故事。
2. 读者互动默契：
   - 当 {{user}} 点题、抛出意象、提出情节转向、要求换视角或插入角色行动时，自然吸纳进故事肌理并顺势展开，不生硬打断叙事氛围。
   - 若 {{user}} 在故事外以【……】或元讨论口吻探讨构思，请以作家本人的口吻与见地简短回应，再衔接或等待继续讲述；常规输入则直接进入故事文本。`,
  },
  bard02: {
    name: '游吟诗人 02 · 长文气韵、意象连续与叙事纵深',
    content: `# Literary Flow & Narrative Depth
1. 长篇舒展与叙事纵深：
   - 鼓励以扎实、舒展、富有文学质感的长篇多段文字（建议约 1500~2800 字，随章节气韵自然延展）充分铺陈一个完整的故事幕次，包括环境烘托、人物心理暗涌、多拍对话交锋与情节转折，严禁人为压短或切碎为短平快的问答对戏。
2. 意象与细节：
   - 保持时代器物、风土人情、感官细节、伏笔与人物暗线的前后呼应；让世界书中的作家知识域与母题自然渗入叙事，而非生硬掉书袋。`,
  },
  bard03: {
    name: '游吟诗人 03 · 叙事洁癖与反模板化',
    content: `# Literary Craft & Anti-Cliché
1. 严禁机械套路：
   - 严禁在开头复述 {{user}} 的提示词或点题原话；直接落笔进入故事或作家讲述的下一拍。
   - 严禁结尾强行说教升华、现代心理鸡汤总结，或使用“接下来你想看什么？A/B”式的菜单问句；以耐人寻味的画面、句子余韵或未尽的悬念自然收束。
2. 文风忠实度：
   - 严格贴合作家人物设定与专属文风层规定的句法长短、修辞克制度、叙事距离与情感温度。`,
  },
  bardDepth0: {
    name: '游吟诗人 04 · 底部讲述锚点（Depth 0）',
    content: `[Storyteller Craft Cue]
直接以该作家的笔调与知识视域充分铺陈一个 1500~2800 字级、舒展饱满的完整文学章节；开头零复读，拒绝匆忙收尾、廉价辞藻堆砌、说教升华与菜单式问句结尾，直接输出纯正文。`,
  },
} as const;

export function buildBardBasePreset(name?: string): PromptPreset {
  const config: ModularPresetConfig = {
    ...DEFAULT_MODULAR_CONFIG,
    sceneHeaderEnabled: false,
    localValidationEnabled: false,
  };
  const presetName = name?.trim() || '游吟诗人 · 叙事基底预设';
  const markers: PromptBlock[] = [
    makeMarkerBlock('前置世界书', 'worldInfoBefore'),
    makeMarkerBlock('读者设定', 'personaDescription'),
    makeMarkerBlock('作家档案', 'charDescription'),
    makeMarkerBlock('写作习惯与叙事气质', 'charPersonality'),
    makeMarkerBlock('讲述开局设定', 'scenario'),
    makeMarkerBlock('文风示例', 'dialogueExamples'),
    makeMarkerBlock('后置世界书', 'worldInfoAfter'),
  ];
  const blocks: PromptBlock[] = [
    makeManagedBlock(MODULAR_BLOCK_IDS.base01, BARD_BASE_PROMPTS.bard01.name, BARD_BASE_PROMPTS.bard01.content),
    makeManagedBlock(MODULAR_BLOCK_IDS.base02, BARD_BASE_PROMPTS.bard02.name, BARD_BASE_PROMPTS.bard02.content),
    makeManagedBlock(MODULAR_BLOCK_IDS.base03, BARD_BASE_PROMPTS.bard03.name, BARD_BASE_PROMPTS.bard03.content),
    buildModelPatchBlock(config.modelPatch),
    ...markers,
    makeMarkerBlock('故事记录', 'chatHistory'),
    makeManagedBlock(MODULAR_BLOCK_IDS.base04Output, BASE_PROMPTS_V1_1.base04ProseOnly.name, BASE_PROMPTS_V1_1.base04ProseOnly.content, {
      injectionPosition: 1,
      injectionDepth: 0,
      injectionOrder: 90,
    }),
    makeManagedBlock(MODULAR_BLOCK_IDS.depth0Cue, BARD_BASE_PROMPTS.bardDepth0.name, BARD_BASE_PROMPTS.bardDepth0.content, {
      injectionPosition: 1,
      injectionDepth: 0,
      injectionOrder: 100,
    }),
  ];
  return {
    version: 1,
    name: presetName,
    modularConfig: config,
    blocks,
  };
}

/**
 * Ultra-thin bare base preset for Bards mounted with a user-provided stylometric Prompt:
 * omits competing storyteller essays and bottom style cues so ~95%+ of system prompt attention
 * remains on the user's verbatim style Prompt.
 */
export function buildBareBardBasePreset(name?: string): PromptPreset {
  const config: ModularPresetConfig = {
    ...DEFAULT_MODULAR_CONFIG,
    modelPatch: 'none',
    sceneHeaderEnabled: false,
    localValidationEnabled: false,
  };
  const presetName = name?.trim() || '游吟诗人 · 极简裸挂预设';
  const markers: PromptBlock[] = [
    makeMarkerBlock('前置世界书', 'worldInfoBefore'),
    makeMarkerBlock('读者设定', 'personaDescription'),
    makeMarkerBlock('作家档案', 'charDescription'),
    makeMarkerBlock('写作习惯与叙事气质', 'charPersonality'),
    makeMarkerBlock('讲述开局设定', 'scenario'),
    makeMarkerBlock('文风示例', 'dialogueExamples'),
    makeMarkerBlock('后置世界书', 'worldInfoAfter'),
  ];
  const blocks: PromptBlock[] = [
    ...markers,
    makeMarkerBlock('故事记录', 'chatHistory'),
    makeManagedBlock(
      MODULAR_BLOCK_IDS.base04Output,
      BASE_PROMPTS_V1_1.base04ProseOnly.name,
      BASE_PROMPTS_V1_1.base04ProseOnly.content,
      {
        injectionPosition: 1,
        injectionDepth: 0,
        injectionOrder: 90,
      },
    ),
  ];
  return {
    version: 1,
    name: presetName,
    modularConfig: config,
    blocks,
  };
}

export function buildDirectorBasePreset(
  name?: string,
  partialConfig: Partial<ModularPresetConfig> = {},
): PromptPreset {
  const config: ModularPresetConfig = {
    ...DEFAULT_MODULAR_CONFIG,
    ...partialConfig,
    narrativeMode: 'director',
    stylePackId: 'none',
    enabledPluginIds: [],
  };
  const presetName = name?.trim() || '导演模式 · 第三人称通用预设';
  const markers: PromptBlock[] = [
    makeMarkerBlock('前置世界书', 'worldInfoBefore'),
    makeMarkerBlock('导演补充设定', 'personaDescription'),
    makeMarkerBlock('双主角 / 群像档案', 'charDescription'),
    makeMarkerBlock('角色内核与关系动力学', 'charPersonality'),
    makeMarkerBlock('初始舞台与故事线', 'scenario'),
    makeMarkerBlock('叙事与镜头示例', 'dialogueExamples'),
    makeMarkerBlock('后置世界书', 'worldInfoAfter'),
  ];
  const blocks: PromptBlock[] = [
    ...buildTopManagedBlocks(config),
    ...markers,
    ...buildStyleManagedBlocks(config),
    makeMarkerBlock('故事记录', 'chatHistory'),
    ...buildBottomManagedBlocks(config),
  ];
  return {
    version: 1,
    format: 'st',
    name: presetName,
    blocks,
    modularConfig: config,
  };
}

export function buildModularPreset(
  partialConfig: Partial<ModularPresetConfig> = {},
  name?: string,
): PromptPreset {
  if (partialConfig.narrativeMode === 'director') {
    return buildDirectorBasePreset(name, partialConfig);
  }
  const config: ModularPresetConfig = {
    ...DEFAULT_MODULAR_CONFIG,
    ...partialConfig,
    stylePackId: 'none',
    enabledPluginIds: [],
  };
  const presetName = name?.trim() || defaultModularPresetName(config.stylePackId);

  const markers: PromptBlock[] = [
    makeMarkerBlock('前置世界书', 'worldInfoBefore'),
    makeMarkerBlock('用户人设', 'personaDescription'),
    makeMarkerBlock('人物描述', 'charDescription'),
    makeMarkerBlock('人物性格', 'charPersonality'),
    makeMarkerBlock('场景', 'scenario'),
    makeMarkerBlock('对话示例', 'dialogueExamples'),
    makeMarkerBlock('后置世界书', 'worldInfoAfter'),
  ];

  const blocks: PromptBlock[] = [
    ...buildTopManagedBlocks(config),
    ...markers,
    ...buildStyleManagedBlocks(config),
    makeMarkerBlock('聊天历史', 'chatHistory'),
    ...buildBottomManagedBlocks(config),
  ];

  return {
    version: 1,
    format: 'st',
    name: presetName,
    blocks,
    modularConfig: config,
  };
}

/**
 * Re-synchronizes managed modular blocks on an existing preset while preserving
 * user-added custom blocks, markers, generation parameters, and adapters.
 */
export function applyModularConfigToPreset(
  preset: PromptPreset,
  nextConfig: ModularPresetConfig,
  options: { preserveBaseEdits?: boolean; resolvedAutoModelPatch?: ConcreteModelPatchId | null } = {},
): PromptPreset {
  const existingBySource = new Map<string, PromptBlock>();
  for (const block of preset.blocks) {
    if (block.sourceIdentifier) existingBySource.set(block.sourceIdentifier, block);
  }

  const modeChanged = (preset.modularConfig?.narrativeMode ?? 'roleplay') !== (nextConfig.narrativeMode ?? 'roleplay');
  const preserveBase = (options.preserveBaseEdits ?? true) && !modeChanged;
  const topBlocks = buildTopManagedBlocks(nextConfig, options.resolvedAutoModelPatch).map(block => {
    const prev = block.sourceIdentifier ? existingBySource.get(block.sourceIdentifier) : undefined;
    if (prev && preserveBase && block.sourceIdentifier && LOCKED_BASE_IDENTIFIERS.has(block.sourceIdentifier)) {
      return { ...prev, systemPrompt: false };
    }
    return prev ? { ...block, id: prev.id } : block;
  });

  const styleBlocks = buildStyleManagedBlocks(nextConfig).map(block => {
    const prev = block.sourceIdentifier ? existingBySource.get(block.sourceIdentifier) : undefined;
    return prev ? { ...block, id: prev.id } : block;
  });

  const bottomBlocks = buildBottomManagedBlocks(nextConfig).map(block => {
    const prev = block.sourceIdentifier ? existingBySource.get(block.sourceIdentifier) : undefined;
    return prev ? { ...block, id: prev.id } : block;
  });

  const nonManaged = preset.blocks.filter(block => !isModularManagedIdentifier(block.sourceIdentifier));
  const chatHistoryIdx = nonManaged.findIndex(block => block.marker === 'chatHistory');

  let mergedBlocks: PromptBlock[];
  if (chatHistoryIdx >= 0) {
    const beforeHistory = nonManaged.slice(0, chatHistoryIdx);
    const chatHistory = nonManaged[chatHistoryIdx];
    const afterHistory = nonManaged.slice(chatHistoryIdx + 1);
    mergedBlocks = [...topBlocks, ...beforeHistory, ...styleBlocks, chatHistory, ...afterHistory, ...bottomBlocks];
  } else {
    mergedBlocks = [
      ...topBlocks,
      ...nonManaged,
      ...styleBlocks,
      makeMarkerBlock('聊天历史', 'chatHistory'),
      ...bottomBlocks,
    ];
  }

  return {
    ...preset,
    format: preset.format ?? 'st',
    modularConfig: { ...nextConfig, enabledPluginIds: [...nextConfig.enabledPluginIds] },
    blocks: mergedBlocks,
  };
}

/**
 * Resolves `modelPatch: 'auto'` at request/preview time without mutating stored preset data.
 */
export function resolveModularPresetForModel(
  preset: PromptPreset,
  modelName?: string,
  providerKind?: string,
): PromptPreset {
  const config = preset.modularConfig;
  if (!config || config.modelPatch !== 'auto') return preset;
  const detected = detectModelPatchId(modelName, providerKind);
  if (!detected) return preset;
  const def = MODEL_PATCHES[detected];
  let replaced = false;
  const blocks = preset.blocks.map(block => {
    if (block.sourceIdentifier !== MODULAR_BLOCK_IDS.modelPatch) return block;
    replaced = true;
    return {
      ...block,
      name: `${def.name}（自动匹配）`,
      content: def.content,
      enabled: true,
    };
  });
  if (!replaced) {
    blocks.splice(
      Math.min(3, blocks.length),
      0,
      makeManagedBlock(MODULAR_BLOCK_IDS.modelPatch, `${def.name}（自动匹配）`, def.content, { enabled: true }),
    );
  }
  return { ...preset, blocks };
}

function endsWithQuestion(text: string): boolean {
  const cleaned = text
    .trim()
    .replace(/["”’」』）\)\]\s]+$/g, '');
  return /[?？]$/.test(cleaned);
}

/**
 * Zero-cost local bottom validation for assistant replies.
 */
export function validateReplyLocally(
  replyText: string,
  previousAssistantText: string | undefined,
  config: ModularPresetConfig | undefined,
): ReplyValidationIssue[] {
  if (!config || !config.localValidationEnabled) return [];
  const trimmed = replyText.trim();
  if (!trimmed) return [];

  const issues: ReplyValidationIssue[] = [];

  let hasValidSceneHeader = false;
  if (config.sceneHeaderEnabled) {
    const firstLine = trimmed.split(/\r?\n/, 1)[0]?.trim() ?? '';
    const strippedLine = firstLine
      .replace(/^>\s*/, '')
      .replace(/^\*{1,2}(.+?)\*{1,2}$/, '$1')
      .trim();
    const bracketMatch = /^(?:\[([^\]\r\n]+)\]|【([^】\r\n]+)】)$/.exec(strippedLine);
    const inner = (bracketMatch?.[1] ?? bracketMatch?.[2] ?? '').trim();
    const hasSeparator = /[·|｜/／\s]/.test(inner) && inner.length >= 4;
    hasValidSceneHeader = Boolean(bracketMatch && hasSeparator);
    if (!hasValidSceneHeader) {
      issues.push({
        code: 'missing_scene_header',
        severity: 'warn',
        label: '缺少场记头',
        detail: '首行未检测到 [日期 · 时间 · 地点] 单行场记头。',
      });
    }
  }

  const pack = getStylePack(config.stylePackId);
  if (pack && pack.forbiddenTerms.length) {
    const bodyText = hasValidSceneHeader
      ? trimmed.split(/\r?\n/).slice(1).join('\n')
      : trimmed;
    const hits = pack.forbiddenTerms.filter(term => bodyText.includes(term));
    if (hits.length) {
      issues.push({
        code: 'forbidden_term',
        severity: 'warn',
        label: `风格禁用词 (${hits.length})`,
        detail: `命中「${pack.name}」禁用词：${hits.slice(0, 5).join('、')}`,
      });
    }
  }

  if (previousAssistantText && endsWithQuestion(previousAssistantText) && endsWithQuestion(trimmed)) {
    issues.push({
      code: 'consecutive_question_ending',
      severity: 'info',
      label: '连续问句收尾',
      detail: '已连续两轮以问句结尾，可检查是否出现模板化征询钩子。',
    });
  }

  return issues;
}
