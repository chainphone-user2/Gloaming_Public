import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import 'fake-indexeddb/auto';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { stamp, type WorldBook, type WorldEntry } from '../src/core/models';
import {
  buildModularPreset,
  isModularManagedIdentifier,
  LOCKED_BASE_IDENTIFIERS,
  MODULAR_BLOCK_IDS,
} from '../src/core/modular-preset';
import {
  WORKSHOP_ASSET_META,
  overlayStylePackOntoPreset,
  validateWorkshopAsset,
  validateWorkshopStylePack,
  type WorkshopStylePackDraft,
  type WorkshopWorldBookDraft,
  type WorkshopPsychologyDraft,
  type WorkshopCharacterBundleDraft,
} from '../src/core/workshop';
import {
  applyStylePackToActivePreset,
  importWorkshopCharacterBundle,
  importWorkshopPsychology,
  importWorkshopWorldBook,
} from '../src/services/workshop';
import {
  buildWorkshopExportFilename,
  deleteWorkshopLibraryItem,
  listWorkshopStylePacks,
  loadWorkshopLibrary,
  loadWorkshopScratchpad,
  saveWorkshopLibraryItem,
  saveWorkshopScratchpad,
  updateWorkshopLibraryItem,
} from '../src/services/workshop-store';
import { loadLibraryEditor, saveLibrary } from '../src/services/preset';
import {
  automaticWorldBookReasonLabel,
  classifySessionWorldBooks,
  effectiveWorldEntries,
} from '../src/services/world-books';

async function openFreshRepo(t: { after: (fn: () => void | Promise<void>) => void }, prefix: string) {
  const repo = new Repository(`${prefix}-${Date.now()}-${Math.random()}`);
  t.after(() => repo.close());
  const workspace = new Workspace(repo);
  return { repo, workspace };
}

test('Stage B revert: cloud vector sync files, D1 migration, and UI mounts are completely removed', () => {
  const root = process.cwd();
  const removedPaths = [
    'functions/api/sync/vectors.ts',
    'functions/api/sync/vectors/shards/[hash].ts',
    'migrations/0002_vector_sync.sql',
    'src/services/vector-cloud-sync.ts',
    'src/vector-cloud-sync-section.tsx',
    'tests/vector-cloud-sync.test.ts',
  ];
  for (const rel of removedPaths) {
    assert.equal(existsSync(join(root, rel)), false, `${rel} must be deleted`);
  }

  const cloudPanel = readFileSync(join(root, 'src/cloud-sync-panel.tsx'), 'utf8');
  const ragPanel = readFileSync(join(root, 'src/rag-panel.tsx'), 'utf8');
  const middleware = readFileSync(join(root, 'functions/api/sync/_middleware.ts'), 'utf8');
  assert.equal(cloudPanel.includes('VectorCloudSyncSection'), false);
  assert.equal(ragPanel.includes('VectorCloudSyncSection'), false);
  assert.equal(middleware.includes('X-Vector-Shard-Bytes'), false);
  assert.equal(middleware.includes('DELETE'), false);
});

test('D1 mobile reading overflow guards cover reading-mode grid, streaming bubble, inline editor, card-text, tables, and bilingual panels', () => {
  const root = process.cwd();
  const workbenchCss = readFileSync(join(root, 'src/workbench.css'), 'utf8');
  const polishCss = readFileSync(join(root, 'src/ui-polish.css'), 'utf8');
  const presetCss = readFileSync(join(root, 'src/preset-editor.css'), 'utf8');

  assert.match(polishCss, /\.reading-mode \.messages article\.streaming-message-article[\s\S]*grid-template-columns:minmax\(0,1fr\)/);
  assert.match(polishCss, /\.message-inline-editor\s*\{[\s\S]*box-sizing:border-box/);
  assert.match(polishCss, /\.message-inline-editor textarea\s*\{[\s\S]*box-sizing:border-box[\s\S]*max-width:100%/);
  assert.match(workbenchCss, /\.message-main-col pre\.card-text\{white-space:pre-wrap;overflow-x:auto\}/);
  assert.match(workbenchCss, /\.message-body table\{display:block;width:100%;max-width:100%;overflow-x:auto/);
  assert.match(workbenchCss, /\.workbench-home\.mode-chat \.bubble-mode \.messages article \.message-main-col\{max-width:calc\(100% - 50px\)\}/);
  assert.match(workbenchCss, /\.workbench-home\.mode-chat \.native-bilingual\{display:flex;flex-direction:column/);
  assert.match(presetCss, /\.opening-guide-card\{[^}]*box-sizing:border-box/);
});

test('D2 Workshop instant scratchpad persists across reloads, handles concurrent updates, and tab sits right after preset', async t => {
  const { repo } = await openFreshRepo(t, 'stage-d-notes');
  const initial = await loadWorkshopScratchpad(repo);
  assert.equal(initial.content, '');
  assert.equal(initial.version, 1);

  const first = await saveWorkshopScratchpad(repo, '角色台词灵感：\n雨夜码头灯塔每整点响铃。');
  assert.ok(first.updatedAt.length > 0);

  const reloaded = await loadWorkshopScratchpad(repo);
  assert.equal(reloaded.content, '角色台词灵感：\n雨夜码头灯塔每整点响铃。');
  assert.equal(reloaded.updatedAt, first.updatedAt);

  // P0-1 FIFO strict ordering: concurrent saves MUST commit strictly in call order ('A' -> 'AB' -> 'ABC') without old write overwriting newer draft
  await Promise.all([
    saveWorkshopScratchpad(repo, 'A'),
    saveWorkshopScratchpad(repo, 'AB'),
    saveWorkshopScratchpad(repo, 'ABC'),
  ]);
  const settled = await loadWorkshopScratchpad(repo);
  assert.equal(settled.content, 'ABC');

  // Verify UI contract: "标签" tab placed directly after ASSET_KINDS, awaits in-flight flush, locks on load error with reload button
  const panelSrc = readFileSync(join(process.cwd(), 'src/workshop-panel.tsx'), 'utf8');
  const presetTabIdx = panelSrc.indexOf("ASSET_KINDS.map");
  const notesTabIdx = panelSrc.indexOf('aria-label="标签"');
  assert.ok(presetTabIdx > 0 && notesTabIdx > presetTabIdx, '标签 tab must follow ASSET_KINDS ending with 风格包');
  assert.match(panelSrc, /visibilitychange/);
  assert.match(panelSrc, /noteInFlightRef/);
  assert.match(panelSrc, /noteLoadFailed/);
  assert.match(panelSrc, /重新读取/);
  assert.match(panelSrc, /重试保存/);
});

test('D3 Workshop Library centralizes CRUD, export, and one-click import while removing per-module export button', async t => {
  const { repo, workspace } = await openFreshRepo(t, 'stage-d-library');

  // Static contract: WorkshopPanel no longer renders per-module exportJson button
  const panelSrc = readFileSync(join(process.cwd(), 'src/workshop-panel.tsx'), 'utf8');
  assert.equal(panelSrc.includes('function exportJson'), false);
  assert.equal(panelSrc.includes('onClick={exportJson}'), false);
  assert.ok(panelSrc.includes('存入工坊资料'));

  // Save all 4 asset kinds into Workshop Library
  const charItem = await saveWorkshopLibraryItem(repo, {
    kind: 'character',
    payloadJson: WORKSHOP_ASSET_META.character.sampleJson,
  });
  const wbItem = await saveWorkshopLibraryItem(repo, {
    kind: 'worldbook',
    payloadJson: WORKSHOP_ASSET_META.worldbook.sampleJson,
  });
  const psychItem = await saveWorkshopLibraryItem(repo, {
    kind: 'psychology',
    payloadJson: WORKSHOP_ASSET_META.psychology.sampleJson,
  });
  const packItem = await saveWorkshopLibraryItem(repo, {
    kind: 'preset',
    payloadJson: WORKSHOP_ASSET_META.preset.sampleJson,
  });

  const all = await loadWorkshopLibrary(repo);
  assert.equal(all.length, 4);
  assert.equal(buildWorkshopExportFilename(packItem), '冷硬雨夜白描风格包_风格包.json');

  // Edit & persist updated item — verify description syncs into payloadJson (P1-1)
  const edited = await updateWorkshopLibraryItem(repo, packItem.id, {
    name: '雾港胶片风格包',
    description: '高反差雾气描写与克制对白',
    payloadJson: JSON.stringify({
      name: '雾港胶片风格包',
      description: '旧说明应被覆盖',
      customBlocks: [
        { name: '雾港镜头感', content: '多用潮湿反光与远近景切换。', role: 'system', enabled: true, injectionPosition: 0 },
      ],
    }),
  });
  assert.equal(edited.name, '雾港胶片风格包');
  assert.equal(edited.description, '高反差雾气描写与克制对白');
  assert.equal(JSON.parse(edited.payloadJson).description, '高反差雾气描写与克制对白');

  // Clearing description must actually clear both item.description and payloadJson.description (P1-1)
  const cleared = await updateWorkshopLibraryItem(repo, packItem.id, {
    name: '雾港胶片风格包',
    description: '',
    payloadJson: edited.payloadJson,
  });
  assert.equal(cleared.description, undefined);
  assert.equal(JSON.parse(cleared.payloadJson).description, undefined);

  // Verify WorkshopLibraryPanel passes target characterName when validating psychology (P1-3)
  const libPanelSrc = readFileSync(join(process.cwd(), 'src/workshop-library-panel.tsx'), 'utf8');
  assert.match(libPanelSrc, /characterName:\s*targetPsychCharName/);

  // One-click import from Workshop Library into Theater works for character, worldbook, psychology
  const charValidated = validateWorkshopAsset('character', charItem.payloadJson);
  assert.equal(charValidated.ok, true);
  const actorBundle = await importWorkshopCharacterBundle(workspace, repo, {
    character: charValidated.normalized as WorkshopCharacterBundleDraft['character'],
  });
  assert.equal(actorBundle.character.name, '新角色');

  const wbValidated = validateWorkshopAsset('worldbook', wbItem.payloadJson);
  const wbImported = await importWorkshopWorldBook(repo, wbValidated.normalized as WorkshopWorldBookDraft, actorBundle.character.id);
  assert.ok(wbImported.entries.length >= 2);

  const sess = await workspace.session(actorBundle.character.id, '资料库测试会话', '');
  const psychValidated = validateWorkshopAsset('psychology', psychItem.payloadJson);
  const updatedSess = await importWorkshopPsychology(repo, sess.id, (psychValidated.normalized as WorkshopPsychologyDraft).coreConfig);
  assert.equal(updatedSess.characterStateConfig?.enabled, true);

  // Delete item removes only library record
  await deleteWorkshopLibraryItem(repo, wbItem.id);
  const remaining = await loadWorkshopLibrary(repo);
  assert.equal(remaining.length, 3);
  assert.equal(remaining.some(i => i.id === wbItem.id), false);
});

test('D4 Mobile navigation keeps bottom Workshop button, replaces duplicate resources Workshop with Workshop Library, and adds Director Reconcile entry', () => {
  const homeSrc = readFileSync(join(process.cwd(), 'src/workspace-home.tsx'), 'utf8');
  const resourcesSectionStart = homeSrc.indexOf("mobileTab==='resources'");
  const resourcesSectionEnd = homeSrc.indexOf("mobileTab==='memory'");
  assert.ok(resourcesSectionStart > 0 && resourcesSectionEnd > resourcesSectionStart);
  const resourcesBlock = homeSrc.slice(resourcesSectionStart, resourcesSectionEnd);

  assert.equal(resourcesBlock.includes('<b>剧场工坊</b>'), false, 'duplicate 剧场工坊 inside mobile resources must be removed');
  assert.ok(resourcesBlock.includes('<b>工坊资料</b>'), 'mobile resources must contain 工坊资料');
  assert.ok(resourcesBlock.includes('<b>导演小纸条</b>'), 'mobile resources must contain global 导演小纸条');

  const bottomNavBlock = homeSrc.slice(homeSrc.indexOf('mobile-chat-bottom-nav'));
  assert.ok(bottomNavBlock.includes('<span>工坊</span>'), 'mobile bottom nav must preserve 工坊 button');
});

test('D5 Style pack is base-less, migrates legacy full presets cleanly, and overlays onto base presets without altering base config or locked blocks', async t => {
  const { repo } = await openFreshRepo(t, 'stage-d-stylepack');

  // 1. P0-2 Real full 3-tier legacy preset migration strips ALL 6 modular managed base blocks (base01-03, modelPatch, base04Output, depth0Cue) and all markers
  const realLegacyPreset = buildModularPreset(
    { modelPatch: 'claude', sceneHeaderEnabled: true, localValidationEnabled: true, baseLocked: true },
    '旧版完整三段预设',
  );
  const realLegacyWithStyle = {
    ...realLegacyPreset,
    blocks: [
      ...realLegacyPreset.blocks,
      { id: 'style-top', name: '顶部文风段', content: '短句白描，留白克制。', role: 'system', enabled: true, injectionPosition: 0 },
      { id: 'style-d0', name: '尾段节奏提示', content: '每轮结尾留出自然对话钩子。', role: 'system', enabled: true, injectionPosition: 1, injectionDepth: 0 },
    ],
  };
  const legacyRes = validateWorkshopStylePack(realLegacyWithStyle);
  assert.equal(legacyRes.ok, true);
  assert.ok(legacyRes.warnings.length >= 2);
  const pack = legacyRes.normalized as WorkshopStylePackDraft;
  assert.equal(pack.kind, 'stylePack');
  assert.equal(pack.blocks.length, 2, 'must strip all 6 managed base blocks and all markers, keeping only the 2 custom style blocks');
  assert.deepEqual(pack.blocks.map(b => b.name), ['顶部文风段', '尾段节奏提示']);

  // 2. Overlay onto custom base preset preserves modularConfig, modelPatch, sceneHeaderEnabled, baseLocked, locked blocks, and never duplicates managed base blocks
  const basePreset = buildModularPreset(
    { modelPatch: 'gemini', sceneHeaderEnabled: false, localValidationEnabled: true, baseLocked: true },
    'Gemini 基底预设',
  );
  const originalLockedIds = basePreset.blocks
    .filter(b => b.sourceIdentifier && LOCKED_BASE_IDENTIFIERS.has(b.sourceIdentifier))
    .map(b => b.id);

  const { preset: merged, addedCount } = overlayStylePackOntoPreset(basePreset, pack);
  assert.equal(addedCount, 2);
  assert.equal(merged.name, 'Gemini 基底预设');
  assert.equal(merged.modularConfig?.modelPatch, 'gemini');
  assert.equal(merged.modularConfig?.sceneHeaderEnabled, false);
  assert.equal(merged.modularConfig?.baseLocked, true);
  for (const lockedId of originalLockedIds) {
    assert.ok(merged.blocks.some(b => b.id === lockedId), 'locked base block must remain intact');
  }
  const managedCounts = new Map<string, number>();
  for (const b of merged.blocks) {
    if (isModularManagedIdentifier(b.sourceIdentifier)) {
      managedCounts.set(b.sourceIdentifier!, (managedCounts.get(b.sourceIdentifier!) ?? 0) + 1);
    }
  }
  for (const [managedId, count] of managedCounts) {
    assert.ok(count <= 1, `managed block ${managedId} must never be duplicated after overlay (found ${count})`);
  }
  const base04Blocks = merged.blocks.filter(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base04Output);
  assert.equal(base04Blocks.length, 1, 'base04Output must appear exactly once');
  assert.ok(base04Blocks[0].name.includes('纯正文输出规范'), 'sceneHeaderEnabled:false base must keep prose-only base04 without leaking scene-header base04');
  assert.equal(merged.blocks.filter(b => b.name.includes('Claude')).length, 0, 'legacy Claude modelPatch must not leak onto Gemini base');
  const chatIdx = merged.blocks.findIndex(b => b.marker === 'chatHistory');
  const topIdx = merged.blocks.findIndex(b => b.name === '顶部文风段');
  const depthZeroIdx = merged.blocks.findIndex(b => b.name === '尾段节奏提示');
  assert.ok(topIdx >= 0 && topIdx < chatIdx, 'top style block placed before chatHistory');
  assert.ok(depthZeroIdx > chatIdx, '@Depth 0 style block placed after chatHistory');

  // 3. Persist base preset + store style pack in Workshop Library + verify listWorkshopStylePacks & applyStylePackToActivePreset
  const editor = await loadLibraryEditor(repo);
  await saveLibrary(
    repo,
    { activeId: 'base-gemini', items: [{ id: 'base-gemini', preset: basePreset }] },
    editor.snapshot,
  );
  await saveWorkshopLibraryItem(repo, {
    kind: 'preset',
    name: '冷峻独白风格包',
    payloadJson: JSON.stringify({
      name: '冷峻独白风格包',
      customBlocks: [
        { name: '冷峻心理描写', content: '用环境细节暗示内心动摇。', role: 'system', enabled: true, injectionPosition: 0 },
      ],
    }),
  });
  const storedPacks = await listWorkshopStylePacks(repo);
  assert.equal(storedPacks.length, 1);
  assert.equal(storedPacks[0].pack.name, '冷峻独白风格包');

  const applied = await applyStylePackToActivePreset(repo, storedPacks[0].pack);
  assert.equal(applied.presetId, 'base-gemini');
  assert.equal(applied.addedCount, 1);
  const reloadedEditor = await loadLibraryEditor(repo);
  const activePreset = reloadedEditor.library.items.find(i => i.id === reloadedEditor.library.activeId)!.preset;
  assert.equal(activePreset.modularConfig?.modelPatch, 'gemini');
  assert.ok(activePreset.blocks.some(b => b.name === '冷峻心理描写'));

  // Static contract: PresetEditor exposes style-pack layer dropdown beside + and refreshes library when idle on repository.onChange (P1-2)
  const presetEditorSrc = readFileSync(join(process.cwd(), 'src/preset-editor.tsx'), 'utf8');
  assert.ok(presetEditorSrc.includes('aria-label="叠加风格包图层"'));
  assert.ok(presetEditorSrc.includes('overlayStylePackOntoPreset(preset, pack)'));
  assert.match(presetEditorSrc, /if \(!dirtyRef\.current && !busyRef\.current\)/);
});

test('E1 classifySessionWorldBooks matches effectiveWorldEntries across embedded, linked, bound, disabled, plain manual, and unauthorized provenance books', async t => {
  const { repo, workspace } = await openFreshRepo(t, 'stage-e1-worldbooks');
  const actorA = await workspace.character('角色甲', '');
  const actorB = await workspace.character('角色乙', '');
  const sessA = await workspace.session(actorA.id, '甲的主线', '');
  const sessB = await workspace.session(actorB.id, '乙的主线', '');

  const embeddedBook: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    title: '甲内嵌世界书',
    enabled: true,
    binding: 'manual',
    sourceFingerprint: 'fp-card-a',
  };
  const workshopLinkedBook: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    title: '甲工坊关联书',
    enabled: true,
    binding: 'manual',
    // P2-2: standalone imported JSON with only { imported: true } must still be labeled 人物关联书, not 人物卡内嵌关联
    sourceData: { imported: true },
  };
  const disabledLinkedBook: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    title: '甲已停用关联书',
    enabled: false,
    binding: 'manual',
  };
  const charBoundBook: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    title: '甲角色绑定书',
    enabled: true,
    binding: 'character',
    targetId: actorA.id,
  };
  const sessionBoundBook: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    title: '甲会话绑定书',
    enabled: true,
    binding: 'session',
    targetId: sessA.id,
  };
  const plainDetachedManual: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    title: '去元数据普通手动书',
    enabled: true,
    binding: 'manual',
  };
  const otherCharMemoryBook: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    title: '乙专属记忆导出书',
    enabled: true,
    binding: 'manual',
    sourceData: {
      nativeMemoryBook: {
        version: 1,
        scope: 'main',
        characterId: actorB.id,
        ownerId: actorB.id,
        sessionId: sessB.id,
        generatedTitle: '乙专属记忆导出书',
      },
    },
  };

  const makeEntry = (book: WorldBook, title: string): WorldEntry => ({
    ...stamp('worldEntry'),
    kind: 'worldEntry',
    bookId: book.id,
    title,
    content: `${title}正文`,
    category: 'setting',
    enabled: true,
    mode: 'always',
    placement: 'before',
    priority: 10,
  });

  await repo.putMany([
    {
      ...actorA,
      worldBookIds: [embeddedBook.id, workshopLinkedBook.id, disabledLinkedBook.id, sessionBoundBook.id, otherCharMemoryBook.id],
    },
    embeddedBook,
    workshopLinkedBook,
    disabledLinkedBook,
    charBoundBook,
    sessionBoundBook,
    plainDetachedManual,
    otherCharMemoryBook,
    makeEntry(embeddedBook, '内嵌词条'),
    makeEntry(workshopLinkedBook, '工坊关联词条'),
    makeEntry(disabledLinkedBook, '停用词条'),
    makeEntry(charBoundBook, '角色绑定词条'),
    makeEntry(sessionBoundBook, '会话绑定词条'),
    makeEntry(plainDetachedManual, '普通手动词条'),
    makeEntry(otherCharMemoryBook, '乙专属词条'),
  ]);

  const records = await repo.list();
  const classified = classifySessionWorldBooks(records, sessA);

  // Automatic books & exact reasons (sessionBoundBook must show 会话绑定, NOT falsely 人物卡内嵌关联!)
  const reasonByTitle = new Map(classified.automatic.map(x => [x.book.title, automaticWorldBookReasonLabel(x.reason)]));
  assert.equal(reasonByTitle.get('甲内嵌世界书'), '人物卡内嵌关联');
  assert.equal(reasonByTitle.get('甲工坊关联书'), '人物关联书');
  assert.equal(reasonByTitle.get('甲角色绑定书'), '角色绑定');
  assert.equal(reasonByTitle.get('甲会话绑定书'), '会话绑定');
  assert.equal(classified.automatic.length, 4);

  // Disabled automatic book is surfaced separately rather than silently dropped or duplicated as unchecked manual
  assert.deepEqual(classified.disabledAutomatic.map(x => x.book.title), ['甲已停用关联书']);

  // Selectable manual includes plain detached manual book (and current session's own legacy history book if any),
  // and NEVER duplicates automatic, disabled-automatic, unauthorized provenance, or foreign-session history books
  const nonHistoryManual = classified.selectableManual.filter(b => !b.historyForSessionId);
  assert.deepEqual(nonHistoryManual.map(b => b.title), ['去元数据普通手动书']);
  assert.equal(
    classified.selectableManual.some(b => b.historyForSessionId && b.historyForSessionId !== sessA.id),
    false,
    'foreign session legacy history book must not appear in selectableManual',
  );
  const selectableIds = new Set(classified.selectableManual.map(b => b.id));
  for (const excluded of [embeddedBook, workshopLinkedBook, disabledLinkedBook, charBoundBook, sessionBoundBook, otherCharMemoryBook]) {
    assert.equal(selectableIds.has(excluded.id), false, `must not duplicate or expose ${excluded.title} in selectableManual`);
  }

  // Unauthorized provenance book from actorB is isolated and counted
  assert.equal(classified.hiddenUnauthorizedCount, 1);

  // Cross-verify exact agreement with effectiveWorldEntries (real sending engine)
  const effectiveDefault = effectiveWorldEntries(records, sessA);
  assert.deepEqual(
    effectiveDefault.map(e => e.title).sort(),
    ['内嵌词条', '会话绑定词条', '工坊关联词条', '角色绑定词条'].sort(),
  );

  // Manually selecting plainDetachedManual activates it, while attempting to manually add otherCharMemoryBook still stays blocked
  const effectiveWithManual = effectiveWorldEntries(records, {
    ...sessA,
    worldBookIds: [plainDetachedManual.id, otherCharMemoryBook.id],
  });
  assert.deepEqual(
    effectiveWithManual.map(e => e.title).sort(),
    ['内嵌词条', '会话绑定词条', '工坊关联词条', '普通手动词条', '角色绑定词条'].sort(),
  );
});
