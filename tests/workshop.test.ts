import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { stamp } from '../src/core/models';
import { loadLibraryEditor, type PromptPreset } from '../src/services/preset';
import type { CardDraft } from '../src/services/character-card';
import {
  WORKSHOP_ASSET_META,
  DEFAULT_CHARACTER_FORM,
  DEFAULT_PSYCHOLOGY_FORM,
  buildCharacterBundleUserPrompt,
  buildPsychologyFormUserPrompt,
  buildWorkshopSystemPrompt,
  validateWorkshopAsset,
  validateWorkshopCharacterBundle,
  extractWorkshopDraftFromReply,
  type WorkshopCharacterBundleDraft,
  type WorkshopPsychologyDraft,
  type WorkshopWorldBookDraft,
} from '../src/core/workshop';
import {
  importWorkshopCharacter,
  importWorkshopCharacterBundle,
  importWorkshopPreset,
  importWorkshopPsychology,
  importWorkshopWorldBook,
  sendWorkshopTurn,
} from '../src/services/workshop';

test('validateWorkshopAsset validates all 4 asset kinds and rejects malformed drafts', () => {
  for (const kind of ['character', 'worldbook', 'psychology', 'preset'] as const) {
    const res = validateWorkshopAsset(kind, WORKSHOP_ASSET_META[kind].sampleJson, { characterName: '测试角色' });
    assert.equal(res.ok, true, `${kind} sampleJson should pass validation: ${res.errors.join('; ')}`);
  }

  const badChar = validateWorkshopAsset('character', '{"description":"no name"}');
  assert.equal(badChar.ok, false);

  const badWorld = validateWorkshopAsset('worldbook', '{"title":"空书","entries":[]}');
  assert.equal(badWorld.ok, false);

  const badPsych = validateWorkshopAsset('psychology', '{"schemaVersion":"2.0","numericFields":[]}');
  assert.equal(badPsych.ok, false);

  const badPreset = validateWorkshopAsset('preset', '{"name":""}');
  assert.equal(badPreset.ok, false);
});

test('validateWorkshopAsset handles real V3.1 psychology schema fixture faithfully', () => {
  const sampleUrl = new URL('./fixtures/v31-psychology-sample.json', import.meta.url);
  const raw = fs.readFileSync(sampleUrl, 'utf8');
  const res = validateWorkshopAsset('psychology', raw, { characterName: '朱利安·格雷' });
  assert.equal(res.ok, true, res.errors.join('; '));
  const draft = res.normalized as WorkshopPsychologyDraft;
  assert.ok(draft.coreConfig.fields.length > 0);
  assert.ok((draft.coreConfig.flags?.length ?? 0) > 0);
  assert.ok(draft.coreConfig.rules.length > 0);
});

test('extractWorkshopDraftFromReply parses JSON from assistant replies even with curly-brace prose, and ignores arrays or invalid bare prose', () => {
  const reply = '先做个思路说明 {占位符提示}。\n```json\n' + WORKSHOP_ASSET_META.worldbook.sampleJson + '\n```';
  const extracted = extractWorkshopDraftFromReply('worldbook', reply);
  assert.equal(extracted.found, true);
  if (extracted.found) {
    assert.equal(extracted.validation.ok, true);
  }

  assert.equal(extractWorkshopDraftFromReply('character', '普通讨论里提到数值范围 [0, 100] 与 [30, 80]。').found, false);
  assert.equal(extractWorkshopDraftFromReply('character', '```json\n[1, 2, 3]\n```').found, false);
  assert.equal(extractWorkshopDraftFromReply('character', '解释占位语法 {notValid: 1} 并无完整卡片').found, false);
});

test('sendWorkshopTurn and all 4 import helpers persist validated assets cleanly', async () => {
  const r = new Repository('workshop-test-' + crypto.randomUUID());
  try {
    const w = new Workspace(r);
    await r.setSetting('modelConfig', {
      kind: 'openai',
      baseUrl: 'https://example.test/v1',
      model: 'gpt-4o-mini',
      temperature: 0.7,
      maxTokens: 1024,
      contextTokens: 8192,
    });
    await r.setSetting('modelKey', 'synthetic-key', true);

    const turn = await sendWorkshopTurn({
      repository: r,
      kind: 'character',
      history: [],
      userInput: '生成一位侦探角色卡',
      generateFn: async () =>
        '已按要求起草：\n```json\n' +
        JSON.stringify({
          name: '沈砚',
          description: '前刑事顾问，观察力极强。',
          personality: '冷静克制',
          scenario: '暴雨夜诊所重逢',
          first_mes: '[11月28日 · 22:00 · 诊所门口]\n\n门铃轻响。',
          mes_example: '<START>\n{{user}}: 你来了。\n{{char}}: 他收拢黑伞。',
        }) +
        '\n```',
    });
    assert.equal(turn.validation?.ok, true);

    const charDraft = (turn.validation!.normalized as WorkshopCharacterBundleDraft).character;
    const actor = await importWorkshopCharacter(w, charDraft);
    assert.equal(actor.name, '沈砚');

    const wbRes = validateWorkshopAsset('worldbook', WORKSHOP_ASSET_META.worldbook.sampleJson);
    const { book, entries } = await importWorkshopWorldBook(r, wbRes.normalized as WorkshopWorldBookDraft, actor.id);
    assert.ok(entries.length >= 2);
    const updatedActor = (await r.list()).find(x => x.kind === 'character' && x.id === actor.id) as typeof actor;
    assert.ok(updatedActor.worldBookIds?.includes(book.id));

    const session = await w.session(actor.id, '工坊测试会话', '');
    const psychRes = validateWorkshopAsset('psychology', WORKSHOP_ASSET_META.psychology.sampleJson, { characterName: actor.name });
    const updatedSession = await importWorkshopPsychology(r, session.id, (psychRes.normalized as WorkshopPsychologyDraft).coreConfig);
    assert.equal(updatedSession.characterStateConfig?.enabled, true);
    assert.ok(Object.keys(updatedSession.characterState?.values ?? {}).length > 0);
    assert.ok(!updatedSession.psychology?.enabled);

    const presetRes = validateWorkshopAsset(
      'preset',
      JSON.stringify({
        name: '工坊定制基底预设',
        modelPatch: 'gemini',
        sceneHeaderEnabled: true,
        localValidationEnabled: true,
        customBlocks: [{ name: '工坊自定义指令', content: '保持电影感白描。', role: 'system', injectionPosition: 0 }],
      }),
    );
    assert.equal(presetRes.ok, true);
    const presetId = await importWorkshopPreset(r, presetRes.normalized as PromptPreset, true);
    const lib = await loadLibraryEditor(r);
    assert.equal(lib.library.activeId, presetId);
    assert.ok(lib.library.items.some(i => i.id === presetId && i.preset.name === '工坊定制基底预设'));

    await assert.rejects(
      () => sendWorkshopTurn({ repository: r, kind: 'character', history: [], userInput: '   ' }),
      /请输入设计要求/,
    );
    await assert.rejects(
      () => importWorkshopWorldBook(r, wbRes.normalized as WorkshopWorldBookDraft, 'non-existent-character-id'),
      /待绑定的目标人物卡已不存在/,
    );

    const formPrompt = buildCharacterBundleUserPrompt({
      ...DEFAULT_CHARACTER_FORM,
      name: '林雾',
      appearance: '银灰短发，左腕旧表。',
      personality: '温和但防御心强',
      speechAndStyle: '用词精准，习惯先问细节',
      backstory: '旧档案馆夜班修复员。',
      specialPreferences: '对纸张气息与雨夜安静格外依赖。',
      scenario: '凌晨两点在修复室偶遇。',
      generateWorldBook: true,
    });
    assert.ok(formPrompt.includes('人物卡 + 绑定该人物的事实世界书'));
    assert.ok(formPrompt.includes('林雾'));

    const psychPrompt = buildPsychologyFormUserPrompt({
      ...DEFAULT_PSYCHOLOGY_FORM,
      characterName: '林雾',
      bond: 35,
      trust: 20,
      guardedness: 75,
      sanity: 88,
      volatility: 'steady',
      coreWound: '曾在失火中丢失重要手稿',
      hardLimits: '不得当面撕毁档案',
    });
    assert.ok(psychPrompt.includes('情感羁绊(bond)=35'));
    assert.ok(psychPrompt.includes('克制慢热'));

    const bundleReply =
      '```json\n' +
      JSON.stringify({
        character: {
          name: '林雾',
          description: '旧档案馆夜班修复员，银灰短发。',
          personality: '温和克制',
          scenario: '凌晨两点档案馆偶遇',
          first_mes: '[深夜 · 档案馆]\n\n台灯下翻页声一顿。',
          mes_example: '<START>\n{{user}}: 还没休息？\n{{char}}: 他合上修复夹。',
        },
        worldbook: {
          title: '林雾 · 事实设定集',
          entries: [
            { title: '档案馆东翼', content: '常年恒温恒湿，只有值班员有钥匙。', category: 'setting', mode: 'always', keywords: [] },
            { title: '旧怀表', content: '停在两点零五分。', category: 'setting', mode: 'keyword', keywords: ['怀表', '表'] },
          ],
        },
      }) +
      '\n```';
    const bundleTurn = await sendWorkshopTurn({
      repository: r,
      kind: 'character',
      history: [],
      userInput: formPrompt,
      generateFn: async () => bundleReply,
    });
    assert.equal(bundleTurn.validation?.ok, true);
    const bundleDraft = bundleTurn.validation!.normalized as WorkshopCharacterBundleDraft;
    assert.equal(validateWorkshopCharacterBundle(bundleTurn.extractedDraftJson).ok, true);
    const importedBundle = await importWorkshopCharacterBundle(w, r, bundleDraft);
    assert.equal(importedBundle.character.name, '林雾');
    assert.ok(importedBundle.worldBook);
    assert.equal(importedBundle.worldBook!.entries.length, 2);
    // P1-5: returned character directly carries fresh worldBookIds & fresh DB revision
    assert.ok(importedBundle.character.worldBookIds?.includes(importedBundle.worldBook!.book.id));
    await r.put({ ...importedBundle.character, description: '联合导入后直接基于最新 revision 修改。' });

    // P2.0: subsequent importWorkshopWorldBook targeting the same character merges into existing bound WorldBook,
    // preserves Order (priority), group, and scanDepth, and updates matching title entries in place.
    const mergeDraftRes = validateWorkshopAsset(
      'worldbook',
      JSON.stringify({
        title: '追加世界书',
        entries: [
          {
            title: '旧怀表',
            content: '指针停在两点零五分，表壳内刻着林雾的名字缩写。',
            category: 'setting',
            mode: 'keyword',
            keywords: ['怀表', '缩写'],
            group: '核心信物',
            priority: 30,
            scanDepth: 8,
            placement: 'before',
            enabled: true,
          },
          {
            title: '夜间灯禁',
            content: '三点后馆内不得点明火，只准用冷光手电。',
            category: 'setting',
            mode: 'always',
            keywords: [],
            group: '馆规',
            priority: 18,
            scanDepth: 6,
            placement: 'depth',
            depth: 2,
            depthRole: 'system',
            enabled: true,
          },
        ],
      }),
    );
    assert.equal(mergeDraftRes.ok, true);
    const mergedImport = await importWorkshopWorldBook(r, mergeDraftRes.normalized as WorkshopWorldBookDraft, importedBundle.character.id);
    assert.equal(mergedImport.merged, true);
    assert.equal(mergedImport.book.id, importedBundle.worldBook!.book.id);
    assert.equal(mergedImport.addedCount, 1);
    assert.equal(mergedImport.updatedCount, 1);
    assert.equal(mergedImport.entries.length, 3);
    const mergedWatch = mergedImport.entries.find(e => e.title === '旧怀表')!;
    assert.equal(mergedWatch.priority, 30);
    assert.equal(mergedWatch.group, '核心信物');
    assert.equal(mergedWatch.scanDepth, 8);
    assert.ok(mergedWatch.content.includes('名字缩写'));
    const charAfterMerge = (await r.list()).find(x => x.kind === 'character' && x.id === importedBundle.character.id) as typeof importedBundle.character;
    assert.deepEqual(charAfterMerge.worldBookIds, [importedBundle.worldBook!.book.id]);

    // P2.0: style-pack preset validates & imports without explicit modelPatch / sceneHeaderEnabled fields
    const stylePackRes = validateWorkshopAsset(
      'preset',
      JSON.stringify({
        name: '冷硬雨夜风格包',
        customBlocks: [
          { name: '雨夜白描质感', content: '多用冷色调物体和停顿反应代替直白情绪说明。', role: 'system', injectionPosition: 0 },
        ],
      }),
    );
    assert.equal(stylePackRes.ok, true);
    assert.ok(stylePackRes.summary.includes('风格包'));
    const stylePackId = await importWorkshopPreset(r, stylePackRes.normalized as PromptPreset, false);
    const libAfter = await loadLibraryEditor(r);
    assert.ok(libAfter.library.items.some(i => i.id === stylePackId && i.preset.name === '冷硬雨夜风格包'));

    // P2.0.1 / P1-1 edge boundaries:
    // (a) session-scoped or nativeMemoryBook books linked on character must NOT be merged into
    const actorEdge = await w.character('边界测试角色', '');
    const sessEdge = await w.session(actorEdge.id, '独立会话', '');
    const sessionBook = {
      ...stamp('worldBook'),
      kind: 'worldBook' as const, title: '单会话书', binding: 'session' as const, targetId: sessEdge.id, enabled: true,
    };
    const memBook = {
      ...stamp('worldBook'),
      kind: 'worldBook' as const, title: '记忆导出书', binding: 'manual' as const, enabled: true,
      sourceData: { nativeMemoryBook: { version: 1, scope: 'main', characterId: actorEdge.id, ownerId: actorEdge.id, sessionId: sessEdge.id, generatedTitle: '记忆导出书' } },
    };
    await r.putMany([
      sessionBook,
      memBook,
      { ...actorEdge, worldBookIds: [sessionBook.id, memBook.id] },
    ]);
    const edgeFirst = await importWorkshopWorldBook(r, {
      title: '人物新书',
      entries: [
        { title: '共享设定', content: '初版正文', category: 'setting', mode: 'always', keywords: [], placement: 'before', priority: 10, enabled: true },
      ],
    }, actorEdge.id);
    assert.equal(edgeFirst.merged, false);
    assert.notEqual(edgeFirst.book.id, sessionBook.id);
    assert.notEqual(edgeFirst.book.id, memBook.id);

    // (b) Existing entry with importWarning & sourceData gets importWarning cleared + simpleRulesConfirmed=true,
    //     system provenance entry with same title is skipped (not overwritten),
    //     and duplicate titles inside draft.entries merge cleanly into 1 DB update without duplicate-id throw.
    const targetEntry = edgeFirst.entries[0];
    const sysProvEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry' as const, bookId: edgeFirst.book.id, title: '系统归档条', content: '受保护系统内容',
      category: 'memory' as const, enabled: true, mode: 'semantic' as const, keywords: [],
      sourceData: { nativeMemoryExport: { version: 2, id: 'm1', revision: 'mr1', sessionId: sessEdge.id, characterId: actorEdge.id, recallMode: 'summary', generatedFingerprint: 'fp', generatedTitle: '系统归档条' } },
    };
    await r.putMany([
      { ...targetEntry, importWarning: '正则', sourceData: { use_regex: true }, sessionId: sessEdge.id },
      sysProvEntry,
    ]);
    const edgeSecond = await importWorkshopWorldBook(r, {
      title: '二次合并',
      entries: [
        { title: '共享设定', content: '第一次更新', category: 'setting', mode: 'keyword', keywords: ['a'], placement: 'before', priority: 15, enabled: true },
        { title: '共享设定', content: '同批终版更新', category: 'setting', mode: 'keyword', keywords: ['b'], placement: 'before', priority: 25, enabled: true },
        { title: '系统归档条', content: '应追加为普通条而非覆写系统条', category: 'setting', mode: 'always', keywords: [], placement: 'before', priority: 5, enabled: true },
      ],
    }, actorEdge.id);
    assert.equal(edgeSecond.merged, true);
    assert.equal(edgeSecond.updatedCount, 1);
    assert.equal(edgeSecond.addedCount, 1);
    const updatedTarget = edgeSecond.entries.find(e => e.id === targetEntry.id)!;
    assert.equal(updatedTarget.content, '同批终版更新');
    assert.equal(updatedTarget.importWarning, undefined);
    assert.equal(updatedTarget.simpleRulesConfirmed, true);
    assert.equal(updatedTarget.sessionId, undefined);
    const untouchedSys = edgeSecond.entries.find(e => e.id === sysProvEntry.id)!;
    assert.equal(untouchedSys.content, '受保护系统内容');
  } finally {
    await r.close();
  }
});

test('P2.1 psychology form prompt, sweet-spot intimacy fields, custom dimensions, decays, and preferences persist through Workshop validation & import', async () => {
  const sysPrompt = buildWorkshopSystemPrompt('psychology');
  assert.ok(sysPrompt.includes('"kind": "intimacyActive"'));
  assert.ok(sysPrompt.includes('numericFields'));
  assert.ok(sysPrompt.includes('decay'));

  const userPrompt = buildPsychologyFormUserPrompt({
    ...DEFAULT_PSYCHOLOGY_FORM,
    characterName: '谢清晏',
    bond: 40,
    trust: 30,
    guardedness: 65,
    sanity: 82,
    arousal: 15,
    acceptance: 35,
    stamina: 95,
    intimacyPreferences: '绝对主导与克制轻哄并存，喜掌控节奏。',
    volatility: 'balanced',
    coreWound: '幼年被背叛',
    hardLimits: '绝不辱骂人格',
    turningPoints: '信任破70后卸下礼貌假面',
    dimensionDecays: {
      arousal: { enabled: true, toward: 0, rate: 14 },
      guardedness: { enabled: false, toward: 70, rate: 3 },
    },
    customDimensions: [
      { id: 'c1', label: '占有欲', initial: 55, decayEnabled: true, decayToward: 20, decayRate: 6 },
      { id: 'c2', label: '瞬时嫉妒', initial: 10, decayEnabled: true, decayToward: 0, decayRate: 15 },
    ],
  });

  assert.ok(userPrompt.includes('arousal)=15'));
  assert.ok(userPrompt.includes('acceptance)=35'));
  assert.ok(userPrompt.includes('stamina)=95'));
  assert.ok(userPrompt.includes('绝对主导与克制轻哄并存'));
  assert.ok(userPrompt.includes('arousal) -> decay: { toward: 0, rate: 14 }'));
  assert.ok(!userPrompt.includes('guardedness) -> decay'));
  assert.ok(userPrompt.includes('「占有欲」(initial=55，自然回落 decay: { toward: 20, rate: 6 })'));
  assert.ok(userPrompt.includes('「瞬时嫉妒」(initial=10，自然回落 decay: { toward: 0, rate: 15 })'));

  const draft = {
    schemaVersion: '3.1',
    characterId: 'xie_qingyan',
    mode: 'immersive',
    maxActiveDirectives: 4,
    staticProfile: {
      coreWound: '幼年被背叛',
      coreFear: '再次遭利用后抛弃',
      hardLimits: '绝不辱骂人格',
      preferences: '绝对主导与克制轻哄并存，喜掌控节奏。',
    },
    numericFields: [
      { key: 'bond', label: '情感羁绊', min: 0, max: 100, initial: 40, maxDelta: { up: 8, down: 8 }, policy: 'auto', note: '羁绊' },
      { key: 'trust', label: '真心信任', min: 0, max: 100, initial: 30, maxDelta: { up: 8, down: 10 }, policy: 'auto', note: '信任' },
      { key: 'guardedness', label: '心理戒备', min: 0, max: 100, initial: 65, maxDelta: { up: 10, down: 10 }, policy: 'auto', note: '戒备' },
      { key: 'sanity', label: '理智防线', min: 0, max: 100, initial: 82, maxDelta: { up: 10, down: 14 }, policy: 'auto', note: '理智' },
      { key: 'possessiveness', label: '占有欲', min: 0, max: 100, initial: 55, maxDelta: { up: 10, down: 8 }, decay: { toward: 20, rate: 6 }, policy: 'auto', note: '核心执念维度' },
    ],
    intimacyFields: {
      arousal: { initial: 15, min: 0, max: 100, maxDelta: { up: 18, down: 18 }, decay: { toward: 0, rate: 14 } },
      acceptance: { initial: 35, min: 0, max: 100, maxDelta: { up: 12, down: 12 } },
      stamina: { initial: 95, min: 0, max: 100, maxDelta: { up: 10, down: 20 } },
    },
    flags: [],
    bondTagProgression: { initialTag: '克制审视', cooldownTurns: 4, tiers: [] },
    stressRules: [
      {
        id: 'rule_dom_intimacy',
        label: '亲密期主导轻哄',
        field: 'arousal',
        direction: 'above',
        enter: 5,
        exit: 0,
        priority: 90,
        enabled: true,
        enterAll: [{ kind: 'intimacyActive', op: '==', value: true }],
        exitAny: [{ kind: 'intimacyActive', op: '==', value: false }],
        instruction: '进入亲密互动时贯彻绝对主导却细声安哄的风格。',
      },
    ],
  };

  const checked = validateWorkshopAsset('psychology', draft, { characterName: '谢清晏' });
  assert.equal(checked.ok, true, checked.errors.join('; '));
  const psych = checked.normalized as WorkshopPsychologyDraft;
  const customDim = psych.coreConfig.fields.find(f => f.key === 'possessiveness');
  assert.equal(customDim?.group, 'custom');
  assert.equal(customDim?.default, 55);
  assert.deepEqual(customDim?.decay, { toward: 20, rate: 6 });
  assert.deepEqual(psych.coreConfig.fields.find(f => f.key === 'arousal')?.decay, { toward: 0, rate: 14 });
  assert.equal(psych.coreConfig.profile.preferences, '绝对主导与克制轻哄并存，喜掌控节奏。');

  const r = new Repository('workshop-p21-' + crypto.randomUUID());
  try {
    const w = new Workspace(r);
    const actor = await w.character('谢清晏', 'desc');
    const sess = await w.session(actor.id, '主线', '');
    const saved = await importWorkshopPsychology(r, sess.id, psych.coreConfig);
    assert.equal(saved.characterState?.values.possessiveness, 55);
    assert.equal(saved.characterState?.values.arousal, 15);
    assert.equal(saved.characterStateConfig?.profile.preferences, '绝对主导与克制轻哄并存，喜掌控节奏。');
  } finally {
    await r.close();
  }

  const safePrompt = buildPsychologyFormUserPrompt({
    ...DEFAULT_PSYCHOLOGY_FORM,
    bond: Number.NaN,
    arousal: Number.POSITIVE_INFINITY,
    dimensionDecays: { arousal: { enabled: true, toward: Number.NaN, rate: Number.NaN } },
    customDimensions: [{ id: 'nan1', label: '执念', initial: Number.NaN, decayEnabled: true, decayToward: Number.NaN, decayRate: Number.NaN }],
  });
  assert.ok(!safePrompt.includes('NaN') && !safePrompt.includes('Infinity'));
  assert.ok(safePrompt.includes('bond)=30'));
  assert.ok(safePrompt.includes('arousal)=0'));
  assert.ok(safePrompt.includes('「执念」(initial=50，自然回落 decay: { toward: 0, rate: 5 })'));
});
