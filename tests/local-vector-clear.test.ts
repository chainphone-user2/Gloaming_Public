import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {Repository} from '../src/data/repository';
import {INDEX_BUILD_PREFERENCES} from '../src/services/index-build-selection';
import {indexSources} from '../src/services/index-sources';
import {
  buildIndex,
  defaultRag,
  previewIndexBuild,
  vectorSourceSignature,
  type IndexSource,
  type VectorIndex,
  type VectorIndexDraft,
} from '../src/services/rag';
import {Workspace} from '../src/services/workspace';

const testConfig = {
  ...defaultRag,
  enabled: true,
  rerank: false,
  embedFormat: 'openai' as const,
  model: 'synthetic-embed',
  embedUrl: 'https://example.invalid/v1/embeddings',
};

test('clearLocalVectorStorage deletes published, draft, orphan draft items, and writing caches while keeping story data, blobs, and config', async () => {
  const r = new Repository(crypto.randomUUID());
  try {
    const w = new Workspace(r);
    const actor = await w.character('测试角色', '角色设定');
    const session = await w.session(actor.id, '主线', '');
    await w.message(session.id, '这是一条必须保留的正文消息');
    await r.putBlob({
      hash: 'a'.repeat(64),
      mimeType: 'image/png',
      bytes: new Uint8Array([1, 2, 3, 4]),
      size: 4,
      createdAt: new Date().toISOString(),
    });
    await r.setSetting('ragConfig', testConfig);
    await r.setSetting('retrievalKey:embedding', 'secret-key-keep', true);
    await r.setSetting(INDEX_BUILD_PREFERENCES, {mode: 'knowledge', sessionIds: [], maxRequests: 25});

    const source: IndexSource = {id: 'src-1', scope: 'world', text: '索引片段'};
    const published: VectorIndex = {
      model: testConfig.model,
      embedUrl: testConfig.embedUrl,
      builtAt: new Date().toISOString(),
      items: [{...source, vector: [0.1, 0.2, 0.3, 0.4]}],
    };
    await r.setSetting('vectorIndex', published);

    const draftSource: IndexSource = {id: 'draft-1', scope: 'world', text: '草稿片段'};
    const draft: VectorIndexDraft = {
      version: 1,
      model: testConfig.model,
      embedUrl: testConfig.embedUrl,
      builtAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      items: [{...draftSource, vector: [0.5, 0.6, 0.7, 0.8], sourceSignature: vectorSourceSignature(draftSource)} as never],
    };
    await r.saveIndexProgress(draft, []);
    // Also plant an orphaned draft item key and a writing vector cache key
    await r.setSetting('vectorIndexDraftItem:orphan-1', {id: 'orphan-1', vector: [0.9, 1.0]}, false, true);
    await r.setSetting('writingVectorIndex:proj-1', {
      projectId: 'proj-1',
      embeddingIdentity: 'id',
      builtAt: new Date().toISOString(),
      items: [{id: 'c1', sourceId: 'chap-1', hash: 'h1', vector: [0.2, 0.3]}],
    }, false, true);

    const beforeStats = await r.storageStats();
    assert.equal(beforeStats.vectorCount, 2);
    assert.equal(beforeStats.vectorDraftCount, 2);
    assert.ok(beforeStats.vectorBytes > 0);

    const res = await r.clearLocalVectorStorage();
    assert.equal(res.clearedPublished, 1);
    assert.equal(res.clearedDraftItems, 2);
    assert.equal(res.clearedWritingCaches, 1);
    assert.equal(res.clearedKeys, 5);
    assert.ok(res.freedBytes > 0);

    assert.equal(await r.setting('vectorIndex'), undefined);
    assert.equal(await r.setting('vectorIndexDraft'), undefined);
    assert.equal(await r.setting('vectorIndexDraftItem:draft-1'), undefined);
    assert.equal(await r.setting('vectorIndexDraftItem:orphan-1'), undefined);
    assert.equal(await r.setting('writingVectorIndex:proj-1'), undefined);
    assert.equal((await r.indexProgressState()).value, undefined);

    const afterStats = await r.storageStats();
    assert.equal(afterStats.vectorCount, 0);
    assert.equal(afterStats.vectorDraftCount, 0);
    assert.equal(afterStats.vectorBytes, 0);

    // Preserved story records, blobs, credentials, and retrieval preferences
    const records = await r.list();
    assert.ok(records.some(rec => rec.kind === 'message' && rec.text === '这是一条必须保留的正文消息'));
    assert.equal(await r.hasBlob('a'.repeat(64)), true);
    assert.deepEqual(await r.setting('ragConfig'), testConfig);
    assert.equal(await r.setting('retrievalKey:embedding', true), 'secret-key-keep');
    assert.deepEqual(await r.setting(INDEX_BUILD_PREFERENCES), {mode: 'knowledge', sessionIds: [], maxRequests: 25});
  } finally {
    await r.close();
  }
});

test('clearLocalVectorStorage invalidates stale preview via CAS revisions and notifies peer windows', async () => {
  const name = crypto.randomUUID();
  const a = new Repository(name);
  const b = new Repository(name);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let changeEvents = 0;
  let progressEvents = 0;
  try {
    await b.list();
    b.onChange(() => changeEvents++);
    b.onIndexProgress(() => progressEvents++);

    await a.setSetting('ragConfig', testConfig);
    const sources: IndexSource[] = [{id: 's-1', scope: 'world', text: '世界规则条目'}];
    const plan = await previewIndexBuild(a, testConfig, sources);

    globalThis.fetch = (async () => {
      calls++;
      return Response.json({data: [{embedding: [1, 0]}]});
    }) as typeof fetch;

    const cleared = await a.clearLocalVectorStorage();
    assert.equal(cleared.clearedKeys, 0);
    assert.equal(cleared.freedBytes, 0);

    // Earlier preview must fail CAS without sending any embedding requests
    await assert.rejects(
      buildIndex(a, testConfig, sources, undefined, undefined, undefined, {expectedPreview: plan.signature}),
      /重新预览/,
    );
    assert.equal(calls, 0);

    // Peer received both change and indexProgress notifications
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(changeEvents >= 1);
    assert.ok(progressEvents >= 1);

    // Ensure indexSources import works cleanly too (sanity check for empty DB)
    assert.deepEqual(indexSources([]), []);
  } finally {
    globalThis.fetch = originalFetch;
    await a.close();
    await b.close();
  }
});
