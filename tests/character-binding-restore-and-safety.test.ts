import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {buildBardBasePreset,buildModularPreset} from '../src/core/modular-preset';
import type {Character} from '../src/core/models';
import {Repository} from '../src/data/repository';
import {createCoreConfig} from '../src/psychology-core/presets';
import type {CoreTemplate} from '../src/psychology-core';
import {exportCard,parseCard} from '../src/services/character-card';
import {activateProfile,loadModelForCharacter,saveProfile} from '../src/services/model-profiles';
import {loadLibraryEditor,saveLibrary} from '../src/services/preset';
import {applyRestoreReview,inspectRestore} from '../src/services/restore-review';
import {exportSnapshot,parseSnapshot} from '../src/services/snapshot';
import {Workspace} from '../src/services/workspace';

function createTestRepo(tag: string, t: {after: (fn: () => unknown) => void}) {
  const repo = new Repository(`test-p1p2-${tag}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  t.after(() => repo.close());
  return {repo, workspace: new Workspace(repo)};
}

test('P1-1: restore remaps Character presetId, modelProfileId, and defaultCoreTemplateId on ID collision and reuses on second inspect', async t => {
  const {repo: srcRepo, workspace: srcWs} = createTestRepo('src', t);
  const {repo: dstRepo} = createTestRepo('dst', t);

  const coreCfg = createCoreConfig('沈知微', 'normal', {enabled: true});
  const srcTemplate: CoreTemplate = {
    id: 'shared-tpl-id',
    name: '来源心境模板',
    description: '来源副本',
    mode: coreCfg.mode,
    fields: coreCfg.fields,
    flags: [],
    rules: coreCfg.rules,
    profile: {...coreCfg.profile, coreWound: '来源核心伤痕'},
  };
  const dstTemplate: CoreTemplate = {
    ...srcTemplate,
    name: '目标已有模板',
    profile: {...coreCfg.profile, coreWound: '目标已有内容（故意与来源不同）'},
  };

  await saveProfile(
    srcRepo,
    {
      id: 'shared-prof-id',
      name: '来源连接',
      config: {kind: 'openai', baseUrl: 'https://source.invalid/v1', model: 'src-model'},
    },
    'sk-src-key',
    true,
  );
  await saveProfile(
    dstRepo,
    {
      id: 'shared-prof-id',
      name: '目标已有连接',
      config: {kind: 'openai', baseUrl: 'https://target.invalid/v1', model: 'dst-model'},
    },
    'sk-dst-key',
    true,
  );

  const srcLibState = await loadLibraryEditor(srcRepo);
  await saveLibrary(
    srcRepo,
    {
      activeId: srcLibState.library.activeId,
      items: [...srcLibState.library.items, {id: 'shared-preset-id', preset: buildBardBasePreset('来源预设')}],
    },
    srcLibState.snapshot,
  );
  const dstLibState = await loadLibraryEditor(dstRepo);
  await saveLibrary(
    dstRepo,
    {
      activeId: dstLibState.library.activeId,
      items: [...dstLibState.library.items, {id: 'shared-preset-id', preset: buildModularPreset({}, '目标预设')}],
    },
    dstLibState.snapshot,
  );

  await srcRepo.setSetting('userCoreTemplates', [srcTemplate]);
  await dstRepo.setSetting('userCoreTemplates', [dstTemplate]);

  const srcChar = await srcWs.createCharacter({
    name: '顾行舟',
    description: '测试角色',
    personality: '',
    scenario: '',
    firstMessage: '',
    exampleDialogue: '',
    creatorNotes: '',
    tags: [],
    cardRole: 'bard',
    presetId: 'shared-preset-id',
    modelProfileId: 'shared-prof-id',
    defaultCoreTemplateId: 'shared-tpl-id',
    defaultCoreConfig: coreCfg,
  });

  const snapshot = parseSnapshot(await exportSnapshot(srcRepo));

  // First restore into colliding target repo
  const review1 = await inspectRestore(dstRepo, snapshot, {includeVectorIndex: false});
  assert.equal(review1.canApply, true);
  await applyRestoreReview(dstRepo, review1, true);

  const dstProfiles = (await dstRepo.setting<Array<{id: string; name: string}>>('modelProfiles')) ?? [];
  const dstLib = await loadLibraryEditor(dstRepo);
  const dstTemplates = (await dstRepo.setting<CoreTemplate[]>('userCoreTemplates')) ?? [];

  const remappedProf = dstProfiles.find(p => p.id.startsWith('backup-profile:') && p.name.includes('来源连接'));
  const remappedPreset = dstLib.library.items.find(p => p.id.startsWith('backup-preset:') && p.preset.name === '来源预设');
  const remappedTpl = dstTemplates.find(tpl => tpl.id.startsWith('backup-core-template:') && tpl.name.includes('来源心境模板'));

  assert.ok(remappedProf, 'conflicting profile must be remapped to backup-profile:*');
  assert.ok(remappedPreset, 'conflicting preset must be remapped to backup-preset:*');
  assert.ok(remappedTpl, 'conflicting template must be remapped to backup-core-template:*');

  const restoredChar = (await dstRepo.list()).find(
    (r): r is Character => r.kind === 'character' && !r.deletedAt && (r.id === srcChar.id || r.restoredFrom === srcChar.id),
  );
  assert.ok(restoredChar);
  assert.equal(restoredChar.modelProfileId, remappedProf.id);
  assert.equal(restoredChar.presetId, remappedPreset.id);
  assert.equal(restoredChar.defaultCoreTemplateId, remappedTpl.id);

  // Second restore with the exact same snapshot must align and reuse without copying a duplicate character
  const review2 = await inspectRestore(dstRepo, snapshot, {includeVectorIndex: false});
  assert.equal(review2.counts.copy, 0);
  const charMapping = review2.mapping.find(m => m.kind === 'character' && m.sourceId === srcChar.id);
  assert.equal(charMapping?.action, 'reuse');
});

test('P1-1: exportCard and parseCard preserve cardRole and defaultCoreConfig without leaking onto plain cards', () => {
  const coreCfg = createCoreConfig('陈望舒', 'immersive', {enabled: true});
  const bardChar: Character = {
    id: 'char-bard-1',
    kind: 'character',
    revision: 'rev-1',
    parentRevision: null,
    updatedAt: '2026-12-03T01:00:00.000Z',
    deletedAt: null,
    name: '陈望舒',
    description: '游吟诗人卡片',
    personality: '温柔',
    scenario: '旧书店',
    firstMessage: '夜深了。',
    exampleDialogue: '',
    creatorNotes: '',
    tags: ['诗人'],
    cardRole: 'bard',
    defaultCoreConfig: coreCfg,
  };

  const exported = exportCard(bardChar);
  const parsed = parseCard(exported);
  assert.equal(parsed.cardRole, 'bard');
  assert.deepEqual(parsed.defaultCoreConfig, coreCfg);

  const plainChar: Character = {
    ...bardChar,
    cardRole: undefined,
    defaultCoreConfig: undefined,
    sourceData: exported,
  };
  const parsedPlain = parseCard(exportCard(plainChar));
  assert.equal(parsedPlain.cardRole, undefined);
  assert.equal(parsedPlain.defaultCoreConfig, undefined);
});

test('P1-2: loadModelForCharacter distinguishes missing_key, missing_model, and missing_profile, and UI blocks missing_key fallback', async t => {
  const {repo} = createTestRepo('model-fallback', t);

  // Set global default profile WITH key
  await saveProfile(
    repo,
    {id: 'prof-global', name: '全局主力', config: {kind: 'openai', baseUrl: 'https://global.invalid/v1', model: 'gpt-4.1'}},
    'sk-global-key',
    true,
  );
  await activateProfile(repo, 'prof-global');

  // Set character profile WITHOUT saving its local API key (e.g., right after cloud sync)
  await saveProfile(
    repo,
    {id: 'prof-nokey', name: '专属高端模型', config: {kind: 'openai', baseUrl: 'https://bound.invalid/v1', model: 'claude-opus'}},
    '',
    false,
  );
  const missingKeySel = await loadModelForCharacter(repo, {modelProfileId: 'prof-nokey'});
  assert.equal(missingKeySel.isCharacterBound, false);
  assert.equal(missingKeySel.fallbackMissing, true);
  assert.equal(missingKeySel.fallbackReason, 'missing_key');
  assert.equal(missingKeySel.boundProfileName, '专属高端模型');

  // Deleted profile -> missing_profile
  const missingProfSel = await loadModelForCharacter(repo, {modelProfileId: 'prof-deleted'});
  assert.equal(missingProfSel.isCharacterBound, false);
  assert.equal(missingProfSel.fallbackMissing, true);
  assert.equal(missingProfSel.fallbackReason, 'missing_profile');

  // Complete profile -> missing_model when model string empty
  await saveProfile(
    repo,
    {id: 'prof-nomodel', name: '未填模型名', config: {kind: 'openai', baseUrl: 'https://bound.invalid/v1', model: ''}},
    'sk-bound-key',
    false,
  );
  const missingModelSel = await loadModelForCharacter(repo, {modelProfileId: 'prof-nomodel'});
  assert.equal(missingModelSel.fallbackReason, 'missing_model');
  assert.equal(missingModelSel.boundProfileName, '未填模型名');

  // Valid bound profile -> uses bound key/model with no fallbackReason
  await saveProfile(
    repo,
    {id: 'prof-ready', name: '就绪专属模型', config: {kind: 'openai', baseUrl: 'https://bound.invalid/v1', model: 'claude-sonnet'}},
    'sk-ready-key',
    false,
  );
  const readySel = await loadModelForCharacter(repo, {modelProfileId: 'prof-ready'});
  assert.equal(readySel.isCharacterBound, true);
  assert.equal(readySel.fallbackMissing, false);
  assert.equal(readySel.fallbackReason, undefined);
  assert.equal(readySel.key, 'sk-ready-key');

  // Verify UI enforces throw on missing_key instead of silently billing global profile
  const uiSrc = readFileSync(join(process.cwd(), 'src/ui.tsx'), 'utf8');
  assert.ok(uiSrc.includes("modelSelection.fallbackReason==='missing_key'"));
  assert.ok(uiSrc.includes('throw Error(`人物卡绑定的模型连接'));
  assert.ok(uiSrc.includes("modelSelection.fallbackReason==='missing_profile'"));
});

test('P2-1: CharacterDeleteModal guards checkbox defaults with one-time ref per character.id', () => {
  const src = readFileSync(join(process.cwd(), 'src/character-delete.tsx'), 'utf8');
  assert.ok(src.includes('defaultsAppliedForRef'));
  assert.ok(src.includes('if(defaultsAppliedForRef.current===character.id)return;'));
});
