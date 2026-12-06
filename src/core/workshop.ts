import { newId } from './id';
import type { Character } from './models';
import {
  isModularManagedIdentifier,
} from './modular-preset';
import { importCoreConfigJson, type CoreConfig } from '../psychology-core';
import { extractJsonFromModelText } from '../services/assistant-provider';
import { parseCard, type CardDraft } from '../services/character-card';
import type { PromptBlock, PromptPreset } from '../services/preset';
import { validatePreset } from '../services/st-preset';

export type WorkshopAssetKind = 'character' | 'worldbook' | 'psychology' | 'preset';

export interface WorkshopWorldEntryDraft {
  title: string;
  content: string;
  category: 'setting' | 'memory';
  mode: 'always' | 'keyword' | 'semantic';
  keywords: string[];
  secondaryKeywords?: string[];
  selectiveLogic?: 0 | 1 | 2 | 3;
  scanDepth?: number;
  group?: string;
  placement: 'before' | 'after' | 'depth';
  depth?: number;
  depthRole?: 'system' | 'user' | 'assistant';
  priority: number;
  enabled: boolean;
}

export interface WorkshopWorldBookDraft {
  title: string;
  entries: WorkshopWorldEntryDraft[];
}

export interface WorkshopPsychologyDraft {
  rawV31: Record<string, unknown>;
  coreConfig: CoreConfig;
}

export interface WorkshopStylePackBlock {
  name: string;
  content: string;
  role: 'system' | 'user' | 'assistant';
  enabled: boolean;
  injectionPosition: 0 | 1;
  injectionDepth?: number;
  conditionalOverlayId?: string;
}

export interface WorkshopStylePackDraft {
  kind: 'stylePack';
  name: string;
  description?: string;
  blocks: WorkshopStylePackBlock[];
}

export interface WorkshopValidationResult<T = unknown> {
  ok: boolean;
  kind: WorkshopAssetKind;
  normalized?: T;
  summary: string;
  errors: string[];
  warnings: string[];
}

export interface WorkshopAssetMeta {
  kind: WorkshopAssetKind;
  label: string;
  shortDesc: string;
  sampleJson: string;
}

export const WORKSHOP_ASSET_META: Record<WorkshopAssetKind, WorkshopAssetMeta> = {
  character: {
    kind: 'character',
    label: '人物卡',
    shortDesc: '生成与暮间剧场 100% 兼容的角色卡草稿（支持直接导入角色库）',
    sampleJson: JSON.stringify(
      {
        name: '新角色',
        description: '外貌、职业、身份与核心性格简述。',
        personality: '核心性格特质、处事习惯与内在反差。',
        scenario: '初始相遇背景与双方关系前提。',
        first_mes: '[11月28日 · 21:15 · 诊室值班室]\n\n开场白正文……',
        mes_example: '<START>\n{{user}}: 你这么晚还没走？\n{{char}}: 他合上病历本，目光落在窗外雨幕上：“还有两份术后记录没签字。”',
        creator_notes: '创作备注与扮演提示',
        tags: ['现代', '悬疑'],
      },
      null,
      2,
    ),
  },
  worldbook: {
    kind: 'worldbook',
    label: '世界书',
    shortDesc: '生成含常驻/关键词/局部逻辑的世界书词条集合，支持导入并绑定角色',
    sampleJson: JSON.stringify(
      {
        title: '新世界书',
        entries: [
          {
            title: '核心舞台 · 旧港区',
            content: '旧港区常年湿冷多雾，入夜后仓库区鲜有行人，巡夜人只在整点经过码头灯塔。',
            category: 'setting',
            mode: 'always',
            keywords: [],
            placement: 'before',
            priority: 10,
            enabled: true,
          },
          {
            title: '组织约定 · 黑伞暗号',
            content: '在雨夜收起黑伞并轻敲两下窗棂，代表“货已到岸，速来交接”。',
            category: 'setting',
            mode: 'keyword',
            keywords: ['黑伞', '暗号', '交接'],
            placement: 'before',
            priority: 20,
            enabled: true,
          },
        ],
      },
      null,
      2,
    ),
  },
  psychology: {
    kind: 'psychology',
    label: '心理矩阵',
    shortDesc: '生成兼容契约的心理矩阵 JSON（静态档案、数值刻度、标记、阶梯标签与滞后规则）',
    sampleJson: JSON.stringify(
      {
        schemaVersion: '3.1',
        characterId: 'custom_character',
        mode: 'immersive',
        maxActiveDirectives: 4,
        staticProfile: {
          coreWound: '不愿轻易展露脆弱的核心心理创伤描述。',
          coreFear: '最畏惧失去掌控或被虚假善意欺骗的深层恐惧。',
          hardLimits: '角色无论在何种情绪下都绝不突破的行为底线。',
          preferences: '日常互动与亲密推进中的语言节奏和氛围偏好。',
        },
        numericFields: [
          {
            key: 'bond',
            label: '情感羁绊',
            min: 0,
            max: 100,
            initial: 30,
            maxDelta: { up: 4, down: 4 },
            policy: 'auto',
            note: '长期情感链接厚度。',
          },
          {
            key: 'trust',
            label: '真心信任',
            min: 0,
            max: 100,
            initial: 25,
            maxDelta: { up: 5, down: 15 },
            policy: 'auto',
            note: '信任建立缓慢，失信时大幅下滑。',
          },
          {
            key: 'guardedness',
            label: '心理戒备',
            min: 0,
            max: 100,
            initial: 80,
            maxDelta: { up: 18, down: 6 },
            policy: 'auto',
            note: '初始高度设防。',
          },
          {
            key: 'sanity',
            label: '理智防线',
            min: 0,
            max: 100,
            initial: 85,
            maxDelta: { up: 8, down: 20 },
            policy: 'auto',
            note: '情绪承压底线。',
          },
        ],
        intimacyFields: {
          arousal: { initial: 0, min: 0, max: 100, maxDelta: { up: 20, down: 18 } },
          acceptance: { initial: 20, min: 0, max: 100, maxDelta: { up: 6, down: 12 } },
          stamina: { initial: 100, min: 0, max: 100, maxDelta: { up: 15, down: 15 } },
        },
        flags: [
          {
            key: 'facade_cracked',
            label: '假面松动',
            initial: false,
            policy: 'review',
            triggerHint: '仅当角色当场流露出与一贯克制人设反差的真实动摇时提议置为 true。',
          },
        ],
        bondTagProgression: {
          initialTag: '审慎试探的陌生人',
          cooldownTurns: 4,
          tiers: [
            { stage: 0, tag: '审慎试探的陌生人', note: '初期保持礼貌距离' },
            { stage: 1, tag: '暗流涌动的共犯', unlockHint: 'trust >= 45 && guardedness <= 65' },
            { stage: 2, tag: '不可替代的执念', unlockHint: 'trust >= 75', requiredFlags: ['facade_cracked'] },
          ],
        },
        stressRules: [
          {
            id: 'high_guard_defense',
            label: '高戒备冷处理',
            field: 'guardedness',
            direction: 'above',
            enter: 82,
            exit: 68,
            priority: 10,
            enabled: true,
            instruction: '当戒备心过高时，回复优先使用客观动作遮掩情绪，拒绝直白抒情或顺从让步。',
          },
        ],
      },
      null,
      2,
    ),
  },
  preset: {
    kind: 'preset',
    label: '风格包',
    shortDesc: '生成不含基底的独立文风与叙事风格包，存入「工坊资料」后可在预设编辑器的图层按钮中一键叠加到任意基底预设',
    sampleJson: JSON.stringify(
      {
        name: '冷硬雨夜白描风格包',
        description: '偏向克制镜头感、具体动作描写与潜台词对话的叠加风格图层',
        customBlocks: [
          {
            name: '风格补充 · 镜头与白描质感',
            content: '优先使用具体光线、材质、动作目的推动叙事；人物对话克制有潜台词，不直白概括心情。',
            role: 'system',
            enabled: true,
            injectionPosition: 0,
          },
        ],
      },
      null,
      2,
    ),
  },
};

export function buildWorkshopSystemPrompt(
  kind: WorkshopAssetKind,
  options: {
    referenceCharacter?: Character;
    currentDraftJson?: string;
  } = {},
): string {
  const contract: Record<WorkshopAssetKind, string> = {
    character: `输出规范（人物卡 JSON 或联合包）：
- 返回一个 JSON 对象，放在 \`\`\`json 代码块中，可附简短说明在代码块外。
- 单纯生成人物卡时直接输出人物对象；若用户勾选「同步生成绑定事实世界书」，请输出 \`{ "character": { ... }, "worldbook": { "title": "...", "entries": [ ... ] } }\`。
- 人物卡必填字段："name"（非空字符串）
- 人物卡推荐字段："description"（核心外貌与设定）、"personality"（性格反差与行为模式）、"scenario"（开场局势）、"first_mes"（开场白，建议首行附 [日期 · 时间 · 地点] 场记头）、"mes_example"（含 {{user}} 和 {{char}} 的示例对话）、"creator_notes"、"tags"（字符串数组）。`,
    worldbook: `输出规范（世界书 JSON）：
- 返回一个 JSON 对象，放在 \`\`\`json 代码块中。
- 结构：{ "title": "世界书名称", "entries": [ ... ] }
- 每个 entry 支持字段：
  - "title": string（非空）
  - "content": string（非空设定正文）
  - "category": "setting" | "memory"
  - "mode": "always" | "keyword" | "semantic"
  - "keywords": string[]（mode 为 keyword 时至少 1 个触发词）
  - "secondaryKeywords"?: string[]、"selectiveLogic"?: 0 | 1 | 2 | 3
  - "placement": "before" | "after" | "depth"（若为 depth 可附带整数 depth 与 depthRole）
  - "priority": number（即 Order 优先级，整数，数值越大越优先保留，默认 10）
  - "group"?: string（互斥组名，同互斥组同轮仅命中最高 Order 的 1 条）
  - "scanDepth"?: number（可选独立扫描深度，1~100）
  - "enabled": boolean（默认 true）`,
    psychology: `输出规范（心理矩阵 JSON）：
- 返回一个 JSON 对象，放在 \`\`\`json 代码块中，严格遵循以下数据结构：
  - "schemaVersion": "3.1"（必填固定字符串）
  - "characterId": string、"mode": "immersive" | "normal" | "custom"、"maxActiveDirectives": number（默认 4）
  - "staticProfile": { "coreWound": string, "coreFear": string, "hardLimits": string, "preferences": string }
  - "numericFields": 数组，每项含 { "key", "label", "min", "max", "initial", "maxDelta": { "up", "down" }, "policy": "auto"|"review"|"frozen", "note" }，可选 "decay": { "toward", "rate" }；用户自定义维度也写入此数组并设定合理英文 snake_case key
  - "intimacyFields": 对象（arousal、acceptance、stamina），每项含 { "initial", "min", "max", "maxDelta": { "up", "down" } }，可选 "decay": { "toward", "rate" }
  - "flags": 数组，每项含 { "key", "label", "initial": boolean, "policy": "auto"|"review", "triggerHint" }
  - "bondTagProgression": { "initialTag": string, "cooldownTurns": number, "tiers": [{ "stage": number, "tag": string, "unlockHint"?, "requiredFlags"? }] }
  - "stressRules": 数组，每项含 { "id", "label", "field", "direction": "above"|"below", "enter", "exit", "priority", "enabled": true, "instruction", optional "enterAll"/"exitAny"/"group" }
- 重要约束：
  - 若用户指定了「亲密偏好」，必须原意凝练写入 "staticProfile.preferences"，并至少生成 1~2 条与亲密唤醒联动的 "stressRules"（使用 enterAll: [{ "kind": "intimacyActive", "op": "==", "value": true }, ...] 与 exitAny: [{ "kind": "intimacyActive", "op": "==", "value": false }]），确保进入亲密模式时偏好切实驱动角色行为。
  - 若用户指定了「各维度自然回落」或「自定义维度」，必须在对应字段的 "decay": { "toward", "rate" } 与 "numericFields" 中完整保留，并按情绪变化幅度配置所有维度的 maxDelta。`,
    preset: `输出规范（独立风格包 JSON · 无基底叠加图层）：
- 注意：风格包是独立的轻量叠加图层，不包含通用叙事基底、模型去味补丁、首行场记头开关或上下文/采样参数；生成后存入「工坊资料」，用户可在预设编辑器的图层菜单中一键叠加到任意基底预设。
- 返回一个 JSON 对象，放在 \`\`\`json 代码块中：
  - "name": string（非空风格包名称）
  - "description"?: string（可选简短风格说明）
  - "customBlocks": 非空数组，每项为 { "name": string, "content": string, "role": "system"|"user"|"assistant", "enabled": boolean, "injectionPosition": 0 | 1, "injectionDepth"?: number }`,
  };

  const parts: string[] = [
    `你是「暮间剧场（Gloaming）」的【剧场工坊】资深策划与资产架构师，当前正在协助用户设计与修改「${WORKSHOP_ASSET_META[kind].label}」。`,
    '若用户提问概念或需要讨论构思，请简洁专业地用中文回答；一旦生成或修改资产草稿，请务必给出完整且可直接解析的 JSON，放置在一个清晰的 ```json ... ``` 代码块内（不要使用省略号 // ...）。',
    contract[kind],
  ];

  if (options.referenceCharacter) {
    const c = options.referenceCharacter;
    parts.push(
      `【参考人物卡上下文】\n姓名：${c.name}\n设定：${c.description.slice(0, 800)}\n性格：${(c.personality ?? '').slice(0, 400)}\n背景：${(c.scenario ?? '').slice(0, 400)}`,
    );
  }
  if (options.currentDraftJson?.trim()) {
    parts.push(`【当前右侧编辑器草稿（基于此增量修改，保持未提及的合法字段）】\n${options.currentDraftJson.trim().slice(0, 8000)}`);
  }

  return parts.join('\n\n');
}

function asObject(raw: unknown): Record<string, unknown> | null {
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
}

export function isWorkshopStylePackDraft(value: unknown): value is WorkshopStylePackDraft {
  const obj = asObject(value);
  return Boolean(
    obj &&
      obj.kind === 'stylePack' &&
      typeof obj.name === 'string' &&
      obj.name.trim().length > 0 &&
      Array.isArray(obj.blocks),
  );
}

const CONDITIONAL_OVERLAY_NAME_RE = /^条件覆层\s*[·:：]\s*([a-zA-Z0-9_-]+)/;

export function resolveBlockConditionalOverlayId(
  block: { conditionalOverlayId?: string; name?: string },
): string | undefined {
  const explicit = typeof block.conditionalOverlayId === 'string' ? block.conditionalOverlayId.trim() : '';
  if (explicit) return explicit;
  const name = typeof block.name === 'string' ? block.name.trim() : '';
  const matched = name.match(CONDITIONAL_OVERLAY_NAME_RE);
  return matched?.[1]?.trim() || undefined;
}

export function validateWorkshopStylePack(rawInput: unknown): WorkshopValidationResult<WorkshopStylePackDraft> {
  const errors: string[] = [];
  const warnings: string[] = [];
  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    try {
      parsed = JSON.parse(rawInput);
    } catch (e) {
      return {
        ok: false,
        kind: 'preset',
        summary: 'JSON 语法解析失败',
        errors: [e instanceof Error ? e.message : String(e)],
        warnings: [],
      };
    }
  }
  const obj = asObject(parsed);
  if (!obj) {
    return { ok: false, kind: 'preset', summary: '根节点必须是 JSON 对象', errors: ['期望对象 {}'], warnings: [] };
  }

  const v2BaseStyle = asObject(obj.baseStyle);
  const v2Overlays = asObject(obj.conditionalOverlays);
  const isRawV2StylePack = obj.customBlocks === undefined && obj.blocks === undefined && Boolean(v2BaseStyle || v2Overlays);

  const name =
    (typeof obj.name === 'string' && obj.name.trim()) ||
    (isRawV2StylePack && typeof obj.stylePackName === 'string' && obj.stylePackName.trim()) ||
    (isRawV2StylePack && typeof obj.stylePackId === 'string' && obj.stylePackId.trim()) ||
    '';
  if (!name) errors.push('风格包缺少有效名称 name。');
  const description =
    typeof obj.description === 'string' && obj.description.trim()
      ? obj.description.trim()
      : isRawV2StylePack
        ? `双层风格包（常驻层洁净，含 ${Object.keys(v2Overlays ?? {}).length} 个按需条件覆层）`
        : undefined;

  if (
    obj.modelPatch !== undefined ||
    obj.sceneHeaderEnabled !== undefined ||
    obj.localValidationEnabled !== undefined ||
    obj.modularConfig !== undefined
  ) {
    warnings.push('风格包为无基底独立图层，已自动忽略基底开关字段（叠加时保留目标基底预设原有配置）。');
  }

  const normalizedBlocks: WorkshopStylePackBlock[] = [];
  let strippedBaseCount = 0;

  if (isRawV2StylePack) {
    const pushIfText = (bName: string, text: unknown, extra?: Partial<WorkshopStylePackBlock>) => {
      if (typeof text !== 'string' || !text.trim()) return;
      normalizedBlocks.push({
        name: bName,
        content: text.trim(),
        role: 'system',
        enabled: true,
        injectionPosition: 0,
        ...extra,
      });
    };
    pushIfText('核心基调与冲突优先级（Soul & Priority）', v2BaseStyle?.soulAndPriority);
    pushIfText('常态叙事与对话色谱（Craft & Spectrum）', v2BaseStyle?.craftAndSpectrum);
    pushIfText('弹性节奏规则（Pacing Rules）', v2BaseStyle?.pacingRules);

    if (v2Overlays) {
      for (const [overlayId, rawOv] of Object.entries(v2Overlays)) {
        const cleanId = overlayId.trim();
        const ov = asObject(rawOv);
        if (!cleanId || !ov) continue;
        const ovContent = typeof ov.content === 'string' ? ov.content.trim() : '';
        if (!ovContent) continue;
        const triggerCondition = typeof ov.triggerCondition === 'string' ? ov.triggerCondition.trim() : '';
        normalizedBlocks.push({
          name: `条件覆层 · ${cleanId}`,
          content: triggerCondition ? `【触发条件：${triggerCondition}】\n${ovContent}` : ovContent,
          role: 'system',
          enabled: false,
          injectionPosition: 1,
          injectionDepth: 0,
          conditionalOverlayId: cleanId,
        });
      }
    }

    pushIfText('Depth 0 极简尾部锚点', obj.depth0Cue, {
      enabled: true,
      injectionPosition: 1,
      injectionDepth: 0,
    });
  } else {
    const rawBlocks = obj.customBlocks ?? obj.blocks ?? [];
    if (!Array.isArray(rawBlocks)) errors.push('customBlocks 必须为数组。');

    if (Array.isArray(rawBlocks)) {
      rawBlocks.forEach((item, index) => {
        const b = asObject(item);
        if (!b) {
          errors.push(`第 ${index + 1} 个风格段落不是对象。`);
          return;
        }
        // When migrating a legacy full PromptPreset into a style pack, skip marker and all modular managed base blocks
        const sourceIdentifier = typeof b.sourceIdentifier === 'string' ? b.sourceIdentifier : undefined;
        if (b.marker || isModularManagedIdentifier(sourceIdentifier)) {
          strippedBaseCount++;
          return;
        }
        const bName = typeof b.name === 'string' && b.name.trim() ? b.name.trim() : `风格段落 ${normalizedBlocks.length + 1}`;
        const content = typeof b.content === 'string' ? b.content : '';
        const role: 'system' | 'user' | 'assistant' =
          b.role === 'user' || b.role === 'assistant' ? b.role : 'system';
        const enabled = b.enabled !== false;
        const injectionPosition: 0 | 1 = b.injectionPosition === 1 ? 1 : 0;
        const injectionDepth =
          injectionPosition === 1
            ? typeof b.injectionDepth === 'number' && Number.isFinite(b.injectionDepth)
              ? Math.max(0, Math.floor(b.injectionDepth))
              : 4
            : undefined;
        const conditionalOverlayId = resolveBlockConditionalOverlayId({
          conditionalOverlayId: typeof b.conditionalOverlayId === 'string' ? b.conditionalOverlayId : undefined,
          name: bName,
        });
        normalizedBlocks.push({
          name: bName,
          content,
          role,
          enabled,
          injectionPosition,
          ...(injectionDepth !== undefined ? { injectionDepth } : {}),
          ...(conditionalOverlayId ? { conditionalOverlayId } : {}),
        });
      });
    }
  }

  if (strippedBaseCount > 0) {
    warnings.push(`已自动剥离 ${strippedBaseCount} 个旧版基底/占位段落，仅保留独立风格指令层。`);
  }
  if (normalizedBlocks.length === 0) {
    errors.push('风格包至少需要包含 1 个风格指令段落（customBlocks / blocks）。');
  }

  if (errors.length > 0) {
    return { ok: false, kind: 'preset', summary: '风格包校验未通过', errors, warnings };
  }

  const normalized: WorkshopStylePackDraft = {
    kind: 'stylePack',
    name,
    ...(description ? { description } : {}),
    blocks: normalizedBlocks,
  };
  return {
    ok: true,
    kind: 'preset',
    normalized,
    summary: `风格包「${normalized.name}」 · ${normalized.blocks.length} 个独立风格指令段（无基底叠加层）`,
    errors: [],
    warnings,
  };
}

/**
 * Overlays a base-less WorkshopStylePackDraft onto an existing PromptPreset without mutating
 * the base preset's modularConfig, modelPatch, sceneHeaderEnabled, baseLocked, or locked base blocks.
 */
export function overlayStylePackOntoPreset(
  basePreset: PromptPreset,
  pack: WorkshopStylePackDraft,
): { preset: PromptPreset; addedCount: number } {
  const cloned = structuredClone(basePreset);
  const topCustom: PromptBlock[] = [];
  const depthZeroCustom: PromptBlock[] = [];
  pack.blocks.forEach((b, index) => {
    const injectionPosition: 0 | 1 = b.injectionPosition === 1 ? 1 : 0;
    const injectionDepth =
      injectionPosition === 1 && typeof b.injectionDepth === 'number' && Number.isFinite(b.injectionDepth)
        ? Math.max(0, Math.floor(b.injectionDepth))
        : 4;
    const conditionalOverlayId = resolveBlockConditionalOverlayId(b);
    const block: PromptBlock = {
      id: newId(),
      name: b.name.trim() || `风格段落 ${index + 1}`,
      content: b.content,
      enabled: b.enabled !== false,
      role: b.role === 'user' || b.role === 'assistant' ? b.role : 'system',
      position: injectionPosition === 1 ? 'after' : 'before',
      injectionPosition,
      injectionDepth,
      injectionOrder: 100 + index,
      systemPrompt: false,
      ...(conditionalOverlayId ? { conditionalOverlayId } : {}),
    };
    if (injectionPosition === 1 && injectionDepth === 0) depthZeroCustom.push(block);
    else topCustom.push(block);
  });

  const nextBlocks = [...cloned.blocks];
  const chatHistoryIdx = nextBlocks.findIndex(b => b.marker === 'chatHistory');
  if (chatHistoryIdx >= 0) {
    nextBlocks.splice(chatHistoryIdx, 0, ...topCustom);
    if (depthZeroCustom.length) {
      nextBlocks.splice(chatHistoryIdx + topCustom.length + 1, 0, ...depthZeroCustom);
    }
  } else {
    nextBlocks.push(...topCustom, ...depthZeroCustom);
  }

  const nextPreset: PromptPreset = {
    ...cloned,
    blocks: nextBlocks,
  };
  validatePreset(nextPreset);
  return { preset: nextPreset, addedCount: topCustom.length + depthZeroCustom.length };
}

export function validateWorkshopAsset(
  kind: WorkshopAssetKind,
  rawInput: unknown,
  options: { characterName?: string } = {},
): WorkshopValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    try {
      parsed = JSON.parse(rawInput);
    } catch (e) {
      return {
        ok: false,
        kind,
        summary: 'JSON 语法解析失败',
        errors: [e instanceof Error ? e.message : String(e)],
        warnings: [],
      };
    }
  }

  const obj = asObject(parsed);
  if (!obj) {
    return { ok: false, kind, summary: '根节点必须是 JSON 对象', errors: ['期望对象 {}'], warnings: [] };
  }

  if (kind === 'character') {
    const wrapped = asObject(obj.data) ?? obj;
    const mapped: Record<string, unknown> = {
      ...wrapped,
      first_mes: wrapped.first_mes ?? wrapped.firstMessage ?? '',
      mes_example: wrapped.mes_example ?? wrapped.exampleDialogue ?? '',
      creator_notes: wrapped.creator_notes ?? wrapped.creatorNotes ?? '',
    };
    try {
      const normalized = parseCard(obj.data ? { ...obj, data: mapped } : mapped);
      const summary = `人物「${normalized.name}」 · 描述 ${normalized.description.length} 字${normalized.tags.length ? ` · 标签 ${normalized.tags.length} 个` : ''}`;
      if (!normalized.description.trim()) warnings.push('人物描述为空，建议补充外貌或背景设定。');
      return { ok: true, kind, normalized, summary, errors: [], warnings };
    } catch (e) {
      return {
        ok: false,
        kind,
        summary: '人物卡校验未通过',
        errors: [e instanceof Error ? e.message : String(e)],
        warnings,
      };
    }
  }

  if (kind === 'worldbook') {
    const title = typeof obj.title === 'string' ? obj.title.trim() : '';
    if (!title) errors.push('世界书缺少有效名称 title。');
    if (!Array.isArray(obj.entries) || obj.entries.length === 0) {
      errors.push('entries 必须为至少包含 1 个条目的数组。');
    } else if (obj.entries.length > 500) {
      errors.push('单次生成最多支持 500 个世界书条目。');
    }

    const normalizedEntries: WorkshopWorldEntryDraft[] = [];
    if (Array.isArray(obj.entries)) {
      obj.entries.forEach((rawEntry, index) => {
        const entry = asObject(rawEntry);
        if (!entry) {
          errors.push(`第 ${index + 1} 条不是有效对象。`);
          return;
        }
        const entryTitle = typeof entry.title === 'string' ? entry.title.trim() : '';
        const content = typeof entry.content === 'string' ? entry.content : '';
        if (!entryTitle) errors.push(`第 ${index + 1} 条缺少 title。`);
        if (!content.trim()) errors.push(`第 ${index + 1} 条缺少 content 正文。`);

        const category: 'setting' | 'memory' = entry.category === 'memory' ? 'memory' : 'setting';
        const mode: 'always' | 'keyword' | 'semantic' =
          entry.mode === 'always' || entry.mode === 'semantic' ? entry.mode : 'keyword';
        const keywords = Array.isArray(entry.keywords)
          ? entry.keywords.filter((k): k is string => typeof k === 'string' && !!k.trim()).map(k => k.trim())
          : [];
        if (mode === 'keyword' && keywords.length === 0) {
          warnings.push(`条目「${entryTitle || index + 1}」为 keyword 模式但未填触发词。`);
        }
        const secondaryKeywords = Array.isArray(entry.secondaryKeywords)
          ? entry.secondaryKeywords.filter((k): k is string => typeof k === 'string' && !!k.trim()).map(k => k.trim())
          : undefined;
        const selectiveLogic =
          entry.selectiveLogic === 0 || entry.selectiveLogic === 1 || entry.selectiveLogic === 2 || entry.selectiveLogic === 3
            ? entry.selectiveLogic
            : undefined;
        const placement: 'before' | 'after' | 'depth' =
          entry.placement === 'after' || entry.placement === 'depth' ? entry.placement : 'before';
        const depth =
          placement === 'depth'
            ? typeof entry.depth === 'number' && Number.isFinite(entry.depth) && entry.depth >= 0
              ? Math.floor(entry.depth)
              : 4
            : undefined;
        const depthRole: 'system' | 'user' | 'assistant' | undefined =
          placement === 'depth'
            ? entry.depthRole === 'user' || entry.depthRole === 'assistant'
              ? entry.depthRole
              : 'system'
            : undefined;
        const group = typeof entry.group === 'string' && entry.group.trim() ? entry.group.trim() : undefined;
        const scanDepth =
          typeof entry.scanDepth === 'number' && Number.isInteger(entry.scanDepth) && entry.scanDepth >= 1 && entry.scanDepth <= 100
            ? entry.scanDepth
            : undefined;
        const priority = typeof entry.priority === 'number' && Number.isFinite(entry.priority) ? Math.round(entry.priority) : 10;
        const enabled = entry.enabled !== false;

        normalizedEntries.push({
          title: entryTitle || `条目 ${index + 1}`,
          content,
          category,
          mode,
          keywords,
          ...(secondaryKeywords?.length ? { secondaryKeywords, selectiveLogic: selectiveLogic ?? 0 } : {}),
          ...(scanDepth !== undefined ? { scanDepth } : {}),
          ...(group ? { group } : {}),
          placement,
          ...(depth !== undefined ? { depth, depthRole } : {}),
          priority,
          enabled,
        });
      });
    }

    if (errors.length > 0) {
      return { ok: false, kind, summary: '世界书校验未通过', errors, warnings };
    }
    const normalized: WorkshopWorldBookDraft = { title, entries: normalizedEntries };
    return {
      ok: true,
      kind,
      normalized,
      summary: `世界书「${normalized.title}」 · ${normalized.entries.length} 条（常驻 ${normalized.entries.filter(e => e.mode === 'always').length} / 关键词 ${normalized.entries.filter(e => e.mode === 'keyword').length}）`,
      errors: [],
      warnings,
    };
  }

  if (kind === 'psychology') {
    if (obj.schemaVersion !== '3.1') {
      errors.push('schemaVersion 必须为 "3.1"。');
    }
    if (!asObject(obj.staticProfile)) errors.push('缺少 staticProfile 对象。');
    if (!Array.isArray(obj.numericFields) || obj.numericFields.length === 0) {
      errors.push('numericFields 必须为非空数组。');
    }
    if (obj.flags !== undefined && !Array.isArray(obj.flags)) errors.push('flags 必须为数组。');
    if (obj.stressRules !== undefined && !Array.isArray(obj.stressRules)) errors.push('stressRules 必须为数组。');
    if (errors.length > 0) {
      return { ok: false, kind, summary: '心理矩阵校验未通过', errors, warnings };
    }
    try {
      const coreConfig = importCoreConfigJson(obj, options.characterName || '角色');
      if (!coreConfig.fields.length) {
        return {
          ok: false,
          kind,
          summary: '心理矩阵未解析到有效字段',
          errors: ['numericFields 中未包含有效数字维度'],
          warnings,
        };
      }
      const normalized: WorkshopPsychologyDraft = { rawV31: obj, coreConfig };
      return {
        ok: true,
        kind,
        normalized,
        summary: `心理矩阵 · ${coreConfig.fields.length} 个维度 · ${(coreConfig.flags ?? []).length} 个标记 · ${coreConfig.rules.length} 条滞后规则`,
        errors: [],
        warnings,
      };
    } catch (e) {
      return {
        ok: false,
        kind,
        summary: '心理矩阵校验失败',
        errors: [e instanceof Error ? e.message : String(e)],
        warnings,
      };
    }
  }

  // kind === 'preset' (无基底风格包)
  return validateWorkshopStylePack(obj);
}

export function extractWorkshopDraftFromReply(
  kind: WorkshopAssetKind,
  replyText: string,
  options: { characterName?: string } = {},
):
  | { found: false }
  | { found: true; rawJson: unknown; prettyJson: string; validation: WorkshopValidationResult } {
  const hasFence = /```(?:json)?\s*[\s\S]*?```/i.test(replyText);
  const looksLikeObject = hasFence || /\{[\s\S]*\}/.test(replyText);
  if (!looksLikeObject) return { found: false };
  try {
    const rawJson = extractJsonFromModelText(replyText);
    const obj = asObject(rawJson);
    if (!obj) return { found: false };
    const validation =
      kind === 'character'
        ? validateWorkshopCharacterBundle(rawJson)
        : validateWorkshopAsset(kind, rawJson, options);
    if (!hasFence && !validation.ok) return { found: false };
    const prettyJson = JSON.stringify(rawJson, null, 2);
    return { found: true, rawJson, prettyJson, validation };
  } catch {
    return { found: false };
  }
}

export interface WorkshopCharacterForm {
  name: string;
  appearance: string;
  personality: string;
  speechAndStyle: string;
  backstory: string;
  specialPreferences: string;
  scenario: string;
  extraNotes: string;
  generateWorldBook: boolean;
}

export interface WorkshopCharacterBundleDraft {
  character: CardDraft;
  worldBook?: WorkshopWorldBookDraft;
}

export type PsychologyVolatility = 'steady' | 'balanced' | 'volatile';

export type WorkshopDecayKey =
  | 'bond'
  | 'trust'
  | 'guardedness'
  | 'sanity'
  | 'arousal'
  | 'acceptance'
  | 'stamina';

export interface WorkshopDimensionDecay {
  enabled: boolean;
  toward: number;
  rate: number;
}

export interface WorkshopCustomDimension {
  id: string;
  label: string;
  initial: number;
  decayEnabled: boolean;
  decayToward: number;
  decayRate: number;
}

export interface WorkshopPsychologyForm {
  characterName: string;
  bond: number;
  trust: number;
  guardedness: number;
  sanity: number;
  arousal: number;
  acceptance: number;
  stamina: number;
  intimacyPreferences: string;
  volatility: PsychologyVolatility;
  coreWound: string;
  hardLimits: string;
  turningPoints: string;
  dimensionDecays: Partial<Record<WorkshopDecayKey, WorkshopDimensionDecay>>;
  customDimensions: WorkshopCustomDimension[];
}

export const DEFAULT_CHARACTER_FORM: WorkshopCharacterForm = {
  name: '',
  appearance: '',
  personality: '',
  speechAndStyle: '',
  backstory: '',
  specialPreferences: '',
  scenario: '',
  extraNotes: '',
  generateWorldBook: true,
};

export const DEFAULT_PSYCHOLOGY_FORM: WorkshopPsychologyForm = {
  characterName: '',
  bond: 30,
  trust: 25,
  guardedness: 70,
  sanity: 85,
  arousal: 0,
  acceptance: 20,
  stamina: 100,
  intimacyPreferences: '',
  volatility: 'steady',
  coreWound: '',
  hardLimits: '',
  turningPoints: '',
  dimensionDecays: {},
  customDimensions: [],
};

export function buildCharacterBundleUserPrompt(form: WorkshopCharacterForm): string {
  const lines = [
    `请根据以下完整设定生成${form.generateWorldBook ? '【人物卡 + 绑定该人物的事实世界书】联合 JSON' : '【人物卡】JSON'}：`,
    `- 姓名：${form.name.trim() || '（请帮我起一个贴合气质的中文名）'}`,
    form.appearance.trim() && `- 外形特征：${form.appearance.trim()}`,
    form.personality.trim() && `- 性格特点：${form.personality.trim()}`,
    form.speechAndStyle.trim() && `- 说话与行事风格：${form.speechAndStyle.trim()}`,
    form.backstory.trim() && `- 背景故事：${form.backstory.trim()}`,
    form.specialPreferences.trim() && `- 特殊偏好：${form.specialPreferences.trim()}`,
    form.scenario.trim() && `- 初始关系与开场情境：${form.scenario.trim()}`,
    form.extraNotes.trim() && `- 其他补充要求：${form.extraNotes.trim()}`,
  ].filter(Boolean);

  if (form.generateWorldBook) {
    lines.push(
      '',
      '【联合输出格式要求】请把结果放在一个 ```json 代码块中，结构为：',
      '{ "character": { "name", "description", "personality", "scenario", "first_mes", "mes_example", "creator_notes", "tags" }, "worldbook": { "title": "角色名 · 事实设定集", "entries": [ { "title", "content", "category": "setting", "mode": "always"|"keyword", "keywords": [], "placement": "before", "priority": 10, "enabled": true } ] } }',
      '其中 worldbook 请拆分 3~5 条具体事实条目（常驻背景/关键地点/重要人际或组织/核心隐秘与特殊偏好细节），不要与人物卡简介简单重复。',
    );
  }
  return lines.join('\n');
}

const DECAY_KEY_LABELS: Record<WorkshopDecayKey, string> = {
  bond: '情感羁绊(bond)',
  trust: '真心信任(trust)',
  guardedness: '心理戒备(guardedness)',
  sanity: '理智防线(sanity)',
  arousal: '生理唤起(arousal)',
  acceptance: '心理接纳度(acceptance)',
  stamina: '体力耐受(stamina)',
};

function clampFiniteInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function buildPsychologyFormUserPrompt(form: WorkshopPsychologyForm): string {
  const deltaHint: Record<PsychologyVolatility, string> = {
    steady: '克制慢热（情感羁绊与信任单轮上涨上限 3~5，戒备/理智下跌上限 10~15）',
    balanced: '适中自然（单轮常规变化上限 6~10，强刺激下可达 15~18）',
    volatile: '剧烈敏感（情绪起伏大，单轮上涨/下跌上限 12~25）',
  };
  const bond = clampFiniteInt(form.bond, DEFAULT_PSYCHOLOGY_FORM.bond, 0, 100);
  const trust = clampFiniteInt(form.trust, DEFAULT_PSYCHOLOGY_FORM.trust, 0, 100);
  const guardedness = clampFiniteInt(form.guardedness, DEFAULT_PSYCHOLOGY_FORM.guardedness, 0, 100);
  const sanity = clampFiniteInt(form.sanity, DEFAULT_PSYCHOLOGY_FORM.sanity, 0, 100);
  const arousal = clampFiniteInt(form.arousal, DEFAULT_PSYCHOLOGY_FORM.arousal, 0, 100);
  const acceptance = clampFiniteInt(form.acceptance, DEFAULT_PSYCHOLOGY_FORM.acceptance, 0, 100);
  const stamina = clampFiniteInt(form.stamina, DEFAULT_PSYCHOLOGY_FORM.stamina, 0, 100);

  const decayLines = (Object.keys(DECAY_KEY_LABELS) as WorkshopDecayKey[])
    .map(key => {
      const d = form.dimensionDecays?.[key];
      if (!d?.enabled) return '';
      const toward = clampFiniteInt(d.toward, 0, 0, 100);
      const rate = clampFiniteInt(d.rate, 5, 1, 50);
      return `${DECAY_KEY_LABELS[key]} -> decay: { toward: ${toward}, rate: ${rate} }`;
    })
    .filter(Boolean);

  const customLines = (form.customDimensions ?? [])
    .filter(d => d.label.trim())
    .map(d => {
      const init = clampFiniteInt(d.initial, 50, 0, 100);
      const decayStr = d.decayEnabled
        ? `，自然回落 decay: { toward: ${clampFiniteInt(d.decayToward, 0, 0, 100)}, rate: ${clampFiniteInt(d.decayRate, 5, 1, 50)} }`
        : '';
      return `「${d.label.trim()}」(initial=${init}${decayStr})`;
    });

  return [
    `请为角色「${form.characterName.trim() || '目标角色'}」生成完整且可直接导入的心理矩阵 JSON：`,
    `- 核心初始数值：情感羁绊(bond)=${bond}，真心信任(trust)=${trust}，心理戒备(guardedness)=${guardedness}，理智防线(sanity)=${sanity}`,
    `- 甜点区（亲密调节器 intimacyFields）初始数值：生理唤起(arousal)=${arousal}，心理接纳度(acceptance)=${acceptance}，体力耐受(stamina)=${stamina}`,
    `- 情绪变化幅度（控制各维度单轮 maxDelta 涨落上限）：${deltaHint[form.volatility] ?? deltaHint.steady}`,
    decayLines.length > 0 && `- 指定自然回落（每轮未触发显式更新时自动回归）：${decayLines.join('；')}`,
    customLines.length > 0 && `- 用户自定义维度（请写入 numericFields 并配置合理的英文 snake_case key、maxDelta 与联动规则）：${customLines.join('；')}`,
    form.intimacyPreferences.trim() && `- 亲密偏好（写入 staticProfile.preferences，并配套 1~2 条 intimacyActive == true 的 stressRules 驱动亲密期输出）：${form.intimacyPreferences.trim()}`,
    form.coreWound.trim() && `- 核心创伤与深层恐惧：${form.coreWound.trim()}`,
    form.hardLimits.trim() && `- 绝不触碰的行为底线：${form.hardLimits.trim()}`,
    form.turningPoints.trim() && `- 关键剧情转折、关系进阶条件与补充行为规则：${form.turningPoints.trim()}`,
    '请严格输出合法的 JSON（放在 ```json 代码块中，schemaVersion 为 "3.1"），综合上述维度、偏好与回落速率，补全静态档案、剧情标记、关系阶梯与应激行为规则。',
  ]
    .filter(Boolean)
    .join('\n');
}

export function validateWorkshopCharacterBundle(
  rawInput: unknown,
): WorkshopValidationResult<WorkshopCharacterBundleDraft> {
  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    try {
      parsed = JSON.parse(rawInput);
    } catch (e) {
      return {
        ok: false,
        kind: 'character',
        summary: 'JSON 语法解析失败',
        errors: [e instanceof Error ? e.message : String(e)],
        warnings: [],
      };
    }
  }
  const obj = asObject(parsed);
  if (!obj) {
    return { ok: false, kind: 'character', summary: '根节点必须是 JSON 对象', errors: ['期望对象 {}'], warnings: [] };
  }
  const charRaw = asObject(obj.character) ?? obj;
  const charRes = validateWorkshopAsset('character', charRaw);
  if (!charRes.ok || !charRes.normalized) {
    return { ok: false, kind: 'character', summary: charRes.summary, errors: charRes.errors, warnings: charRes.warnings };
  }
  const wbRaw = asObject(obj.worldbook ?? obj.worldBook);
  let worldBook: WorkshopWorldBookDraft | undefined;
  const warnings = [...charRes.warnings];
  if (wbRaw) {
    const wbRes = validateWorkshopAsset('worldbook', wbRaw);
    if (!wbRes.ok || !wbRes.normalized) {
      return {
        ok: false,
        kind: 'character',
        summary: '绑定事实世界书校验未通过',
        errors: wbRes.errors,
        warnings: [...warnings, ...wbRes.warnings],
      };
    }
    worldBook = wbRes.normalized as WorkshopWorldBookDraft;
    warnings.push(...wbRes.warnings);
  }
  const character = charRes.normalized as CardDraft;
  const summary = worldBook
    ? `人物「${character.name}」+ 事实世界书「${worldBook.title}」（${worldBook.entries.length} 条）`
    : charRes.summary;
  return { ok: true, kind: 'character', normalized: { character, worldBook }, summary, errors: [], warnings };
}

export const DEFAULT_CHARACTER_DRAFT_TEMPLATE = [
  '姓名-',
  '身份-',
  '外观-',
  '性格-',
  '语言与行事作风-',
  '与{{user}}的关系-',
  '特殊偏好-',
  '详细背景故事-',
].join('\n');

export function extractNameHintFromDraft(text: string): string {
  const m = text.match(/^(?:[\s#>*\-•]|\*\*)*(?:姓名|名字|角色名)(?:\*\*)?\s*[-：:]\s*(.+)$/m);
  if (!m?.[1]) return '';
  return m[1]
    .replace(/\*\*/g, '')
    .trim()
    .replace(/^[\[【(（]|[\]】)）]$/g, '')
    .split(/[（(，,、/]/)[0]
    .trim();
}

export function buildCharacterPolishSystemPrompt(): string {
  return [
    '你是「暮间剧场（Gloaming）」的资深角色策划与文学润色编辑。',
    '用户会提供一份人物设定初稿（可能很简略，也可能较完整）。你的任务是在严格忠实用户核心意图、人设基调、与 {{user}} 的关系及特殊偏好的前提下，对资料进行补充、润色与细节扩写，产出可直接作为后续制作底本的【人物完整定稿】。',
    '要求：',
    '1. 保留用户所有有效设定，不擅自篡改性格底色、关系定位或偏好方向；严禁对角色进行道德美化、合理化或软化人设棱角，完整保留其原本的锋芒、缺陷与灰度；对空白或简略处进行贴合气质的自然补全。',
    '2. 请直接输出清晰分节的中文定稿正文（不要输出 JSON 或多余寒暄），建议涵盖以下板块：',
    '   - 姓名与身份',
    '   - 外观与可感知细节',
    '   - 性格特质与内在反差',
    '   - 语言与行事作风（含 3~5 组含 {{user}} / {{char}} 的典型对话示例）',
    '   - 与 {{user}} 的关系与互动张力',
    '   - 特殊偏好与隐秘习惯',
    '   - 详细背景故事与关键经历',
    '   - 推荐开篇场景（含具体时间、地点、氛围与第一幕切入画面）',
    '3. 行文具体、有画面感与可扮演性，避免空洞形容词堆砌。',
  ].join('\n');
}

export function buildCharacterPolishUserPrompt(rawInput: string): string {
  return [
    '请基于以下我提供的人物资料进行补充润色与细节扩写，生成更完整的人物定稿（含对话示例、更丰富的背景故事与推荐开篇场景）：',
    '',
    rawInput.trim(),
  ].join('\n');
}

export function buildFinalizedCharacterPrompt(finalDraft: string, characterName?: string): string {
  const anchor = characterName?.trim();
  return [
    '请根据下方【人物定稿】，生成一份可直接导入暮间剧场的【安全版人物卡 JSON】（单人物对象，不要嵌套 worldbook）。',
    ...(anchor ? [`【角色名称锚点】：本角色正式名称为「${anchor}」，请确保 JSON 中的 "name" 严格使用该名称。`] : []),
    '【提炼与文学改写规则（必须严格执行）】：',
    '1. 精炼分工：聚焦角色当下可感知的外貌气质、核心性格、与 {{user}} 的当前关系张力、开场白与示例对话；厚重的历史背景、地点档案与外围人际网留给世界书，避免长篇大论重复堆砌。',
    '2. 含蓄表达：采用克制、典雅、留白的文学化书面措辞，将定稿中过于直白、刺激或赤裸的细节，等价转化为同等含义的隐喻、行为暗示、氛围描写与心理张力，完整保留原有事实与人物关系暗流。',
    '3. 输出单个完整且合法的 JSON 对象，置于 ```json ... ``` 代码块内，字段包括：name, description, personality, scenario, first_mes, mes_example, creator_notes, tags。',
    '',
    '【人物定稿】',
    finalDraft.trim(),
  ].join('\n');
}

export function buildFinalizedWorldBookPrompt(finalDraft: string, characterName?: string): string {
  const anchor = characterName?.trim();
  return [
    '请根据下方【人物定稿】，提取客观事实并生成一份【安全版世界书 JSON】。',
    ...(anchor
      ? [`【角色名称锚点】：本角色正式名称为「${anchor}」，书名 title 请统一命名为「${anchor} · 事实设定集」（或以「${anchor}」开头），词条正文也统一使用该称呼。`]
      : []),
    '【事实抽离与文学改写规则（必须严格执行）】：',
    '1. 职责分工：仅抽离具有长期查阅价值的客观事实档案（如重要地点、所属组织/圈层、过往重大事件、关键信物/习惯、人际关系网与日常背景），拆分为 3~6 条结构清晰的世界书条目，合理分配 always 常驻与 keyword 关键词触发；不要复述人物卡已写的基础外貌与性格总结。',
    '2. 含蓄表达：保持客观、克制、含蓄的档案式文学表述，将定稿中过于直白或刺激的细节等价转化为同义的间接暗示与客观记录，不改变原本的事实脉络。',
    '3. 输出合法 JSON 对象置于 ```json ... ``` 代码块内，格式：{ "title": "角色名 · 事实设定集", "entries": [ ... ] }。',
    '',
    '【人物定稿】',
    finalDraft.trim(),
  ].join('\n');
}

export function buildFinalizedPsychologyPrompt(finalDraft: string, characterName?: string): string {
  const anchor = characterName?.trim();
  return [
    '请根据下方【人物定稿】，深度分析并生成完整且可直接导入的【角色心理矩阵 JSON（schemaVersion: "3.1"）】。',
    ...(anchor
      ? [`【角色名称锚点】：本角色正式名称为「${anchor}」，请将 characterId 设为与「${anchor}」对应的稳定标识（勿使用泛化的 custom_character），并在档案与规则中统一对齐该角色。`]
      : []),
    '【忠实建模规则（必须严格执行）】：',
    '1. 完全忠实于定稿中的人物设定、隐秘诉求与互动偏好，精准、具体、无保留地转化为可执行的心理动力学、特殊行为模式与触发指令。',
    '2. 推导全部 4 个核心维度（bond 情感羁绊、trust 真心信任、guardedness 心理戒备、sanity 理智防线）和 3 个亲密调节维度（arousal 生理唤起、acceptance 心理接纳度、stamina 体力耐受）的推荐初始值与合理 maxDelta / decay。',
    '3. 结合角色特质，额外生成 1~3 个贴合人设的【自定义维度】（写入 numericFields，使用清晰英文 snake_case key 与中文 label，给出推荐初始值、maxDelta 与必要回落）。',
    '4. 生成多条【关系转折阶梯（bondTagProgression.tiers）】与关键剧情标记（flags），并生成多条详尽的【补充应激规则（stressRules）】（包含常规高压/戒备/情绪触发规则以及结合特殊偏好的亲密期行为规则）；每条 stressRules 的 enter 与 exit 之间保留 10~15 的合理回滞差值，并确保常规交互下存在可自然触达的门槛区间。',
    '5. 静态档案 staticProfile（coreWound、coreFear、hardLimits、preferences）：定稿中明确体现或强暗示的内容请详实填写；如果定稿中完全没有提及某一项，该字段请保留为空字符串 ""（切勿编造虚假设定，也不要写入“待填写”字样）。',
    '6. 严格输出单个合法 JSON 对象，置于 ```json ... ``` 代码块内。',
    '',
    '【人物定稿】',
    finalDraft.trim(),
  ].join('\n');
}

export function buildFinalizedStylePackPrompt(finalDraft: string, characterName?: string): string {
  const anchor = characterName?.trim();
  return [
    '请根据下方【人物定稿】，归纳并生成一份无基底独立【风格包 JSON（StylePack）】，用于在预设编辑器中叠加到任意基底预设。',
    ...(anchor
      ? [`【角色名称锚点】：本角色正式名称为「${anchor}」，风格包 name 请统一命名为「${anchor} · 专属风格包」（或明确包含「${anchor}」）。`]
      : []),
    '【编写原则（必须严格执行）】：',
    '1. 完全忠实于用户定稿与角色设定，聚焦该角色独有的语言风格、叙事质感与行为做派，将特点转化为可直接执行的写作指令。',
    '2. 严禁堆砌与基底预设重复的通用扮演套话（如“不要代替用户说话”“保持角色人设一致”“文笔细腻有画面感”等空泛规则），只写该角色专属的句式节奏、用词习惯、口癖、停顿感、微动作与反套路禁区，并尽量配合具体示范句。',
    '3. customBlocks 中至少应清晰归纳以下对人设有直接帮助的核心指令段：',
    '   - 叙事文风与感官氛围（句式节奏、描写重心、留白方式）',
    '   - 人物对话语言风格（明确给出贴合人设的【正面例子】与绝对避免 OOC 的【禁止项】）',
    '   - 人物行事做派与肢体细节（明确给出具体的【正面例子】与【禁止项】）',
    '4. 除上述指定项外，其他对塑造该角色有帮助的补充段落由你结合用户定稿自主决定拆分。',
    '5. 不包含通用叙事基底、模型补丁或场记头开关。输出合法 JSON 置于 ```json ... ``` 代码块内，格式：{ "name": "角色名 · 专属风格包", "description": "...", "customBlocks": [ { "name", "content", "role": "system", "enabled": true, "injectionPosition": 0 } ] }。',
    '',
    '【人物定稿】',
    finalDraft.trim(),
  ].join('\n');
}

const STANDARD_CORE_KEYS = new Set(['bond', 'trust', 'guardedness', 'sanity']);
const STANDARD_INTIMACY_KEYS = new Set(['arousal', 'acceptance', 'stamina']);
const PLACEHOLDER_RE = /^(?:待填写|暂无|无|未提及|未指定|n\/a|none)$/i;

function cleanOptionalProfileText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || PLACEHOLDER_RE.test(trimmed)) return '';
  return trimmed;
}

function inferVolatilityFromCoreConfig(draft: WorkshopPsychologyDraft): PsychologyVolatility {
  const affinityFields = draft.coreConfig.fields.filter(f => f.key === 'bond' || f.key === 'trust');
  const coreFields = affinityFields.length
    ? affinityFields
    : draft.coreConfig.fields.filter(f => STANDARD_CORE_KEYS.has(f.key));
  if (!coreFields.length) return DEFAULT_PSYCHOLOGY_FORM.volatility;
  const avgUp =
    coreFields.reduce((sum, f) => {
      const up = typeof f.maxDelta === 'number' ? f.maxDelta : f.maxDelta?.up ?? 5;
      return sum + up;
    }, 0) / coreFields.length;
  if (avgUp <= 5.5) return 'steady';
  if (avgUp <= 11.5) return 'balanced';
  return 'volatile';
}

function formatTurningPointsFromDraft(draft: WorkshopPsychologyDraft): string {
  const lines: string[] = [];
  const raw = draft.rawV31;
  const bondProg = asObject(raw.bondTagProgression);
  const tiers = Array.isArray(bondProg?.tiers) ? bondProg.tiers : [];
  if (tiers.length > 0) {
    lines.push('【关系转折阶梯】');
    for (const item of tiers) {
      const t = asObject(item);
      if (!t || typeof t.tag !== 'string' || !t.tag.trim()) continue;
      const stage = typeof t.stage === 'number' ? `阶段${t.stage}` : '阶段';
      const hint = typeof t.unlockHint === 'string' && t.unlockHint.trim() ? `（条件：${t.unlockHint.trim()}）` : '';
      const flags = Array.isArray(t.requiredFlags) && t.requiredFlags.length
        ? ` [需标记：${t.requiredFlags.filter((x): x is string => typeof x === 'string').join(', ')}]`
        : '';
      const note = typeof t.note === 'string' && t.note.trim() ? ` — ${t.note.trim()}` : '';
      lines.push(`- ${stage}「${t.tag.trim()}」${hint}${flags}${note}`);
    }
  }
  const flags = draft.coreConfig.flags ?? [];
  if (flags.length > 0) {
    lines.push('【关键剧情标记】');
    for (const f of flags) {
      lines.push(`- ${f.label}（${f.key}）：${f.triggerHint || '由剧情触发'}`);
    }
  }
  const rules = draft.coreConfig.rules ?? [];
  if (rules.length > 0) {
    lines.push('【补充应激规则】');
    for (const r of rules) {
      const cond = `${r.field} ${r.direction === 'above' ? '>=' : '<='} ${r.enter}（退出 ${r.exit}）`;
      lines.push(`- ${r.label}（${cond}）：${r.instruction}`);
    }
  }
  return lines.join('\n');
}

export function psychologyDraftToForm(
  draft: WorkshopPsychologyDraft,
  fallbackCharacterName = '',
): WorkshopPsychologyForm {
  const fieldsByKey = new Map(draft.coreConfig.fields.map(f => [f.key, f]));
  const readInit = (key: WorkshopDecayKey, fallback: number) =>
    clampFiniteInt(fieldsByKey.get(key)?.default, fallback, 0, 100);

  const dimensionDecays: Partial<Record<WorkshopDecayKey, WorkshopDimensionDecay>> = {};
  for (const key of ['bond', 'trust', 'guardedness', 'sanity', 'arousal', 'acceptance', 'stamina'] as WorkshopDecayKey[]) {
    const f = fieldsByKey.get(key);
    if (f?.decay) {
      dimensionDecays[key] = {
        enabled: true,
        toward: clampFiniteInt(f.decay.toward, 0, 0, 100),
        rate: clampFiniteInt(f.decay.rate, 5, 1, 50),
      };
    }
  }

  const customDimensions: WorkshopCustomDimension[] = [];
  for (const f of draft.coreConfig.fields) {
    if (f.kind !== 'number' || f.transient || STANDARD_CORE_KEYS.has(f.key) || STANDARD_INTIMACY_KEYS.has(f.key)) {
      continue;
    }
    customDimensions.push({
      id: f.key,
      label: f.label || f.key,
      initial: clampFiniteInt(f.default, 50, 0, 100),
      decayEnabled: Boolean(f.decay),
      decayToward: clampFiniteInt(f.decay?.toward, 0, 0, 100),
      decayRate: clampFiniteInt(f.decay?.rate, 5, 1, 50),
    });
  }

  const rawProfile = asObject(draft.rawV31.staticProfile);
  const wound = cleanOptionalProfileText(rawProfile?.coreWound ?? draft.coreConfig.profile.coreWound);
  const fear = cleanOptionalProfileText(rawProfile?.coreFear ?? draft.coreConfig.profile.coreFear);
  const combinedWound = wound && fear && wound !== fear
    ? `创伤：${wound}\n恐惧：${fear}`
    : wound || fear;

  const rawCharId = typeof draft.rawV31.characterId === 'string' ? draft.rawV31.characterId.trim() : '';
  const resolvedName =
    cleanOptionalProfileText(fallbackCharacterName) ||
    (draft.coreConfig.characterName && draft.coreConfig.characterName !== '角色' ? draft.coreConfig.characterName.trim() : '') ||
    (rawCharId && rawCharId !== 'custom_character' ? rawCharId : '');

  return {
    characterName: resolvedName,
    bond: readInit('bond', DEFAULT_PSYCHOLOGY_FORM.bond),
    trust: readInit('trust', DEFAULT_PSYCHOLOGY_FORM.trust),
    guardedness: readInit('guardedness', DEFAULT_PSYCHOLOGY_FORM.guardedness),
    sanity: readInit('sanity', DEFAULT_PSYCHOLOGY_FORM.sanity),
    arousal: readInit('arousal', DEFAULT_PSYCHOLOGY_FORM.arousal),
    acceptance: readInit('acceptance', DEFAULT_PSYCHOLOGY_FORM.acceptance),
    stamina: readInit('stamina', DEFAULT_PSYCHOLOGY_FORM.stamina),
    intimacyPreferences: cleanOptionalProfileText(rawProfile?.preferences ?? draft.coreConfig.profile.preferences),
    volatility: inferVolatilityFromCoreConfig(draft),
    coreWound: combinedWound,
    hardLimits: cleanOptionalProfileText(rawProfile?.hardLimits ?? draft.coreConfig.profile.hardLimits),
    turningPoints: formatTurningPointsFromDraft(draft),
    dimensionDecays,
    customDimensions,
  };
}

function toSafeCustomKey(label: string, fallbackIndex: number, used: Set<string>): string {
  const ascii = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  let base = ascii && /^[a-z]/.test(ascii) ? ascii : `custom_dim_${fallbackIndex + 1}`;
  if (STANDARD_CORE_KEYS.has(base) || STANDARD_INTIMACY_KEYS.has(base)) {
    base = `custom_${base}`;
  }
  let candidate = base;
  let seq = 2;
  while (used.has(candidate)) {
    candidate = `${base}_${seq++}`;
  }
  used.add(candidate);
  return candidate;
}

function volatilityMaxDelta(volatility: PsychologyVolatility): {
  coreUp: number;
  coreDown: number;
  defenseUp: number;
  defenseDown: number;
  intimacyUp: number;
  intimacyDown: number;
} {
  if (volatility === 'volatile') {
    return { coreUp: 16, coreDown: 20, defenseUp: 24, defenseDown: 20, intimacyUp: 25, intimacyDown: 22 };
  }
  if (volatility === 'balanced') {
    return { coreUp: 8, coreDown: 12, defenseUp: 16, defenseDown: 14, intimacyUp: 20, intimacyDown: 18 };
  }
  return { coreUp: 4, coreDown: 10, defenseUp: 14, defenseDown: 8, intimacyUp: 18, intimacyDown: 16 };
}

function inferRawVolatility(numericFields: unknown[]): PsychologyVolatility {
  const affinity: number[] = [];
  for (const item of numericFields) {
    const obj = asObject(item);
    if (!obj || (obj.key !== 'bond' && obj.key !== 'trust')) continue;
    const md = obj.maxDelta;
    const up = typeof md === 'number' ? md : asObject(md)?.up;
    if (typeof up === 'number' && Number.isFinite(up)) affinity.push(up);
  }
  if (!affinity.length) return DEFAULT_PSYCHOLOGY_FORM.volatility;
  const avgUp = affinity.reduce((s, v) => s + v, 0) / affinity.length;
  if (avgUp <= 5.5) return 'steady';
  if (avgUp <= 11.5) return 'balanced';
  return 'volatile';
}

/**
 * Deterministically applies structured edits from WorkshopPsychologyForm back into an existing
 * V3.1 psychology JSON without losing flags, bondTagProgression, stressRules, custom maxDelta, or unmanaged dimensions.
 */
export function applyPsychologyFormToV31Json(
  form: WorkshopPsychologyForm,
  baseJson: string,
): string {
  const parsed = JSON.parse(baseJson);
  const root = asObject(parsed);
  if (!root || root.schemaVersion !== '3.1') {
    throw Error('当前心理矩阵草稿格式无效，请先通过工坊助手重新生成。');
  }
  const next = structuredClone(root);
  const existingNumeric = Array.isArray(next.numericFields) ? next.numericFields : [];
  const prevVolatility = inferRawVolatility(existingNumeric);
  const volatilityChanged = form.volatility !== prevVolatility;
  const deltas = volatilityMaxDelta(form.volatility);

  const rawProfile = asObject(next.staticProfile) ?? {};
  const prevWound = cleanOptionalProfileText(rawProfile.coreWound);
  const prevFear = cleanOptionalProfileText(rawProfile.coreFear);
  const woundLines = form.coreWound.trim();
  let nextWound = woundLines;
  let nextFear = prevFear;
  const splitMatch = woundLines.match(/^创伤[：:]\s*([\s\S]*?)\n恐惧[：:]\s*([\s\S]*)$/);
  if (splitMatch) {
    nextWound = splitMatch[1].trim();
    nextFear = splitMatch[2].trim();
  } else if (!woundLines) {
    nextWound = '';
    nextFear = '';
  } else if (!prevWound && prevFear) {
    nextWound = '';
    nextFear = woundLines;
  } else if (prevWound && prevFear) {
    nextFear = '';
  }

  next.staticProfile = {
    ...rawProfile,
    coreWound: nextWound,
    coreFear: nextFear,
    hardLimits: form.hardLimits.trim(),
    preferences: form.intimacyPreferences.trim(),
  };

  const existingByKey = new Map<string, Record<string, unknown>>();
  const preservedUnmanagedNumeric: Record<string, unknown>[] = [];
  for (const item of existingNumeric) {
    const obj = asObject(item);
    if (!obj || typeof obj.key !== 'string') continue;
    existingByKey.set(obj.key, obj);
    if (obj.transient === true || (typeof obj.kind === 'string' && obj.kind !== 'number')) {
      preservedUnmanagedNumeric.push(obj);
    }
  }

  const coreMeta: Array<{ key: WorkshopDecayKey; label: string; isDefense: boolean }> = [
    { key: 'bond', label: '情感羁绊', isDefense: false },
    { key: 'trust', label: '真心信任', isDefense: false },
    { key: 'guardedness', label: '心理戒备', isDefense: true },
    { key: 'sanity', label: '理智防线', isDefense: true },
  ];

  const usedKeys = new Set<string>([
    ...STANDARD_CORE_KEYS,
    ...STANDARD_INTIMACY_KEYS,
    ...preservedUnmanagedNumeric.map(u => String(u.key)),
  ]);
  const updatedNumeric: Record<string, unknown>[] = [];

  for (const cm of coreMeta) {
    const prev = existingByKey.get(cm.key) ?? {
      key: cm.key,
      label: cm.label,
      min: 0,
      max: 100,
      policy: 'auto',
      note: '',
    };
    const decay = form.dimensionDecays?.[cm.key];
    const shouldReplaceDelta = volatilityChanged || prev.maxDelta === undefined;
    const entry: Record<string, unknown> = {
      ...prev,
      key: cm.key,
      label: typeof prev.label === 'string' && prev.label.trim() ? prev.label : cm.label,
      initial: clampFiniteInt(form[cm.key], DEFAULT_PSYCHOLOGY_FORM[cm.key], 0, 100),
      ...(shouldReplaceDelta
        ? {
            maxDelta: {
              up: cm.isDefense ? deltas.defenseUp : deltas.coreUp,
              down: cm.isDefense ? deltas.defenseDown : deltas.coreDown,
            },
          }
        : {}),
    };
    if (decay?.enabled) {
      entry.decay = {
        toward: clampFiniteInt(decay.toward, 0, 0, 100),
        rate: clampFiniteInt(decay.rate, 5, 1, 50),
      };
    } else {
      delete entry.decay;
    }
    updatedNumeric.push(entry);
  }

  form.customDimensions
    .filter(d => d.label.trim())
    .forEach((dim, idx) => {
      const existing = existingByKey.get(dim.id);
      const key =
        existing && typeof existing.key === 'string' && !usedKeys.has(existing.key)
          ? (usedKeys.add(existing.key), existing.key)
          : toSafeCustomKey(dim.label.trim(), idx, usedKeys);
      const shouldReplaceDelta = volatilityChanged || existing?.maxDelta === undefined;
      const entry: Record<string, unknown> = {
        ...(existing ?? { min: 0, max: 100, policy: 'auto', note: '' }),
        key,
        label: dim.label.trim(),
        initial: clampFiniteInt(dim.initial, 50, 0, 100),
        ...(shouldReplaceDelta ? { maxDelta: { up: deltas.coreUp, down: deltas.coreDown } } : {}),
      };
      if (dim.decayEnabled) {
        entry.decay = {
          toward: clampFiniteInt(dim.decayToward, 0, 0, 100),
          rate: clampFiniteInt(dim.decayRate, 5, 1, 50),
        };
      } else {
        delete entry.decay;
      }
      updatedNumeric.push(entry);
    });

  next.numericFields = [...updatedNumeric, ...preservedUnmanagedNumeric];

  const existingIntimacy = asObject(next.intimacyFields) ?? {};
  const nextIntimacy: Record<string, unknown> = { ...existingIntimacy };
  for (const key of ['arousal', 'acceptance', 'stamina'] as const) {
    const prev = asObject(existingIntimacy[key]) ?? { min: 0, max: 100 };
    const decay = form.dimensionDecays?.[key];
    const shouldReplaceDelta = volatilityChanged || prev.maxDelta === undefined;
    const entry: Record<string, unknown> = {
      ...prev,
      initial: clampFiniteInt(form[key], DEFAULT_PSYCHOLOGY_FORM[key], 0, 100),
      min: typeof prev.min === 'number' ? prev.min : 0,
      max: typeof prev.max === 'number' ? prev.max : 100,
      ...(shouldReplaceDelta ? { maxDelta: { up: deltas.intimacyUp, down: deltas.intimacyDown } } : {}),
    };
    if (decay?.enabled) {
      entry.decay = {
        toward: clampFiniteInt(decay.toward, 0, 0, 100),
        rate: clampFiniteInt(decay.rate, 5, 1, 50),
      };
    } else {
      delete entry.decay;
    }
    nextIntimacy[key] = entry;
  }
  next.intimacyFields = nextIntimacy;

  return JSON.stringify(next, null, 2);
}

