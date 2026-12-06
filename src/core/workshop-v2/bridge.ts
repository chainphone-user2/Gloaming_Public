import {
  validateWorkshopAsset,
  validateWorkshopCharacterBundle,
  type WorkshopCharacterBundleDraft,
  type WorkshopStylePackBlock,
  type WorkshopStylePackDraft,
  type WorkshopWorldBookDraft,
  type WorkshopWorldEntryDraft,
} from '../workshop';
import type {
  CharacterBundle,
  PsychFSM,
  StylePack,
} from './types';

function formatInitialSceneText(scene: CharacterBundle['initialScene']): string {
  if (!scene) return '';
  const parts = [
    scene.time ? `时间：${scene.time}` : '',
    scene.location ? `地点：${scene.location}` : '',
    scene.environment ? `环境：${scene.environment}` : '',
    scene.charState ? `角色状态：${scene.charState}` : '',
    scene.userState ? `交互对象状态：${scene.userState}` : '',
    Array.isArray(scene.keyObjects) && scene.keyObjects.length > 0
      ? `关键物件：${scene.keyObjects.join('、')}`
      : '',
  ].filter(Boolean);
  return parts.join('\n');
}

function formatDynamicExamplesText(examples: CharacterBundle['dynamicExamples']): string {
  if (!Array.isArray(examples) || examples.length === 0) return '';
  return examples
    .map(ex => [
      `<START>`,
      `[${ex.tag}] ${ex.context}`.trim(),
      `{{user}}: ${ex.user}`,
      `{{char}}: ${ex.char}`,
    ].join('\n'))
    .join('\n\n');
}

/** 将 SPEC v2.0 `loreFacts` 无损桥接为 V4 现有 `WorkshopWorldBookDraft` */
export function bridgeLoreFactsToWorldBook(bundle: CharacterBundle): WorkshopWorldBookDraft | undefined {
  const facts = Array.isArray(bundle.loreFacts) ? bundle.loreFacts : [];
  if (facts.length === 0) return undefined;
  const entries: WorkshopWorldEntryDraft[] = facts.map(fact => ({
    title: fact.title.trim() || fact.id || '背景事实',
    content: fact.content.trim(),
    category: 'setting',
    mode: 'keyword',
    keywords: Array.isArray(fact.keywords)
      ? fact.keywords.map(k => k.trim()).filter(Boolean)
      : [],
    ...(fact.group?.trim() ? { group: fact.group.trim() } : {}),
    placement: 'before',
    priority: typeof fact.priority === 'number' && Number.isFinite(fact.priority) ? fact.priority : 50,
    enabled: true,
  }));
  return {
    title: `${bundle.name.trim() || '角色'} · 纯事实知识库`,
    entries,
  };
}

/** 将 SPEC v2.0 `CharacterBundle` 桥接为 V4 现有角色+世界书绑定包 */
export function bridgeBundleToCharacterDraft(bundle: CharacterBundle): WorkshopCharacterBundleDraft {
  const worldBook = bridgeLoreFactsToWorldBook(bundle);
  const rawBundle = {
    character: {
      name: bundle.name.trim() || '未命名角色',
      description: bundle.profile.trim(),
      personality: '',
      scenario: formatInitialSceneText(bundle.initialScene),
      first_mes: bundle.firstMessage.trim(),
      mes_example: formatDynamicExamplesText(bundle.dynamicExamples),
      creator_notes: `SPEC v2.0 原生编译资产 (${bundle.characterId})`,
      tags: Array.isArray(bundle.tags) ? bundle.tags.filter(Boolean) : [],
    },
    ...(worldBook ? { worldbook: worldBook } : {}),
  };
  const checked = validateWorkshopCharacterBundle(rawBundle);
  if (checked.ok && checked.normalized) return checked.normalized;
  return {
    character: {
      name: rawBundle.character.name,
      description: rawBundle.character.description,
      personality: '',
      scenario: rawBundle.character.scenario,
      firstMessage: rawBundle.character.first_mes,
      exampleDialogue: rawBundle.character.mes_example,
      creatorNotes: rawBundle.character.creator_notes,
      tags: rawBundle.character.tags,
    },
    ...(worldBook ? { worldBook } : {}),
  };
}

/**
 * 将 SPEC v2.0 `PsychFSM` 桥接为 V4 `importCoreConfigJson` 可直接落库的 Schema 3.1 JSON。
 * 保留 SPEC 原生字段同时映射 `staticProfile` 兼容键，确保第一期立即可进现有聊天室运行。
 */
export function bridgeFsmToPsychologyJson(
  fsm: PsychFSM,
  characterName: string,
): Record<string, unknown> {
  const staticProfile = {
    coreDrive: fsm.staticProfile?.coreDrive ?? '',
    psychologicalAnchor: fsm.staticProfile?.psychologicalAnchor ?? '',
    hardLimits: fsm.staticProfile?.hardLimits ?? '',
    interactionStyle: fsm.staticProfile?.interactionStyle ?? '',
    // V4 psychology-core StaticProfile 兼容投影键
    coreWound: fsm.staticProfile?.psychologicalAnchor ?? '',
    coreFear: fsm.staticProfile?.coreDrive ?? '',
    preferences: fsm.staticProfile?.interactionStyle ?? '',
  };

  const payload: Record<string, unknown> = {
    ...fsm,
    characterName: characterName.trim() || fsm.characterId || '角色',
    staticProfile,
  };
  const checked = validateWorkshopAsset('psychology', payload, { characterName });
  if (!checked.ok) {
    throw Error(`心理状态机桥接失败：${checked.errors.join('；')}`);
  }
  return payload;
}

/**
 * 将 SPEC v2.0 `StylePack`（常驻洁净层 + 按需条件覆层 + depth0Cue）
 * 无损桥接为 V4 现有无基底独立图层 `WorkshopStylePackDraft`。
 */
export function bridgeStylePackToWorkshopStylePack(style: StylePack): WorkshopStylePackDraft {
  const blocks: WorkshopStylePackBlock[] = [
    {
      name: '核心基调与冲突优先级（Soul & Priority）',
      content: style.baseStyle?.soulAndPriority?.trim() ?? '',
      role: 'system',
      enabled: true,
      injectionPosition: 0,
    },
    {
      name: '常态叙事与对话色谱（Craft & Spectrum）',
      content: style.baseStyle?.craftAndSpectrum?.trim() ?? '',
      role: 'system',
      enabled: true,
      injectionPosition: 0,
    },
    {
      name: '弹性节奏规则（Pacing Rules）',
      content: style.baseStyle?.pacingRules?.trim() ?? '',
      role: 'system',
      enabled: true,
      injectionPosition: 0,
    },
  ];

  // 条件覆层默认以关闭状态保存，保留 conditionalOverlayId 元数据：运行时随心理状态机 styleOverlayId 自动按需挂载，亦可手动勾选常开
  for (const [overlayId, overlay] of Object.entries(style.conditionalOverlays ?? {})) {
    blocks.push({
      name: `条件覆层 · ${overlayId}`,
      content: `【触发条件：${overlay.triggerCondition}】\n${overlay.content}`.trim(),
      role: 'system',
      enabled: false,
      injectionPosition: 1,
      injectionDepth: 0,
      conditionalOverlayId: overlayId,
    });
  }

  if (style.depth0Cue?.trim()) {
    blocks.push({
      name: 'Depth 0 极简尾部锚点',
      content: style.depth0Cue.trim(),
      role: 'system',
      enabled: true,
      injectionPosition: 1,
      injectionDepth: 0,
    });
  }

  const rawDraft = {
    kind: 'stylePack' as const,
    name: style.stylePackName?.trim() || style.stylePackId || 'SPEC v2.0 风格包',
    description: `SPEC v2.0 双层风格包（常驻层洁净，含 ${Object.keys(style.conditionalOverlays ?? {}).length} 个按需条件覆层）`,
    blocks: blocks.filter(b => b.content.length > 0),
  };
  const checked = validateWorkshopAsset('preset', rawDraft);
  if (checked.ok && checked.normalized) {
    return checked.normalized as WorkshopStylePackDraft;
  }
  return rawDraft;
}
