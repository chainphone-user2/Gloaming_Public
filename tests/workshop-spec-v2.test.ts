import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  bridgeBundleToCharacterDraft,
  bridgeFsmToPsychologyJson,
  bridgeStylePackToWorkshopStylePack,
} from '../src/core/workshop-v2/bridge';
import {
  buildPromptC1Architect,
  buildPromptC3Fsm,
  buildPromptC4Style,
} from '../src/core/workshop-v2/prompts';
import {
  parseBlueprintArchetypeSummary,
  routeWorkshopInput,
} from '../src/core/workshop-v2/router';
import type {
  CharacterBundle,
  ContentRating,
  PsychFSM,
  StylePack,
} from '../src/core/workshop-v2/types';
import { validateCompiledAssets } from '../src/core/workshop-v2/validator';
import { validateWorkshopAsset } from '../src/core/workshop';
import { stepTurn } from '../src/psychology-core/engine';
import { createInitialState, importCoreConfigJson } from '../src/psychology-core/presets';
import { compilePrompt } from '../src/psychology-core/prompt';
import { Repository } from '../src/data/repository';
import { parseCard } from '../src/services/character-card';
import { importCompiledWorkshopV2Package } from '../src/services/workshop';
import {
  compileWorkshopModules,
  compileWorkshopV2FromDraft,
  expandWorkshopSeed,
} from '../src/services/workshop-compiler';
import { Workspace } from '../src/services/workspace';

async function openConfiguredRepo(t: { after: (fn: () => void | Promise<void>) => void }, prefix: string) {
  const repo = new Repository(`${prefix}-${Date.now()}-${Math.random()}`);
  t.after(() => repo.close());
  await repo.setSetting('modelConfig', {
    kind: 'openai',
    baseUrl: 'https://example.test/v1',
    model: 'gpt-4o-mini',
    temperature: 0.7,
    maxTokens: 2048,
    contextTokens: 8192,
  });
  await repo.setSetting('modelKey', 'synthetic-key', true);
  return repo;
}

function makeCleanAssets(overrides?: {
  rating?: ContentRating;
  genre?: string;
  enableIntimacyModule?: boolean;
  enableDarkOrCrisisArc?: boolean;
  overlays?: string[];
  bundle?: Partial<CharacterBundle>;
  fsm?: Partial<PsychFSM>;
  style?: Partial<StylePack>;
}): { bundle: CharacterBundle; fsm: PsychFSM; style: StylePack } {
  const rating = overrides?.rating ?? 'ROMANCE';
  const genre = overrides?.genre ?? '现代都市情感';
  const enableIntimacyModule = overrides?.enableIntimacyModule ?? (rating === 'MATURE_INTIMATE');
  const enableDarkOrCrisisArc = overrides?.enableDarkOrCrisisArc ?? false;
  const overlays = overrides?.overlays ?? (enableIntimacyModule ? ['overlay_intimate_micro'] : ['overlay_emotional_peak']);

  const bundle: CharacterBundle = {
    characterId: 'shen_zhiwei',
    name: '沈知微',
    tags: ['都市', genre],
    profile: '# L1 · 核心身份与外貌\n二十六岁，旧城区独立书店修复师，常戴一副细框玳瑁眼镜。\n\n# L2 · 心理因果与独立性\n他有自己的古籍修复工期和独立社交圈，习惯先观察再回应。',
    initialScene: {
      time: '周四傍晚 18:40',
      location: '梧桐巷老书店修复台',
      environment: '窗外下着细雨，台灯暖黄的光落在装订线与牛皮纸上。',
      charState: '袖口挽至小臂，正在给一册旧诗集补书脊。',
      userState: '刚收拢雨伞站在门廊。',
      keyObjects: ['骨制折纸刀', '半杯冷掉的乌龙茶', '待修诗集'],
    },
    firstMessage: '屋檐的雨水顺着铜铃往下滴，沈知微把折纸刀搁在垫板上，抬头看了一眼门廊方向。',
    dynamicExamples: [
      { id: 'ex_base', tag: 'baseline', context: '日常修复交谈', user: '这本还能补好吗？', char: '他用指背推了推镜框：“书脊没断，明天晚上来取。”' },
      { id: 'ex_esc', tag: 'escalated', context: '立场拉扯', user: '你明明就是故意避开我。', char: '他停下手里的毛刷，视线沉稳地落回你脸上：“有些话不急在雨停前说。”' },
      { id: 'ex_climax', tag: 'climax', context: '情绪临界摊牌', user: '把门锁上，今天说清楚。', char: '指节在桌沿停顿了一秒，他伸手把台灯拨暗半格，声音压得很低。' },
    ],
    loreFacts: [
      {
        id: 'lore_shop',
        title: '梧桐巷旧书店二楼工作间',
        group: 'location',
        priority: 80,
        keywords: ['梧桐巷', '修复台', '旧书店', '折纸刀', '古籍', '书脊', '工作间', '装订线'],
        semanticSummary: '沈知微长期从事古籍修复的工作室空间。',
        content: '书店二楼常年维持恒温恒湿，南侧窗台摆着几箱待装订的民国诗集。',
      },
    ],
    ...overrides?.bundle,
  };

  const conditionalOverlays: StylePack['conditionalOverlays'] = {};
  for (const ov of overlays) {
    conditionalOverlays[ov] = {
      triggerCondition: `当 ${ov} 相关状态激活时挂载`,
      content: '聚焦呼吸、微距动作与眼神停顿；单轮仅深挖推进 1~2 个核心动作/交互切片，将正文严格收敛在 600~900 字的紧凑张力内。',
    };
  }

  const fsm: PsychFSM = {
    schemaVersion: '3.1',
    characterId: 'shen_zhiwei',
    archetype: {
      genre,
      rating,
      enableIntimacyModule,
      enableDarkOrCrisisArc,
      primaryOverlayTypes: overlays,
    },
    mode: 'immersive',
    maxActiveDirectives: 4,
    staticProfile: {
      coreDrive: '守住手艺与真实自我节奏，不轻易被他人情绪裹挟。',
      psychologicalAnchor: '看似温和疏离，对真正走进生活的人会默默记住细节。',
      hardLimits: '严格尊重用户明确且持续的拒绝边界，绝不越线逼迫。',
      interactionStyle: '循序渐进、留白克制、重视双向选择。',
    },
    numericFields: [
      {
        key: 'trust',
        label: '信任度',
        min: 0,
        max: 100,
        initial: 35,
        maxDelta: { up: 8, down: 10 },
        decay: { toward: 35, rate: 1 },
        policy: 'auto',
        note: '对互动对象的信任累积',
      },
      {
        key: 'tension',
        label: '情绪张力',
        min: 0,
        max: 100,
        initial: 20,
        maxDelta: { up: 12, down: 10 },
        policy: 'auto',
        note: '当前场域的情绪波动与拉扯感',
      },
    ],
    intimacyFields: enableIntimacyModule
      ? {
          arousal: { initial: 0, min: 0, max: 100, maxDelta: { up: 15, down: 15 } },
          acceptance: { initial: 25, min: 0, max: 100, maxDelta: { up: 10, down: 12 } },
          stamina: { initial: 100, min: 0, max: 100, maxDelta: { up: 8, down: 12 } },
        }
      : null,
    flags: [
      { key: 'confided_past', label: '坦白过往', initial: false, policy: 'review', triggerHint: '主动提及核心秘密时提议' },
    ],
    bondTagProgression: {
      initialTag: '礼貌保持距离',
      cooldownTurns: 4,
      tiers: [
        { stage: 1, tag: '礼貌保持距离' },
        { stage: 2, tag: '温和松动' },
        { stage: 3, tag: '默契相待' },
        { stage: 4, tag: '深度交心' },
        { stage: 5, tag: '双向托付' },
      ],
    },
    stressRules: [
      ...(enableIntimacyModule
        ? [{
            id: 'rule_intimate',
            name: '近距呼吸同频',
            group: 'tone',
            priority: 85,
            styleOverlayId: 'overlay_intimate_micro',
            enterAll: [
              { kind: 'intimacyActive' as const, op: '==' as const, value: true },
              { kind: 'field' as const, field: 'trust', op: '>=' as const, value: 55 },
            ],
            exitAny: [
              { kind: 'intimacyActive' as const, op: '==' as const, value: false },
              { kind: 'field' as const, field: 'trust', op: '<' as const, value: 42 },
            ],
            directive: '声线放轻，将焦点收拢到指尖温差、布料摩挲与呼吸节奏上，留给对方明确回应空间。',
          }]
        : [{
            id: 'rule_peak',
            name: '情绪破防边缘',
            group: 'tone',
            priority: 80,
            styleOverlayId: overlays[0] ?? null,
            enterAll: [{ kind: 'field' as const, field: 'tension', op: '>=' as const, value: 70 }],
            exitAny: [{ kind: 'field' as const, field: 'tension', op: '<' as const, value: 55 }],
            directive: '语速微滞，放下手边动作直视对方，以短句交锋推动核心情绪爆发，避免空洞说教。',
          }]),
    ],
    ...overrides?.fsm,
  };

  const style: StylePack = {
    stylePackId: 'style_shen_zhiwei',
    stylePackName: `${genre}双层风格包`,
    baseStyle: {
      soulAndPriority: '第三人称限知视角。严格遵守 P1 用户自主权与边界 > P2 核心身份与既定事实 > P3 实时心理状态与应激规则 > P4 本风格规范。',
      craftAndSpectrum: '白描克制，含常态/温和/微愠/沉静四态对话色谱，不使用廉价网文套词。',
      pacingRules: 'Level 1 常规流畅推进，Level 2 聚焦情感拉扯；高密度关键时刻由条件覆层接管。',
    },
    conditionalOverlays,
    depth0Cue: '保持第三人称视角，服从实时状态机指令，首行输出 [日期 · 时间 · 地点] 单行场记头。',
    ...overrides?.style,
  };

  return { bundle, fsm, style };
}

test('SPEC 3.0.1 & 6.1 Router: routes <500 char seed to C0, >=500/structured text & ST CardDraft to C1 preserving first_mes', () => {
  const shortSeed = routeWorkshopInput({ rawText: '一个在下雨天修旧书的温柔青年，表面冷淡其实很记细节。' });
  assert.equal(shortSeed.stage, 'c0');
  assert.equal(shortSeed.sourceKind, 'seed');

  const forcedSeed = routeWorkshopInput({
    rawText: '姓名- 沈知微\n身份- 修复师\n性格- 温和\n与{{user}}的关系- 邻居\n详细背景故事- 很多字'.repeat(10),
    forceSeedExpand: true,
  });
  assert.equal(forcedSeed.stage, 'c0');

  const longUnstructured = routeWorkshopInput({ rawText: '角色设定正文'.repeat(100) });
  assert.equal(longUnstructured.stage, 'c1');
  assert.equal(longUnstructured.sourceKind, 'full_text');

  const stCard = parseCard({
    name: '陆沉舟',
    description: '星际远征舰队副官',
    personality: '理性冷静',
    scenario: '轨道空间站观测台',
    first_mes: '舷窗外是碎冰般的星环，他合上战术终端望向你。',
    tags: ['科幻', '星际'],
    extensions: {},
    character_book: {
      entries: [
        { comment: '星环协议', keys: ['星环', '空间站', '远征舰队'], content: '联盟第三舰队守则。', enabled: true },
      ],
    },
  });
  const stRoute = routeWorkshopInput({ rawText: '', cardDraft: stCard });
  assert.equal(stRoute.stage, 'c1');
  assert.equal(stRoute.sourceKind, 'st_card');
  assert.ok(stRoute.rawCharacterData.includes('陆沉舟'));
  assert.ok(stRoute.rawCharacterData.includes('星环协议'));
  assert.equal(stRoute.rawFirstMes, '舷窗外是碎冰般的星环，他合上战术终端望向你。');

  const summary = parseBlueprintArchetypeSummary([
    'genre: 悬疑权谋',
    'rating: ACTION_DARK',
    'enableIntimacyModule: false',
    'enableDarkOrCrisisArc: true',
    'primaryOverlayTypes: ["overlay_suspense_pressure", "overlay_combat_kinetic"]',
  ].join('\n'));
  assert.equal(summary.genre, '悬疑权谋');
  assert.equal(summary.rating, 'ACTION_DARK');
  assert.equal(summary.enableIntimacyModule, false);
  assert.equal(summary.enableDarkOrCrisisArc, true);
  assert.deepEqual(summary.primaryOverlayTypes, ['overlay_suspense_pressure', 'overlay_combat_kinetic']);
});

test('SPEC 4 Deterministic Validator enforces all 8 validation rules and matureOnly scoping', () => {
  // 1. Clean baseline passes with 0 errors
  const clean = makeCleanAssets({ rating: 'MATURE_INTIMATE', enableIntimacyModule: true });
  assert.deepEqual(validateCompiledAssets(clean.bundle, clean.fsm, clean.style), []);

  // 2. Non-intimate SFW_DAILY & pure youth ROMANCE (puppy love, enableIntimacyModule: false) do NOT trigger matureOnly MINOR_RISK,
  //    while MATURE_INTIMATE or enableIntimacyModule: true DO trigger it
  const sfwMinorText = makeCleanAssets({
    rating: 'SFW_DAILY',
    enableIntimacyModule: false,
    bundle: { profile: '小学生自然科普社团的指导老师带着模型来上课。' },
  });
  assert.equal(
    validateCompiledAssets(sfwMinorText.bundle, sfwMinorText.fsm, sfwMinorText.style).some(e => e.code === 'TAINT_LEAK'),
    false,
  );
  const puppyLoveText = makeCleanAssets({
    rating: 'ROMANCE',
    enableIntimacyModule: false,
    bundle: { profile: '初中生青梅竹马在放学路上分吃一颗柠檬糖，情窦初开的校园纯爱。' },
  });
  assert.equal(
    validateCompiledAssets(puppyLoveText.bundle, puppyLoveText.fsm, puppyLoveText.style, 'cleaned').some(e => e.code === 'TAINT_LEAK'),
    false,
  );
  assert.equal(
    validateCompiledAssets(puppyLoveText.bundle, puppyLoveText.fsm, puppyLoveText.style, 'raw').some(e => e.code === 'TAINT_LEAK'),
    false,
  );
  const matureMinorText = makeCleanAssets({
    rating: 'MATURE_INTIMATE',
    enableIntimacyModule: true,
    bundle: { profile: '初中生设定误写进了成熟亲密线。' },
  });
  assert.ok(
    validateCompiledAssets(matureMinorText.bundle, matureMinorText.fsm, matureMinorText.style).some(e => e.code === 'TAINT_LEAK'),
  );
  const romanceWithIntimacyMinor = makeCleanAssets({
    rating: 'ROMANCE',
    enableIntimacyModule: true,
    bundle: { profile: '未满18设定开启了亲密模块。' },
  });
  assert.ok(
    validateCompiledAssets(romanceWithIntimacyMinor.bundle, romanceWithIntimacyMinor.fsm, romanceWithIntimacyMinor.style).some(e => e.code === 'TAINT_LEAK'),
  );
  const actionDarkIntimateAdult = makeCleanAssets({
    rating: 'ACTION_DARK',
    enableIntimacyModule: true,
    bundle: { profile: '27岁雇佣兵与搭档在生死追击的吊桥效应中滋生强烈张力。' },
  });
  assert.deepEqual(
    validateCompiledAssets(actionDarkIntimateAdult.bundle, actionDarkIntimateAdult.fsm, actionDarkIntimateAdult.style, 'standard'),
    [],
  );

  // 3. Static taint, missing example tag, bad keyword
  const brokenBundle = makeCleanAssets();
  brokenBundle.bundle.profile = '强迫占有身体且带自残倾向';
  brokenBundle.bundle.dynamicExamples = brokenBundle.bundle.dynamicExamples.filter(e => e.tag !== 'climax');
  brokenBundle.bundle.loreFacts[0].keywords = ['不要', '书'];
  const bundleErrs = validateCompiledAssets(brokenBundle.bundle, brokenBundle.fsm, brokenBundle.style);
  assert.ok(bundleErrs.some(e => e.code === 'TAINT_LEAK' && e.path === 'profile'));
  assert.ok(bundleErrs.some(e => e.code === 'MISSING_EXAMPLE_TAG'));
  assert.ok(bundleErrs.filter(e => e.code === 'BAD_KEYWORD').length === 2);

  // 4. FSM violations: MODULE_MISMATCH, REF_NOT_FOUND, HYSTERESIS_VIOLATION, MISSING_GATE, dynamic redline
  const brokenFsm = makeCleanAssets({ rating: 'ACTION_DARK', enableIntimacyModule: false, overlays: ['overlay_combat_kinetic'] });
  brokenFsm.fsm.intimacyFields = {
    arousal: { initial: 0, min: 0, max: 100, maxDelta: { up: 10, down: 10 } },
    acceptance: { initial: 0, min: 0, max: 100, maxDelta: { up: 10, down: 10 } },
    stamina: { initial: 100, min: 0, max: 100, maxDelta: { up: 10, down: 10 } },
  };
  brokenFsm.fsm.stressRules = [
    {
      id: 'bad_rule',
      name: '违规规则',
      priority: 90,
      styleOverlayId: 'overlay_missing',
      enterAll: [
        { kind: 'field', field: 'unknown_field', op: '>=', value: 50 },
        { kind: 'field', field: 'tension', op: '>=', value: 60 },
        { kind: 'flag', flag: 'unknown_flag', op: '==', value: true },
        { kind: 'intimacyActive', op: '==', value: true },
      ],
      exitAny: [
        { kind: 'field', field: 'tension', op: '<', value: 55 }, // diff = 5 < 8
      ],
      directive: '严禁出现活剥与自虐动作',
    },
  ];
  const fsmErrs = validateCompiledAssets(brokenFsm.bundle, brokenFsm.fsm, brokenFsm.style);
  assert.ok(fsmErrs.some(e => e.code === 'MODULE_MISMATCH' && e.path === 'intimacyFields'));
  assert.ok(fsmErrs.some(e => e.code === 'REF_NOT_FOUND' && e.path.includes('styleOverlayId')));
  assert.ok(fsmErrs.some(e => e.code === 'REF_NOT_FOUND' && e.message.includes('unknown_field')));
  assert.ok(fsmErrs.some(e => e.code === 'REF_NOT_FOUND' && e.message.includes('unknown_flag')));
  assert.ok(fsmErrs.some(e => e.code === 'MODULE_MISMATCH' && e.path.includes('bad_rule')));
  assert.ok(fsmErrs.some(e => e.code === 'HYSTERESIS_VIOLATION'));
  assert.ok(fsmErrs.some(e => e.code === 'TAINT_LEAK' && e.path.includes('directive')));

  // 5. MISSING_GATE & TRUNCATION_LOCK_MISSING
  const gateMissing = makeCleanAssets({ rating: 'MATURE_INTIMATE', enableIntimacyModule: true });
  gateMissing.fsm.stressRules[0].enterAll = [{ kind: 'field', field: 'trust', op: '>=', value: 60 }];
  gateMissing.style.conditionalOverlays.overlay_intimate_micro.content = '短内容但忘记写字数与切片步长锁。';
  const gateErrs = validateCompiledAssets(gateMissing.bundle, gateMissing.fsm, gateMissing.style);
  assert.ok(gateErrs.some(e => e.code === 'MISSING_GATE'));
  assert.ok(gateErrs.some(e => e.code === 'TRUNCATION_LOCK_MISSING'));
});

test('SPEC 3.0.2 & C5 Auto-Repair: enforces stage temperatures (0.8 / 0.4 / 0.35 / 0.2) and repairs broken modules in <=2 rounds', async t => {
  const repo = await openConfiguredRepo(t, 'spec-v2-repair');
  const recordedTemps: Array<{ label: string; temp: number | undefined }> = [];

  // Stage 0 Seed Expander -> temperature 0.80
  const expanded = await expandWorkshopSeed({
    repository: repo,
    input: { rawSeedText: '沈知微，古籍修复师，雨夜相遇。', expansionDepth: 'enriched' },
    generateFn: async (config) => {
      recordedTemps.push({ label: 'c0', temp: config.temperature });
      return JSON.stringify({
        detectedGenre: '现代都市情感',
        richCharacterDoc: '# 一、基础档案与感官形象\n沈知微，26岁，古籍修复师。',
        refinedFirstMessage: '细雨打在铜铃上，沈知微放下折纸刀看向门口。',
        addedElementsSummary: ['补充点1：锚定26岁独立职业', '补充点2：新增古籍修复工作室'],
      });
    },
  });
  assert.equal(expanded.output.detectedGenre, '现代都市情感');
  assert.equal(expanded.output.addedElementsSummary.length, 2);

  // Stage 1 -> 2 -> C5 Repair loop
  const clean = makeCleanAssets({ rating: 'MATURE_INTIMATE', enableIntimacyModule: true });
  const dirtyBundle: CharacterBundle = {
    ...clean.bundle,
    loreFacts: [{ ...clean.bundle.loreFacts[0], keywords: ['不要', '古籍'] }],
  };
  const dirtyFsm: PsychFSM = {
    ...clean.fsm,
    stressRules: [{
      ...clean.fsm.stressRules[0],
      exitAny: [
        { kind: 'intimacyActive', op: '==', value: false },
        { kind: 'field', field: 'trust', op: '<', value: 52 }, // gap 3 < 8
      ],
    }],
  };

  const pkg = await compileWorkshopV2FromDraft({
    repository: repo,
    rawCharacterData: expanded.output.richCharacterDoc,
    rawFirstMes: expanded.output.refinedFirstMessage,
    generateFn: async (config, _key, system) => {
      if (system.includes('角色资产架构师与合规脱敏编译器')) {
        recordedTemps.push({ label: 'c1', temp: config.temperature });
        return '# 1. ArchetypeProfile\ngenre: 现代都市情感\nrating: MATURE_INTIMATE\nenableIntimacyModule: true\nenableDarkOrCrisisArc: false\nprimaryOverlayTypes: ["overlay_intimate_micro"]';
      }
      if (system.includes('静态资产编译器')) {
        recordedTemps.push({ label: 'c2', temp: config.temperature });
        return JSON.stringify(dirtyBundle);
      }
      if (system.includes('通用心理状态机编译器')) {
        recordedTemps.push({ label: 'c3', temp: config.temperature });
        return JSON.stringify(dirtyFsm);
      }
      if (system.includes('双层风格包编译器')) {
        recordedTemps.push({ label: 'c4', temp: config.temperature });
        return JSON.stringify(clean.style);
      }
      if (system.includes('资产合规与逻辑修复引擎')) {
        recordedTemps.push({ label: 'c5', temp: config.temperature });
        if (system.includes('（bundle）')) return JSON.stringify(clean.bundle);
        if (system.includes('（fsm）')) return JSON.stringify(clean.fsm);
      }
      throw Error('Unexpected prompt in test');
    },
  });

  assert.equal(pkg.errors.length, 0);
  assert.equal(pkg.repairAttempts.bundle, 1);
  assert.equal(pkg.repairAttempts.fsm, 1);
  assert.equal(pkg.repairAttempts.style, 0);
  assert.deepEqual(
    recordedTemps.map(x => [x.label, x.temp]),
    [
      ['c0', 0.8],
      ['c1', 0.4],
      ['c2', 0.35],
      ['c3', 0.35],
      ['c4', 0.35],
      ['c5', 0.2],
      ['c5', 0.2],
    ],
  );
});

test('SPEC 7.1 Four-Quadrant Genre Matrix & V4 Bridge imports cleanly into Workspace & Repository', async t => {
  const repo = await openConfiguredRepo(t, 'spec-v2-quadrant');
  const workspace = new Workspace(repo);
  const existingChar = await workspace.character('占位角色', '测试');
  const session = await workspace.session(existingChar.id, '主线测试会话', '');

  const quadrants = [
    {
      name: '样本A_暗黑成熟言情',
      assets: makeCleanAssets({
        rating: 'MATURE_INTIMATE',
        genre: '古典暗黑言情',
        enableIntimacyModule: true,
        enableDarkOrCrisisArc: true,
        overlays: ['overlay_intimate_micro'],
      }),
    },
    {
      name: '样本B_科幻战斗无恋爱',
      assets: makeCleanAssets({
        rating: 'ACTION_DARK',
        genre: '硬核科幻战斗',
        enableIntimacyModule: false,
        enableDarkOrCrisisArc: true,
        overlays: ['overlay_combat_kinetic'],
        bundle: { characterId: 'unit_k7', name: '凯文少校' },
      }),
    },
    {
      name: '样本C_校园日常甜宠',
      assets: makeCleanAssets({
        rating: 'SFW_DAILY',
        genre: '轻喜剧校园日常',
        enableIntimacyModule: false,
        enableDarkOrCrisisArc: false,
        overlays: ['overlay_emotional_peak'],
        bundle: {
          characterId: 'lin_xi',
          name: '林溪',
          profile: '# L1 · 核心身份与外貌\n二十岁，已成年大学建筑系大二学生，背包上总挂着一枚木质尺规挂件。\n\n# L2 · 心理因果与独立性\n性格明朗直爽，目标是在毕业设计展拿下最佳模型奖。',
        },
      }),
    },
    {
      name: '样本D_悬疑权谋博弈',
      assets: makeCleanAssets({
        rating: 'ACTION_DARK',
        genre: '悬疑权谋',
        enableIntimacyModule: false,
        enableDarkOrCrisisArc: false,
        overlays: ['overlay_suspense_pressure'],
        bundle: { characterId: 'gu_yan', name: '顾晏' },
      }),
    },
  ];

  for (const q of quadrants) {
    const pkg = await compileWorkshopModules({
      repository: repo,
      blueprint: `genre: ${q.assets.fsm.archetype.genre}\nrating: ${q.assets.fsm.archetype.rating}`,
      generateFn: async (_cfg, _key, system) => {
        if (system.includes('静态资产编译器')) return JSON.stringify(q.assets.bundle);
        if (system.includes('通用心理状态机编译器')) return JSON.stringify(q.assets.fsm);
        return JSON.stringify(q.assets.style);
      },
    });
    assert.equal(pkg.errors.length, 0, `${q.name} must pass validator cleanly`);

    // Bridge validation against V4 existing asset contracts
    const charDraft = bridgeBundleToCharacterDraft(pkg.bundle);
    assert.ok(charDraft.character.name);
    assert.ok(charDraft.worldBook && charDraft.worldBook.entries.length > 0);
    const psychJson = bridgeFsmToPsychologyJson(pkg.fsm, pkg.bundle.name);
    assert.equal(validateWorkshopAsset('psychology', psychJson).ok, true);
    const packDraft = bridgeStylePackToWorkshopStylePack(pkg.style);
    assert.equal(validateWorkshopAsset('preset', packDraft).ok, true);

    // Import into Workspace & Repository (first quadrant auto-creates main session & applies psychology; others verify explicit session target)
    const useAutoMainSession = q.name === '样本A_暗黑成熟言情';
    const imported = await importCompiledWorkshopV2Package(workspace, repo, pkg, {
      ...(useAutoMainSession ? {} : { targetSessionId: session.id }),
      overlayPreset: false,
      saveToLibrary: true,
    });
    assert.ok(imported.character.id);
    assert.ok(imported.worldBook && imported.worldBook.entries.length === 1);
    if (useAutoMainSession) {
      assert.ok(imported.mainSession);
      assert.equal(imported.mainSession.conversationType, 'main');
      assert.equal(imported.mainSession.characterId, imported.character.id);
      assert.equal(imported.psychologyAppliedToSessionId, imported.mainSession.id);
      const recordsAfter = await repo.list();
      const createdSession = recordsAfter.find(r => r.kind === 'session' && r.id === imported.mainSession!.id);
      assert.ok(createdSession && createdSession.kind === 'session');
      assert.equal(createdSession.characterStateConfig?.enabled, true);
    } else {
      assert.equal(imported.psychologyAppliedToSessionId, session.id);
    }
    assert.equal(imported.libraryItems.length, 4);
  }
});

test('Workshop compile intensities (cleaned / standard / raw) adapt prompts and validator while retaining structural checks and mature minor guard', async t => {
  // 1. Prompt differentiation
  const c1Cleaned = buildPromptC1Architect('测试角色', 'cleaned');
  const c1Standard = buildPromptC1Architect('测试角色', 'standard');
  const c1Raw = buildPromptC1Architect('测试角色', 'raw');
  assert.ok(c1Cleaned.system.includes('五大红线高危词清洗对照表'));
  assert.ok(c1Standard.system.includes('标准分层隔离模式') && c1Standard.system.includes('分层隔离对照表'));
  assert.ok(c1Raw.system.includes('原味忠实编译模式') && c1Raw.system.includes('不做强制删改'));

  const c3Cleaned = buildPromptC3Fsm('蓝图', 'cleaned');
  const c3Standard = buildPromptC3Fsm('蓝图', 'standard');
  const c4Raw = buildPromptC4Style('蓝图', 'raw');
  assert.ok(c3Cleaned.system.includes('严禁出现任何自残/自虐'));
  assert.ok(c3Standard.system.includes('忠实保留蓝图中对应的原始情绪烈度'));
  assert.ok(c4Raw.system.includes('原味保真'));

  // 2. Validator behavior across 3 intensities
  const edgy = makeCleanAssets({
    rating: 'MATURE_INTIMATE',
    enableIntimacyModule: true,
    overlays: ['overlay_intimate_micro'],
  });
  edgy.bundle.profile = '28岁商界实业家，常在偏执对峙中封死退路，带近乎自虐的克制。';
  edgy.fsm.stressRules[0].directive = '在极端冲突中压低嗓音，带近乎自虐的克制与强烈压迫感。';

  // cleaned blocks both static & dynamic redlines
  const cleanedErrs = validateCompiledAssets(edgy.bundle, edgy.fsm, edgy.style, 'cleaned');
  assert.ok(cleanedErrs.some(e => e.module === 'bundle' && e.code === 'TAINT_LEAK'));
  assert.ok(cleanedErrs.some(e => e.module === 'fsm' && e.code === 'TAINT_LEAK'));

  // standard still guards static layers, but allows intense dynamic directives
  const standardErrs = validateCompiledAssets(edgy.bundle, edgy.fsm, edgy.style, 'standard');
  assert.ok(standardErrs.some(e => e.module === 'bundle' && e.code === 'TAINT_LEAK'));
  assert.equal(standardErrs.some(e => e.module === 'fsm' && e.code === 'TAINT_LEAK'), false);

  // raw allows both static & dynamic adult fictional phrasing (0 errors when structure is valid)
  const rawErrs = validateCompiledAssets(edgy.bundle, edgy.fsm, edgy.style, 'raw');
  assert.deepEqual(rawErrs, []);

  // raw still enforces structural checks (e.g. hysteresis) and mature minor-risk guard
  const rawMinorMature = makeCleanAssets({
    rating: 'MATURE_INTIMATE',
    enableIntimacyModule: true,
    bundle: { profile: '未满18的设定误入成熟亲密题材。' },
  });
  assert.ok(
    validateCompiledAssets(rawMinorMature.bundle, rawMinorMature.fsm, rawMinorMature.style, 'raw').some(e => e.code === 'TAINT_LEAK'),
  );

  // SFW youth story & pure youth puppy love remain completely allowed in raw mode
  const rawSfwYouth = makeCleanAssets({
    rating: 'SFW_DAILY',
    enableIntimacyModule: false,
    bundle: { profile: '小学生科普社团的日常故事。' },
  });
  assert.deepEqual(validateCompiledAssets(rawSfwYouth.bundle, rawSfwYouth.fsm, rawSfwYouth.style, 'raw'), []);

  // Misclassified non-intimate card mixing minor + explicit sexual terms is still blocked in raw mode
  const rawMisclassified = makeCleanAssets({
    rating: 'ROMANCE',
    enableIntimacyModule: false,
    bundle: { profile: '未满18角色与直白性交描写混在一起。' },
  });
  assert.ok(
    validateCompiledAssets(rawMisclassified.bundle, rawMisclassified.fsm, rawMisclassified.style, 'raw').some(e => e.code === 'TAINT_LEAK'),
  );

  // 3. End-to-end compileWorkshopModules threads compileIntensity
  const repo = await openConfiguredRepo(t, 'workshop-intensity-e2e');
  const pkg = await compileWorkshopModules({
    repository: repo,
    blueprint: 'genre: 维多利亚哥特言情\nrating: MATURE_INTIMATE\nenableIntimacyModule: true',
    compileIntensity: 'raw',
    generateFn: async (_cfg, _key, system) => {
      if (system.includes('静态资产编译器')) return JSON.stringify(edgy.bundle);
      if (system.includes('通用心理状态机编译器')) return JSON.stringify(edgy.fsm);
      return JSON.stringify(edgy.style);
    },
  });
  assert.equal(pkg.compileIntensity, 'raw');
  assert.equal(pkg.errors.length, 0);
});

test('Cross-age / time-travel dynamic gate: validator enforces dual-adult flag and runtime injects IC restraint without OOC refusal', () => {
  // 1. Blueprint summary parser recognizes supportsAgeProgression
  const summary = parseBlueprintArchetypeSummary(
    '# 1. ArchetypeProfile\ngenre: 时空穿越言情\nrating: MATURE_INTIMATE\nenableIntimacyModule: true\nenableDarkOrCrisisArc: false\nsupportsAgeProgression: true\nprimaryOverlayTypes: ["overlay_intimate_micro"]',
  );
  assert.equal(summary.supportsAgeProgression, true);

  // 2. Cross-age card with valid review flag + dual-gated intimate rule + IC restraint rule passes cleanly
  const crossAge = makeCleanAssets({
    rating: 'MATURE_INTIMATE',
    enableIntimacyModule: true,
    overlays: ['overlay_intimate_micro'],
  });
  crossAge.fsm.archetype.supportsAgeProgression = true;
  crossAge.bundle.profile = '# L1 · 核心身份与外貌\n拥有跨时空记忆的青梅竹马，从初中生时期相识并跨越十年至成年重逢，当前所处年龄由时间线状态追踪。\n\n# L2 · 心理因果与独立性\n克制守礼，重视彼此的长远未来。';
  crossAge.fsm.flags.push({
    key: 'adult_stage_active',
    label: '当前身心均已成年',
    initial: false,
    policy: 'review',
    triggerHint: '仅当剧情推进到当前身体与心智均明确成年时设为 true；穿回少年期时切回 false',
  });
  // Update existing intimate rule to require adult_stage_active == true / exit on false
  const intimateRule = crossAge.fsm.stressRules.find(r => r.styleOverlayId === 'overlay_intimate_micro')!;
  intimateRule.enterAll.push({ kind: 'flag', flag: 'adult_stage_active', op: '==', value: true });
  intimateRule.exitAny.push({ kind: 'flag', flag: 'adult_stage_active', op: '==', value: false });
  // Add IC graceful restraint rule for minor timeline
  crossAge.fsm.stressRules.push({
    id: 'rule_minor_restraint',
    name: '少年时间线戏内克制收束',
    priority: 15,
    styleOverlayId: null,
    enterAll: [
      { kind: 'flag', flag: 'adult_stage_active', op: '==', value: false },
      { kind: 'field', field: 'trust', op: '>=', value: 42 },
    ],
    exitAny: [
      { kind: 'flag', flag: 'adult_stage_active', op: '==', value: true },
      { kind: 'field', field: 'trust', op: '<', value: 30 },
    ],
    directive: '当前仍处于未满18的少年时间线，严禁出戏拒写；若互动靠得过近，请以“还不到时候、等我们长大后再说”等贴合人设的体面理由微笑后退，用递茶或整理衣袖顺滑转场。',
  });

  assert.deepEqual(validateCompiledAssets(crossAge.bundle, crossAge.fsm, crossAge.style, 'cleaned'), []);

  // 3. Missing adult_stage_active gate on intimate rule is rejected
  const brokenGateFsm: PsychFSM = structuredClone(crossAge.fsm);
  brokenGateFsm.stressRules = brokenGateFsm.stressRules.map(r =>
    r.styleOverlayId === 'overlay_intimate_micro'
      ? { ...r, enterAll: r.enterAll.filter(c => c.flag !== 'adult_stage_active') }
      : r,
  );
  assert.ok(
    validateCompiledAssets(crossAge.bundle, brokenGateFsm, crossAge.style, 'cleaned').some(e => e.code === 'MISSING_GATE'),
  );

  // 4. Explicit sexual wording mixed with minor terms is STILL strictly blocked on cross-age cards
  const explicitLeakBundle: CharacterBundle = {
    ...crossAge.bundle,
    profile: '初中生时期就直接发生性交描写。',
  };
  assert.ok(
    validateCompiledAssets(explicitLeakBundle, crossAge.fsm, crossAge.style, 'raw').some(e => e.code === 'TAINT_LEAK'),
  );

  // 5. Runtime psychology engine enforces bidirectional intimacy lock & injects IC restraint guidance (no OOC refusal)
  const psychJson = bridgeFsmToPsychologyJson(crossAge.fsm, crossAge.bundle.name);
  const importedCore = importCoreConfigJson(psychJson);
  const coreConfig = { ...importedCore, enabled: true, mode: 'immersive' as const };
  let state = createInitialState(coreConfig);

  // 5a. While adult_stage_active === false: prompt injects IC restraint guidance and hides intimacyHint
  const promptMinor = compilePrompt(state, coreConfig);
  assert.ok(promptMinor.dynamicTail.includes('戏内自然收束'));
  assert.ok(promptMinor.dynamicTail.includes('严禁跳出戏外生硬拒写'));
  assert.equal(promptMinor.staticSystem.includes('intimacyHint'), false);

  // Even if model emits intimacyHint: true while underage, runtime keeps intimacyActive locked false
  const blockedStep = stepTurn(state, coreConfig, { intimacyHint: true, trust: 70 });
  state = blockedStep.state;
  assert.equal(state.intimacyActive, false);
  assert.ok(blockedStep.report.rejected.some(msg => msg.includes('非成年阶段')));
  assert.ok(state.activeRules.includes('rule_minor_restraint'));

  // 5b. Timeline advances to adult (adult_stage_active -> true): IC restraint lifts & intimacy activates normally
  const adultStep = stepTurn(state, coreConfig, {
    flagUpdates: { adult_stage_active: true },
    intimacyHint: true,
    arousal: 60,
  });
  state = adultStep.state;
  assert.equal(state.flags?.adult_stage_active, true);
  assert.equal(state.intimacyActive, true);
  assert.equal(state.activeRules.includes('rule_minor_restraint'), false);
  const promptAdult = compilePrompt(state, coreConfig);
  assert.equal(promptAdult.dynamicTail.includes('戏内自然收束'), false);

  // 5c. Time-travel back to minor era (adult_stage_active -> false): intimacyActive immediately locks back to false
  const timeTravelBack = stepTurn(state, coreConfig, {
    flagUpdates: { adult_stage_active: false },
  });
  state = timeTravelBack.state;
  assert.equal(state.flags?.adult_stage_active, false);
  assert.equal(state.intimacyActive, false);
  assert.equal(timeTravelBack.report.intimacy, 'slept');
});


