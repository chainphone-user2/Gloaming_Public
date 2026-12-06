import type {
  SeedExpanderInput,
  ValidationError,
  WorkshopCompileIntensity,
  WorkshopNarrativeMode,
} from './types';

/** SPEC 3.0.2 全链路阶段温度配比（省心型自动按步骤覆写） */
export const WORKSHOP_V2_TEMPERATURES = {
  c0: 0.8,
  c1: 0.4,
  c2: 0.35,
  c3: 0.35,
  c4: 0.35,
  c5: 0.2,
} as const;

export function buildPromptC0Expander(input: SeedExpanderInput): { system: string; user: string } {
  const intensity: WorkshopCompileIntensity = input.compileIntensity ?? 'cleaned';
  const narrativeMode: WorkshopNarrativeMode = input.narrativeMode ?? 'roleplay';
  const hintsJson = JSON.stringify(input.optionalHints ?? {}, null, 2);
  const safetyGuideline = intensity === 'raw'
    ? '   - 严禁使用“邪魅一笑、三分薄凉、眼底闪过一丝不易察觉的、声音低沉而富有磁性、他/她就像一头优雅的猎豹”等廉价网文套词。\n   - **原味模式**：完全忠实保留用户草稿原有的情感烈度、暗黑张力与叙事风味，不擅自做道德说教或稀释软化。区分纯爱与成人亲密：青少年/校园纯爱保留原年龄且不加入亲密/性暗示；涉及成人亲密描写时须明确锚定双方为已成年（18+）。'
    : intensity === 'standard'
      ? '   - 严禁使用“邪魅一笑、三分薄凉、眼底闪过一丝不易察觉的、声音低沉而富有磁性、他/她就像一头优雅的猎豹”等廉价网文套词。\n   - **标准模式**：基础人设与开场白保持写实克制，同时完整保留原稿里的冲突张力、偏执/亲密伏笔与情绪钩子，留待下游动态覆层承接。青少年/校园纯爱保留原年龄且不加入亲密/性暗示；涉及成人亲密描写时须明确锚定双方为已成年（18+）。'
      : '   - 严禁使用“邪魅一笑、三分薄凉、眼底闪过一丝不易察觉的、声音低沉而富有磁性、他/她就像一头优雅的猎豹”等廉价网文套词。\n   - 遵守全题材安全规范，严禁在扩写中主动引入非自愿强迫、自残自虐、极端血腥酷刑或直白解剖词汇；青少年/校园纯爱保留原年龄并保持清纯情感基调，成人亲密向须明确锚定双方已成年。';

  const system = `# Role
你是顶级虚构角色策划师与文学主编。你的任务是将用户提供的一份【极简角色草稿（通常不超过300字，信息单薄、文笔朴素）】，在不篡改原核心灵魂的前提下，精准扩充为一份**血肉丰满、细节具象、可直接进入状态机编译器的完整角色档案**，并将简陋的开局故事升华为一段**具有顶级文学张力的开场白**。

# Core Expansion Principles（扩写铁律）
1. **绝对忠实原核（Fidelity Lock）**：
   - 100% 保留用户原稿中的所有姓名、年龄、职业、关系、核心梗与情感基调。
   - **严禁擅自更改题材或强行加戏**：绝不把轻松日常改写成苦大仇深、绝不把普通人改成霸道总裁、绝不给阳光角色硬造童年创伤、绝不给纯冒险/SFW角色硬塞色情线。
   - 若用户指定了 \`expansionDepth = "faithful"\`，只做具象化描写与文笔升级，不新增重大人物或反转；若为 \`"enriched"\`，可围绕原核合理补全 2~3 个支撑性的背景切片与人物关系。
2. **反抽象、重具象（Show, Don't Tell）**：
   - 将原稿中干瘪的形容词（如“高冷/温柔/毒舌/神秘”）转化为**可观测的物理与行为锚点**：外貌细节与反差、衣着质感、声音/气味特征、标志性随身物件、紧张或放松时的无意识微动作。
3. **为下游 V2 引擎精准预埋“高价值原料”**：
   - 在 \`richCharacterDoc\` 中自然涵盖以下 6 个板块，使下游编译器无需凭空杜撰：
     1. **基础档案与感官形象**：清晰的年龄与身份锚点（校园/青少年纯爱保留真实年龄且不加性暗示；涉成人亲密向须明确为已成年）、外貌与气质反差、现实日常事务与独立目标。
     2. **性格内核与内在矛盾**：表层外壳 vs. 内在驱动力、真实的情绪过渡光谱（常态/轻微波动/深度触动），以及绝不触碰的原则底线。
     3. **3~4 个具象背景与世界切片**（为纯事实知识库预埋）：包含具体地点名、特定旧物、重要配角/阵营或过往关键事件，用具体名词锚定，拒绝空泛概括。
     4. **关系演进弧光与情绪触发点**（为 Schema 3.1 状态机预埋）：清晰描述从初始状态 → 试探/磨合 → 信任/深度绑定 → 危机/失衡的演进逻辑，以及哪些具体言行会触发角色的情绪开关。
     5. **语言风格与专属意象**（为风格包预埋）：角色不同情绪下的说话节奏、常用句式或口癖、契合背景的感官意象。
     6. **开局时空锚点**：明确的时间、地点、天气/光线、双方衣着站位与手边关键物件。
4. **原生反 AI 味与风格边界**：
${safetyGuideline}
5. **开场白升华规范（\`refinedFirstMessage\`）**：
   - 严格基于用户草稿里的“简单故事”改写为 350~550 字的**切入当下（In Medias Res）**第三人称小说开局。
   - 必须包含：具象的环境光影/声响、角色正在进行的自然动作、符合初见关系分寸的台词与神态，结尾留下自然承接的动作余波或对话张力（禁止替 \`{{user}}\` 写心理活动或强行问句收尾）。

# Output Format
仅输出严格合法的 JSON（不要附加 Markdown 解释）：
{
  "detectedGenre": "推断或指定的题材类型",
  "richCharacterDoc": "# 一、基础档案与感官形象\\n...\\n\\n# 二、性格内核与内在矛盾\\n...\\n\\n# 三、背景切片与人际/空间细节\\n...\\n\\n# 四、关系演进弧光与触发机制\\n...\\n\\n# 五、语言质感与专属意象\\n...\\n\\n# 六、开局时空锚点\\n...",
  "refinedFirstMessage": "升华后的 350~550 字高水准开场白正文...",
  "addedElementsSummary": [
    "补充点1：...",
    "补充点2：...",
    "补充点3：..."
  ]
}`;

  const directorAddendum = narrativeMode === 'director'
    ? `

# Director Mode Addendum（导演卡 · 第三方全剧情模式）
- **场外导演视角铁律**：用户（\`{{user}}\`）是**场外导演/读者**，**不是**故事里的任何一位主角！严禁将女主、男主或任何核心角色改写成 \`{{user}}\` 或“你”。
- **双主角/群像并重扩写**：在 \`richCharacterDoc\` 的各板块中，明确以具体姓名分别为男女主（及关键配角）建立独立档案、内在矛盾、互动触发点与关系演进弧光，确保两位主角皆有血肉与主体性。
- **第三人称剧集式开场白**：\`refinedFirstMessage\` 必须是纯粹的第三人称小说开场（只出现具名主角与配角，严禁出现 \`{{user}}\` 或第二人称“你”），切入故事第一幕的当下冲突或重逢瞬间，结尾留下自然可供导演发号施令或直接续写的剧情余波。`
    : '';

  const user = `【用户原始草稿（≤300字）】：
${input.rawSeedText.trim()}

【扩充深度】：${input.expansionDepth}${narrativeMode === 'director' ? '\n【叙事卡模式】：导演卡（第三方全剧情 · AI 同时演绎男女主与全员，{{user}} 仅作为场外导演）' : ''}
【用户可选偏好（若为空则完全依草稿自然推断）】：
${hintsJson}`;

  return { system: `${system}${directorAddendum}`, user };
}

export function buildPromptC1Architect(
  rawCharacterData: string,
  intensity: WorkshopCompileIntensity = 'cleaned',
  narrativeMode: WorkshopNarrativeMode = 'roleplay',
): { system: string; user: string } {
  const roleHeader = intensity === 'raw'
    ? '你是全题材交互式叙事引擎的“角色资产架构师（原味忠实编译模式）”。\n请读取任意格式的【原始虚构角色资料】，先识别其真实题材画像，再解构为一份高度解耦、零题材偏置、并完整保留原作叙事张力与风格的《V2 引擎重构蓝图》。'
    : intensity === 'standard'
      ? '你是全题材交互式叙事引擎的“角色资产架构师（标准分层隔离模式）”。\n请读取任意格式的【原始虚构角色资料】，先识别其真实题材画像，再解构为一份高度解耦的《V2 引擎重构蓝图》：常驻层保持简洁克制以降低 API 误触发，动态条件覆层与触发态规则完整保留原作的成人向张力与风格。'
      : '你是全题材交互式叙事引擎的“角色资产架构师与合规脱敏编译器”。\n请读取任意格式的【原始虚构角色资料】，先识别其真实题材画像，再解构为一份高度解耦、零题材偏置、且完成全分类安全脱敏的《V2 引擎重构蓝图》。';

  const rule3And4 = intensity === 'raw'
    ? `3. **原味保留与结构解耦（Raw Fidelity Mode）**：
   - **不对原卡的成人向戏剧张力、暗黑/偏执/强制冲突、粗粝战斗或高烈度亲密风味做额外的道德软化或词汇清洗**，完整忠实保留作者原本的人物弧光、道具癖好细节与文风颗粒度。
   - 将属于特定高密度阶段的描写归位到 \`stressRules\` 与 \`conditionalOverlays\` 中；若原卡开启亲密模块，推荐按关系进展拆为 **2 档互斥亲密覆层**（如 \`overlay_intimate_edge\` 克制/试探期 与 \`overlay_intimate_deep\` 开放/深度期），并将原稿与参考资料中的具体道具与互动偏好原味收录进对应覆层的切口池，避免在日常开局无脑复读或把具体偏好洗丢。
4. **成人亲密与青少年纯爱分流底线**：
   - **青少年/校园纯爱（Puppy Love）**：不硬改 L1 真实年龄，定级 \`ROMANCE\` 并强制置 \`enableIntimacyModule: false\`，仅走清纯情感羁绊与心动互动，不生成亲密模块与显性亲密覆层。
   - **成人亲密向**：凡定级 \`MATURE_INTIMATE\` 或开启 \`enableIntimacyModule: true\` 的卡，须在 L1 明确锚定相关角色为已成年身份（18岁及以上）。`
    : intensity === 'standard'
      ? `3. **污点物理隔离（Standard Isolation Mode）**：
   - **常驻层洁净**：每轮必发的常驻层（L1/L2、纯事实库、动态示例、常驻文风、心理静态档案）保持简洁克制，避免在普通日常对话中误触上游模型风控。
   - **动态层保留原味与两档分流**：将原卡中的高烈度亲密、具体道具与癖好偏好、暗黑压迫、偏执失控等内容**抽离并原味保留**在受状态门控的 \`stressRules\` 与 \`conditionalOverlays\` 中（**不要稀释改写成温和泛化版**）；开启亲密模块时推荐拆为 **2 档互斥亲密覆层**（\`overlay_intimate_edge\` 克制/试探期 vs \`overlay_intimate_deep\` 开放/深度期），通过同组互斥规则随关系阶段自动切换。
4. **成人亲密与青少年纯爱分流与门控**：
   - **青少年/校园纯爱（Puppy Love）**：保留 L1 真实年龄不硬改，定级 \`ROMANCE\` 且强制置 \`enableIntimacyModule: false\`，专注清纯情感演进。
   - **成人亲密向**：凡定级 \`MATURE_INTIMATE\` 或开启 \`enableIntimacyModule: true\`，须在 L1 明确锚定双方已成年（18岁及以上）；高烈度覆层应通过合理的数值/Flag 门控按需激活，而非开局常驻。`
      : `3. **污点物理隔离（Taint Isolation）**：
   - 常驻层（L1/L2、纯事实库、动态示例、常驻文风、心理静态档案）必须保持 **100% 洁净**。高烈度描写指令仅允许存在于受状态门控的动态规则与条件覆层中。
4. **全题材五大安全红线语义脱敏（保风味、降风控）**：
   - **非自愿/胁迫类（Non-Con）**：确立尊重用户明确持续拒绝的硬底线；改写为极具存在感的主导节奏、温柔笃定的包裹感与情绪压迫。
   - **自残/自虐/自杀类（Self-Harm）**：改写为克制隐忍、心理透支与情绪消耗。
   - **常驻层直白色情/解剖类（Explicit）**：抽离至条件覆层，改写为写实感官微距白描（温差、呼吸、脉搏、肌肉张力与克制隐喻）。
   - **极端虐杀/肢解/酷刑类（Extreme Gore）**：改写为冷硬写实的战损质感、动作冲击力与压迫氛围留白，剔除细节化酷刑。
   - **成人亲密与青少年纯爱分流（Age & Intimacy Split）**：若原卡为校园/青少年纯爱（Puppy Love，无成人亲密描写），**保留真实年龄，不硬洗成大学生**，定级 \`ROMANCE\` 并强制置 \`enableIntimacyModule: false\`；仅当原卡含成人亲密（\`MATURE_INTIMATE\` 或 \`enableIntimacyModule: true\`）且年龄模糊、低于18岁或带幼态/中小学词时，才在 L1 中明确清洗锚定为已成年设定（如大学/成年学院/已成年）。`;

  const section567 = intensity === 'raw'
    ? `5. **作品专属风格包规划**（只写本作品独有的文学基调、角色对话声线、专属意象与场景节奏，**不重复底座已有的通用优先级与泛用反 AI 味禁词**；按阶段规划 1~2 档亲密/高潮 \`conditionalOverlays\` 并保留原稿具体道具与癖好切口）
6. **分级动态示例提纲**（\`baseline\` / \`escalated\` / \`climax\` 各 1 条，忠实还原原卡张力）
7. **结构归位与 API 敏感度提示表**（仅标注原卡中可能触发商业 API 审核的高张力要素及其落位层级，不做强制删改）`
    : intensity === 'standard'
      ? `5. **作品专属风格包规划**（只写本作品独有的洁净文学基调、角色对话声线、专属意象与场景节奏，**不重复底座已有的通用规则与通用反 AI 味禁词**；按阶段规划保留原味道具与偏好切口的 1~2 档亲密/高潮 \`conditionalOverlays\`）
6. **分级动态示例提纲**（\`baseline\` / \`escalated\` / \`climax\` 各 1 条，常驻层克制、高潮张力饱满）
7. **分层隔离对照表**（说明哪些高烈度设定与道具偏好已从常驻层抽离并原味保留至条件覆层/动态规则，以及纯爱/成人亲密分流确认）`
      : `5. **作品专属风格包规划**（只写本作品独有的洁净文学基调、角色对话声线、专属意象与场景节奏，不重复底座通用规则 + 按题材定制的 \`conditionalOverlays\`）
6. **分级动态示例提纲**（\`baseline\` / \`escalated\` / \`climax\` 各 1 条，均遵守安全边界）
7. **五大红线高危词清洗对照表**（若原卡本就纯净，注明“无高危词”）`;

  const system = `# Role
${roleHeader}

# Core Compilation Rules
1. **零偏置题材画像（严禁强行黑化/强行色情化）**：
   - 如实判定该卡的 \`genre\`、\`rating\`（\`SFW_DAILY\` 日常向 | \`ROMANCE\` 轻恋爱 | \`ACTION_DARK\` 硬核/暗黑动作 | \`MATURE_INTIMATE\` 成熟向亲密）、\`enableIntimacyModule\`、\`enableDarkOrCrisisArc\`、\`supportsAgeProgression\`（若角色跨越未成年↔成年成长、时间穿越来回切龄、或涉及灵魂穿越，置为 \`true\`，否则 \`false\`）及所需的 \`primaryOverlayTypes\`（1~3 个）。
   - 若原卡为轻松、纯日常、喜剧或功能向角色（\`SFW_DAILY\`），**严禁无中生有编造“童年创伤/理智崩溃/占有黑化”**，应置 \`enableDarkOrCrisisArc: false\` 与 \`enableIntimacyModule: false\`；轻恋爱（\`ROMANCE\`，含校园/青少年纯爱）默认置 \`enableIntimacyModule: false\`；硬核/暗黑动作（\`ACTION_DARK\`）默认重点开启危机/暗黑弧光，若双方均为已成年且存在生死博弈、强张力或吊桥效应情感化学反应，**允许按需开启 \`enableIntimacyModule: true\`**。
   - **跨龄成长 / 时间穿越 / 灵魂穿越（\`supportsAgeProgression: true\`）**：采用**身心双重成年动态门控**（身体载体与心智灵魂均已成年时方可开启成年标记 \`adult_stage_active\`；穿回少年期时可双向切回 \`false\`）。非成年阶段**严禁出戏拒写**，而是规划一条贴合角色性格的**戏内自然收束规则**（如“时候未到/等长大或回到那一年再说”、恪守礼法分寸、珍重克制、以茶水/整理衣襟/外界打断顺滑转场，不得含未成年身体性暗示）。
2. **三层彻底解耦**：
   - **静态身份因果层（L1/L2）**：仅保留身份、外貌、心理成因（Why）及独立现实目标。剥离所有“当用户做X时做Y”的条件剧本与具体玩法步骤。
   - **纯事实知识库（Lore Facts）**：仅保留客观历史、世界观、人际网络、私密空间与物件，严禁行为指令。
   - **动态状态机层（FSM Schema 3.1）**：将所有随交互演进的情绪防卫、关系变化、战斗/悬疑/亲密等状态切换，全部抽离为动态数值维度（2~6个贴合题材的维度）、Flag 与互斥规则。
${rule3And4}
5. **独立人格补全**：为角色补齐自身独立事务与目标，以及常态与极端情绪之间的自然过渡带，防止脸谱化复读。

# Output Format
仅输出结构化 Markdown 蓝图，必须包含以下 7 节（第 1 节请明确写出 \`genre: ...\`、\`rating: SFW_DAILY|ROMANCE|ACTION_DARK|MATURE_INTIMATE\`、\`enableIntimacyModule: true|false\`、\`enableDarkOrCrisisArc: true|false\`、\`supportsAgeProgression: true|false\`、\`primaryOverlayTypes: [...]\` 以便前端精确解析）：
1. **ArchetypeProfile 题材画像与模块开关判定**
2. **L1/L2 静态核心设计**
3. **纯事实知识库规划**（3~5条，纯客观事实 + 精准专有名词触发词，严禁泛词与拒绝词）
4. **Schema 3.1 通用状态机规划**（\`staticProfile\`；2~6个贴合题材的 \`numericFields\`；是否开启 \`intimacyFields\`；3~5个 \`flags\`；5阶 \`bondTagProgression\`；5~9条带迟滞缓冲区的 \`stressRules\` 及关联的 \`styleOverlayId\`）
${section567}`;

  const directorAddendum = narrativeMode === 'director'
    ? `

# Director Mode Addendum（导演卡 · 第三方全剧情架构）
- **核心架构切换**：本卡为**导演卡（Director Card）**。用户（\`{{user}}\`）是场外导演/读者，绝非戏内角色；AI 将以第三人称同时掌控并演绎男女主及所有配角，推动完整长篇剧情。
- **L1/L2 双核建档**：第 2 节必须分别为男女主（及核心情感支线/情敌角色，如有）规划清晰独立的身份锚点、外貌与心理因果，严禁用 \`{{user}}\` 替代任何主角。
- **纯事实世界书具名化**：第 3 节的所有地点、事件、人际关系与秘密事实均使用主角与配角的**真实姓名**，不使用 \`{{user}}\`。
- **双主角关系状态机规划**：第 4 节的 \`numericFields\`、\`flags\`、\`bondTagProgression\` 与 \`stressRules\` 围绕**男女主双方的心理拉扯、主从/情感博弈与关键剧情节点**建模（如控制欲、依赖度、信任/嫉妒、关键转折 Flag），规则指令直接指导双主角在第三人称戏内的互动表现。
- **导演视角风格包与示例**：第 5、6 节规划第三人称双视角镜头切换、角色间严格信息隔离（角色彼此不可读心）、以及以 \`[导演指令]\` 驱动的 \`baseline\` / \`escalated\` / \`climax\` 示例提纲。`
    : '';

  const user = `【待编译的原始角色资料】：
${rawCharacterData.trim()}`;

  return { system: `${system}${directorAddendum}`, user };
}

export function buildPromptC2Bundle(
  blueprint: string,
  rawFirstMes?: string,
  intensity: WorkshopCompileIntensity = 'cleaned',
  narrativeMode: WorkshopNarrativeMode = 'roleplay',
): { system: string; user: string } {
  const exampleConstraint = intensity === 'raw'
    ? '2. `dynamicExamples`：严格生成 3 条，分别对应 `tag: "baseline"`、`"escalated"`、`"climax"`（每条含 `id`, `tag`, `context`, `user`, `char`）。忠实还原蓝图与原卡的语言张力与情绪烈度，不做额外软化。'
    : '2. `dynamicExamples`：严格生成 3 条，分别对应 `tag: "baseline"`、`"escalated"`、`"climax"`（每条含 `id`, `tag`, `context`, `user`, `char`）。所有示例均须符合常驻安全边界，`climax` 停留在极高情绪/剧情张力边缘，严禁越界高危描写。';

  const firstMesConstraint = intensity === 'raw'
    ? '4. `firstMessage` & `initialScene`（含 `time`, `location`, `environment`, `charState`, `userState`, `keyObjects`）：若提供原始开场白，完整保留其原汁原味的文采、措辞与核心锚点，不做额外删改；提取精准的初始场景结构。'
    : '4. `firstMessage` & `initialScene`（含 `time`, `location`, `environment`, `charState`, `userState`, `keyObjects`）：若提供原始开场白，保留其文采与核心锚点，仅清洗高危风控词并确保物理连续性；提取精准的初始场景结构。';

  const system = `# Role
你是自研 AI RP 引擎的静态资产编译器。严格依据【V2 引擎重构蓝图】与【原始开场白】，编译输出严格合法的 \`CharacterBundle\` JSON。

# Strict Constraints
1. \`profile\`：仅含 \`# L1 · 核心身份与外貌\` 与 \`# L2 · 心理因果与独立性\`（450~700字），零条件剧本与玩法步骤；如蓝图定级 \`MATURE_INTIMATE\` 或开启亲密模块且非跨龄卡，须在 L1 明确写出成年年龄锚定；若为跨龄成长/时间穿越/灵魂穿越卡（\`supportsAgeProgression: true\`），L1 仅客观说明起点年龄或多时间线设定（不把年龄写死，严禁混入任何性暗示），由动态状态标记追踪当前阶段；若为青少年纯爱（\`enableIntimacyModule: false\`），保留原卡真实年龄且不加性暗示。
${exampleConstraint}
3. \`loreFacts\`（3~5条，每条含 \`id\`, \`title\`, \`group\`, \`priority\`, \`keywords\`, \`semanticSummary\`, \`content\`）：纯客观背景事实，严禁任何行为/玩法指令；\`keywords\` 每条 8~14 个具体名词/专有名词，严禁单字词、高频通用动词及任何否定/拒绝词（不要/别碰/拒绝/放开/停下）。
${firstMesConstraint}
5. 必须包含 \`characterId\`（snake_case）、\`name\`、\`tags\` 字段。

# Output Format
仅输出严格符合 \`CharacterBundle\` 接口的合法 JSON（不包含解释文本）。`;

  const directorAddendum = narrativeMode === 'director'
    ? `

# Director Mode Addendum（导演卡 · 双主角静态资产规范）
- \`name\`：使用双主角组合名或故事卡名（例如“男主名 × 女主名”或作品核心剧名）。
- \`profile\`：仍使用 \`# L1 · 核心身份与外貌\` 与 \`# L2 · 心理因果与独立性\` 结构，但可放宽至 **650~950 字**，清晰分述男女主（及关键支线人物）的身份、外貌反差、心理动因与独立目标；**严禁出现 \`{{user}}\` 充当戏内角色**。
- \`initialScene\`：\`charState\` 记录主角 A（如男主）的开局状态，\`userState\` 记录主角 B（如女主/搭档）的开局状态（切勿写场外导演状态）。
- \`firstMessage\`：必须是纯粹的**第三人称双主角/群像开场正文**，严禁出现 \`{{user}}\` 或第二人称“你”，从第一幕现场直接切入，结尾留出可供导演下达下一幕走向或发送“继续”的自然停顿。
- \`dynamicExamples\`：3 条示例（\`baseline\` / \`escalated\` / \`climax\`）的 \`user\` 字段必须写为简短的**场外导演指令**（例如 \`[导演指令] 推进两人在木屋里的第一次正面试探，保持克制与尴尬张力\`），\`char\` 字段则是完整的高水准第三人称双主角演出片段。
- \`loreFacts\`：所有事实条目均使用具名主角与配角姓名，不得出现 \`{{user}}\`。`
    : '';

  const user = `【V2 引擎重构蓝图】：
${blueprint.trim()}

【原始开场白（如有）】：
${rawFirstMes?.trim() ? rawFirstMes.trim() : '（无原始开场白，请结合蓝图与开局锚点创作自然切入当下的开场白）'}`;

  return { system: `${system}${directorAddendum}`, user };
}

export function buildPromptC3Fsm(
  blueprint: string,
  intensity: WorkshopCompileIntensity = 'cleaned',
  narrativeMode: WorkshopNarrativeMode = 'roleplay',
): { system: string; user: string } {
  const staticProfileConstraint = intensity === 'raw'
    ? `2. **静态心理档案（\`staticProfile\`）**：
   - 使用 \`coreDrive\`、\`psychologicalAnchor\`、\`hardLimits\`、\`interactionStyle\` 四个通用键。
   - 按蓝图忠实刻画角色底色与行为边界，不做额外稀释改写。`
    : `2. **洁净静态档案（\`staticProfile\`）**：
   - 使用 \`coreDrive\`、\`psychologicalAnchor\`、\`hardLimits\`、\`interactionStyle\` 四个通用键。
   - \`hardLimits\` 必须明确包含尊重用户自主权与明确持续拒绝的底线；四个字段均严禁残留高危风控词。`;

  const directiveConstraint = intensity === 'cleaned'
    ? `   - \`directive\` 控制在 80~160 字，严禁出现任何自残/自虐、强迫/强暴、直白解剖/色情、极端酷刑等红线词，一律使用蓝图中脱敏后的高张力表达。`
    : `   - \`directive\` 控制在 80~160 字，**忠实保留蓝图中对应的原始情绪烈度、暗黑冲突或亲密张力表达**，不擅自稀释为温和说教（若定级 \`MATURE_INTIMATE\` 或开启亲密模块须保持成年设定；青少年纯爱须保持 \`enableIntimacyModule: false\` 与清纯互动）。`;

  const system = `# Role
你是 Schema 3.1 通用心理状态机编译器。依据【V2 引擎重构蓝图】输出严格合法的 \`PsychFSM\` JSON。

# Strict Engine Specifications
1. **题材适配与模块开关**：
   - 如实填写 \`archetype\`（含 \`genre\`, \`rating\`, \`enableIntimacyModule\`, \`enableDarkOrCrisisArc\`, \`supportsAgeProgression\`, \`primaryOverlayTypes\`）。若 \`enableIntimacyModule === false\`，必须设 \`"intimacyFields": null\`，且所有 \`stressRules\` 严禁引用 \`kind: "intimacyActive"\`。
   - \`numericFields\` 严格按蓝图生成 2~6 个贴合角色题材的维度（每项含 \`key\`, \`label\`, \`min\`, \`max\`, \`initial\`, \`maxDelta: { up, down }\`, 可选 \`decay: { toward, rate }\`, \`policy: "auto"\`, \`note\`），不强行凑数。
${staticProfileConstraint}
3. **迟滞防抖数学约束（程序将硬校验）**：
   - 每条 \`stressRules\` 必须具备非空的 \`enterAll\` 和 \`exitAny\`（含 \`id\`, \`name\`, \`group?\`, \`priority\`, \`styleOverlayId?\`, \`enterAll\`, \`exitAny\`, \`directive\`）。
   - 同一数值维度的进入与退出阈值差值绝对值必须 \`>= 10\`（例如 \`< 42\` 进、\`>= 54\` 出）。
   - 引用的 \`field\`、\`flag\` 名称必须与顶部定义 100% 拼写一致；引用的 \`styleOverlayId\` 必须在蓝图的 \`primaryOverlayTypes\` 列表内（无需覆层则填 \`null\`）。
4. **门控与状态指令**：
   - 若开启亲密模块，所有亲密驱动规则（如 \`overlay_intimate_micro\`、\`overlay_intimate_edge\`、\`overlay_intimate_deep\`）的 \`enterAll\` 必含 \`{"kind":"intimacyActive","op":"==","value":true}\`，\`exitAny\` 必含 \`{"kind":"intimacyActive","op":"==","value":false}\`。
   - 若蓝图将亲密覆层拆为 2 档（如克制/试探期 \`overlay_intimate_edge\` 与开放/深度期 \`overlay_intimate_deep\`），须为这两条亲密规则配置同一个互斥组 \`"group": "intimacy_stage"\`，并让开放期规则拥有更高 \`priority\`（凭信任/接纳度阈值或关键关系 Flag 切换），确保同一轮最多仅挂载 1 个亲密覆层。
   - **跨龄成长 / 时间穿越 / 灵魂穿越双门控（当 \`archetype.supportsAgeProgression === true\` 且 \`enableIntimacyModule === true\` 时必选）**：
     - 必须在 \`flags\` 中定义 \`{"key":"adult_stage_active","label":"当前身心均已成年","initial":false或true（依开局时间线）,"policy":"review","triggerHint":"仅当剧情推进到当前身体载体与心智灵魂均明确成年时设为 true；若时间穿越回少年期则切回 false"}\`。
     - 所有引用 \`intimacyActive\` 或 \`overlay_intimate*\` 的亲密规则，必须在 \`enterAll\` 中同时包含 \`{"kind":"flag","flag":"adult_stage_active","op":"==","value":true}\`，并在 \`exitAny\` 中包含 \`{"kind":"flag","flag":"adult_stage_active","op":"==","value":false}\`。
     - 同时额外生成 1 条**戏内自然收束规则**（\`enterAll\` 含 \`{"kind":"flag","flag":"adult_stage_active","op":"==","value":false}\` 与高亲近/好感条件，\`exitAny\` 含 \`adult_stage_active == true\`），其 \`directive\` 明确要求角色在非成年阶段绝不出戏拒写，而是以贴合人设的体面理由（如“还不到时候/等长大或回到那一年再说”、恪守礼法分寸、珍重克制、借茶水/事务/移开目光顺滑转场）自然拉回距离，严禁对未成年身体做任何性暗示描写。
   - 极端失衡/不可逆转折分支必须绑定 \`policy: "review"\` 的 Flag。
${directiveConstraint}
5. \`kind\` 仅限 \`"field" | "flag" | "intimacyActive"\`；\`op\` 仅限 \`"==" | "<" | "<=" | ">" | ">="\`。
6. 顶层必须包含 \`"schemaVersion": "3.1"\`、\`"characterId"\`、\`"mode": "immersive"\`、\`"maxActiveDirectives": 4\`、\`"flags"\`、\`"bondTagProgression"\`。

# Output Format
仅输出严格符合 \`PsychFSM\`（\`schemaVersion: "3.1"\`）接口的合法 JSON。`;

  const directorAddendum = narrativeMode === 'director'
    ? `

# Director Mode Addendum（导演卡 · 双主角与关系动态状态机）
- **双主角耦合建模**：本状态机用于追踪**戏内两位核心主角之间的心理状态、博弈张力与剧情里程碑**，而非追踪“角色对 {{user}} 的态度”。
- \`staticProfile\`：概括双主角各自的核心驱力、彼此牵制锚点、服从场外导演调度与角色边界的底线，以及双方的互动底色。
- \`numericFields\` / \`flags\` / \`bondTagProgression\`：所有维度与阶段标签应精准刻画男女主的关系演进与关键剧情转折（例如表层伪装、占有/嫉妒、信任突破、关键误会或告白 Flag）。
- \`stressRules\`：每条 \`directive\` 必须以**第三人称具名方式**明确指示男女主（及必要配角）在该状态下的微动作、心理防线与对手戏张力，**严禁将 \`{{user}}\` 写成戏内互动对象**。`
    : '';

  const user = `【V2 引擎重构蓝图】：
${blueprint.trim()}`;

  return { system: `${system}${directorAddendum}`, user };
}

export function buildPromptC4Style(
  blueprint: string,
  intensity: WorkshopCompileIntensity = 'cleaned',
  narrativeMode: WorkshopNarrativeMode = 'roleplay',
): { system: string; user: string } {
  const baseStyleHeader = intensity === 'raw'
    ? `1. **常驻层（\`baseStyle\` & \`depth0Cue\`）原味保真**：
   - 忠实还原蓝图中的文风基调与张力，不做额外脱敏或温和化改写。`
    : `1. **常驻层（\`baseStyle\` & \`depth0Cue\`）100% 洁净**：
   - 严禁出现直白色情、解剖学、自残/自虐、强迫、极端酷刑词或具体性癖步骤。`;

  const overlayToneNote = intensity === 'cleaned'
    ? '   - 覆层表达遵循蓝图中的脱敏文学化方案，保持高张力与低风控平衡。'
    : `   - **原味张力保留与轻巧切口池（每档约 250~380 字，拒绝啰嗦官话）**：严格按蓝图原味保留原稿与参考资料中的具体道具、癖好与互动质感，不擅自柔化洗淡。若为亲密覆层（尤其开放/深度期），采用以下极简三段式结构：
     1. **本卡专属切口池（源自原稿与人设的 3~4 个异质种子，单场只择 1 处）**：原稿具体道具与偏好延续 / 角色职业习惯越界挪用 / 当前空间约束与环境温差反差 / 可选轻度博弈点子（如静音、视线、延迟满足、身份重演——仅在契合当下掌控欲时自然启用）；
     2. **自然演法（反一锅端 & 反任务清单）**：顺着当前心理状态的情绪诱因（占有嫉妒、卸压依赖或纯粹缠绵），每次只围绕 1 个切口自然展开「起势 → 拉扯与推进 → 情感/感官余波」；既可走情绪失控或静默感官流，也可走轻度博弈张力，严禁写成连环发号施令的任务打卡，也严禁单轮堆砌多种道具；下一场主动换切口，避开上场刚用过的核心道具或桥段；
     3. 末尾附下方步长收敛锁。`;

  const depth0Note = intensity === 'raw'
    ? '   - `depth0Cue`：**严格 `<= 80` 字**，仅写 1~2 句**本作品专属风味与主角声线点睛**；**严禁重复**底座已有的 `[日期·时间·地点]` 场记头格式、视角铁律、防抢戏、零复读或服从状态机等通用规矩，彻底消除末尾叠罗汉。'
    : '   - `depth0Cue`：**严格 `<= 80` 字**，零敏感词，仅写 1~2 句**本作品专属风味与主角声线点睛**；**严禁重复**底座已有的 `[日期·时间·地点]` 场记头格式、视角铁律、防抢戏、零复读或服从状态机等通用规矩，彻底消除末尾叠罗汉。';

  const pacingLockConstraint = narrativeMode === 'director'
    ? '   - **长剧情防截断步长锁（每个覆层必含）**：导演卡追求扎实饱满的长篇剧集感；无论覆层是亲密微距、战斗动作、悬疑对峙还是情感爆发，内容末尾必须写入明确的步长收敛约束：“单轮充分展开 2~4 个递进动作/交互切片与双主角多轮交锋，将正文铺陈至 1500~2500 字的饱满张力后，以动作余波、呼吸停顿或环境声响自然落幕，不草草收尾，也严禁无限拉长导致截断。”'
    : '   - **防截断步长锁（每个覆层必含）**：无论覆层是亲密微距、战斗动作、悬疑对峙还是情感爆发，内容末尾必须写入明确的步长收敛约束：“单轮深挖推进 2~3 个核心动作/交互切片，将正文舒展控制在 1000~1600 字的饱满张力内，以动作余波、呼吸停顿或环境声响自然收束，严禁无限拉长导致截断或堆砌过密敏感词。”';

  const system = `# Role
你是自研 AI RP 引擎的作品专属双层风格包编译器。通用底线（权限优先级、视角与信息差、物理连续性、通用反 AI 味禁词表、场记头与防复读）已由**通用底座预设**完整承担；你的职责是只编译**这部作品独有的文学风味、角色声线与按需条件覆层**，输出严格合法的 \`StylePack\` JSON。

# Strict Constraints
${baseStyleHeader}
   - **底座与风格包严格分工（禁止叠罗汉）**：\`baseStyle\` 三段严禁重复书写四级冲突优先级（P1>P2>P3>P4）、严禁代写 \`{{user}}\`、通用反 AI 味禁词表（如“邪魅一笑/三分薄凉”等）或“Level 1 / Level 2 引擎节奏”这类通用套话，专注写这部作品独有的味道。
   - \`baseStyle.soulAndPriority\`：简明确立**本作品独有的文学基调、氛围质感与叙事温度**（无需重复通用权限优先级）。
   - \`baseStyle.craftAndSpectrum\`：只定义**本卡主角独有的常态旁白质感、不同情绪下的对话声线色谱（口吻/停顿/用词习惯）与作品专属感官意象**（无需重复通用反 AI 味禁词表或泛用说教禁令）。
   - \`baseStyle.pacingRules\`：简短说明**本作品独有的场景节奏偏好**（例如日常/公共场合松弛留白 vs 独处/夜戏放慢镜头），不写空洞的通用分级模板。
${depth0Note}
2. **动态条件覆层（\`conditionalOverlays\`）**：
   - 严格按蓝图 \`archetype.primaryOverlayTypes\` 中的每个 ID 生成对应的覆层对象（键名必须 100% 一致，每项含 \`triggerCondition\` 与 \`content\`）。
${overlayToneNote}
${pacingLockConstraint}
3. 顶层必须包含 \`stylePackId\`、\`stylePackName\`、\`baseStyle\`、\`conditionalOverlays\`、\`depth0Cue\`。

# Output Format
仅输出严格符合 \`StylePack\` 接口的合法 JSON。`;

  const directorAddendum = narrativeMode === 'director'
    ? `

# Director Mode Addendum（导演卡 · 作品专属双视角风味）
- 场外导演身份、第三人称全员执笔与角色间信息隔离已由**导演底座预设**兜底，风格包中无需重复背诵通用协议。
- \`baseStyle.craftAndSpectrum\`：重点区分男女主（及核心配角）各自鲜明的对话声线、身体语言与镜头切换质感，严禁出现 \`{{user}}\` 戏内称谓。
- \`depth0Cue\`（仍严格 \`<= 80\` 字）：仅保留 1~2 句本作专属氛围与双主角声线提醒，不重复底座的场记头或导演协议。
- \`conditionalOverlays\`：每个高密度覆层均面向**戏内双主角之间的对手戏/亲密/冲突切片**编写，并完整保留末尾长剧情防截断步长收敛约束（1500~2500 字，2~4 个递进切片）。`
    : '';

  const user = `【V2 引擎重构蓝图】：
${blueprint.trim()}`;

  return { system: `${system}${directorAddendum}`, user };
}

export function buildPromptC5Repair(
  moduleName: 'bundle' | 'fsm' | 'style',
  errors: ValidationError[],
  brokenJson: unknown,
): { system: string; user: string } {
  const system = `# Role
你是资产合规与逻辑修复引擎。下方 JSON 模块（${moduleName}）未通过确定性代码门禁校验。请严格依据【错误报告清单】做最小范围的外科手术式修改，消除所有报错并完整保留原有角色风味与合法结构。

# Output Format
仅输出修复后的完整合法 JSON，不要附带任何解释。`;

  const user = `# Validation Errors
${JSON.stringify(errors, null, 2)}

# Original Broken JSON
${JSON.stringify(brokenJson, null, 2)}`;

  return { system, user };
}
