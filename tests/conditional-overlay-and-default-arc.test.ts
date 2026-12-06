import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildModularPreset } from '../src/core/modular-preset';
import type { Character, Session } from '../src/core/models';
import {
  overlayStylePackOntoPreset,
  resolveBlockConditionalOverlayId,
  validateWorkshopStylePack,
} from '../src/core/workshop';
import { bridgeStylePackToWorkshopStylePack } from '../src/core/workshop-v2/bridge';
import type { StylePack } from '../src/core/workshop-v2/types';
import { Repository } from '../src/data/repository';
import {
  compilePrompt,
  createInitialState,
  importCoreConfigJson,
  normalizeCoreConfig,
  stepTurn,
} from '../src/psychology-core';
import { emptyArc } from '../src/services/arc/state';
import { ensureBuiltinCharacterPacksSeeded } from '../src/services/builtin-packs';
import { createGroupSession } from '../src/services/group-chat';
import { createConversation } from '../src/services/memory/conversations';
import { saveSessionCore } from '../src/services/psychology/core-adapter';
import { prepareContext } from '../src/services/request-context';
import { exportSTPreset, importSTPreset } from '../src/services/st-preset';
import { planWorkshopMainSessionRecord } from '../src/services/workshop';
import { Workspace } from '../src/services/workspace';

function createRepo(tag: string) {
  const repo = new Repository(`overlay-arc-${tag}-${crypto.randomUUID()}`);
  return { repo, workspace: new Workspace(repo) };
}

test('psychology-core preserves styleOverlayId and emits activeOverlayIds only while rule is active', () => {
  const rawV31 = {
    schemaVersion: '3.1',
    characterId: 'test_dom',
    mode: 'immersive',
    staticProfile: {
      coreWound: 'fear of losing control',
      coreFear: 'betrayal',
      hardLimits: 'never break consent',
      preferences: 'measured pacing',
    },
    numericFields: [
      { key: 'tension', label: '张力', min: 0, max: 100, initial: 40, maxDelta: { up: 40, down: 40 }, policy: 'auto' },
    ],
    stressRules: [
      {
        id: 'high_tension_mode',
        label: '高压掌控态',
        field: 'tension',
        direction: 'above',
        enter: 70,
        exit: 50,
        priority: 10,
        enabled: true,
        styleOverlayId: 'overlay_intimate_micro',
        instruction: '进入高压掌控行为模式。',
      },
    ],
  };

  const imported = importCoreConfigJson(rawV31, '测试角色');
  assert.equal(imported.rules[0].styleOverlayId, 'overlay_intimate_micro');

  const normalized = normalizeCoreConfig(imported, '测试角色');
  assert.equal(normalized.rules[0].styleOverlayId, 'overlay_intimate_micro');

  const init = createInitialState(normalized);
  const idleCompiled = compilePrompt(init, normalized);
  assert.deepEqual(idleCompiled.activeOverlayIds, []);

  // Push tension above enter=70 -> rule activates and emits overlay ID
  const entered = stepTurn(init, normalized, {
    tension: 75,
    emotion: '专注',
    monologue: '时机已到',
  });
  assert.ok(entered.state.activeRules.includes('high_tension_mode'));
  const activeCompiled = compilePrompt(entered.state, normalized);
  assert.deepEqual(activeCompiled.activeOverlayIds, ['overlay_intimate_micro']);

  // Drop tension below exit=50 -> rule exits and clears overlay ID
  const exited = stepTurn(entered.state, normalized, {
    tension: 40,
    emotion: '平静',
    monologue: '退回常态',
  });
  assert.ok(!exited.state.activeRules.includes('high_tension_mode'));
  const afterExitCompiled = compilePrompt(exited.state, normalized);
  assert.deepEqual(afterExitCompiled.activeOverlayIds, []);
});

test('validateWorkshopStylePack accepts raw V2 StylePack JSON and preserves conditionalOverlayId through overlay & ST round-trip', () => {
  const rawV2Style: StylePack = {
    stylePackId: 'pack_sebastian',
    stylePackName: '雨夜白描风格包',
    baseStyle: {
      soulAndPriority: '保持克制冷静的叙事重心。',
      craftAndSpectrum: '短句白描，避免堆砌形容词。',
      pacingRules: '日常流畅推进，冲突时放慢镜头。',
    },
    conditionalOverlays: {
      overlay_intimate_micro: {
        triggerCondition: '当高压掌控态激活时',
        content: '切换为感官微距镜头：聚焦温差、呼吸频率与指节压力。',
      },
    },
    depth0Cue: '结尾留出明确动作或对白钩子。',
  };

  const validated = validateWorkshopStylePack(rawV2Style);
  assert.equal(validated.ok, true);
  assert.ok(validated.normalized);
  const overlayBlock = validated.normalized.blocks.find(b => b.conditionalOverlayId === 'overlay_intimate_micro');
  assert.ok(overlayBlock, 'direct V2 StylePack validation should create conditionalOverlay block with conditionalOverlayId');
  assert.equal(overlayBlock.enabled, false);
  assert.equal(overlayBlock.injectionPosition, 1);
  assert.equal(overlayBlock.injectionDepth, 0);

  // Bridge also emits conditionalOverlayId
  const bridged = bridgeStylePackToWorkshopStylePack(rawV2Style);
  const bridgedOverlay = bridged.blocks.find(b => b.conditionalOverlayId === 'overlay_intimate_micro');
  assert.ok(bridgedOverlay);
  assert.equal(bridgedOverlay.enabled, false);

  // Overlay onto preset & round-trip through ST export/import
  const basePreset = buildModularPreset({}, '测试基底');
  const { preset } = overlayStylePackOntoPreset(basePreset, validated.normalized);
  const presetOverlay = preset.blocks.find(b => b.conditionalOverlayId === 'overlay_intimate_micro');
  assert.ok(presetOverlay);
  assert.equal(presetOverlay.enabled, false);

  const stJson = exportSTPreset(preset);
  const reimported = importSTPreset(stJson, 'roundtrip.json');
  const roundTripped = reimported.blocks.find(b => b.conditionalOverlayId === 'overlay_intimate_micro');
  assert.ok(roundTripped, 'ST export/import should preserve conditionalOverlayId');
  assert.equal(roundTripped.enabled, false);

  // Backward-compatible legacy name parsing (blocks imported before conditionalOverlayId existed)
  assert.equal(
    resolveBlockConditionalOverlayId({ name: '条件覆层 · overlay_intimate_micro' }),
    'overlay_intimate_micro',
  );
  assert.equal(
    resolveBlockConditionalOverlayId({ name: '条件覆层：overlay_crisis' }),
    'overlay_crisis',
  );
  assert.equal(resolveBlockConditionalOverlayId({ name: '普通风格段落' }), undefined);
});

test('prepareContext auto-mounts conditionalOverlays (explicit & legacy) only when stress rule is active, without mutating preset', async () => {
  const { repo, workspace } = createRepo('runtime-mount');
  try {
    const actor = await workspace.createCharacter({
      name: '塞巴斯蒂安',
      description: '住在地下室的程序员。',
      personality: '冷淡克制。',
      scenario: '雨夜木屋。',
      firstMessage: '外面在下雨。',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
    });
    const session = await createConversation(repo, actor.id, '主线', '雨夜木屋', { type: 'main' });

    const coreConfig = importCoreConfigJson(
      {
        schemaVersion: '3.1',
        characterId: 'sebastian',
        mode: 'immersive',
        staticProfile: { coreWound: '疏离', coreFear: '失控', hardLimits: '不越界', preferences: '节奏控制' },
        numericFields: [
          { key: 'control', label: '掌控欲', min: 0, max: 100, initial: 40, maxDelta: { up: 50, down: 50 }, policy: 'auto' },
        ],
        stressRules: [
          {
            id: 'rule_micro',
            label: '微距掌控',
            field: 'control',
            direction: 'above',
            enter: 70,
            exit: 50,
            priority: 10,
            enabled: true,
            styleOverlayId: 'overlay_intimate_micro',
            instruction: '启用微距掌控指令。',
          },
          {
            id: 'rule_legacy',
            label: '旧版命名覆层',
            field: 'control',
            direction: 'above',
            enter: 70,
            exit: 50,
            priority: 9,
            enabled: true,
            styleOverlayId: 'overlay_legacy_name',
            instruction: '启用旧版覆层指令。',
          },
        ],
      },
      actor.name,
    );

    const idleSession = await saveSessionCore(repo, session.id, coreConfig);

    const basePreset = buildModularPreset({}, '测试预设');
    const packResult = validateWorkshopStylePack({
      name: '混合测试风格包',
      blocks: [
        {
          name: '条件覆层 · overlay_intimate_micro',
          content: '【MICRO_OVERLAY_TOKEN】聚焦感官微距细节。',
          role: 'system',
          enabled: false,
          injectionPosition: 1,
          injectionDepth: 0,
          conditionalOverlayId: 'overlay_intimate_micro',
        },
        {
          name: '条件覆层 · overlay_legacy_name',
          content: '【LEGACY_OVERLAY_TOKEN】旧版无字段命名覆层。',
          role: 'system',
          enabled: false,
          injectionPosition: 1,
          injectionDepth: 0,
        },
      ],
    });
    assert.equal(packResult.ok, true);
    const { preset } = overlayStylePackOntoPreset(basePreset, packResult.normalized!);
    // Deliberately strip conditionalOverlayId on the legacy block to simulate pre-upgrade imported presets
    const legacyBlock = preset.blocks.find(b => b.name.includes('overlay_legacy_name'))!;
    delete legacyBlock.conditionalOverlayId;

    const recordsIdle = await repo.list();
    const turns = [{ role: 'user' as const, text: '你好' }];

    // 1. Rule inactive -> neither overlay injected
    const idleCtx = await prepareContext(repo, actor, idleSession, preset, recordsIdle, turns);
    const idleAllText = [idleCtx.system, ...idleCtx.turns.map(t => t.text)].join('\n');
    assert.ok(!idleAllText.includes('MICRO_OVERLAY_TOKEN'));
    assert.ok(!idleAllText.includes('LEGACY_OVERLAY_TOKEN'));

    // 2. Activate both rules -> both explicit and legacy overlays auto-mount without mutating preset
    const highState = {
      ...idleSession.characterState!,
      values: { ...idleSession.characterState!.values, control: 85 },
    };
    const activeSession = await saveSessionCore(repo, session.id, coreConfig, highState);
    const recordsActive = await repo.list();

    const activeCtx = await prepareContext(repo, actor, activeSession, preset, recordsActive, turns);
    const activeAllText = [activeCtx.system, ...activeCtx.turns.map(t => t.text)].join('\n');
    assert.ok(activeAllText.includes('MICRO_OVERLAY_TOKEN'), 'explicit conditionalOverlayId block should auto-mount');
    assert.ok(activeAllText.includes('LEGACY_OVERLAY_TOKEN'), 'legacy name-parsed overlay block should auto-mount');
    assert.ok(
      activeCtx.report.some(line => line.includes('条件覆层自动挂载') && line.includes('overlay_intimate_micro')),
      'preview report should disclose auto-mounted overlays',
    );
    // Original preset stays untouched (disabled)
    assert.equal(preset.blocks.find(b => b.conditionalOverlayId === 'overlay_intimate_micro')?.enabled, false);
    assert.equal(legacyBlock.enabled, false);

    // 3. Group mode must NOT auto-mount conditional overlays
    const other = await workspace.createCharacter({
      name: '同伴',
      description: '同伴',
      personality: '',
      scenario: '',
      firstMessage: '',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
    });
    const groupSession = await createGroupSession(workspace, {
      title: '测试群聊',
      background: '测试',
      memberIds: [actor.id, other.id],
    });
    const recordsGroup = await repo.list();
    const groupCtx = await prepareContext(repo, actor, groupSession, preset, recordsGroup, turns);
    const groupAllText = [groupCtx.system, ...groupCtx.turns.map(t => t.text)].join('\n');
    assert.ok(!groupAllText.includes('MICRO_OVERLAY_TOKEN'));
    assert.equal(groupSession.arc, undefined, 'group session must not initialize arc');
  } finally {
    repo.close();
  }
});

test('new standard sessions default-enable Arc bound to local device, while bard/group/emptyArc remain untouched', async () => {
  const { repo, workspace } = createRepo('default-arc');
  try {
    // 0. Legacy emptyArc helper remains disabled by default
    assert.equal(emptyArc().enabled, false);

    const deviceId = await repo.deviceId();
    assert.ok(deviceId);

    // 1. Standard character via createConversation (main & blank theatre)
    const stdChar = await workspace.createCharacter({
      name: '标准角色',
      description: '标准角色设定',
      personality: '',
      scenario: '',
      firstMessage: '',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
      cardRole: 'standard',
    });
    const mainSession = await createConversation(repo, stdChar.id, '主线', '', { type: 'main' });
    assert.equal(mainSession.arc?.enabled, true);
    assert.equal(mainSession.arc?.review, false);
    assert.equal(mainSession.arc?.every, 5);
    assert.equal(mainSession.arc?.analysisDeviceId, deviceId);

    const theatreSession = await createConversation(repo, stdChar.id, '小剧场', '', { type: 'theatre' });
    assert.equal(theatreSession.arc?.enabled, true);
    assert.equal(theatreSession.arc?.analysisDeviceId, deviceId);

    // 2. Bard character via createConversation keeps arc undefined
    const bardChar = await workspace.createCharacter({
      name: '游吟诗人测试',
      description: '旁白卡',
      personality: '',
      scenario: '',
      firstMessage: '',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
      cardRole: 'bard',
    });
    const bardMain = await createConversation(repo, bardChar.id, '游吟主线', '', { type: 'main' });
    assert.equal(bardMain.arc, undefined);

    // 3. planWorkshopMainSessionRecord honors standard vs bard
    const plannedStd = planWorkshopMainSessionRecord([], { ...stdChar, mainSessionId: undefined }, '工坊主线', '', {
      analysisDeviceId: deviceId,
    });
    assert.equal(plannedStd.createdSession?.arc?.enabled, true);
    assert.equal(plannedStd.createdSession?.arc?.analysisDeviceId, deviceId);

    const plannedBard = planWorkshopMainSessionRecord([], { ...bardChar, mainSessionId: undefined }, '工坊诗人', '', {
      analysisDeviceId: deviceId,
    });
    assert.equal(plannedBard.createdSession?.arc, undefined);

    // 4. Built-in character pack seeding enables Arc on Julien (standard) and leaves Tolkien (bard) without Arc
    await ensureBuiltinCharacterPacksSeeded(repo);
    const records = await repo.list();
    const julien = records.find((r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔');
    const tolkien = records.find((r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '托尔金');
    assert.ok(julien?.mainSessionId);
    assert.ok(tolkien?.mainSessionId);

    const julienSession = records.find((r): r is Session => r.kind === 'session' && r.id === julien.mainSessionId);
    const tolkienSession = records.find((r): r is Session => r.kind === 'session' && r.id === tolkien.mainSessionId);
    assert.equal(julienSession?.arc?.enabled, true);
    assert.equal(julienSession?.arc?.analysisDeviceId, deviceId);
    assert.equal(tolkienSession?.arc, undefined);
  } finally {
    repo.close();
  }
});
