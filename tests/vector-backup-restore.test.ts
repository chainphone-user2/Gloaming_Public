import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import type {Character, Message, Session, Summary, WorldBook, WorldEntry} from '../src/core/models';
import {buildIndex, defaultRag, type RagConfig, type VectorIndex, type VectorIndexDraft} from '../src/services/rag';
import {indexSources} from '../src/services/index-sources';
import {embeddingIdentity} from '../src/services/retrieval-connection';
import {exportSnapshot, parseSnapshot, preflightSnapshot} from '../src/services/snapshot';
import {defaultBackupParts, selectBackup} from '../src/services/backup-selection';
import {applyRestoreReview, inspectRestore} from '../src/services/restore-review';
import {buildPublishedVectorBundle, inspectVectorIndexBackupPreview} from '../src/services/vector-transfer';
import {prepareContext} from '../src/services/request-context';
import {createDefaultPreset} from '../src/services/preset';

const newId = () => globalThis.crypto.randomUUID();

function stamp(kind: string) {
  const now = new Date().toISOString();
  return {id: newId(), revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null, kind};
}

function mockVec(text: string, dim = 4): number[] {
  const v = Array.from({length: dim}, () => 0.1);
  if (text.includes('银怀表') || text.includes('钟楼')) {
    v[0] = 1;
    v[1] = 0.3;
  } else if (text.includes('白玫瑰') || text.includes('花园')) {
    v[2] = 1;
    v[3] = 0.2;
  } else {
    v[1] = 0.9;
  }
  return v;
}

async function seedSourceRepo(repo: Repository) {
  const char1: Character = {
    ...stamp('character'),
    kind: 'character',
    name: '林雾',
    description: '旧书店老板',
    personality: '',
    scenario: '',
    firstMessage: '',
    exampleDialogue: '',
    worldBookIds: [],
    mainlineEpoch: 0,
  };
  const session1: Session = {
    ...stamp('session'),
    kind: 'session',
    characterId: char1.id,
    title: '雨夜书店主线',
    background: '',
    conversationType: 'main',
    mainlineEpoch: 0,
    worldIds: [],
    worldBookIds: [],
  };
  char1.mainSessionId = session1.id;
  const msg1: Message = {
    ...stamp('message'),
    kind: 'message',
    sessionId: session1.id,
    role: 'user',
    text: '柜台暗格里藏着一块停在三点的银怀表。',
    createdAt: '2026-01-01T00:00:01.000Z',
    storySequence: 1,
  };
  const sum1: Summary = {
    ...stamp('summary'),
    kind: 'summary',
    sessionId: session1.id,
    from: 1,
    to: 1,
    text: '雨夜书店暗格发现了停在三点的银怀表，与旧钟楼有关。',
    model: 'test-model',
    sources: [{id: msg1.id, text: msg1.text}],
  };
  const book1: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    title: '旧城设定集',
    binding: 'character',
    targetId: char1.id,
    enabled: true,
  };
  const entry1: WorldEntry = {
    ...stamp('worldEntry'),
    kind: 'worldEntry',
    bookId: book1.id,
    title: '银怀表来历',
    content: '三点停摆的银怀表是钟楼守望者的信物。',
    category: 'setting',
    mode: 'semantic',
    enabled: true,
  };
  char1.worldBookIds = [book1.id];

  await repo.putMany([char1, session1, msg1, sum1, book1, entry1]);
  return {char1, session1, msg1, sum1, book1, entry1};
}

test('Stage B3/B4/B5: optional vector export preview, zero API key / draft leakage, fresh restore immediate activation, and partial backup filtering', async () => {
  const srcRepo = new Repository('vec-bak-src-' + Math.random().toString(36).slice(2));
  const dstRepo = new Repository('vec-bak-dst-' + Math.random().toString(36).slice(2));

  const ragConfig: RagConfig = {
    ...defaultRag,
    enabled: true,
    rerank: false,
    embedFormat: 'openai',
    embedUrl: 'https://embed.backup.test/v1/embeddings',
    model: 'bge-m3-backup',
    topK: 4,
  };

  const realFetch = globalThis.fetch;
  let embedCalls: string[][] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === ragConfig.embedUrl) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {input: string | string[]};
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      embedCalls.push(inputs);
      return new Response(
        JSON.stringify({data: inputs.map((text, index) => ({index, embedding: mockVec(text, 4)}))}),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  try {
    const seeded = await seedSourceRepo(srcRepo);
    await srcRepo.setSetting('ragConfig', ragConfig);
    await srcRepo.setSetting('modelKey', 'sk-model-secret-never-export', true);
    await srcRepo.setSetting('retrievalKey:embedding', 'sk-embed-secret-never-export', true);
    await srcRepo.setSetting('retrievalEndpoint:embedding', ragConfig.embedUrl, true);

    const built = await buildIndex(srcRepo, ragConfig, indexSources(await srcRepo.list()));
    assert.ok(built.items.length >= 3);

    // Plant an unfinished draft on source repo
    const srcDraft: VectorIndexDraft = {
      version: 1,
      model: ragConfig.model,
      embedUrl: ragConfig.embedUrl,
      embeddingIdentity: embeddingIdentity(ragConfig),
      builtAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [
        {
          id: 'src-unfinished-draft-id',
          scope: seeded.session1.id,
          text: '未完成草稿不应进入备份',
          vector: [0.1, 0.2, 0.3, 0.4],
          sourceSignature: 'c'.repeat(64),
        } as any,
      ],
    };
    await srcRepo.saveIndexProgress(srcDraft, [], srcDraft.items);

    // 1. Export preview shows model, count, dimensions, estimated size, and draft warning
    const preview = await inspectVectorIndexBackupPreview(srcRepo);
    assert.equal(preview.available, true);
    assert.equal(preview.model, ragConfig.model);
    assert.equal(preview.itemCount, built.items.length);
    assert.equal(preview.dimensions, 4);
    assert.ok(preview.estimatedBytes > 100);
    assert.equal(preview.hasDraft, true);
    assert.equal(preview.draftItemCount, 1);

    // 2. Default export does NOT include vectors
    const plainSnap = await exportSnapshot(srcRepo);
    assert.equal(plainSnap.vectorIndexBackup, undefined);
    assert.equal(preflightSnapshot(plainSnap).vectorItems, 0);

    // 3. Explicit opt-in export includes ONLY published vectors; zero API keys & zero drafts!
    const vecSnap = await exportSnapshot(srcRepo, {includeVectorIndex: true});
    assert.ok(vecSnap.vectorIndexBackup);
    assert.equal(vecSnap.vectorIndexBackup.items.length, built.items.length);
    assert.equal(preflightSnapshot(vecSnap).vectorItems, built.items.length);
    const serialized = JSON.stringify(vecSnap);
    assert.ok(!serialized.includes('sk-model-secret-never-export'));
    assert.ok(!serialized.includes('sk-embed-secret-never-export'));
    assert.ok(!serialized.includes('src-unfinished-draft-id'));
    assert.equal((vecSnap.settings as any)?.vectorIndex, undefined);

    // 4. Partial selection (`world` only) filters out chat/summary vectors
    const worldOnly = selectBackup(vecSnap, ['character', 'world', 'settings']);
    assert.ok(worldOnly.snapshot.vectorIndexBackup);
    assert.equal(worldOnly.snapshot.vectorIndexBackup.items.length, 1);
    assert.equal(worldOnly.snapshot.vectorIndexBackup.items[0].id, seeded.entry1.id);

    // 5. Fresh restore parses, validates, and activates vectors atomically
    const parsed = parseSnapshot(JSON.parse(serialized));
    const review = await inspectRestore(dstRepo, parsed, {includeVectorIndex: true});
    assert.equal(review.canApply, true);
    assert.ok(review.vectorPreview);
    assert.equal(review.vectorPreview.willWrite, true);
    assert.ok(review.vectorPreview.imported >= 1);

    const applied = await applyRestoreReview(dstRepo, review, true);
    assert.ok(applied.vectorRestore);
    assert.ok(applied.vectorRestore.imported >= 1);

    // Verify restored device immediately uses semantic recall with ONLY 1 query embedding (0 content re-embedding)
    embedCalls = [];
    const dstRecords = await dstRepo.list();
    const dstChar = dstRecords.find(r => r.kind === 'character' && !r.deletedAt) as Character;
    const dstSession = dstRecords.find(r => r.kind === 'session' && !r.deletedAt) as Session;
    const ctx = await prepareContext(
      dstRepo,
      dstChar,
      dstSession,
      createDefaultPreset(),
      dstRecords,
      [{role: 'user', text: '银怀表和钟楼有什么联系？'}],
    );
    const assembled = [ctx.system, ...ctx.turns.map(t => t.text)].join('\n');
    assert.equal(embedCalls.length, 1);
    assert.equal(embedCalls[0].length, 1);
    assert.ok(!ctx.report.some(line => line.includes('当前资料未索引')));
    assert.ok(assembled.includes('银怀表'));
  } finally {
    globalThis.fetch = realFetch;
    await srcRepo.close();
    await dstRepo.close();
  }
});

test('Stage B3/B5: restore preserves newer local records, existing valid local vectors, and local unfinished draft; rejects incompatible model/dimension and protects CAS concurrency', async () => {
  const srcRepo = new Repository('vec-bak-merge-src-' + Math.random().toString(36).slice(2));
  const dstRepo = new Repository('vec-bak-merge-dst-' + Math.random().toString(36).slice(2));

  const ragConfig: RagConfig = {
    ...defaultRag,
    enabled: true,
    rerank: false,
    embedFormat: 'openai',
    embedUrl: 'https://embed.backup.test/v1/embeddings',
    model: 'bge-m3-backup',
    topK: 4,
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === ragConfig.embedUrl) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {input: string | string[]};
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return new Response(
        JSON.stringify({data: inputs.map((text, index) => ({index, embedding: mockVec(text, 4)}))}),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  try {
    // Prepare source repo & export with published vectors
    await seedSourceRepo(srcRepo);
    await srcRepo.setSetting('ragConfig', ragConfig);
    await buildIndex(srcRepo, ragConfig, indexSources(await srcRepo.list()));
    const exported = await exportSnapshot(srcRepo, {includeVectorIndex: true});
    const backup = parseSnapshot(JSON.parse(JSON.stringify(exported)));

    // Prepare target repo with its own newer local record + valid local vector + unfinished draft
    const localChar: Character = {
      ...stamp('character'),
      kind: 'character',
      name: '白夜',
      description: '本机较新角色',
      personality: '',
      scenario: '',
      firstMessage: '',
      exampleDialogue: '',
      worldBookIds: [],
    };
    const localBook: WorldBook = {
      ...stamp('worldBook'),
      kind: 'worldBook',
      title: '本机新设定',
      binding: 'character',
      targetId: localChar.id,
      enabled: true,
    };
    const localEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: localBook.id,
      title: '白玫瑰花园',
      content: '本机最新的白玫瑰花园记录，绝不能被恢复覆盖。',
      category: 'setting',
      mode: 'semantic',
      enabled: true,
    };
    localChar.worldBookIds = [localBook.id];
    await dstRepo.putMany([localChar, localBook, localEntry]);
    await dstRepo.setSetting('ragConfig', ragConfig);
    await buildIndex(dstRepo, ragConfig, indexSources(await dstRepo.list()));

    const localDraft: VectorIndexDraft = {
      version: 1,
      model: ragConfig.model,
      embedUrl: ragConfig.embedUrl,
      embeddingIdentity: embeddingIdentity(ragConfig),
      builtAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [
        {
          id: 'dst-unfinished-draft-1',
          scope: 'world',
          text: '目标设备未完成草稿进度',
          vector: [0.2, 0.3, 0.4, 0.5],
          sourceSignature: 'd'.repeat(64),
        } as any,
      ],
    };
    await dstRepo.saveIndexProgress(localDraft, [], localDraft.items);

    // 1. Restore with incompatible model in backup -> skipped cleanly, local vector & draft untouched
    const wrongModelBackup = structuredClone(backup);
    wrongModelBackup.settings = undefined; // keep dstRepo's ragConfig
    wrongModelBackup.vectorIndexBackup!.model = 'incompatible-model-v9';
    wrongModelBackup.vectorIndexBackup!.embeddingIdentity = JSON.stringify([
      ragConfig.embedUrl,
      'incompatible-model-v9',
      'openai',
      '',
    ]);
    const reviewWrongModel = await inspectRestore(dstRepo, wrongModelBackup, {includeVectorIndex: true});
    assert.ok(reviewWrongModel.vectorPreview);
    assert.equal(reviewWrongModel.vectorPreview.imported, 0);
    assert.equal(reviewWrongModel.vectorPreview.skippedIncompatibleModel, backup.vectorIndexBackup!.items.length);
    assert.equal(reviewWrongModel.vectorPreview.willWrite, false);

    // 2. Restore with dimension mismatch (3D backup vs 4D local) -> rejected cleanly
    const wrongDimBackup = structuredClone(backup);
    wrongDimBackup.settings = undefined;
    wrongDimBackup.vectorIndexBackup!.dimensions = 3;
    wrongDimBackup.vectorIndexBackup!.items = wrongDimBackup.vectorIndexBackup!.items.map(item => ({
      ...item,
      dimensions: 3,
      vector: [1, 0, 0],
    }));
    const reviewWrongDim = await inspectRestore(dstRepo, wrongDimBackup, {includeVectorIndex: true});
    assert.equal(reviewWrongDim.vectorPreview?.imported, 0);
    assert.equal(reviewWrongDim.vectorPreview?.skippedIncompatibleDimension, backup.vectorIndexBackup!.items.length);

    // 3. CAS concurrency guard: mutating local vectorIndex between inspectRestore & applyRestoreReview must abort atomically
    const selectedFull = selectBackup(backup, defaultBackupParts).snapshot;
    const reviewForCas = await inspectRestore(dstRepo, selectedFull, {includeVectorIndex: true});
    const currentIdx = (await dstRepo.setting<VectorIndex>('vectorIndex'))!;
    await dstRepo.setSetting('vectorIndex', {...currentIdx, builtAt: new Date(Date.now() + 1000).toISOString()});
    await assert.rejects(() => applyRestoreReview(dstRepo, reviewForCas, true), /设置已变化|未写入/);

    // 4. Re-inspect and apply cleanly: preserves local newer record, local valid vector, AND local unfinished draft!
    const freshReview = await inspectRestore(dstRepo, selectedFull, {includeVectorIndex: true});
    assert.equal(freshReview.vectorPreview?.preservedLocalDraft, true);
    assert.equal(freshReview.vectorPreview?.draftItemCount, 1);
    assert.ok((freshReview.vectorPreview?.imported ?? 0) >= 1);

    await applyRestoreReview(dstRepo, freshReview, true);

    const afterRecords = await dstRepo.list();
    assert.ok(afterRecords.some(r => r.id === localEntry.id && r.kind === 'worldEntry' && r.content.includes('白玫瑰花园')));
    const afterIndex = (await dstRepo.setting<VectorIndex>('vectorIndex'))!;
    assert.ok(afterIndex.items.some(i => i.id === localEntry.id), 'existing valid local vector must be preserved');
    assert.ok(afterIndex.items.length > 1, 'compatible backup vectors should be merged in');
    const afterDraft = await dstRepo.indexProgressState<VectorIndexDraft>();
    assert.equal(afterDraft.value?.items.length, 1);
    assert.equal(afterDraft.value?.items[0].id, 'dst-unfinished-draft-1');
  } finally {
    globalThis.fetch = realFetch;
    await srcRepo.close();
    await dstRepo.close();
  }
});

test('Stage B2/B3: conflicting ID copy-restore remaps unchanged message/summary vectors to new IDs while rejecting renamed WorldEntry and preserving newer local record + vector', async () => {
  const srcRepo = new Repository('vec-bak-remap-src-' + Math.random().toString(36).slice(2));
  const dstRepo = new Repository('vec-bak-remap-dst-' + Math.random().toString(36).slice(2));

  const ragConfig: RagConfig = {
    ...defaultRag,
    enabled: true,
    rerank: false,
    embedFormat: 'openai',
    embedUrl: 'https://embed.backup.test/v1/embeddings',
    model: 'bge-m3-backup',
    topK: 4,
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === ragConfig.embedUrl) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {input: string | string[]};
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return new Response(
        JSON.stringify({data: inputs.map((text, index) => ({index, embedding: mockVec(text, 4)}))}),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  try {
    const seeded = await seedSourceRepo(srcRepo);
    await srcRepo.setSetting('ragConfig', ragConfig);
    await buildIndex(srcRepo, ragConfig, indexSources(await srcRepo.list()));
    const backup = parseSnapshot(JSON.parse(JSON.stringify(await exportSnapshot(srcRepo, {includeVectorIndex: true}))));

    // Seed dstRepo with the SAME record IDs but locally modified Character + Session + WorldEntry (conflict!)
    // So restoreCopies allocates fresh copy IDs for the entire conflicting character/session/message/summary/entry subtree.
    const localRecords = (await srcRepo.list()).map(r => {
      if (r.id === seeded.char1.id && r.kind === 'character') {
        return {...r, revision: newId(), description: '本机修改后的较新书店老板设定。', updatedAt: new Date(Date.now() + 5000).toISOString()};
      }
      if (r.id === seeded.session1.id && r.kind === 'session') {
        return {...r, revision: newId(), title: '本机修改后的主线标题', updatedAt: new Date(Date.now() + 5000).toISOString()};
      }
      if (r.id === seeded.entry1.id && r.kind === 'worldEntry') {
        return {...r, revision: newId(), content: '本机修改后的较新银怀表设定内容。', updatedAt: new Date(Date.now() + 5000).toISOString()};
      }
      if (r.id === seeded.msg1.id && r.kind === 'message') {
        return {...r, revision: newId(), text: '本机修改后的较新对话消息，保留不被覆盖。', updatedAt: new Date(Date.now() + 5000).toISOString()};
      }
      return r;
    });
    await dstRepo.putMany(localRecords);
    await dstRepo.setSetting('ragConfig', ragConfig);
    await buildIndex(dstRepo, ragConfig, indexSources(await dstRepo.list()));

    const review = await inspectRestore(dstRepo, backup, {includeVectorIndex: true});
    assert.equal(review.canApply, true, JSON.stringify(review.diagnostics));
    assert.ok(review.vectorPreview);
    // The conflicting WorldEntry copy gets renamed with "（恢复）" -> its indexed text changes -> MUST be rejected by signature check!
    assert.ok(
      review.vectorPreview.skippedMissingOrModifiedSource >= 1,
      'renamed conflicting WorldEntry copy must not silently bind stale vector',
    );
    // Unchanged message/summary copies with remapped IDs MUST still map cleanly!
    assert.ok(review.vectorPreview.imported >= 1, 'unchanged remapped message/summary copies should reuse backup vectors');

    await applyRestoreReview(dstRepo, review, true);

    const finalRecords = await dstRepo.list();
    const localEntryAfter = finalRecords.find(r => r.id === seeded.entry1.id) as WorldEntry;
    assert.equal(localEntryAfter.content, '本机修改后的较新银怀表设定内容。', 'newer local record must remain intact');

    const finalIndex = (await dstRepo.setting<VectorIndex>('vectorIndex'))!;
    assert.ok(finalIndex.items.some(i => i.id === seeded.entry1.id), 'local valid vector for newer entry must remain intact');
    const copiedMsg = finalRecords.find(r => r.kind === 'message' && r.id !== seeded.msg1.id && r.restoredFrom === seeded.msg1.id);
    assert.ok(copiedMsg, 'conflicting backup message should be restored as a copy with new ID');
    assert.ok(
      finalIndex.items.some(i => i.id === copiedMsg!.id),
      'remapped vector for copied backup message should activate under new copied ID',
    );
  } finally {
    globalThis.fetch = realFetch;
    await srcRepo.close();
    await dstRepo.close();
  }
});

test('Stage B Audit P0-2 & P2-2: parent-only conflict copy-restore remaps unchanged child msg/summary vectors to NEW copy IDs (not shadowed by existing local IDs), and empty builtAt stays deterministic', async () => {
  const srcRepo = new Repository('vec-bak-p02-src-' + Math.random().toString(36).slice(2));
  const dstRepo = new Repository('vec-bak-p02-dst-' + Math.random().toString(36).slice(2));

  const ragConfig: RagConfig = {
    ...defaultRag,
    enabled: true,
    rerank: false,
    embedFormat: 'openai',
    embedUrl: 'https://embed.p02.test/v1/embeddings',
    model: 'bge-m3-backup',
    topK: 4,
  };

  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url === ragConfig.embedUrl) {
      const body = JSON.parse(String(init?.body ?? '{}')) as {input: string | string[]};
      const inputs = Array.isArray(body.input) ? body.input : [body.input];
      return new Response(
        JSON.stringify({data: inputs.map((text, index) => ({index, embedding: mockVec(text, 4)}))}),
        {status: 200, headers: {'Content-Type': 'application/json'}},
      );
    }
    return realFetch(input, init);
  }) as typeof fetch;

  try {
    const seeded = await seedSourceRepo(srcRepo);
    await srcRepo.setSetting('ragConfig', ragConfig);
    const srcBuilt = await buildIndex(srcRepo, ragConfig, indexSources(await srcRepo.list()));

    // P2-2: buildPublishedVectorBundle with empty builtAt must be deterministic ('', not new Date())
    const srcRecords = await srcRepo.list();
    const b1 = buildPublishedVectorBundle(srcRecords, {...srcBuilt, builtAt: ''}, ragConfig);
    const b2 = buildPublishedVectorBundle(srcRecords, {...srcBuilt, builtAt: ''}, ragConfig);
    assert.equal(b1?.builtAt, '');
    assert.equal(b2?.builtAt, '');

    const backup = parseSnapshot(JSON.parse(JSON.stringify(await exportSnapshot(srcRepo, {includeVectorIndex: true}))));

    // P0-2 scenario: ONLY Character & Session conflict in dstRepo; msg1 and sum1 remain 100% UNCHANGED!
    // restoreCopies will allocate fresh copy IDs for the entire Character/Session/Message/Summary subtree.
    // Even though dstRepo still holds the original msg1 & sum1 IDs (with identical signatures!),
    // identityMap MUST remap the incoming backup vectors to the NEW copied msg1 & sum1 IDs!
    const localRecords = srcRecords.map(r => {
      if (r.id === seeded.char1.id && r.kind === 'character') {
        return {...r, revision: newId(), description: '仅角色描述在本机修改', updatedAt: new Date(Date.now() + 5000).toISOString()};
      }
      if (r.id === seeded.session1.id && r.kind === 'session') {
        return {...r, revision: newId(), title: '仅会话标题在本机修改', updatedAt: new Date(Date.now() + 5000).toISOString()};
      }
      return r;
    });
    await dstRepo.putMany(localRecords);
    await dstRepo.setSetting('ragConfig', ragConfig);
    await buildIndex(dstRepo, ragConfig, indexSources(await dstRepo.list()));

    const review = await inspectRestore(dstRepo, backup, {includeVectorIndex: true});
    assert.equal(review.canApply, true, JSON.stringify(review.diagnostics));
    assert.ok(review.vectorPreview);
    assert.ok(review.vectorPreview.imported >= 2, `expected both copied msg1 and sum1 vectors to be imported under new copy IDs, got ${review.vectorPreview.imported}`);

    await applyRestoreReview(dstRepo, review, true);

    const finalRecords = await dstRepo.list();
    const copiedMsg = finalRecords.find(r => r.kind === 'message' && r.id !== seeded.msg1.id && r.restoredFrom === seeded.msg1.id);
    const copiedSum = finalRecords.find(r => r.kind === 'summary' && r.id !== seeded.sum1.id && r.restoredFrom === seeded.sum1.id);
    assert.ok(copiedMsg, 'copied message should exist with new ID');
    assert.ok(copiedSum, 'copied summary should exist with new ID');

    const finalIndex = (await dstRepo.setting<VectorIndex>('vectorIndex'))!;
    assert.ok(finalIndex.items.some(i => i.id === seeded.msg1.id), 'original local msg1 vector must remain intact');
    assert.ok(finalIndex.items.some(i => i.id === seeded.sum1.id), 'original local sum1 vector must remain intact');
    assert.ok(finalIndex.items.some(i => i.id === copiedMsg!.id), 'P0-2: copied msg1 MUST receive remapped vector under new ID');
    assert.ok(finalIndex.items.some(i => i.id === copiedSum!.id), 'P0-2: copied sum1 MUST receive remapped vector under new ID');
  } finally {
    globalThis.fetch = realFetch;
    await srcRepo.close();
    await dstRepo.close();
  }
});

