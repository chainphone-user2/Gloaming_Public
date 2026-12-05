import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import 'fake-indexeddb/auto';
import { Repository } from '../src/data/repository';
import {
  DEFAULT_CHARACTER_DRAFT_TEMPLATE,
  DEFAULT_PSYCHOLOGY_FORM,
  WORKSHOP_ASSET_META,
  applyPsychologyFormToV31Json,
  buildCharacterPolishSystemPrompt,
  buildCharacterPolishUserPrompt,
  buildFinalizedCharacterPrompt,
  buildFinalizedPsychologyPrompt,
  buildFinalizedStylePackPrompt,
  buildFinalizedWorldBookPrompt,
  extractNameHintFromDraft,
  psychologyDraftToForm,
  validateWorkshopAsset,
  type WorkshopPsychologyDraft,
} from '../src/core/workshop';
import {
  FINALIZED_PIPELINE_ORDER,
  generateFromFinalizedCharacterDraft,
  polishWorkshopCharacterDraft,
} from '../src/services/workshop';
import {
  WORKSHOP_SCRATCHPAD_KEY,
  clearWorkshopCharacterDraft,
  createWorkshopNotebookNote,
  deleteWorkshopNotebookNote,
  loadWorkshopCharacterDraft,
  loadWorkshopNotebook,
  loadWorkshopScratchpad,
  saveWorkshopCharacterDraft,
  saveWorkshopNotebookNote,
  saveWorkshopScratchpad,
  selectWorkshopNotebookNote,
} from '../src/services/workshop-store';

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

test('Workshop v2 template & finalized prompts honor safety-rewrite vs faithful-intent rules and omit relationship-mode switching in StylePack', () => {
  const requiredFields = [
    '姓名-',
    '身份-',
    '外观-',
    '性格-',
    '语言与行事作风-',
    '与{{user}}的关系-',
    '特殊偏好-',
    '详细背景故事-',
  ];
  for (const field of requiredFields) {
    assert.ok(DEFAULT_CHARACTER_DRAFT_TEMPLATE.includes(field), `template must include ${field}`);
  }

  assert.equal(extractNameHintFromDraft('姓名- 沈知微\n身份- 旧港区药剂师'), '沈知微');
  assert.equal(extractNameHintFromDraft('- **姓名**：沈知微（别名：沈大夫）\n性格-克制'), '沈知微');
  assert.equal(extractNameHintFromDraft('角色名：【陆衡】\n性格-克制'), '陆衡');
  assert.equal(extractNameHintFromDraft('只有一段自由叙述没有标签'), '');

  const polishSys = buildCharacterPolishSystemPrompt();
  const polishUser = buildCharacterPolishUserPrompt('姓名-沈知微\n性格-嘴硬心软');
  assert.ok(polishSys.includes('对话示例'));
  assert.ok(polishSys.includes('推荐开篇场景'));
  assert.ok(polishSys.includes('道德美化'));
  assert.ok(polishUser.includes('沈知微'));

  const draft = '姓名-沈知微\n性格-表面温和，私下控制欲极强。';
  const charPrompt = buildFinalizedCharacterPrompt(draft, '沈知微');
  const wbPrompt = buildFinalizedWorldBookPrompt(draft, '沈知微');
  const psychPrompt = buildFinalizedPsychologyPrompt(draft, '沈知微');
  const stylePrompt = buildFinalizedStylePackPrompt(draft, '沈知微');

  // All 4 finalized prompts anchor the character name cleanly
  for (const p of [charPrompt, wbPrompt, psychPrompt, stylePrompt]) {
    assert.ok(p.includes('【角色名称锚点】'));
    assert.ok(p.includes('沈知微'));
    assert.equal(p.includes('审查'), false, 'prompt must not include censorship meta-word 审查');
    assert.equal(p.includes('高危'), false, 'prompt must not include meta-word 高危');
    assert.equal(p.includes('露骨'), false, 'prompt must not include meta-word 露骨');
  }

  // Character & WorldBook: clear division of labor + literary indirect phrasing preserving meaning
  assert.ok(charPrompt.includes('精炼分工'));
  assert.ok(charPrompt.includes('含蓄'));
  assert.ok(wbPrompt.includes('客观事实'));
  assert.ok(wbPrompt.includes('不要复述人物卡'));
  assert.ok(wbPrompt.includes('含蓄'));

  // Psychology: faithful detailed directives, custom dims, turning points, hysteresis stressRules, empty string when unmentioned
  assert.ok(psychPrompt.includes('无保留'));
  assert.ok(psychPrompt.includes('自定义维度'));
  assert.ok(psychPrompt.includes('关系转折阶梯'));
  assert.ok(psychPrompt.includes('回滞差值'));
  assert.ok(psychPrompt.includes('空字符串 ""'));
  assert.ok(psychPrompt.includes('不要写入“待填写”'));

  // StylePack: faithful character-exclusive rules, no generic base platitudes, no 关系模式切换, positive & forbidden examples
  assert.equal(stylePrompt.includes('关系模式切换'), false);
  assert.ok(stylePrompt.includes('通用扮演套话'));
  assert.ok(stylePrompt.includes('正面例子'));
  assert.ok(stylePrompt.includes('禁止项'));
  assert.ok(stylePrompt.includes('人物对话语言风格'));
  assert.ok(stylePrompt.includes('人物行事做派'));
});

test('Workshop v2 polish and 4-step finalized pipeline execute sequentially, support single-step retry, and handle aborts cleanly', async t => {
  const repo = await openConfiguredRepo(t, 'workshop-v2-pipeline');

  // 1. Polish stage with streaming chunks
  const polishChunks: string[] = [];
  const polished = await polishWorkshopCharacterDraft({
    repository: repo,
    rawInput: '姓名-沈知微\n身份-夜间诊所主治\n性格-冷静毒舌',
    onText: partial => polishChunks.push(partial),
    generateFn: async (_config, _key, _system, _turns, _signal, onText) => {
      const full = '姓名-沈知微\n身份-旧城区夜间诊所主治医师\n对话示例：\n{{user}}: 又熬夜？\n{{char}}: 他合上病历。';
      onText?.('姓名-沈知微');
      onText?.(full);
      return full;
    },
  });
  assert.ok(polished.polishedText.includes('沈知微'));
  assert.ok(polishChunks.length >= 2);

  // 2. Full 4-step sequential pipeline with intentional failure on step 2 (worldbook), then single-step retry
  const startedOrder: string[] = [];
  const doneOrder: string[] = [];
  let wbAttempts = 0;

  const mockGenerate: Parameters<typeof generateFromFinalizedCharacterDraft>[0]['generateFn'] = async (
    _config,
    _key,
    system,
    turns,
    _signal,
    onText,
  ) => {
    const prompt = turns[turns.length - 1]?.text ?? '';
    if (prompt.includes('安全版人物卡')) {
      const reply = '```json\n' + WORKSHOP_ASSET_META.character.sampleJson.replace('新角色', '沈知微') + '\n```';
      onText?.(reply);
      return reply;
    }
    if (prompt.includes('安全版世界书')) {
      wbAttempts++;
      if (wbAttempts === 1) {
        return '这里故意返回非 JSON 的说明文字，模拟单步失败。';
      }
      const reply = '```json\n' + WORKSHOP_ASSET_META.worldbook.sampleJson.replace('新世界书', '沈知微 · 事实设定集') + '\n```';
      onText?.(reply);
      return reply;
    }
    if (prompt.includes('角色心理矩阵') || system.includes('心理矩阵')) {
      const reply = '```json\n' + WORKSHOP_ASSET_META.psychology.sampleJson + '\n```';
      onText?.(reply);
      return reply;
    }
    const reply = '```json\n' + WORKSHOP_ASSET_META.preset.sampleJson.replace('冷硬雨夜白描风格包', '沈知微 · 专属风格包') + '\n```';
    onText?.(reply);
    return reply;
  };

  const fullRun = await generateFromFinalizedCharacterDraft({
    repository: repo,
    finalDraft: polished.polishedText,
    onStepStart: kind => startedOrder.push(kind),
    onStepDone: outcome => doneOrder.push(`${outcome.kind}:${outcome.ok ? 'ok' : 'err'}`),
    generateFn: mockGenerate,
  });

  assert.equal(fullRun.aborted, false);
  assert.deepEqual(startedOrder, [...FINALIZED_PIPELINE_ORDER]);
  assert.deepEqual(doneOrder, ['character:ok', 'worldbook:err', 'psychology:ok', 'preset:ok']);
  assert.ok(fullRun.outcomes[1].error?.includes('JSON'));

  // Retry only the failed worldbook step
  const retryRun = await generateFromFinalizedCharacterDraft({
    repository: repo,
    finalDraft: polished.polishedText,
    kinds: ['worldbook'],
    generateFn: mockGenerate,
  });
  assert.equal(retryRun.outcomes.length, 1);
  assert.equal(retryRun.outcomes[0].kind, 'worldbook');
  assert.equal(retryRun.outcomes[0].ok, true);
  assert.ok(retryRun.outcomes[0].output?.extractedDraftJson?.includes('沈知微 · 事实设定集'));

  // 3. Abort mid-pipeline stops remaining steps cleanly
  const controller = new AbortController();
  const abortedSteps: string[] = [];
  const abortRun = await generateFromFinalizedCharacterDraft({
    repository: repo,
    finalDraft: polished.polishedText,
    signal: controller.signal,
    onStepStart: kind => abortedSteps.push(kind),
    onStepDone: outcome => {
      if (outcome.kind === 'character') controller.abort();
    },
    generateFn: mockGenerate,
  });
  assert.equal(abortRun.aborted, true);
  assert.deepEqual(abortedSteps, ['character']);
  assert.equal(abortRun.outcomes.length, 1);

  // 4. Unlabeled freeform draft inherits confirmed Step 1 character name across Steps 2/3/4
  const seenPrompts: string[] = [];
  const unlabeledRun = await generateFromFinalizedCharacterDraft({
    repository: repo,
    finalDraft: '一位常驻旧港口夜班诊所的冷峻医师，说话简短带压迫感。',
    generateFn: async (_config, _key, system, turns) => {
      const prompt = turns[turns.length - 1]?.text ?? '';
      seenPrompts.push(prompt);
      if (prompt.includes('安全版人物卡')) {
        return '```json\n' + WORKSHOP_ASSET_META.character.sampleJson.replace('新角色', '陆沉舟') + '\n```';
      }
      if (prompt.includes('安全版世界书')) {
        return '```json\n' + WORKSHOP_ASSET_META.worldbook.sampleJson.replace('新世界书', '陆沉舟 · 事实设定集') + '\n```';
      }
      if (prompt.includes('角色心理矩阵') || system.includes('心理矩阵')) {
        return '```json\n' + WORKSHOP_ASSET_META.psychology.sampleJson + '\n```';
      }
      return '```json\n' + WORKSHOP_ASSET_META.preset.sampleJson.replace('冷硬雨夜白描风格包', '陆沉舟 · 专属风格包') + '\n```';
    },
  });
  assert.equal(unlabeledRun.resolvedCharacterName, '陆沉舟');
  assert.equal(seenPrompts.length, 4);
  assert.equal(seenPrompts[0].includes('【角色名称锚点】'), false);
  for (let i = 1; i < 4; i++) {
    assert.ok(seenPrompts[i].includes('【角色名称锚点】：本角色正式名称为「陆沉舟」'), `step ${i + 1} must anchor Step 1 character name`);
  }
});

test('Workshop v2 psychologyDraftToForm strips placeholder strings, maps custom dimensions/decays, and applyPsychologyFormToV31Json syncs without losing rules or flags', () => {
  const sampleV31 = {
    schemaVersion: '3.1',
    characterId: 'shen_zhiwei',
    mode: 'immersive',
    maxActiveDirectives: 4,
    staticProfile: {
      coreWound: '少年时在旧港区失约的旧伤',
      coreFear: '再次失去掌控',
      hardLimits: '待填写',
      preferences: '',
    },
    numericFields: [
      { key: 'bond', label: '情感羁绊', min: 0, max: 100, initial: 42, maxDelta: { up: 4, down: 5 }, policy: 'auto', note: '羁绊' },
      { key: 'trust', label: '真心信任', min: 0, max: 100, initial: 28, maxDelta: { up: 5, down: 12 }, policy: 'auto', note: '信任' },
      { key: 'guardedness', label: '心理戒备', min: 0, max: 100, initial: 76, maxDelta: { up: 14, down: 6 }, decay: { toward: 65, rate: 3 }, policy: 'auto', note: '戒备' },
      { key: 'sanity', label: '理智防线', min: 0, max: 100, initial: 88, maxDelta: { up: 6, down: 16 }, policy: 'auto', note: '理智' },
      { key: 'obsession', label: '执念浓度', min: 0, max: 100, initial: 60, maxDelta: { up: 8, down: 6 }, decay: { toward: 35, rate: 4 }, policy: 'auto', note: '自定义维度' },
    ],
    intimacyFields: {
      arousal: { initial: 12, min: 0, max: 100, maxDelta: { up: 18, down: 16 }, decay: { toward: 0, rate: 10 } },
      acceptance: { initial: 30, min: 0, max: 100, maxDelta: { up: 10, down: 12 } },
      stamina: { initial: 92, min: 0, max: 100, maxDelta: { up: 12, down: 15 } },
    },
    flags: [
      { key: 'mask_dropped', label: '卸下假面', initial: false, policy: 'review', triggerHint: '在无人诊室主动坦白旧事' },
    ],
    bondTagProgression: {
      initialTag: '疏离的夜班医师',
      cooldownTurns: 4,
      tiers: [
        { stage: 0, tag: '疏离的夜班医师', note: '保持礼貌距离' },
        { stage: 1, tag: '暗流涌动的共谋者', unlockHint: 'trust >= 50', requiredFlags: ['mask_dropped'] },
      ],
    },
    stressRules: [
      {
        id: 'guard_high',
        label: '高戒备冷处理',
        field: 'guardedness',
        direction: 'above',
        enter: 80,
        exit: 65,
        priority: 10,
        enabled: true,
        instruction: '用简短客观的医嘱转移话题。',
      },
    ],
  };

  const validated = validateWorkshopAsset('psychology', sampleV31, { characterName: '沈知微' });
  assert.equal(validated.ok, true);
  const psychDraft = validated.normalized as WorkshopPsychologyDraft;
  const form = psychologyDraftToForm(psychDraft, '沈知微');

  assert.equal(form.characterName, '沈知微');
  assert.equal(form.bond, 42);
  assert.equal(form.trust, 28);
  assert.equal(form.guardedness, 76);
  assert.equal(form.sanity, 88);
  assert.equal(form.arousal, 12);
  assert.equal(form.acceptance, 30);
  assert.equal(form.stamina, 92);
  assert.equal(form.volatility, 'steady');
  // Placeholder literal "待填写" and empty fields MUST become empty string "" (visual reminder only, never prefilled literal text)
  assert.equal(form.hardLimits, '');
  assert.equal(form.intimacyPreferences, '');
  assert.ok(form.coreWound.includes('旧港区失约') && form.coreWound.includes('再次失去掌控'));
  assert.deepEqual(form.dimensionDecays.guardedness, { enabled: true, toward: 65, rate: 3 });
  assert.deepEqual(form.dimensionDecays.arousal, { enabled: true, toward: 0, rate: 10 });
  assert.equal(form.customDimensions.length, 1);
  assert.equal(form.customDimensions[0].id, 'obsession');
  assert.equal(form.customDimensions[0].label, '执念浓度');
  assert.equal(form.customDimensions[0].initial, 60);
  assert.equal(form.customDimensions[0].decayEnabled, true);
  assert.ok(form.turningPoints.includes('暗流涌动的共谋者'));
  assert.ok(form.turningPoints.includes('卸下假面'));
  assert.ok(form.turningPoints.includes('高戒备冷处理'));

  // 1) When volatility is UNCHANGED ('steady'), fine-grained asymmetric maxDelta and unmanaged/transient fields must be strictly preserved
  const sampleWithTransient = {
    ...sampleV31,
    numericFields: [
      ...sampleV31.numericFields,
      { key: 'temp_adrenaline', label: '瞬时肾上腺素', min: 0, max: 100, initial: 15, maxDelta: { up: 30, down: 20 }, transient: true, policy: 'auto', note: '隐藏瞬时维度' },
    ],
  };
  const sameVolJson = applyPsychologyFormToV31Json(
    { ...form, bond: 48 },
    JSON.stringify(sampleWithTransient, null, 2),
  );
  const parsedSameVol = JSON.parse(sameVolJson);
  assert.equal(parsedSameVol.numericFields.find((f: { key: string }) => f.key === 'bond').initial, 48);
  assert.deepEqual(parsedSameVol.numericFields.find((f: { key: string }) => f.key === 'bond').maxDelta, { up: 4, down: 5 });
  assert.deepEqual(parsedSameVol.numericFields.find((f: { key: string }) => f.key === 'trust').maxDelta, { up: 5, down: 12 });
  assert.ok(parsedSameVol.numericFields.some((f: { key: string; transient?: boolean }) => f.key === 'temp_adrenaline' && f.transient === true));

  // 2) CoreFear-only profile does not duplicate coreFear into coreWound on write-back
  const fearOnlyV31 = {
    ...sampleV31,
    staticProfile: { coreWound: '', coreFear: '害怕被遗忘', hardLimits: '', preferences: '' },
  };
  const fearForm = psychologyDraftToForm(
    validateWorkshopAsset('psychology', fearOnlyV31, { characterName: '沈知微' }).normalized as WorkshopPsychologyDraft,
    '沈知微',
  );
  const fearWritten = JSON.parse(applyPsychologyFormToV31Json({ ...fearForm, coreWound: '害怕再度失控' }, JSON.stringify(fearOnlyV31)));
  assert.equal(fearWritten.staticProfile.coreWound, '');
  assert.equal(fearWritten.staticProfile.coreFear, '害怕再度失控');

  // 3) Edit form controls including volatility change and deterministically sync back into V3.1 JSON
  const editedForm = {
    ...form,
    bond: 55,
    arousal: 24,
    volatility: 'volatile' as const,
    hardLimits: '不得私自销毁诊所病历',
    intimacyPreferences: '偏爱克制试探后的反客为主',
    customDimensions: [
      { ...form.customDimensions[0], initial: 75, decayEnabled: false },
      { id: 'new-dim', label: '占有欲', initial: 45, decayEnabled: true, decayToward: 20, decayRate: 5 },
    ],
  };

  const refreshedJson = applyPsychologyFormToV31Json(editedForm, JSON.stringify(sampleV31, null, 2));
  const revalidated = validateWorkshopAsset('psychology', refreshedJson, { characterName: '沈知微' });
  assert.equal(revalidated.ok, true, revalidated.errors.join('; '));

  const parsed = JSON.parse(refreshedJson);
  assert.equal(parsed.staticProfile.hardLimits, '不得私自销毁诊所病历');
  assert.equal(parsed.staticProfile.preferences, '偏爱克制试探后的反客为主');
  assert.equal(parsed.staticProfile.coreWound, '少年时在旧港区失约的旧伤');
  assert.equal(parsed.staticProfile.coreFear, '再次失去掌控');
  assert.equal(parsed.numericFields.find((f: { key: string }) => f.key === 'bond').initial, 55);
  assert.deepEqual(parsed.numericFields.find((f: { key: string }) => f.key === 'bond').maxDelta, { up: 16, down: 20 });
  assert.equal(parsed.numericFields.find((f: { key: string }) => f.key === 'obsession').initial, 75);
  assert.equal(parsed.numericFields.find((f: { key: string }) => f.key === 'obsession').decay, undefined);
  assert.ok(parsed.numericFields.some((f: { label: string; initial: number }) => f.label === '占有欲' && f.initial === 45));
  assert.equal(parsed.intimacyFields.arousal.initial, 24);
  // Preserves flags, bondTagProgression, and stressRules untouched
  assert.equal(parsed.flags.length, 1);
  assert.equal(parsed.flags[0].key, 'mask_dropped');
  assert.equal(parsed.bondTagProgression.tiers.length, 2);
  assert.equal(parsed.stressRules.length, 1);
  assert.equal(parsed.stressRules[0].id, 'guard_high');
});

test('Workshop v2 character draft auto-save preserves FIFO ordering and clears cleanly upon submission', async t => {
  const repo = await openConfiguredRepo(t, 'workshop-v2-chardraft');

  assert.equal(await loadWorkshopCharacterDraft(repo), null);

  await Promise.all([
    saveWorkshopCharacterDraft(repo, { content: '姓名-第一稿', finalized: false }),
    saveWorkshopCharacterDraft(repo, { content: '姓名-第二稿', finalized: false }),
    saveWorkshopCharacterDraft(repo, { content: '姓名-定稿版本', finalized: true }),
  ]);

  const saved = await loadWorkshopCharacterDraft(repo);
  assert.ok(saved);
  assert.equal(saved.content, '姓名-定稿版本');
  assert.equal(saved.finalized, true);
  assert.ok(saved.updatedAt.length > 0);

  await clearWorkshopCharacterDraft(repo);
  assert.equal(await loadWorkshopCharacterDraft(repo), null);
});

test('Workshop v2 multi-note notebook migrates v1 scratchpad losslessly, supports create/select/save/delete, and keeps legacy scratchpad helpers compatible', async t => {
  const repo = await openConfiguredRepo(t, 'workshop-v2-notebook');

  // Seed legacy v1 scratchpad format
  await repo.setSetting(WORKSHOP_SCRATCHPAD_KEY, {
    version: 1,
    content: '旧版单页便签第一行\n补充台词草稿',
    updatedAt: '2026-10-01T12:00:00.000Z',
  });

  // Lossless migration into v2 notebook
  const migrated = await loadWorkshopNotebook(repo);
  assert.equal(migrated.version, 2);
  assert.equal(migrated.notes.length, 1);
  assert.equal(migrated.notes[0].content, '旧版单页便签第一行\n补充台词草稿');
  assert.equal(migrated.notes[0].title, '旧版单页便签第一行');

  // Create second note & write concurrently in strict FIFO order
  const { notebook: afterCreate, created } = await createWorkshopNotebookNote(repo, { title: '世界观碎片' });
  assert.equal(afterCreate.notes.length, 2);
  assert.equal(afterCreate.activeNoteId, created.id);

  await Promise.all([
    saveWorkshopNotebookNote(repo, created.id, { title: '世界观碎片', content: '段1' }),
    saveWorkshopNotebookNote(repo, created.id, { title: '世界观碎片', content: '段1\n段2' }),
    saveWorkshopNotebookNote(repo, created.id, { title: '世界观碎片', content: '段1\n段2\n段3' }),
  ]);

  const afterSave = await loadWorkshopNotebook(repo);
  assert.equal(afterSave.notes.find(n => n.id === created.id)?.content, '段1\n段2\n段3');

  // Legacy helper reads & updates currently active note
  const legacyRead = await loadWorkshopScratchpad(repo);
  assert.equal(legacyRead.content, '段1\n段2\n段3');
  await saveWorkshopScratchpad(repo, '通过兼容接口更新');
  assert.equal((await loadWorkshopNotebook(repo)).notes.find(n => n.id === created.id)?.content, '通过兼容接口更新');

  // Switch back to first note
  const firstId = migrated.notes[0].id;
  const switched = await selectWorkshopNotebookNote(repo, firstId);
  assert.equal(switched.activeNoteId, firstId);

  // Delete first note -> active falls back to remaining note; delete last remaining -> creates clean blank note
  const afterDel1 = await deleteWorkshopNotebookNote(repo, firstId);
  assert.equal(afterDel1.notes.length, 1);
  assert.equal(afterDel1.activeNoteId, created.id);

  const afterDelAll = await deleteWorkshopNotebookNote(repo, created.id);
  assert.equal(afterDelAll.notes.length, 1);
  assert.equal(afterDelAll.notes[0].content, '');
  assert.equal(afterDelAll.notes[0].title, '标签 1');
});

test('Workshop v2 UI contracts: SPEC v2.0 3-step wizard, unified draft textarea, psychology dirty lock + refresh, and multi-note drawer/add/send icons', () => {
  const panelSrc = readFileSync(join(process.cwd(), 'src/workshop-panel.tsx'), 'utf8');
  const iconSrc = readFileSync(join(process.cwd(), 'src/icon.tsx'), 'utf8');

  assert.ok(iconSrc.includes("'arrow-right'"));

  // Unified character draft textarea remains intact
  assert.ok(panelSrc.includes('DEFAULT_CHARACTER_DRAFT_TEMPLATE'));
  assert.ok(panelSrc.includes('aria-label="人物设定完整文稿"'));
  assert.equal(panelSrc.includes('DEFAULT_CHARACTER_FORM'), false);

  // 3-mode toggle (标准 / 游吟诗人 / 自定义) & 3-step wizard replace legacy polish modal
  assert.ok(panelSrc.includes('标准'));
  assert.ok(panelSrc.includes('游吟诗人'));
  assert.ok(panelSrc.includes('自定义'));
  assert.ok(panelSrc.includes('① 原料'));
  assert.ok(panelSrc.includes('② 蓝图'));
  assert.ok(panelSrc.includes('③ 编译入库'));
  assert.equal(panelSrc.includes('label="润色定稿审阅"'), false);

  // Psychology tab: visual 待填写 reminder & placeholder (never prefilled in DEFAULT_PSYCHOLOGY_FORM)
  assert.equal(DEFAULT_PSYCHOLOGY_FORM.coreWound, '');
  assert.equal(DEFAULT_PSYCHOLOGY_FORM.hardLimits, '');
  assert.equal(DEFAULT_PSYCHOLOGY_FORM.turningPoints, '');
  assert.equal(DEFAULT_PSYCHOLOGY_FORM.intimacyPreferences, '');
  assert.ok(panelSrc.includes('className="workshop-pending-hint">待填写</span>'));
  assert.ok(panelSrc.includes('placeholder="待填写"'));

  // Psychology dirty state disables Save & Import and displays 刷新 JSON
  assert.ok(panelSrc.includes('const psychActionBlocked = kind === \'psychology\' && psychFormDirty;'));
  assert.ok(panelSrc.includes('disabled={anyBusy || !validation.ok || psychActionBlocked}'));
  assert.ok(panelSrc.includes('刷新 JSON'));

  // Notes tab: notebook drawer icon (books) + create note icon (plus) + send to wizard (send)
  assert.ok(panelSrc.includes('aria-label="打开标签簿"'));
  assert.ok(panelSrc.includes('<Icon name="books"/>'));
  assert.ok(panelSrc.includes('aria-label="新建标签"'));
  assert.ok(panelSrc.includes('<Icon name="plus"/>'));
  assert.ok(panelSrc.includes('aria-label="送入灵感扩写"'));
});
