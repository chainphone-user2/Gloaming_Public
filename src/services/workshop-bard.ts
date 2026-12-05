import { buildBareBardBasePreset, buildBardBasePreset } from '../core/modular-preset';
import type { Character, RecordEntity, Session, WorldBook, WorldEntry } from '../core/models';
import type {
  WorkshopStylePackDraft,
  WorkshopWorldBookDraft,
  WorkshopWorldEntryDraft,
} from '../core/workshop';
import type { Repository } from '../data/repository';
import { isDataImageUri, storeDataUrlAsBlob } from './blob-store';
import type { CardDraft } from './character-card';
import { callAssistantModel, extractJsonFromModelText, type AssistantGenerateFn } from './assistant-provider';
import { loadLibraryEditor, type PresetLibrary } from './preset';
import {
  planBoundPresetForCharacter,
  planWorkshopCharacterBundleRecords,
  planWorkshopMainSessionRecord,
} from './workshop';
import {
  WORKSHOP_LIBRARY_KEY,
  prepareWorkshopLibraryBatch,
  saveWorkshopLibraryBatch,
  type WorkshopLibraryBatchEntry,
  type WorkshopLibraryItem,
} from './workshop-store';
import type { Workspace } from './workspace';

export type BardStyleSourceMode = 'excerpt' | 'prompt';

export interface CompiledBardPackage {
  authorName: string;
  tagline: string;
  character: CardDraft;
  worldBook: WorkshopWorldBookDraft;
  stylePack: WorkshopStylePackDraft;
  styleSourceMode?: BardStyleSourceMode;
  directPromptMounted?: boolean;
}

export interface ImportedBardResult {
  character: Character;
  worldBook?: { book: WorldBook; entries: WorldEntry[] };
  presetResult?: { presetId: string; presetName: string; addedCount: number };
  mainSession?: Session;
  libraryItems: WorkshopLibraryItem[];
}

export interface BardCompileInput {
  /** Legacy unified input (kept for backward compatibility) */
  rawInput?: string;
  /** Structured author name */
  authorName?: string;
  /** Author biography, era, worldview, or persona notes */
  biography?: string;
  /** Authentic work excerpts OR pre-engineered stylometric style prompt */
  styleSource?: string;
  /** Whether styleSource is authentic literary excerpts or an existing style prompt */
  styleSourceMode?: BardStyleSourceMode;
  /** Optional imported file name for display/context */
  styleFileName?: string;
  /** Preferred genre / story direction */
  storyTopic?: string;
}

/**
 * Parse uploaded `.txt` / `.md` / `.json` style prompt or excerpt file text.
 * Extracts structured prompt text if JSON contains common prompt keys; otherwise preserves raw text.
 */
export function parseBardStyleFileContent(
  rawText: string,
  fileName?: string,
): { text: string; suggestedMode: BardStyleSourceMode } {
  const trimmed = rawText.trim();
  let extracted = trimmed;
  let suggestedMode: BardStyleSourceMode = 'excerpt';

  if (fileName?.toLowerCase().endsWith('.json') || (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const directKeys = ['stylePrompt', 'style_prompt', 'prompt', 'systemPrompt', 'system_prompt', 'system', 'instructions', 'content', 'text'];
        for (const key of directKeys) {
          const val = parsed[key];
          if (typeof val === 'string' && val.trim()) {
            extracted = val.trim();
            suggestedMode = 'prompt';
            break;
          }
        }
        if (extracted === trimmed && Array.isArray(parsed.blocks)) {
          const joined = parsed.blocks
            .map(b => (b && typeof b === 'object' && typeof (b as Record<string, unknown>).content === 'string'
              ? String((b as Record<string, unknown>).content).trim()
              : ''))
            .filter(Boolean)
            .join('\n\n');
          if (joined) {
            extracted = joined;
            suggestedMode = 'prompt';
          }
        }
      }
    } catch {
      // Treat as plain text if not valid JSON
    }
  }

  if (
    suggestedMode !== 'prompt' &&
    /(?:^|\n)\s*(?:#\s*(?:Role|Style|System|文风|风格|写作规则|句法|禁忌)|stylometric|style\s*transfer|语气与节奏|禁止使用|You are\b)/im.test(extracted)
  ) {
    suggestedMode = 'prompt';
  }
  if (fileName && /(prompt|style|stylo|规则|文风|提示词)/i.test(fileName)) {
    suggestedMode = 'prompt';
  }

  return { text: extracted, suggestedMode };
}

function buildBardCompilerPrompts(input: {
  authorName: string;
  biography: string;
  styleSource: string;
  styleSourceMode: BardStyleSourceMode;
  styleFileName?: string;
  storyTopic: string;
  legacyRawInput?: string;
}) {
  const hasStyleSource = input.styleSource.trim().length > 0;
  const isStylometricPrompt = hasStyleSource && input.styleSourceMode === 'prompt';
  const isExcerpt = hasStyleSource && input.styleSourceMode === 'excerpt';

  const styleInstruction = isExcerpt
    ? `3. stylePack（专属作家文风补丁，叠加在游吟诗人基底预设上，3~4 个 blocks）：
   - **重要**：用户已提供【作品原文节选】。你必须基于真实节选做计量文体学（Stylometric）拆解，严禁套用空洞的刻板印象形容词！
   - 句法与节奏（提取节选中真实的句长分布、短长句交替、标点停顿习惯、视角距离、对话与叙述比例）
   - 修辞与意象偏好（提取节选中的感官通道、比喻密度、虚词/衔接词特征与克制度）
   - 禁忌清单（对照节选气质，明确排除格格不入的现代网文腔、鸡汤说教、机械收尾）
   - depth0Cue（1~2 句精炼底部驱动，提醒模型贴合原文节选笔调）`
    : `3. stylePack（专属作家文风补丁，叠加在游吟诗人基底预设上，3~4 个 blocks）：
   - 句法与节奏（句长、留白、视角距离、对话与叙述比例）
   - 修辞与意象偏好（偏爱的感官维度、比喻方式、克制度）
   - 禁忌清单（严禁出现与该作家格格不入的现代网文腔、鸡汤说教、机械收尾）
   - depth0Cue（1~2 句精炼底部驱动，提醒模型保持该作家笔调）`;

  const system = isStylometricPrompt
    ? `你是剧场工坊的「游吟诗人极简裸挂封装器」。
用户已经提供了成品【语言风格 Prompt（如计量文体学 Stylometric Prompt）】，系统会将其**一字不改地原样直挂**为唯一的文风预设块。
为了把 95% 以上的模型注意力留给用户的原 Prompt，**绝不允许画蛇添足、绝不允许复述或概括原 Prompt 里的任何文风/修辞/比喻规则**。

你的任务极其克制，只输出极简 JSON：
1. character（极简作家名片）：
   - name：作家姓名
   - description：仅 1~2 句平实客观的生平简介（如用户填了生平则直接凝练保留；严禁堆砌“智性冷峻/手术刀”等文风评价词）
   - personality：留空字符串 ""（绝不重复总结文风癖好）
   - scenario：1 句极简场景说明（如“{{char}} 应 {{user}} 点题或输入，直接展开讲述与续写。”）
   - firstMessage：写一段**极度克制、自然、绝不用力过猛（反过冲）**的短开场白（80~160 字）。严禁把作家所有招牌比喻硬塞进开场白里炫技！若用户填了偏好题材，仅轻描淡写点一句即可，绝不长篇大论。
   - exampleDialogue：留空字符串 ""（不编造伪范例污染原 Prompt 自带的语感）
   - tags：2~3 个简短标签
2. worldBook：必须返回空条目列表 \`"entries": []\`（严禁生成任何文风/意象/修辞世界书）。
3. stylePack：\`"blocks": []\`，\`"depth0Cue": ""\`（系统会直接裸挂用户原文，严禁生成任何补充块、防滑坡补丁或底部锚点）。

严格只输出一个合法 JSON 对象，禁止 Markdown 代码块之外的多余文字：
{
  "authorName": "作家名",
  "tagline": "一句极简介绍",
  "character": {
    "name": "作家名",
    "description": "1~2句客观平实的生平简介",
    "personality": "",
    "scenario": "极简讲述情景",
    "firstMessage": "80~160字克制短引子",
    "exampleDialogue": "",
    "tags": ["游吟诗人"]
  },
  "worldBook": { "title": "作家名 · 知识档案", "entries": [] },
  "stylePack": { "name": "作家名 · 极简裸挂预设", "description": "原文直挂", "blocks": [], "depth0Cue": "" }
}`
    : `你是剧场工坊的「游吟诗人（作家叙事卡）总编」。
用户的原料包含作家姓名，并可能附带作家生平、真实作品节选或现成的语言风格 Prompt 文件，以及偏好题材。
你的任务是将该原料编译为一套专注「以该作者身份讲故事」的三件套 JSON：
1. character（游吟诗人人物卡）：定义作家的讲述者人格、生平知识视域、写作癖好、审美品味、与读者 {{user}} 共创故事的默认开局设定（scenario）、以及一段极具该作家神韵的开场白（firstMessage，可自然欢迎 {{user}} 点题或直接抛出一缕故事引子）和 2~3 组文风示例（exampleDialogue）。
2. worldBook（作家知识面与文风档案世界书，5~8 条）：
   - 至少 2 条 mode="always" 常驻条目：覆盖该作家的生平与核心知识结构、时代背景常识、叙事母题与审美底色；
   - 其余 mode="keyword" 按需条目：覆盖该作家高频意象词库、典型人物/风物知识、代表性叙事手法与语言节律锚点（每条配备 3~6 个精准中文关键词）。
${styleInstruction}

严格只输出一个合法 JSON 对象，禁止 Markdown 代码块之外的多余文字，结构如下：
{
  "authorName": "作家名",
  "tagline": "一句话概括该作家的叙事气质",
  "character": {
    "name": "作家名",
    "description": "作家身份、生平视域与核心叙事气质",
    "personality": "写作习惯、审美癖好、思维方式与讲述口吻",
    "scenario": "作为游吟诗人与读者 {{user}} 共创讲故事的默认情景",
    "firstMessage": "贴合作家笔调的开场白（可包含 {{user}}）",
    "exampleDialogue": "<START>\\n{{user}}: ...\\n{{char}}: ...",
    "tags": ["游吟诗人", "题材或流派标签"]
  },
  "worldBook": {
    "title": "作家名 · 知识面与文风档案",
    "entries": [
      {
        "title": "条目标题",
        "content": "扎实可用的知识或意象参考内容",
        "mode": "always 或 keyword",
        "keywords": ["关键词1", "关键词2"],
        "placement": "before 或 after",
        "priority": 10
      }
    ]
  },
  "stylePack": {
    "name": "作家名 · 叙事文风层",
    "description": "一句话说明本风格层要点",
    "blocks": [
      { "name": "段落名", "content": "具体可执行文风指导", "position": "before" }
    ],
    "depth0Cue": "精炼底部锚点"
  }
}`;

  const sections: string[] = [];
  if (input.authorName) {
    sections.push(`【作家姓名】\n${input.authorName}`);
  }
  if (input.biography) {
    sections.push(`【作家生平与背景设定】\n${input.biography}`);
  }
  if (input.legacyRawInput && !input.authorName && !input.biography) {
    sections.push(`【游吟诗人原料（真实作家或自设作家设定）】\n${input.legacyRawInput}`);
  }
  if (hasStyleSource) {
    const label = isStylometricPrompt
      ? `【用户提供的语言风格 Prompt${input.styleFileName ? `（文件：${input.styleFileName}）` : ''} — 将原样直挂至专属预设，请严格对齐其风格】`
      : `【作家作品原文节选${input.styleFileName ? `（文件：${input.styleFileName}）` : ''} — 请基于此做计量文体特征提取】`;
    sections.push(`${label}\n${input.styleSource}`);
  }
  if (input.storyTopic) {
    sections.push(`【偏好题材 / 故事方向】\n${input.storyTopic}`);
  }

  return { system, user: sections.join('\n\n') };
}

function normalizeBardEntries(rawEntries: unknown, authorName: string): WorkshopWorldEntryDraft[] {
  if (!Array.isArray(rawEntries)) return [];
  const list: WorkshopWorldEntryDraft[] = [];
  for (let i = 0; i < rawEntries.length; i++) {
    const item = rawEntries[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    const title = typeof item.title === 'string' && item.title.trim() ? item.title.trim() : `${authorName}档案 ${i + 1}`;
    const content = typeof item.content === 'string' ? item.content.trim() : '';
    if (!content) continue;
    const mode = item.mode === 'always' || item.mode === 'keyword' ? item.mode : i < 2 ? 'always' : 'keyword';
    const keywords = Array.isArray(item.keywords)
      ? item.keywords.filter((k): k is string => typeof k === 'string' && k.trim().length > 0).map(k => k.trim())
      : [];
    const placement = item.placement === 'after' || item.placement === 'depth' ? item.placement : 'before';
    list.push({
      title,
      content,
      category: 'setting',
      enabled: true,
      mode: mode === 'keyword' && keywords.length === 0 ? 'always' : mode,
      keywords,
      placement,
      priority: typeof item.priority === 'number' && Number.isFinite(item.priority) ? item.priority : (i + 1) * 10,
    });
  }
  return list;
}

export async function compileBardPackage(options: BardCompileInput & {
  repository: Repository;
  signal?: AbortSignal;
  onText?: (partial: string) => void;
  generateFn?: AssistantGenerateFn;
}): Promise<{ pkg: CompiledBardPackage; modelLabel: string }> {
  const legacyRaw = (options.rawInput ?? '').trim();
  const explicitName = (options.authorName ?? '').trim();
  const biography = (options.biography ?? '').trim();
  const styleSource = (options.styleSource ?? '').trim();
  const styleSourceMode: BardStyleSourceMode = options.styleSourceMode ?? 'excerpt';
  const storyTopic = (options.storyTopic ?? '').trim();

  if (!explicitName && !legacyRaw && !biography) {
    throw Error('请先输入作家姓名（或自设作家生平）。');
  }

  const { system, user } = buildBardCompilerPrompts({
    authorName: explicitName,
    biography,
    styleSource,
    styleSourceMode,
    styleFileName: options.styleFileName,
    storyTopic,
    legacyRawInput: legacyRaw,
  });

  const res = await callAssistantModel({
    repository: options.repository,
    purpose: 'chat',
    system,
    turns: [{ role: 'user', text: user }],
    temperature: 0.72,
    signal: options.signal,
    onText: options.onText,
    generateFn: options.generateFn,
  });

  const parsed = extractJsonFromModelText(res.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Error('游吟诗人编译未返回有效 JSON，请重试。');
  }
  const obj = parsed as Record<string, unknown>;
  const rawChar = (obj.character && typeof obj.character === 'object' ? obj.character : {}) as Record<string, unknown>;
  const authorName =
    explicitName ||
    (typeof obj.authorName === 'string' && obj.authorName.trim()) ||
    (typeof rawChar.name === 'string' && rawChar.name.trim()) ||
    legacyRaw.split(/[\n，,。]/)[0].trim().slice(0, 24) ||
    '未命名游吟诗人';

  const rawTags = Array.isArray(rawChar.tags)
    ? rawChar.tags.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map(t => t.trim())
    : [];
  const tags = [...new Set(['游吟诗人', ...rawTags])];

  const directPromptMounted = Boolean(styleSource && styleSourceMode === 'prompt');

  const character: CardDraft = {
    cardRole: 'bard',
    name: authorName,
    description:
      (typeof rawChar.description === 'string' && rawChar.description.trim()) ||
      biography ||
      `${authorName}，作家。`,
    personality: directPromptMounted
      ? ''
      : (typeof rawChar.personality === 'string' ? rawChar.personality.trim() : ''),
    scenario:
      (typeof rawChar.scenario === 'string' && rawChar.scenario.trim()) ||
      (directPromptMounted
        ? `{{char}} 应 {{user}} 点题或输入，直接展开讲述与续写。`
        : `{{char}} 应 {{user}} 之邀落座讲故事，可由 {{user}} 点题、续写或随时调整故事走向。`),
    firstMessage:
      (typeof rawChar.firstMessage === 'string' && rawChar.firstMessage.trim()) ||
      (typeof rawChar.first_mes === 'string' && rawChar.first_mes.trim()) ||
      '',
    exampleDialogue: directPromptMounted
      ? ''
      : (
          (typeof rawChar.exampleDialogue === 'string' && rawChar.exampleDialogue.trim()) ||
          (typeof rawChar.mes_example === 'string' && rawChar.mes_example.trim()) ||
          ''
        ),
    creatorNotes: typeof obj.tagline === 'string' ? obj.tagline.trim() : '',
    tags,
  };

  const rawWb = (obj.worldBook && typeof obj.worldBook === 'object' ? obj.worldBook : {}) as Record<string, unknown>;
  const entries = directPromptMounted ? [] : normalizeBardEntries(rawWb.entries, authorName);

  // When the user supplies authentic literary excerpts, preserve a lossless excerpt reference entry in the worldBook
  if (styleSource && styleSourceMode === 'excerpt') {
    const excerptSlice = styleSource.length > 2400 ? `${styleSource.slice(0, 2380)}\n……` : styleSource;
    entries.unshift({
      title: `${authorName} · 原著文风参照节选`,
      content: `以下为 ${authorName} 真实作品节选（仅作句法、节奏与语感参照，不照抄原文剧情）：\n\n${excerptSlice}`,
      category: 'setting',
      enabled: true,
      mode: 'always',
      keywords: [],
      placement: 'before',
      priority: 5,
    });
  }

  const worldBook: WorkshopWorldBookDraft = {
    title:
      (typeof rawWb.title === 'string' && rawWb.title.trim()) ||
      (directPromptMounted ? `${authorName} · 知识档案` : `${authorName} · 知识面与文风档案`),
    entries: directPromptMounted
      ? []
      : entries.length
        ? entries
        : [
            {
              title: `${authorName} · 叙事底色与知识视域`,
              content: character.description,
              category: 'setting',
              enabled: true,
              mode: 'always',
              keywords: [],
              placement: 'before',
              priority: 10,
            },
          ],
  };

  const rawStyle = (obj.stylePack && typeof obj.stylePack === 'object' ? obj.stylePack : {}) as Record<string, unknown>;
  let blocks: import('../core/workshop').WorkshopStylePackBlock[];
  if (directPromptMounted) {
    // Bare-mount mode: ONLY mount the user's verbatim stylometric Prompt, stripping all AI-generated extra blocks & depth0 cues
    blocks = [
      {
        name: `${authorName} · 语言风格 Prompt（原文直挂）`,
        content: styleSource,
        role: 'system',
        enabled: true,
        injectionPosition: 0,
      },
    ];
  } else {
    const rawBlocks = Array.isArray(rawStyle.blocks) ? rawStyle.blocks : [];
    blocks = rawBlocks
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
      .map((b, i) => ({
        name: typeof b.name === 'string' && b.name.trim() ? b.name.trim() : `${authorName}文风 ${i + 1}`,
        content: typeof b.content === 'string' ? b.content.trim() : '',
        role: 'system' as const,
        enabled: true,
        injectionPosition: (b.position === 'after' || b.injectionPosition === 1 ? 1 : 0) as 0 | 1,
        ...(b.position === 'after' || b.injectionPosition === 1 ? { injectionDepth: 4 } : {}),
      }))
      .filter(b => b.content.length > 0);

    if (typeof rawStyle.depth0Cue === 'string' && rawStyle.depth0Cue.trim()) {
      blocks.push({
        name: `${authorName} · 底部笔调锚点`,
        content: rawStyle.depth0Cue.trim(),
        role: 'system',
        enabled: true,
        injectionPosition: 1,
        injectionDepth: 0,
      });
    }
  }

  const stylePack: WorkshopStylePackDraft = {
    kind: 'stylePack',
    name: directPromptMounted
      ? `${authorName} · 极简裸挂预设`
      : (typeof rawStyle.name === 'string' && rawStyle.name.trim()) || `${authorName} · 游吟诗人预设`,
    description: directPromptMounted
      ? `${authorName} 语言风格 Prompt（原文直挂 · 零冗余补丁）`
      : (typeof rawStyle.description === 'string' && rawStyle.description.trim()) ||
        `${authorName} 的专属叙事文风与节奏约束`,
    blocks: blocks.length
      ? blocks
      : [
          {
            name: `${authorName} · 笔调与叙事习惯`,
            content: character.personality || `全程保持 ${authorName} 的叙事腔调、意象选择与句法节奏。`,
            role: 'system',
            enabled: true,
            injectionPosition: 0,
          },
        ],
  };

  return {
    modelLabel: res.modelLabel,
    pkg: {
      authorName,
      tagline: typeof obj.tagline === 'string' ? obj.tagline.trim() : '',
      character,
      worldBook,
      stylePack,
      ...(styleSource ? { styleSourceMode } : {}),
      ...(directPromptMounted ? { directPromptMounted: true } : {}),
    },
  };
}

function buildBardLibraryEntries(
  pkg: CompiledBardPackage,
  overwriteByName: boolean,
): WorkshopLibraryBatchEntry[] {
  const hasWorldBook = pkg.worldBook.entries.length > 0;
  const items: WorkshopLibraryBatchEntry[] = [
    {
      kind: 'character',
      name: `${pkg.authorName} · 游吟诗人`,
      description: pkg.tagline || undefined,
      overwriteByName,
      payloadJson: JSON.stringify(
        {
          character: pkg.character,
          ...(hasWorldBook ? { worldbook: pkg.worldBook } : {}),
        },
        null,
        2,
      ),
    },
  ];
  if (hasWorldBook) {
    items.push({
      kind: 'worldbook',
      name: pkg.worldBook.title,
      overwriteByName,
      payloadJson: JSON.stringify(pkg.worldBook, null, 2),
    });
  }
  items.push({
    kind: 'preset',
    name: pkg.stylePack.name,
    description: pkg.stylePack.description,
    overwriteByName,
    payloadJson: JSON.stringify(pkg.stylePack, null, 2),
  });
  return items;
}

export async function saveCompiledBardToLibrary(
  repository: Repository,
  pkg: CompiledBardPackage,
  options?: { overwriteByName?: boolean },
): Promise<WorkshopLibraryItem[]> {
  const overwriteByName = options?.overwriteByName ?? false;
  return saveWorkshopLibraryBatch(repository, buildBardLibraryEntries(pkg, overwriteByName));
}

export async function importCompiledBardPackage(
  _workspace: Workspace,
  repository: Repository,
  pkg: CompiledBardPackage,
  options: {
    createMainSession?: boolean;
    saveToLibrary?: boolean;
    overwriteCharacterId?: string;
    overwriteLibrary?: boolean;
  } = {},
): Promise<ImportedBardResult> {
  if (!pkg.character.name.trim()) {
    throw Error('请填写人物名称。');
  }
  const avatar = isDataImageUri(pkg.character.avatar)
    ? await storeDataUrlAsBlob(repository, pkg.character.avatar)
    : pkg.character.avatar;

  const shouldSaveLibrary = options.saveToLibrary !== false;
  const overwriteLibrary = options.overwriteLibrary ?? Boolean(options.overwriteCharacterId);
  const libraryEntries = shouldSaveLibrary ? buildBardLibraryEntries(pkg, overwriteLibrary) : [];
  if (shouldSaveLibrary) {
    // Validate all library assets before opening the atomic transaction.
    prepareWorkshopLibraryBatch([], libraryEntries);
  }

  const presetEditor = await loadLibraryEditor(repository);
  const libraryState = shouldSaveLibrary
    ? await repository.settingState<unknown>(WORKSHOP_LIBRARY_KEY)
    : undefined;

  const guards: { key: string; revision: string | undefined; message?: string }[] = [
    ...presetEditor.snapshot.guards.map(guard => ({
      ...guard,
      message: '预设库已在其他窗口更新，本次游吟诗人入库已取消，请重试。',
    })),
    ...(libraryState
      ? [
          {
            key: WORKSHOP_LIBRARY_KEY,
            revision: libraryState.revision,
            message: '工坊资料库已在其他窗口更新，本次游吟诗人入库已取消，请重试。',
          },
        ]
      : []),
  ];

  let savedCharId = '';
  let savedBookId: string | undefined;
  let mainSessionId: string | undefined;
  let presetResult: { presetId: string; presetName: string; addedCount: number } | undefined;
  let libraryItems: WorkshopLibraryItem[] = [];
  let nextPresetLibrary: PresetLibrary | undefined;
  let nextWorkshopLibrary: WorkshopLibraryItem[] | undefined;

  await repository.command(
    records => {
      const plannedBundle = planWorkshopCharacterBundleRecords(
        records,
        {
          character: { ...pkg.character, cardRole: 'bard' },
          ...(pkg.worldBook.entries.length > 0 ? { worldBook: pkg.worldBook } : {}),
        },
        avatar,
        { overwriteCharacterId: options.overwriteCharacterId },
      );

      let charRecord = plannedBundle.character;
      savedCharId = charRecord.id;
      savedBookId = plannedBundle.savedBookId;
      const writes: RecordEntity[] = [...plannedBundle.otherWrites];

      const basePreset = pkg.directPromptMounted
        ? buildBareBardBasePreset(`${charRecord.name} · 游吟诗人预设`)
        : buildBardBasePreset(`${charRecord.name} · 游吟诗人预设`);
      const plannedPreset = planBoundPresetForCharacter(
        presetEditor.library,
        charRecord.name,
        pkg.stylePack,
        {
          basePreset,
          presetName: `${charRecord.name} · 游吟诗人预设`,
          overwritePresetId: charRecord.presetId ?? undefined,
        },
      );
      nextPresetLibrary = plannedPreset.nextLibrary;
      presetResult = plannedPreset.presetResult;
      charRecord = {
        ...charRecord,
        cardRole: 'bard',
        presetId: plannedPreset.presetResult.presetId,
      };

      if (options.createMainSession !== false) {
        const plannedMain = planWorkshopMainSessionRecord(
          records,
          charRecord,
          `${charRecord.name} · 故事集`,
          charRecord.scenario || '',
        );
        charRecord = plannedMain.character;
        mainSessionId = plannedMain.mainSession.id;
        if (plannedMain.createdSession) {
          writes.push(plannedMain.createdSession);
        }
      }

      if (shouldSaveLibrary && libraryState) {
        const plannedLib = prepareWorkshopLibraryBatch(libraryState.value, libraryEntries);
        nextWorkshopLibrary = plannedLib.nextLibrary;
        libraryItems = plannedLib.savedItems;
      }

      return [charRecord, ...writes];
    },
    {
      guards,
      writes: () => ({
        ...(nextPresetLibrary ? { presetLibrary: nextPresetLibrary } : {}),
        ...(nextWorkshopLibrary ? { [WORKSHOP_LIBRARY_KEY]: nextWorkshopLibrary } : {}),
      }),
    },
  );

  const committed = await repository.list();
  const character = committed.find((r): r is Character => r.kind === 'character' && r.id === savedCharId);
  if (!character) throw Error('游吟诗人入库未生效，请刷新后重试。');

  const book = savedBookId
    ? committed.find((r): r is WorldBook => r.kind === 'worldBook' && r.id === savedBookId)
    : undefined;
  const entries = savedBookId
    ? committed.filter((r): r is WorldEntry => r.kind === 'worldEntry' && r.bookId === savedBookId && !r.deletedAt)
    : [];
  const mainSession = mainSessionId
    ? committed.find((r): r is Session => r.kind === 'session' && r.id === mainSessionId && !r.deletedAt)
    : undefined;

  return {
    character,
    ...(book ? { worldBook: { book, entries } } : {}),
    presetResult,
    ...(mainSession ? { mainSession } : {}),
    libraryItems,
  };
}
