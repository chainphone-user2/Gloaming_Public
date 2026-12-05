import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Character, Persona, Session, WorldBook, WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import {
  BUILTIN_PACKS_SEEDED_KEY,
  ensureBuiltinCharacterPacksSeeded,
  restoreBuiltinCharacterPacks,
} from '../src/services/builtin-packs';
import { deleteCharacter } from '../src/services/character-delete';
import { loadLibrary, loadPresetForCharacter, saveLibrary } from '../src/services/preset';
import { loadUserCoreTemplates } from '../src/services/psychology/core-adapter';
import { prepareContext } from '../src/services/request-context';
import { deleteWorkshopLibraryItem, loadWorkshopLibrary } from '../src/services/workshop-store';
import { Workspace } from '../src/services/workspace';

function createRepo(tag: string) {
  const dbName = `builtin-packs-${tag}-${crypto.randomUUID()}`;
  const repo = new Repository(dbName);
  return { repo, workspace: new Workspace(repo) };
}

test('first-run seeds Julien Sorel (with Mathilde persona & all bindings), Bard Tolkien, and Workshop Library copies', async () => {
  const { repo } = createRepo('seed');
  try {
    const beforeLib = await loadLibrary(repo);

    const first = await ensureBuiltinCharacterPacksSeeded(repo);
    assert.deepEqual(first.installed, ['于连·索黑尔', '托尔金']);
    assert.deepEqual(first.installedPersonas, ['玛蒂尔德·德·拉莫尔']);
    assert.equal(first.installedLibraryCount, 6);
    assert.deepEqual(first.skipped, []);
    assert.equal(first.presetLibraryChanged, true);

    const records = await repo.list();
    const activeChars = records.filter((r): r is Character => r.kind === 'character' && !r.deletedAt);
    assert.equal(activeChars.length, 2);

    const activePersonas = records.filter((r): r is Persona => r.kind === 'persona' && !r.deletedAt);
    assert.equal(activePersonas.length, 1);
    const mathilde = activePersonas[0];
    assert.equal(mathilde.name, '玛蒂尔德·德·拉莫尔');
    assert.ok(mathilde.description.includes('拉莫尔侯爵之女'));
    assert.ok(mathilde.description.includes('圣心修道院'));
    assert.ok(mathilde.description.includes('博尼法斯·德·拉莫尔'));
    assert.ok(mathilde.description.includes('克鲁瓦兹努瓦侯爵'));

    const julien = activeChars.find(c => c.name === '于连·索黑尔');
    const tolkien = activeChars.find(c => c.name === '托尔金');
    assert.ok(julien, 'Julien Sorel character should exist');
    assert.ok(tolkien, 'Tolkien bard character should exist');

    // Verify Julien card, bound persona, worldbook, renamed style preset, psychology core + template, and main session
    assert.equal(julien.cardRole, 'standard');
    assert.equal(julien.personaId, mathilde.id, 'Julien character should bind Mathilde as default user persona');
    assert.ok(!/spec/i.test(julien.creatorNotes ?? ''), 'Julien creatorNotes must not contain deprecated SPEC');
    assert.ok(julien.worldBookIds && julien.worldBookIds.length === 1, 'Julien should bind 1 worldbook');

    const julienBook = records.find(
      (r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && r.id === julien.worldBookIds![0],
    );
    assert.ok(julienBook, 'Julien worldbook should exist');
    assert.equal(julienBook.title, '于连·索黑尔 · 纯事实知识库');
    const julienEntries = records.filter(
      (r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === julienBook.id,
    );
    assert.equal(julienEntries.length, 4);
    assert.ok(julienEntries.every(e => e.enabled && e.mode === 'keyword' && (e.keywords?.length ?? 0) > 0));

    assert.ok(julien.presetId, 'Julien should have a bound presetId');
    const julienPresetResolved = await loadPresetForCharacter(repo, julien);
    assert.equal(julienPresetResolved.isCharacterBound, true);
    const julienPreset = julienPresetResolved.preset;
    assert.equal(julienPreset.name, '于连·索黑尔 · 19世纪古典现实主义风格包');
    assert.ok(!/spec/i.test(julienPreset.name), 'Julien preset name must not contain deprecated SPEC');
    assert.ok(
      julienPreset.blocks.some(b => b.name === '核心基调与冲突优先级（Soul & Priority）' && b.enabled),
      'Julien preset should include Soul & Priority block',
    );
    assert.ok(
      julienPreset.blocks.some(b => b.name === '常态叙事与对话色谱（Craft & Spectrum）' && b.enabled),
      'Julien preset should include Craft & Spectrum block',
    );
    assert.ok(
      julienPreset.blocks.some(b => b.name === '弹性节奏规则（Pacing Rules）' && b.enabled),
      'Julien preset should include Pacing Rules block',
    );

    assert.ok(julien.defaultCoreConfig, 'Julien should have defaultCoreConfig bound');
    assert.ok(
      julien.defaultCoreConfig.fields.some(f => f.key === 'dignity_armor') &&
        julien.defaultCoreConfig.fields.some(f => f.key === 'trust_equality'),
      'Julien defaultCoreConfig should contain normalized numeric fields',
    );
    assert.equal(julien.defaultCoreConfig.flags?.length, 4);
    assert.equal(julien.defaultCoreConfig.rules.length, 6);

    const coreTemplates = await loadUserCoreTemplates(repo);
    const julienCoreTpl = coreTemplates.find(t => t.name === '于连·索黑尔 · 心理矩阵');
    assert.ok(julienCoreTpl, 'Julien psychology core template should be stored in userCoreTemplates');
    assert.equal(julien.defaultCoreTemplateId, julienCoreTpl.id);

    const julienMain = records.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === julien.mainSessionId,
    );
    assert.ok(julienMain, 'Julien main session should exist');
    assert.equal(julienMain.title, '于连·索黑尔 · 主线');
    assert.equal(julienMain.personaId, mathilde.id, 'Julien main session should bind Mathilde persona');
    assert.equal(julienMain.userName, '玛蒂尔德·德·拉莫尔');
    assert.ok(julienMain.characterStateConfig?.enabled, 'Julien main session should have characterStateConfig enabled');
    assert.equal(julienMain.characterStateConfig?.targetName, '玛蒂尔德·德·拉莫尔');
    assert.ok(julienMain.characterState, 'Julien main session should have initialized characterState');

    // Verify Tolkien bard card, bare preset, and main session
    assert.equal(tolkien.cardRole, 'bard');
    assert.ok(tolkien.presetId, 'Tolkien should have a bound presetId');
    const tolkienPresetResolved = await loadPresetForCharacter(repo, tolkien);
    assert.equal(tolkienPresetResolved.isCharacterBound, true);
    const tolkienPreset = tolkienPresetResolved.preset;
    assert.equal(tolkienPreset.name, '托尔金 · 极简裸挂预设');
    assert.ok(
      tolkienPreset.blocks.some(
        b => b.name === '托尔金 · 语言风格 Prompt（原文直挂）' && b.content.includes('托尔金风格以庄重、宏大的史诗叙事见长'),
      ),
      'Tolkien preset should contain verbatim style prompt block',
    );

    const tolkienMain = records.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === tolkien.mainSessionId,
    );
    assert.ok(tolkienMain, 'Tolkien main session should exist');
    assert.equal(tolkienMain.title, '托尔金 · 故事集');

    // Verify Workshop Library copies (6 assets)
    const workshopItems = await loadWorkshopLibrary(repo);
    assert.equal(workshopItems.length, 6);
    assert.ok(workshopItems.some(i => i.kind === 'character' && i.name === '于连·索黑尔 · 标准包'));
    assert.ok(workshopItems.some(i => i.kind === 'worldbook' && i.name === '于连·索黑尔 · 纯事实知识库'));
    assert.ok(workshopItems.some(i => i.kind === 'psychology' && i.name === '于连·索黑尔 · 心理矩阵'));
    assert.ok(workshopItems.some(i => i.kind === 'preset' && i.name === '于连·索黑尔 · 19世纪古典现实主义风格包'));
    assert.ok(workshopItems.some(i => i.kind === 'character' && i.name === '托尔金 · 游吟诗人'));
    assert.ok(workshopItems.some(i => i.kind === 'preset' && i.name === '托尔金 · 极简裸挂预设'));
    assert.ok(
      workshopItems.every(i => !/spec/i.test(i.name)),
      'Workshop library item names must not contain deprecated SPEC',
    );

    // Global active preset must remain the default preset (not hijacked by Julien or Tolkien)
    const afterLib = await loadLibrary(repo);
    assert.notEqual(afterLib.activeId, julien.presetId);
    assert.notEqual(afterLib.activeId, tolkien.presetId);
    const activeGlobalPreset = afterLib.items.find(i => i.id === afterLib.activeId);
    assert.ok(activeGlobalPreset, 'Default global active preset should exist');
    assert.notEqual(activeGlobalPreset.preset.name, julienPreset.name);
    assert.notEqual(activeGlobalPreset.preset.name, tolkienPreset.name);
    assert.equal(afterLib.items.length, beforeLib.items.length + 2);

    // Seed markers stored
    const seedMap = await repo.setting<Record<string, unknown>>(BUILTIN_PACKS_SEEDED_KEY);
    assert.ok(seedMap?.['builtin:julien_sorel']);
    assert.ok(seedMap?.['builtin:tolkien_bard']);
    assert.ok(seedMap?.['builtin:mathilde_de_la_mole']);
    assert.ok(seedMap?.['builtin:workshop_library']);

    // Second boot call is a strict no-op
    const second = await ensureBuiltinCharacterPacksSeeded(repo);
    assert.deepEqual(second.installed, []);
    assert.deepEqual(second.installedPersonas, []);
    assert.equal(second.installedLibraryCount, 0);
    assert.deepEqual(second.updatedBindings, []);
    assert.deepEqual(second.skipped, []);
    assert.equal(second.presetLibraryChanged, false);
  } finally {
    await repo.close();
  }
});

test('deleting built-in character, persona, and library item is respected on reboot and manual restore recovers only missing assets', async () => {
  const { repo, workspace } = createRepo('delete-restore');
  try {
    await ensureBuiltinCharacterPacksSeeded(repo);

    const beforeRecords = await repo.list();
    const julien = beforeRecords.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    const mathilde = beforeRecords.find(
      (r): r is Persona => r.kind === 'persona' && !r.deletedAt && r.name === '玛蒂尔德·德·拉莫尔',
    )!;
    const libBeforeDelete = await loadWorkshopLibrary(repo);
    const julienPsychLibItem = libBeforeDelete.find(i => i.kind === 'psychology' && i.name === '于连·索黑尔 · 心理矩阵')!;
    assert.ok(julien && mathilde && julienPsychLibItem);

    // Delete Julien, Mathilde persona, and one workshop library item
    await deleteCharacter(repo, julien, null);
    await workspace.removeRecord(mathilde);
    await deleteWorkshopLibraryItem(repo, julienPsychLibItem.id);

    // Reboot seeding MUST NOT resurrect any deleted items
    const reboot = await ensureBuiltinCharacterPacksSeeded(repo);
    assert.deepEqual(reboot.installed, []);
    assert.deepEqual(reboot.installedPersonas, []);
    assert.equal(reboot.installedLibraryCount, 0);
    const afterDeleteRecords = await repo.list();
    assert.equal(
      afterDeleteRecords.filter((r): r is Character => r.kind === 'character' && !r.deletedAt).length,
      1,
    );
    assert.equal(
      afterDeleteRecords.filter((r): r is Persona => r.kind === 'persona' && !r.deletedAt).length,
      0,
    );
    assert.equal((await loadWorkshopLibrary(repo)).length, 5);

    // Manual restore recovers only missing Julien, Mathilde (re-bound to Julien), and the missing library item
    const libBeforeRestore = await loadLibrary(repo);
    const restored = await restoreBuiltinCharacterPacks(repo);
    assert.deepEqual(restored.restored, ['于连·索黑尔']);
    assert.deepEqual(restored.restoredPersonas, ['玛蒂尔德·德·拉莫尔']);
    assert.equal(restored.restoredLibraryCount, 1);
    assert.deepEqual(restored.skipped, ['托尔金']);

    const afterRestoreRecords = await repo.list();
    const activeChars = afterRestoreRecords.filter(
      (r): r is Character => r.kind === 'character' && !r.deletedAt,
    );
    assert.equal(activeChars.length, 2);

    const restoredMathilde = afterRestoreRecords.find(
      (r): r is Persona => r.kind === 'persona' && !r.deletedAt && r.name === '玛蒂尔德·德·拉莫尔',
    )!;
    const restoredJulien = activeChars.find(c => c.name === '于连·索黑尔')!;
    const restoredJulienMain = afterRestoreRecords.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === restoredJulien.mainSessionId,
    )!;
    assert.equal(restoredJulien.personaId, restoredMathilde.id);
    assert.equal(restoredJulienMain.personaId, restoredMathilde.id);

    const activeJulienBooks = afterRestoreRecords.filter(
      (r): r is WorldBook =>
        r.kind === 'worldBook' && !r.deletedAt && r.title === '于连·索黑尔 · 纯事实知识库',
    );
    assert.equal(activeJulienBooks.length, 1, 'Should reuse orphaned Julien worldbook without duplication');

    const libAfterRestore = await loadLibrary(repo);
    assert.equal(libAfterRestore.items.length, libBeforeRestore.items.length, 'Should reuse existing presets without duplication');
    assert.equal((await loadWorkshopLibrary(repo)).length, 6);

    // Calling restore again when everything exists is a skip-all no-op
    const secondRestore = await restoreBuiltinCharacterPacks(repo);
    assert.deepEqual(secondRestore.restored, []);
    assert.deepEqual(secondRestore.restoredPersonas, []);
    assert.equal(secondRestore.restoredLibraryCount, 0);
    assert.deepEqual(secondRestore.updatedBindings, []);
    assert.deepEqual(secondRestore.skipped, ['于连·索黑尔', '托尔金']);
  } finally {
    await repo.close();
  }
});

test('v1 -> v2 boot upgrade seeds Mathilde persona, binds her to existing Julien, and populates Workshop Library without duplicating characters', async () => {
  const { repo, workspace } = createRepo('upgrade-v1-v2');
  try {
    // First seed everything, then strip Mathilde, Julien's persona/template bindings, and Workshop Library to simulate a v1 profile
    await ensureBuiltinCharacterPacksSeeded(repo);
    const records = await repo.list();
    const mathilde = records.find(
      (r): r is Persona => r.kind === 'persona' && !r.deletedAt && r.name === '玛蒂尔德·德·拉莫尔',
    )!;
    const julien = records.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    const julienMain = records.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === julien.mainSessionId,
    )!;

    await workspace.removeRecord(mathilde);
    await workspace.save({ ...julien, personaId: null, defaultCoreTemplateId: null });
    await workspace.save({ ...julienMain, personaId: null, userName: undefined, userDescription: undefined });
    await repo.setSetting('workshopLibrary', []);
    await repo.setSetting('userCoreTemplates', []);
    await repo.setSetting(BUILTIN_PACKS_SEEDED_KEY, {
      'builtin:julien_sorel': { version: 1, seededAt: '2026-01-01T00:00:00.000Z' },
      'builtin:tolkien_bard': { version: 1, seededAt: '2026-01-01T00:00:00.000Z' },
    });

    const upgraded = await ensureBuiltinCharacterPacksSeeded(repo);
    assert.deepEqual(upgraded.installed, []);
    assert.deepEqual(upgraded.installedPersonas, ['玛蒂尔德·德·拉莫尔']);
    assert.deepEqual(upgraded.updatedBindings, ['于连·索黑尔']);
    assert.equal(upgraded.installedLibraryCount, 6);

    const postRecords = await repo.list();
    assert.equal(
      postRecords.filter((r): r is Character => r.kind === 'character' && !r.deletedAt).length,
      2,
      'Upgrade must not duplicate characters',
    );
    const newMathilde = postRecords.find(
      (r): r is Persona => r.kind === 'persona' && !r.deletedAt && r.name === '玛蒂尔德·德·拉莫尔',
    )!;
    const upgradedJulien = postRecords.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    const upgradedMain = postRecords.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === upgradedJulien.mainSessionId,
    )!;
    assert.equal(upgradedJulien.personaId, newMathilde.id);
    assert.ok(upgradedJulien.defaultCoreTemplateId);
    assert.equal(upgradedMain.personaId, newMathilde.id);
    assert.equal(upgradedMain.userName, '玛蒂尔德·德·拉莫尔');
    assert.equal(upgradedMain.characterStateConfig?.targetName, '玛蒂尔德·德·拉莫尔');
    assert.equal((await loadWorkshopLibrary(repo)).length, 6);
  } finally {
    await repo.close();
  }
});

test('both built-in character packs assemble valid request contexts including Mathilde persona for Julien', async () => {
  const { repo } = createRepo('context');
  try {
    await ensureBuiltinCharacterPacksSeeded(repo);
    const records = await repo.list();

    const julien = records.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    const julienMain = records.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === julien.mainSessionId,
    )!;
    const { preset: julienPreset } = await loadPresetForCharacter(repo, julien);

    const julienCtx = await prepareContext(
      repo,
      julien,
      julienMain,
      julienPreset,
      records,
      [{ role: 'user', text: '我听说你出身维里埃的锯木厂。' }],
      undefined,
      'normal',
    );
    const julienText = julienCtx.turns.map(t => t.text).join('\n');
    assert.ok(julienText.includes('于连·索黑尔'), 'Julien character description should be injected');
    assert.ok(julienText.includes('玛蒂尔德·德·拉莫尔'), 'Mathilde bound persona should be injected into Julien context');
    assert.ok(julienText.includes('拉莫尔侯爵之女'), 'Mathilde persona details should be injected into Julien context');
    assert.ok(julienText.includes('四态情绪对话色谱'), 'Julien bound style preset should be injected');
    assert.ok(julienText.includes('弗朗什-孔泰地区的维里埃小城'), 'Julien keyword worldbook entry should trigger');
    assert.ok(julienText.includes('伪善盔甲与戒备值'), 'Julien psychology core state should be injected');

    const tolkien = records.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '托尔金',
    )!;
    const tolkienMain = records.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === tolkien.mainSessionId,
    )!;
    const { preset: tolkienPreset } = await loadPresetForCharacter(repo, tolkien);

    const tolkienCtx = await prepareContext(
      repo,
      tolkien,
      tolkienMain,
      tolkienPreset,
      records,
      [{ role: 'user', text: '请讲一段北境商旅越过迷雾山脉的开篇。' }],
      undefined,
      'normal',
    );
    const tolkienText = tolkienCtx.turns.map(t => t.text).join('\n');
    assert.ok(tolkienText.includes('托尔金风格以庄重、宏大的史诗叙事见长'), 'Tolkien bare bard style prompt should be injected');
    assert.ok(tolkienText.includes('约翰·罗纳德·瑞尔·托尔金'), 'Tolkien bard bio should be injected');
  } finally {
    await repo.close();
  }
});

test('P1-1: restoring deleted pack or backfilling missing presetId reuses same-name custom preset without overwriting user edits', async () => {
  const { repo } = createRepo('preserve-preset');
  try {
    await ensureBuiltinCharacterPacksSeeded(repo);
    const lib = await loadLibrary(repo);
    const julienPresetItem = lib.items.find(i => i.preset.name.includes('于连'))!;
    assert.ok(julienPresetItem);
    const customMarker = 'USER_CUSTOM_PRESET_EDIT_KEEP_ME';
    julienPresetItem.preset.blocks[0].content += `\n${customMarker}`;
    await saveLibrary(repo, lib);

    // 1. Clear character presetId and backfill via restore -> must reuse existing same-name preset without overwriting
    const records1 = await repo.list();
    const julien1 = records1.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    await repo.putMany([{ ...julien1, presetId: undefined }]);
    const backfillRes = await restoreBuiltinCharacterPacks(repo);
    assert.equal(backfillRes.presetLibraryChanged, false);
    const afterBackfillLib = await loadLibrary(repo);
    const kept1 = afterBackfillLib.items.find(i => i.id === julienPresetItem.id)!;
    assert.ok(kept1.preset.blocks[0].content.includes(customMarker));

    // 2. Delete Julien character completely and restore -> must reuse existing same-name preset without overwriting
    const julienAfter = (await repo.list()).find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    await deleteCharacter(repo, julienAfter, null);
    const restoreRes = await restoreBuiltinCharacterPacks(repo);
    assert.deepEqual(restoreRes.restored, ['于连·索黑尔']);
    assert.equal(restoreRes.presetLibraryChanged, false);

    const afterRestoreLib = await loadLibrary(repo);
    const kept2 = afterRestoreLib.items.find(i => i.id === julienPresetItem.id)!;
    assert.ok(kept2.preset.blocks[0].content.includes(customMarker));
    const julien2 = (await repo.list()).find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    assert.equal(julien2.presetId, julienPresetItem.id);
  } finally {
    await repo.close();
  }
});

test('P1-2: duplicating Julien strips builtinPackId so deleting original allows restore without colliding with duplicate', async () => {
  const { repo, workspace } = createRepo('duplicate-restore');
  try {
    const uiSrc = readFileSync(new URL('../src/ui.tsx', import.meta.url), 'utf8');
    assert.ok(
      uiSrc.includes('delete (clonedSourceData as Record<string,unknown>).builtinPackId;'),
      'quickDuplicateCharacter must strip sourceData.builtinPackId',
    );

    await ensureBuiltinCharacterPacksSeeded(repo);
    const julien = (await repo.list()).find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    const clonedSourceData = structuredClone(julien.sourceData) as Record<string, unknown>;
    delete clonedSourceData.builtinPackId;

    const copy = await workspace.createCharacter({
      name: `${julien.name} 副本`,
      description: julien.description,
      personality: julien.personality ?? '',
      scenario: julien.scenario ?? '',
      firstMessage: julien.firstMessage ?? '',
      exampleDialogue: julien.exampleDialogue ?? '',
      creatorNotes: julien.creatorNotes ?? '',
      tags: [...(julien.tags ?? [])],
      worldBookIds: [...(julien.worldBookIds ?? [])],
      auxiliaryWorldBookIds: [...(julien.auxiliaryWorldBookIds ?? [])],
      personaId: julien.personaId ?? null,
      cardRole: julien.cardRole,
      presetId: julien.presetId ?? null,
      modelProfileId: julien.modelProfileId ?? null,
      sourceData: clonedSourceData,
    });
    assert.equal((copy.sourceData as Record<string, unknown> | undefined)?.builtinPackId, undefined);

    await deleteCharacter(repo, julien, null);
    const restoreRes = await restoreBuiltinCharacterPacks(repo);
    assert.deepEqual(restoreRes.restored, ['于连·索黑尔']);

    const activeChars = (await repo.list()).filter(
      (r): r is Character => r.kind === 'character' && !r.deletedAt,
    );
    assert.ok(activeChars.some(c => c.id === copy.id && c.name === '于连·索黑尔 副本'));
    assert.ok(activeChars.some(c => c.id !== copy.id && c.name === '于连·索黑尔'));
  } finally {
    await repo.close();
  }
});

test('P1-3: v1-to-v2 upgrade backfill preserves custom character persona on main session and passes latest character snapshot', async () => {
  const { repo, workspace } = createRepo('v1-v2-upgrade');
  try {
    await ensureBuiltinCharacterPacksSeeded(repo);
    const customPersona = await workspace.persona('自定义旅人', '自定义描述');
    const records = await repo.list();
    const julien = records.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name === '于连·索黑尔',
    )!;
    const mainSession = records.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === julien.mainSessionId,
    )!;

    // Simulate v1 state: character bound to custom persona, main session lacks personaId & core config
    await repo.putMany([
      { ...julien, personaId: customPersona.id },
      { ...mainSession, personaId: undefined, characterStateConfig: undefined, characterState: undefined },
    ]);
    const prevStamp = (await repo.setting<Record<string, { version: number; seededAt: string }>>(BUILTIN_PACKS_SEEDED_KEY)) ?? {};
    await repo.setSetting(BUILTIN_PACKS_SEEDED_KEY, {
      ...prevStamp,
      'builtin:julien_sorel': { version: 0, seededAt: '2026-01-01T00:00:00.000Z' },
    });

    const upgraded = await ensureBuiltinCharacterPacksSeeded(repo);
    assert.ok(upgraded.updatedBindings.includes('于连·索黑尔'));

    const freshRecords = await repo.list();
    const freshJulien = freshRecords.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.id === julien.id,
    )!;
    const freshSession = freshRecords.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === mainSession.id,
    )!;
    assert.equal(freshJulien.personaId, customPersona.id);
    assert.equal(freshSession.personaId, undefined, 'Must not overwrite main session with Mathilde when character has custom persona');
    assert.equal(freshSession.characterStateConfig?.enabled, true);
    assert.equal(
      freshSession.characterStateConfig?.targetName,
      customPersona.name,
      'applySessionCoreToRecord should read latest character snapshot with custom persona',
    );
  } finally {
    await repo.close();
  }
});

test('P2-1: concurrent cold-start seeding handles CAS conflict cleanly and signals concurrentlySeeded', async () => {
  const { repo } = createRepo('concurrent-boot');
  try {
    const [first, second] = await Promise.all([
      ensureBuiltinCharacterPacksSeeded(repo),
      ensureBuiltinCharacterPacksSeeded(repo),
    ]);

    const installedTotal = first.installed.length + second.installed.length;
    assert.equal(installedTotal, 2, 'Exactly one tab installs the 2 built-in characters without duplication');
    assert.ok(
      first.concurrentlySeeded || second.concurrentlySeeded || (first.installed.length === 2 && second.installed.length === 0),
      'Losing tab either observes concurrentlySeeded or short-circuits cleanly after seeding completes',
    );

    const activeChars = (await repo.list()).filter(
      (r): r is Character => r.kind === 'character' && !r.deletedAt,
    );
    assert.equal(activeChars.length, 2);
  } finally {
    await repo.close();
  }
});
