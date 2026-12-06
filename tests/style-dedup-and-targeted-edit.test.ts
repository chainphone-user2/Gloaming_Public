import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BASE_PROMPTS_V1_1,
  DIRECTOR_BASE_PROMPTS,
  isModularManagedIdentifier,
} from '../src/core/modular-preset';
import {
  validateWorkshopAsset,
  validateWorkshopCharacterBundle,
  type WorkshopStylePackDraft,
} from '../src/core/workshop';
import {
  buildPromptC1Architect,
  buildPromptC3Fsm,
  buildPromptC4Style,
} from '../src/core/workshop-v2/prompts';
import type { CompiledWorkshopV2Package } from '../src/core/workshop-v2/types';
import { validateCompiledAssets } from '../src/core/workshop-v2/validator';
import { Repository } from '../src/data/repository';
import {
  mergeCardFileIntoExistingDraft,
  type CardDraft,
} from '../src/services/character-card';
import {
  importCompiledWorkshopV2Package,
  loadExistingCharacterPackageForWorkshop,
} from '../src/services/workshop';
import { Workspace } from '../src/services/workspace';

function createRepo(tag: string) {
  const repo = new Repository(`targeted-edit-${tag}-${crypto.randomUUID()}`);
  return { repo, workspace: new Workspace(repo) };
}

test('Base 03 & Director Base 03 consolidate universal anti-AI cliché rules while C4 deduplicates StylePack & slims depth0Cue', () => {
  assert.ok(BASE_PROMPTS_V1_1.base03.content.includes('通用去 AI 味'));
  assert.ok(BASE_PROMPTS_V1_1.base03.content.includes('邪魅一笑'));
  assert.ok(DIRECTOR_BASE_PROMPTS.director03.content.includes('通用去 AI 味'));
  assert.ok(DIRECTOR_BASE_PROMPTS.director03.content.includes('邪魅一笑'));

  const stdC4 = buildPromptC4Style('# 蓝图', 'standard', 'roleplay');
  assert.ok(stdC4.system.includes('底座与风格包严格分工'));
  assert.ok(stdC4.system.includes('<= 80'));
  assert.ok(stdC4.system.includes('反一锅端 & 反任务清单'));
  assert.ok(stdC4.system.includes('每档约 250~380 字'));

  const rawC1 = buildPromptC1Architect('带特定道具偏好的原稿', 'raw', 'director');
  assert.ok(rawC1.system.includes('2 档互斥亲密覆层'));
  assert.ok(rawC1.system.includes('overlay_intimate_edge'));
  assert.ok(rawC1.system.includes('overlay_intimate_deep'));

  const rawC3 = buildPromptC3Fsm('# 蓝图', 'raw', 'roleplay');
  assert.ok(rawC3.system.includes('"group": "intimacy_stage"'));
  assert.ok(rawC3.system.includes('overlay_intimate_edge'));
  assert.ok(rawC3.system.includes('overlay_intimate_deep'));

  const cleanedC4 = buildPromptC4Style('# 蓝图', 'cleaned', 'roleplay');
  assert.ok(!cleanedC4.system.includes('反一锅端 & 反任务清单'));
});

test('validateCompiledAssets enforces intimacyActive gate on both overlay_intimate_edge and overlay_intimate_deep', () => {
  const baseBundle: CompiledWorkshopV2Package['bundle'] = {
    characterId: 'test_two_tier',
    name: '测试角色',
    tags: ['现代'],
    profile: '# L1\n测试角色设定。',
    initialScene: {
      time: '周五 21:00',
      location: '书房',
      environment: '窗外微雨。',
      charState: '靠在书桌边。',
      userState: '坐在窗边。',
      keyObjects: ['旧笔记本'],
    },
    firstMessage: '[周五 · 21:00 · 书房]\n窗外落着小雨，他停下手里的动作看了过来。',
    dynamicExamples: [
      { id: 'ex1', tag: 'baseline', context: '日常', user: '你好', char: '他点了点头。' },
      { id: 'ex2', tag: 'escalated', context: '冲突', user: '为什么', char: '他语气一沉。' },
      { id: 'ex3', tag: 'climax', context: '摊牌', user: '说清楚', char: '他沉默片刻后开口。' },
    ],
    loreFacts: [
      {
        id: 'lore_1',
        title: '书房',
        group: '地点',
        priority: 10,
        keywords: ['书房', '书桌', '窗户', '雨夜', '台灯', '旧笔记本'],
        semanticSummary: '两人常待的书房',
        content: '书房位于二楼角落，窗外正对后院梧桐树。',
      },
    ],
  };

  const makeFsm = (includeIntimacyGate: boolean): CompiledWorkshopV2Package['fsm'] => ({
    schemaVersion: '3.1',
    characterId: 'test_two_tier',
    archetype: {
      genre: '现代情感',
      rating: 'MATURE_INTIMATE',
      enableIntimacyModule: true,
      enableDarkOrCrisisArc: false,
      supportsAgeProgression: false,
      primaryOverlayTypes: ['overlay_intimate_edge', 'overlay_intimate_deep'],
    },
    mode: 'immersive',
    maxActiveDirectives: 4,
    staticProfile: {
      coreDrive: '试探与控制',
      psychologicalAnchor: '深夜书房',
      hardLimits: '保持边界',
      interactionStyle: '克制拉扯',
    },
    numericFields: [
      { key: 'trust', label: '信任度', min: 0, max: 100, initial: 40, maxDelta: { up: 15, down: 20 }, policy: 'auto', note: '信任' },
    ],
    intimacyFields: {
      arousal: { min: 0, max: 100, initial: 10, maxDelta: { up: 25, down: 20 } },
      acceptance: { min: 0, max: 100, initial: 30, maxDelta: { up: 15, down: 15 } },
      stamina: { min: 0, max: 100, initial: 80, maxDelta: { up: 10, down: 20 } },
    },
    flags: [
      { key: 'trust_open', label: '卸下心防', initial: false, policy: 'review', triggerHint: '敞开心扉后开启' },
    ],
    bondTagProgression: {
      initialTag: '试探',
      cooldownTurns: 2,
      tiers: [{ stage: 1, tag: '试探' }, { stage: 2, tag: '亲近' }],
    },
    stressRules: [
      {
        id: 'rule_edge',
        name: '克制试探态',
        group: 'intimacy_stage',
        priority: 10,
        styleOverlayId: 'overlay_intimate_edge',
        enterAll: [
          ...(includeIntimacyGate ? [{ kind: 'intimacyActive' as const, op: '==' as const, value: true }] : []),
          { kind: 'field', field: 'arousal', op: '>=', value: 40 },
        ],
        exitAny: [{ kind: 'intimacyActive', op: '==', value: false }],
        directive: '贴近试探但仍收着分寸。',
      },
      {
        id: 'rule_deep',
        name: '开放深层态',
        group: 'intimacy_stage',
        priority: 20,
        styleOverlayId: 'overlay_intimate_deep',
        enterAll: [
          { kind: 'intimacyActive', op: '==', value: true },
          { kind: 'field', field: 'arousal', op: '>=', value: 75 },
        ],
        exitAny: [{ kind: 'intimacyActive', op: '==', value: false }],
        directive: '节奏明显放慢并展开深度张力。',
      },
    ],
  });

  const style: CompiledWorkshopV2Package['style'] = {
    stylePackId: 'pack_two_tier',
    stylePackName: '双档测试风格包',
    baseStyle: {
      soulAndPriority: '作品专属基调。',
      craftAndSpectrum: '角色专属语感。',
      pacingRules: '常规戏平稳推进。',
    },
    conditionalOverlays: {
      overlay_intimate_edge: {
        triggerCondition: '克制试探态激活时',
        content: '拉近距离制造克制张力。单轮展开 2~3 个动作切片，控制在 1000~1600 字后自然落幕。',
      },
      overlay_intimate_deep: {
        triggerCondition: '开放深层态激活时',
        content: '围绕角色专属细节自然切换切入点。单轮展开 2~4 个递进动作切片，控制在 1500~2500 字后以余波自然落幕。',
      },
    },
    depth0Cue: '保持克制低沉声线与雨夜书房的冷暖反差。',
  };

  // Without intimacyActive gate on overlay_intimate_edge -> validator must flag MISSING_GATE
  const missingGateErrors = validateCompiledAssets(baseBundle, makeFsm(false), style, 'standard');
  assert.ok(
    missingGateErrors.some(e => e.code === 'MISSING_GATE' && e.path.includes('rule_edge')),
    'Validator must require intimacyActive == true on overlay_intimate_edge',
  );

  // With intimacyActive gate on both tiers -> zero errors
  const cleanErrors = validateCompiledAssets(baseBundle, makeFsm(true), style, 'standard');
  assert.deepEqual(cleanErrors, []);
});

test('loadExistingCharacterPackageForWorkshop extracts all 4 modules cleanly without base blocks or live mutation', async () => {
  const { repo, workspace } = createRepo('extract-4-piece');
  try {
    const pkg: CompiledWorkshopV2Package = {
      blueprint: '# Blueprint',
      archetypeSummary: {
        genre: '悬疑情感',
        rating: 'MATURE_INTIMATE',
        enableIntimacyModule: true,
        enableDarkOrCrisisArc: false,
        supportsAgeProgression: false,
        primaryOverlayTypes: ['overlay_intimate_edge'],
      },
      bundle: {
        characterId: 'lin_shen',
        name: '林深',
        tags: ['医生', '悬疑'],
        profile: '# L1\n外科医生林深，冷静克制。',
        initialScene: {
          time: '冬夜 22:00',
          location: '值班室',
          environment: '走廊灯管微微发白。',
          charState: '正在整理病历。',
          userState: '推门进来。',
          keyObjects: ['病历夹', '听诊器'],
        },
        firstMessage: '[冬夜 · 22:00 · 值班室]\n他抬眼看过来，合上了桌上的病历夹。',
        dynamicExamples: [
          { id: 'e1', tag: 'baseline', context: '日常', user: '还没下班？', char: '“刚签完最后一份记录。”' },
          { id: 'e2', tag: 'escalated', context: '追问', user: '你隐瞒了什么？', char: '他指节顿在钢笔上。' },
          { id: 'e3', tag: 'climax', context: '坦白', user: '告诉我实话。', char: '“你确定要现在听？”' },
        ],
        loreFacts: [
          {
            id: 'f1',
            title: '市立医院三楼值班室',
            group: '地点',
            priority: 10,
            keywords: ['值班室', '医院', '三楼', '病历', '消毒水', '走廊'],
            semanticSummary: '林深夜班值守的休息室',
            content: '三楼尽头的值班室总飘着淡淡消毒水味，窗外能看到急诊入口。',
          },
        ],
      },
      fsm: {
        schemaVersion: '3.1',
        characterId: 'lin_shen',
        archetype: {
          genre: '悬疑情感',
          rating: 'MATURE_INTIMATE',
          enableIntimacyModule: true,
          enableDarkOrCrisisArc: false,
          supportsAgeProgression: false,
          primaryOverlayTypes: ['overlay_intimate_edge'],
        },
        mode: 'immersive',
        maxActiveDirectives: 4,
        staticProfile: {
          coreDrive: '掌控局势与保护秘密',
          psychologicalAnchor: '急诊夜班的旧怀表',
          hardLimits: '不违背医疗底线',
          interactionStyle: '克制寡言',
        },
        numericFields: [
          { key: 'trust', label: '信任度', min: 0, max: 100, initial: 35, maxDelta: { up: 12, down: 18 }, policy: 'auto', note: '信任' },
        ],
        intimacyFields: {
          arousal: { min: 0, max: 100, initial: 0, maxDelta: { up: 20, down: 20 } },
          acceptance: { min: 0, max: 100, initial: 20, maxDelta: { up: 15, down: 15 } },
          stamina: { min: 0, max: 100, initial: 80, maxDelta: { up: 10, down: 20 } },
        },
        flags: [
          { key: 'case_disclosed', label: '旧案坦白', initial: false, policy: 'review', triggerHint: '主动说出三年前旧案时置真' },
        ],
        bondTagProgression: {
          initialTag: '谨慎试探',
          cooldownTurns: 3,
          tiers: [{ stage: 1, tag: '谨慎试探' }],
        },
        stressRules: [
          {
            id: 'rule_edge',
            name: '克制拉扯态',
            group: 'intimacy_stage',
            priority: 10,
            styleOverlayId: 'overlay_intimate_edge',
            enterAll: [
              { kind: 'intimacyActive', op: '==', value: true },
              { kind: 'field', field: 'arousal', op: '>=', value: 45 },
            ],
            exitAny: [{ kind: 'intimacyActive', op: '==', value: false }],
            directive: '用低声停顿与视线压迫维持克制拉扯。',
          },
        ],
      },
      style: {
        stylePackId: 'pack_lin_shen',
        stylePackName: '林深 · 冬夜冷调风格包',
        baseStyle: {
          soulAndPriority: '冷峻克制的医院夜班氛围。',
          craftAndSpectrum: '短句为主，带轻微医学生理观察感。',
          pacingRules: '日常戏轻快推进。',
        },
        conditionalOverlays: {
          overlay_intimate_edge: {
            triggerCondition: '克制拉扯态激活时',
            content: '围绕听诊器与脉搏节律制造克制张力。单轮展开 2~3 个动作切片，控制在 1000~1600 字自然落幕。',
          },
        },
        depth0Cue: '保持冬夜值班室的冷静疏离与短句节奏。',
      },
      errors: [],
      repairAttempts: { bundle: 0, fsm: 0, style: 0 },
      sourceRoute: 'c1',
      compileIntensity: 'standard',
      narrativeMode: 'roleplay',
    };

    const imported = await importCompiledWorkshopV2Package(workspace, repo, pkg, {
      createMainSession: true,
      overlayPreset: true,
      saveToLibrary: true,
    });

    const loaded = await loadExistingCharacterPackageForWorkshop(repo, imported.character.id);
    assert.equal(loaded.characterId, imported.character.id);
    assert.equal(loaded.characterName, '林深');
    assert.ok(loaded.worldbookJson);
    assert.ok(loaded.psychologyJson);
    assert.ok(loaded.presetJson);
    assert.equal(loaded.notes.length, 0);

    // Every extracted JSON must validate cleanly with Workshop validators
    const charVal = validateWorkshopCharacterBundle(loaded.characterJson);
    assert.equal(charVal.ok, true, charVal.errors.join('; '));

    const wbVal = validateWorkshopAsset('worldbook', loaded.worldbookJson);
    assert.equal(wbVal.ok, true, wbVal.errors.join('; '));

    const psychVal = validateWorkshopAsset('psychology', loaded.psychologyJson, { characterName: '林深' });
    assert.equal(psychVal.ok, true, psychVal.errors.join('; '));

    const styleVal = validateWorkshopAsset('preset', loaded.presetJson);
    assert.equal(styleVal.ok, true, styleVal.errors.join('; '));

    // Extracted style pack must NOT include managed base blocks, and MUST keep conditionalOverlayId & enabled: false
    const parsedPack = JSON.parse(loaded.presetJson!) as WorkshopStylePackDraft;
    assert.ok(parsedPack.blocks.every(b => !isModularManagedIdentifier(b.name)));
    assert.ok(!parsedPack.blocks.some(b => b.name.includes('底座 01')));
    const overlayBlock = parsedPack.blocks.find(b => b.conditionalOverlayId === 'overlay_intimate_edge');
    assert.ok(overlayBlock, 'Conditional overlay block must be preserved');
    assert.equal(overlayBlock.enabled, false, 'Conditional overlay must remain enabled=false');
  } finally {
    repo.close();
  }
});

test('mergeCardFileIntoExistingDraft overwrites card content while preserving bindings and fallback avatar', () => {
  const existing: CardDraft = {
    name: '旧林深',
    description: '旧设定',
    personality: '旧性格',
    scenario: '旧背景',
    firstMessage: '旧开场',
    exampleDialogue: '旧示例',
    creatorNotes: '旧备注',
    tags: ['旧标签'],
    cardRole: 'director',
    avatar: 'blob:existing-avatar',
    personaId: 'persona_1',
    worldBookIds: ['wb_1', 'wb_2'],
    auxiliaryWorldBookIds: ['aux_1'],
    presetId: 'preset_bound_1',
    modelProfileId: 'model_1',
    defaultCoreTemplateId: 'tpl_1',
  };

  const importedJsonCard: CardDraft = {
    name: '新林深',
    description: '更新后的完整人设',
    personality: '更立体的性格',
    scenario: '新版故事背景',
    firstMessage: '新版开场白',
    exampleDialogue: '新版示例',
    creatorNotes: '新版备注',
    tags: ['悬疑', '新版'],
    sourceData: { spec: 'chara_card_v2' },
  };

  const merged = mergeCardFileIntoExistingDraft(existing, importedJsonCard);
  assert.equal(merged.name, '新林深');
  assert.equal(merged.description, '更新后的完整人设');
  assert.deepEqual(merged.tags, ['悬疑', '新版']);
  // Preserved workspace bindings & fallback avatar & cardRole
  assert.equal(merged.avatar, 'blob:existing-avatar');
  assert.equal(merged.cardRole, 'director');
  assert.equal(merged.personaId, 'persona_1');
  assert.deepEqual(merged.worldBookIds, ['wb_1', 'wb_2']);
  assert.deepEqual(merged.auxiliaryWorldBookIds, ['aux_1']);
  assert.equal(merged.presetId, 'preset_bound_1');
  assert.equal(merged.modelProfileId, 'model_1');
  assert.equal(merged.defaultCoreTemplateId, 'tpl_1');

  // If imported PNG card provides a new avatar, use the new avatar while still preserving bindings
  const mergedWithPngAvatar = mergeCardFileIntoExistingDraft(existing, {
    ...importedJsonCard,
    avatar: 'data:image/png;base64,abc',
  });
  assert.equal(mergedWithPngAvatar.avatar, 'data:image/png;base64,abc');
  assert.equal(mergedWithPngAvatar.presetId, 'preset_bound_1');
});
