import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import type {Character, Message, Session} from '../src/core/models';
import {BLOB_URI_PREFIX, computeSha256Hex} from '../src/services/blob-store';
import {decryptBytes, decryptJson, encodeCompressedJsonBytes, encryptBytes, encryptJson} from '../src/services/cloud-crypto';
import {compactRecordSources} from '../src/services/storage-compaction';
import {
  cloudSyncRound,
  compactAndGcCloudStorage,
  fetchCloudStorageReport,
  pairCloudDevice,
  readCloudSyncState,
  summarizeCloudPayload,
  unlockCloudE2ee,
} from '../src/services/cloud-sync';
import type {CloudSyncEnv} from '../functions/api/sync/_lib/types';
import {formatD1ErrorResponse} from '../functions/api/sync/_lib/auth';
import {ensureChunkUploadTracking} from '../functions/api/sync/_lib/blob-integrity';
import {onRequest as corsMiddleware} from '../functions/api/sync/_middleware';
import {onRequestPost as pairHandler} from '../functions/api/sync/pair';
import {onRequestGet as pullHandler} from '../functions/api/sync/pull';
import {onRequestPost as pushHandler} from '../functions/api/sync/push';
import {onRequestGet as storageHandler} from '../functions/api/sync/storage';
import {onRequestPost as gcHandler} from '../functions/api/sync/gc';
import {
  onRequestGet as blobGetHandler,
  onRequestHead as blobHeadHandler,
  onRequestPut as blobPutHandler,
} from '../functions/api/sync/blobs/[hash]';
import {SqliteD1Database, type SqliteD1Options} from './helpers/sqlite-d1';

const newId = () => globalThis.crypto.randomUUID();
const MASTER_KEY = 'gc-test-master-key-2026-strong';
const E2EE_PASS = 'gc-test-e2ee-passphrase-2026';
const CLOUD_URL = 'https://workbench.pages.dev';
const TEST_ITERATIONS = 10_000;

function noisyText() {
  return Array.from({length: 20}, () => {
    const bytes = crypto.getRandomValues(new Uint8Array(40 * 1024));
    return Buffer.from(bytes).toString('base64');
  }).join('');
}

async function gcFixture(sqliteOptions: SqliteD1Options = {}) {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], sqliteOptions);
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const fetchImpl = createFullCloudFetch(env);
  const repo = new Repository('gc-new-' + newId());
  const pair = await pairCloudDevice({repo, masterKey: MASTER_KEY, deviceName: 'fixture', syncBaseUrl: CLOUD_URL, fetchImpl});
  const vault = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pair.meta, iterations: TEST_ITERATIONS});
  const options = {syncBaseUrl: CLOUD_URL, deviceToken: pair.deviceToken, e2eeKey: vault.key, e2eeInit: vault.e2eeInit, fetchImpl};
  const now = new Date().toISOString();
  const actor: Character = {id: newId(), kind: 'character', name: 'fixture', description: '', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null};
  const session: Session = {id: newId(), kind: 'session', characterId: actor.id, title: 'fixture', background: '', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null};
  const message: Message = {id: newId(), kind: 'message', sessionId: session.id, role: 'assistant', text: 'fixture', createdAt: now, revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null};
  await repo.putMany([actor, session, message]);
  await cloudSyncRound(repo, options);
  const gc = (body: unknown) => fetchImpl(`${CLOUD_URL}/api/sync/gc`, {
    method: 'POST', headers: {'X-Device-Token': pair.deviceToken, 'Content-Type': 'application/json'}, body: JSON.stringify(body),
  });
  const close = async () => {db.close(); await repo.close();};
  const storedMessage = (await repo.list()).find(r => r.id === message.id) as Message;
  return {db, repo, pair, options, message: storedMessage, session, gc, close};
}

async function seedLegacyPointer(f: Awaited<ReturnType<typeof gcFixture>>, record: Message) {
  const bytes = new TextEncoder().encode(JSON.stringify(record));
  const hash = await computeSha256Hex(bytes);
  const ciphertext = await encryptBytes(f.options.e2eeKey, bytes, `blob:${hash}:chunk:0/1`);
  f.db.sqlite.prepare('INSERT OR IGNORE INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, ?, 1, ?, ?)')
    .run(hash, 'application/x-workbench-record', bytes.length, '', record.updatedAt);
  f.db.sqlite.prepare('INSERT OR IGNORE INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, 0, ?)').run(hash, ciphertext);
  const pointer = await encryptJson(f.options.e2eeKey, {__cloudPayloadBlob: true, id: record.id, hash}, `item:${record.id}`);
  f.db.sqlite.prepare('UPDATE sync_items SET ciphertext = ?, deleted = ? WHERE entity_id = ? AND revision = ?')
    .run(pointer, Number(Boolean(record.deletedAt)), record.id, record.revision);
  return {hash, pointer};
}

function createFullCloudFetch(env: CloudSyncEnv): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${CLOUD_URL}${rawUrl}`;
    const request = new Request(fullUrl, init);
    const url = new URL(fullUrl);
    const method = request.method.toUpperCase();

    const dispatch = async (): Promise<Response> => {
      if (url.pathname === '/api/sync/pair' && method === 'POST') return pairHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/pull' && method === 'GET') return pullHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/push' && method === 'POST') return pushHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/storage' && method === 'GET') return storageHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/gc' && method === 'POST') return gcHandler({request, env, params: {}});
      const blobMatch = /^\/api\/sync\/blobs\/([^/]+)$/.exec(url.pathname);
      if (blobMatch) {
        const ctx = {request, env, params: {hash: blobMatch[1]}};
        if (method === 'HEAD') return blobHeadHandler(ctx);
        if (method === 'GET') return blobGetHandler(ctx);
        if (method === 'PUT') return blobPutHandler(ctx);
      }
      return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
    };

    return corsMiddleware({request, env, params: {}, next: dispatch});
  }) as typeof fetch;
}

test('GET /api/sync/storage accurately reports items, bloatedCount, blobs, chunks, and orphan chunks', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const mockFetch = createFullCloudFetch(env);
  const repo = new Repository('gc-storage-report-' + Math.random().toString(36).slice(2));

  try {
    const pair = await pairCloudDevice({repo, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vault = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pair.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repo, {syncBaseUrl: CLOUD_URL, deviceToken: pair.deviceToken, e2eeKey: vault.key, e2eeInit: vault.e2eeInit, fetchImpl: mockFetch});

    const now = new Date().toISOString();
    const bigCt = 'v1:iv:' + 'B'.repeat(80_000);
    const smallCt = 'v1:iv:' + 'S'.repeat(200);
    db.sqlite
      .prepare('INSERT INTO sync_items (entity_id, kind, rev, revision, parent_revision, deleted, ciphertext, device_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('item-bloated', 'message', 1, 'r1', null, 0, bigCt, pair.deviceId, now);
    db.sqlite
      .prepare('INSERT INTO sync_items (entity_id, kind, rev, revision, parent_revision, deleted, ciphertext, device_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('item-deleted', 'message', 2, 'r2', null, 1, smallCt, pair.deviceId, now);
    db.sqlite.prepare('UPDATE sync_meta SET current_rev = 2 WHERE id = 1').run();

    const liveHash = '1'.repeat(64);
    const orphanHash = '2'.repeat(64);
    const recordHash = '3'.repeat(64);
    db.sqlite.prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(recordHash, 'application/x-workbench-record', 200_000, 1, '', now);
    db.sqlite.prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, ?, ?)')
      .run(recordHash, 0, 'v1:iv:' + 'R'.repeat(210_000));
    db.sqlite
      .prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(liveHash, 'image/png', 1024, 1, '', now);
    db.sqlite
      .prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, ?, ?)')
      .run(liveHash, 0, 'v1:iv:livechunk');
    db.sqlite
      .prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, ?, ?)')
      .run(orphanHash, 0, 'v1:iv:' + 'O'.repeat(5000));

    const report = await fetchCloudStorageReport({
      syncBaseUrl: CLOUD_URL,
      deviceToken: pair.deviceToken,
      fetchImpl: mockFetch,
    });

    assert.equal(report.currentRev, 2);
    assert.equal(report.items.count, 2);
    assert.equal(report.items.deletedCount, 1);
    assert.equal(report.items.bloatedCount, 1);
    assert.equal(report.items.ciphertextBytes, bigCt.length + smallCt.length);
    assert.equal(report.blobs.count, 2);
    assert.equal(report.blobs.mediaBlobCount, 1);
    assert.equal(report.blobs.recordBlobCount, 1);
    assert.equal(report.chunks.count, 3);
    assert.equal(report.chunks.recordChunkCount, 1);
    assert.equal(report.chunks.recordChunkBytes, 210_006);
    assert.equal(report.chunks.mediaChunkCount, 1);
    assert.equal(report.chunks.mediaChunkBytes, 'v1:iv:livechunk'.length);
    assert.equal(report.chunks.orphanCount, 1);
    assert.equal(report.chunks.orphanBytes, 'v1:iv:'.length + 5000);
    assert.equal(
      report.estimatedTotalBytes,
      report.items.ciphertextBytes + report.blobs.legacyInlineBytes + report.chunks.ciphertextBytes
    );
  } finally {
    db.close();
    await repo.close();
  }
});

test('compactAndGcCloudStorage prunes incomplete chunks, orphan record blobs, expired media, and re-compacts bloated items safely', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const mockFetch = createFullCloudFetch(env);

  const repoA = new Repository('gc-e2e-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('gc-e2e-b-' + Math.random().toString(36).slice(2));

  try {
    const now = new Date().toISOString();
    const avatarBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
    const avatarHash = await computeSha256Hex(avatarBytes);
    await repoA.putBlob({
      hash: avatarHash,
      mimeType: 'image/png',
      size: avatarBytes.byteLength,
      bytes: avatarBytes,
      createdAt: now,
    });

    const charId = newId();
    const sessionId = newId();
    const activePointerMsgId = newId();
    const bloatedMsgId = newId();

    const randomChunks: string[] = [];
    for (let i = 0; i < 20; i++) {
      const buf = new Uint8Array(40 * 1024);
      crypto.getRandomValues(buf);
      randomChunks.push(Buffer.from(buf).toString('base64'));
    }
    const hugeUncompressibleText = 'KEEP_PTR:' + randomChunks.join('');

    const actor: Character = {
      id: charId,
      kind: 'character',
      name: 'GC测试角色',
      description: '设定',
      avatar: `${BLOB_URI_PREFIX}${avatarHash}`,
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    const sess: Session = {
      id: sessionId,
      kind: 'session',
      characterId: charId,
      title: 'GC测试会话',
      background: '',
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    const activePointerMsg: Message = {
      id: activePointerMsgId,
      kind: 'message',
      sessionId,
      role: 'assistant',
      text: hugeUncompressibleText,
      createdAt: now,
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    const bloatedMsg: Message = {
      id: bloatedMsgId,
      kind: 'message',
      sessionId,
      role: 'user',
      text: '需要被压缩归位的内容：' + '重复文本'.repeat(4000),
      createdAt: now,
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    await repoA.putMany([actor, sess, activePointerMsg, bloatedMsg]);

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repoA, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      e2eeInit: vaultA.e2eeInit,
      fetchImpl: mockFetch,
    });

    // (a) Seed incomplete orphan chunks (no sync_blobs manifest)
    const incompleteHash = 'a'.repeat(64);
    db.sqlite
      .prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, ?, ?)')
      .run(incompleteHash, 0, 'v1:inc:' + 'X'.repeat(20_000));

    // (b) Seed an orphaned historical record blob (mime_type = application/x-workbench-record, not referenced by any sync_items)
    const orphanRecordHash = 'b'.repeat(64);
    db.sqlite
      .prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(orphanRecordHash, 'application/x-workbench-record', 50_000, 1, '', now);
    db.sqlite
      .prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, ?, ?)')
      .run(orphanRecordHash, 0, 'v1:oldrec:' + 'R'.repeat(60_000));

    // (c) Seed a recent (< 1h) unreferenced media blob (MUST be kept by 24h grace window) AND an old (> 48h) unreferenced media blob (MUST be deleted)
    const recentMediaHash = 'c'.repeat(64);
    const recentIso = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    db.sqlite
      .prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(recentMediaHash, 'image/png', 1000, 1, '', recentIso);
    db.sqlite
      .prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, ?, ?)')
      .run(recentMediaHash, 0, 'v1:recent:keepme');

    const expiredMediaHash = 'd'.repeat(64);
    const expiredIso = new Date(Date.now() - 48 * 3600 * 1000).toISOString();
    db.sqlite
      .prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(expiredMediaHash, 'image/png', 20_000, 1, '', expiredIso);
    db.sqlite
      .prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, ?, ?)')
      .run(expiredMediaHash, 0, 'v1:expired:' + 'M'.repeat(25_000));

    // (d) Overwrite bloatedMsg's row in sync_items with an UNCOMPRESSED legacy ciphertext (> 100 KB) using the EXACT same revision
    const storedBloatedLocal = (await repoA.list()).find(r => r.id === bloatedMsgId) as Message;
    const uncompressedBytes = new TextEncoder().encode(JSON.stringify(storedBloatedLocal));
    const bloatedLegacyCiphertext = await encryptBytes(vaultA.key, uncompressedBytes, `item:${bloatedMsgId}`);
    assert.ok(bloatedLegacyCiphertext.length > 60_000, `Expected legacy uncompressed ciphertext > 60KB, got ${bloatedLegacyCiphertext.length}`);
    db.sqlite
      .prepare('UPDATE sync_items SET ciphertext = ? WHERE entity_id = ? AND revision = ?')
      .run(bloatedLegacyCiphertext, bloatedMsgId, storedBloatedLocal.revision);

    const summary = await compactAndGcCloudStorage(repoA, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      fetchImpl: mockFetch,
      chunkRetryDelayMs: 1,
    });

    assert.equal(summary.deletedIncompleteChunks, 1);
    assert.equal(summary.deletedOrphanChunks, 2); // orphanRecordHash chunk + expiredMediaHash chunk
    assert.equal(summary.deletedOrphanBlobs, 2); // orphanRecordHash + expiredMediaHash
    assert.equal(summary.compactedItems, 1);
    assert.ok(summary.after.estimatedTotalBytes < summary.before.estimatedTotalBytes);

    // Verify kept hashes are untouched
    const blobRows = db.sqlite.prepare('SELECT hash FROM sync_blobs').all() as Array<{hash: string}>;
    const remainingHashes = new Set(blobRows.map(r => r.hash));
    assert.equal(remainingHashes.has(avatarHash), true, 'Active avatar blob must be preserved');
    assert.equal(remainingHashes.has(recentMediaHash), true, 'Recent unreferenced media within 24h grace window must be preserved');
    assert.equal(remainingHashes.has(orphanRecordHash), false, 'Orphan record blob must be deleted');
    assert.equal(remainingHashes.has(expiredMediaHash), false, 'Expired unreferenced media must be deleted');
    // Active pointer blob (for hugeUncompressibleText) must also remain intact
    const ptrRow = db.sqlite.prepare('SELECT ciphertext FROM sync_items WHERE entity_id = ?').get(activePointerMsgId) as {ciphertext: string};
    assert.ok(ptrRow.ciphertext.length <= 1024);
    assert.equal(remainingHashes.size, 3, 'Exactly avatarHash + active pointer blob + recentMediaHash should remain');

    // Verify Device B pulls everything cleanly after GC + in-place compaction
    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resB.pulled, 4);
    const bList = await repoB.list();
    assert.equal((bList.find(r => r.id === activePointerMsgId) as Message | undefined)?.text, hugeUncompressibleText);
    assert.equal((bList.find(r => r.id === bloatedMsgId) as Message | undefined)?.text, storedBloatedLocal.text);
    assert.equal(await repoB.hasBlob(avatarHash), true);
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('legacy pointers and tombstones inline without advancing rev; surviving large pointers pull identically on another device', async () => {
  const f = await gcFixture();
  const other = new Repository('gc-other-' + newId());
  try {
    await f.repo.putMany([
      {...f.message, text: 'compressible'.repeat(24_000)},
      {...f.message, id: newId(), text: 'dead'.repeat(65_000), deletedAt: new Date().toISOString()},
      {...f.message, id: newId(), text: noisyText()},
    ]);
    await cloudSyncRound(f.repo, f.options);
    const messages = (await f.repo.list()).filter(r => r.kind === 'message') as Message[];
    const small = messages.find(r => r.id === f.message.id)!;
    const dead = messages.find(r => Boolean(r.deletedAt))!;
    // Recreate PRE-v4 externalized dead bodies with the same immutable revision.
    const smallPointer = await seedLegacyPointer(f, small);
    const deadPointer = await seedLegacyPointer(f, {...dead, text: 'dead'.repeat(65_000)});
    const rev = (f.db.sqlite.prepare('SELECT current_rev FROM sync_meta').get() as {current_rev: number}).current_rev;
    const report = await fetchCloudStorageReport(f.options);
    assert.equal(report.recordBlobDetails?.length, 3);
    assert.ok(report.recordBlobDetails!.some(item => item.entityId === small.id && item.chunkBytes > 200_000));
    const summary = await compactAndGcCloudStorage(f.repo, f.options);
    assert.equal(summary.inlinedPointerItems, 2);
    assert.equal(summary.after.currentRev, rev);
    for (const hash of [smallPointer.hash, deadPointer.hash]) {
      assert.equal(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash), undefined);
      assert.equal(f.db.sqlite.prepare('SELECT hash FROM sync_blob_chunks WHERE hash = ?').get(hash), undefined);
    }
    assert.equal(summary.after.blobs.recordBlobCount, 1);
    const row = f.db.sqlite.prepare('SELECT * FROM sync_items WHERE entity_id = ?').get(small.id) as {ciphertext: string; revision: string};
    assert.equal(row.revision, small.revision);
    assert.deepEqual(await decryptJson(f.options.e2eeKey, row.ciphertext, `item:${small.id}`), compactRecordSources(small).record);
    const pair = await pairCloudDevice({repo: other, masterKey: MASTER_KEY, deviceName: 'other', syncBaseUrl: CLOUD_URL, fetchImpl: f.options.fetchImpl});
    await cloudSyncRound(other, {...f.options, deviceToken: pair.deviceToken, pullOnly: true});
    for (const message of messages) {
      assert.deepEqual((await other.list()).find(r => r.id === message.id), compactRecordSources(message).record);
    }
    console.log('RUNTIME_POINTER_INLINE', JSON.stringify({before: report.chunks, after: summary.after.chunks,
      inlinedPointerItems: summary.inlinedPointerItems, unchangedRev: summary.after.currentRev === rev, crossDeviceEqual: true}));
  } finally {await other.close(); await f.close();}
});

test('overwrite push collects old record blobs for blob-to-blob and blob-to-inline; cleanup failure never fails accepted push', async () => {
  const f = await gcFixture();
  const other = new Repository('gc-overwrite-' + newId());
  try {
    await f.repo.putMany([{...f.message, text: noisyText()}]);
    await cloudSyncRound(f.repo, f.options);
    const hash1 = (await readCloudSyncState(f.repo, CLOUD_URL)).payloadBlobHashes![f.message.id];
    assert.ok(hash1);
    await f.repo.putMany([{...(await f.repo.list()).find(r => r.id === f.message.id) as Message, text: noisyText()}]);
    await cloudSyncRound(f.repo, f.options);
    const hash2 = (await readCloudSyncState(f.repo, CLOUD_URL)).payloadBlobHashes![f.message.id];
    assert.notEqual(hash1, hash2);
    assert.equal(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash1), undefined);
    assert.equal(f.db.sqlite.prepare('SELECT hash FROM sync_blob_chunks WHERE hash = ?').get(hash1), undefined);
    await f.repo.putMany([{...(await f.repo.list()).find(r => r.id === f.message.id) as Message, text: 'small updated payload'}]);
    await cloudSyncRound(f.repo, f.options);
    assert.equal((await readCloudSyncState(f.repo, CLOUD_URL)).payloadBlobHashes![f.message.id], undefined);
    assert.equal(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash2), undefined);
    const pair = await pairCloudDevice({repo: other, masterKey: MASTER_KEY, deviceName: 'other', syncBaseUrl: CLOUD_URL, fetchImpl: f.options.fetchImpl});
    await cloudSyncRound(other, {...f.options, deviceToken: pair.deviceToken, pullOnly: true});
    assert.equal(((await other.list()).find(r => r.id === f.message.id) as Message).text, 'small updated payload');
    await f.repo.putMany([{...(await f.repo.list()).find(r => r.id === f.message.id) as Message, text: noisyText()}]);
    await cloudSyncRound(f.repo, f.options);
    await f.repo.putMany([{...(await f.repo.list()).find(r => r.id === f.message.id) as Message, text: 'accepted despite GC outage'}]);
    const result = await cloudSyncRound(f.repo, {...f.options, fetchImpl: (async (input, init) => {
      if (String(input).includes('/api/sync/gc')) return new Response('{}', {status: 503});
      return f.options.fetchImpl(input, init);
    }) as typeof fetch});
    assert.equal(result.pushed, 1);
    console.log('RUNTIME_OVERWRITE', JSON.stringify({oldBlobCollected: true, inlineStateHashRemoved: true, crossDeviceTextEqual: true, gcOutagePushAccepted: result.pushed}));
  } finally {await other.close(); await f.close();}
});

test('pointer compaction CAS guards revisions, old ciphertext and size; record-only deletion guards baseRev and media', async () => {
  const f = await gcFixture();
  try {
    const {hash, pointer} = await seedLegacyPointer(f, {...f.message, text: 'compress'.repeat(30_000)});
    const ciphertext = await encryptJson(f.options.e2eeKey, f.message, `item:${f.message.id}`);
    const update = {entityId: f.message.id, revision: f.message.revision, ciphertext, expectedCiphertext: pointer};
    let res = await f.gc({action: 'compactItems', allowPointerInline: true, items: [{...update, revision: 'wrong'}]});
    assert.equal((await res.json() as {compacted: number}).compacted, 0);
    res = await f.gc({action: 'compactItems', allowPointerInline: true, items: [{...update, expectedCiphertext: 'v1:wrong'}]});
    assert.equal((await res.json() as {compacted: number}).compacted, 0);
    res = await f.gc({action: 'compactItems', allowPointerInline: true, items: [{...update, ciphertext: 'v1:' + 'x'.repeat(700_000)}]});
    assert.equal(res.status, 400);
    res = await f.gc({action: 'compactItems', allowPointerInline: true, items: [update]});
    assert.equal((await res.json() as {compacted: number}).compacted, 1);
    const rev = (await readCloudSyncState(f.repo, CLOUD_URL)).lastRev;
    await f.gc({action: 'pruneRecordBlobs', hashes: [hash], baseRev: rev - 1});
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash));
    f.db.sqlite.prepare("UPDATE sync_blobs SET mime_type = 'image/png' WHERE hash = ?").run(hash);
    await f.gc({action: 'pruneRecordBlobs', hashes: [hash], baseRev: rev});
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blob_chunks WHERE hash = ?').get(hash));
    console.log('RUNTIME_GC_GUARDS', JSON.stringify({revisionMismatchCompacted: 0, ciphertextMismatchCompacted: 0, oversizedStatus: 400, staleRevRetained: true, mediaRetained: true}));
  } finally {await f.close();}
});

test('oversized diagnostics disclose sizes only and handle empty payload', () => {
  const diagnostic = summarizeCloudPayload('message', '1234567890', {text: 'PRIVATE_CONTENT', sourceData: {secret: 'SECRET_VALUE'}, replyCandidates: []}, 2049);
  const serialized = JSON.stringify(diagnostic);
  assert.ok(!serialized.includes('PRIVATE_CONTENT') && !serialized.includes('SECRET_VALUE'));
  assert.equal(diagnostic.id, '12345678');
  assert.equal(diagnostic.compressedKB, 3);
  assert.deepEqual(summarizeCloudPayload('message', 'id', null, 0).fieldBytes, {});
  const nested = summarizeCloudPayload('message', 'id', {sourceData: {nativeDeliveryReports: ['private']}}, 1);
  assert.equal(nested.fieldBytes.nativeDeliveryReports, Buffer.byteLength(JSON.stringify(['private'])));
  assert.ok(!JSON.stringify(nested).includes('private'));
  assert.equal(summarizeCloudPayload('message', 'id', {sourceData: {nativeDeliveryReports: undefined}}, 1).fieldBytes.nativeDeliveryReports, undefined);
  console.log('RUNTIME_DIAGNOSTIC', serialized);
});

test('failed inline CAS and shared record hashes remain live, including after an overwrite', async () => {
  const f = await gcFixture();
  try {
    const {hash, pointer} = await seedLegacyPointer(f, {...f.message, text: 'legacy'.repeat(40_000)});
    // An independently encrypted pointer can share the hash. No local record is
    // available for it, so neither compaction nor automatic cleanup may delete it.
    const sharedId = newId();
    const sharedCt = await encryptJson(f.options.e2eeKey, {__cloudPayloadBlob: true, id: sharedId, hash}, `item:${sharedId}`);
    const row = f.db.sqlite.prepare('SELECT * FROM sync_items WHERE entity_id = ?').get(f.message.id) as any;
    f.db.sqlite.prepare('INSERT INTO sync_items (entity_id, kind, rev, revision, deleted, ciphertext, device_id, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?, ?)')
      .run(sharedId, row.kind, row.rev + 1, newId(), sharedCt, row.device_id, row.updated_at);
    f.db.sqlite.prepare('UPDATE sync_meta SET current_rev = current_rev + 1').run();
    // Advance the local cursor to the synthetic snapshot without pulling the
    // deliberately aliasing payload (normal pointers must match payload IDs).
    const saved = await readCloudSyncState(f.repo, CLOUD_URL);
    saved.lastRev++;
    saved.payloadBlobHashes = {[f.message.id]: hash};
    await f.repo.setSetting('cloudSyncState:' + CLOUD_URL, saved, false, true);
    const summary = await compactAndGcCloudStorage(f.repo, f.options);
    assert.equal(summary.inlinedPointerItems, 1);
    assert.equal(summary.freedBytes, 0, 'No negative freed-bytes claim when a shared blob is retained');
    assert.ok((summary.storageGrowthBytes ?? 0) > 0);
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash));
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blob_chunks WHERE hash = ?').get(hash));
    // Failed compare-and-swap must retain the reference and its chunks.
    f.db.sqlite.prepare('UPDATE sync_items SET ciphertext = ? WHERE entity_id = ?').run(pointer, f.message.id);
    const intercepted = (async (input, init) => {
      if (String(input).endsWith('/api/sync/gc') && String(init?.body).includes('allowPointerInline')) {
        return new Response(JSON.stringify({compacted: 0, compactedEntityIds: []}));
      }
      return f.options.fetchImpl(input, init);
    }) as typeof fetch;
    const failed = await compactAndGcCloudStorage(f.repo, {...f.options, fetchImpl: intercepted});
    assert.equal(failed.inlinedPointerItems, 0);
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash));
    await f.repo.putMany([{...f.message, text: 'updated'}]);
    await cloudSyncRound(f.repo, f.options);
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash));
  } finally {await f.close();}
});

test('reference scan fails closed on corrupt ciphertext and on snapshot changes after pull', async () => {
  const f = await gcFixture();
  try {
    const {hash} = await seedLegacyPointer(f, f.message);
    const row = f.db.sqlite.prepare('SELECT rev FROM sync_items WHERE entity_id = ?').get(f.message.id) as {rev: number};
    f.db.sqlite.prepare('UPDATE sync_items SET ciphertext = ? WHERE entity_id = ?').run('v1:invalid', f.message.id);
    await assert.rejects(() => compactAndGcCloudStorage(f.repo, f.options));
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash));
    await seedLegacyPointer(f, f.message);
    let changed = false;
    const fetchImpl = (async (input, init) => {
      if (!changed && String(input).includes('mode=pointers')) {
        changed = true;
        f.db.sqlite.prepare('UPDATE sync_meta SET current_rev = current_rev + 1').run();
      }
      return f.options.fetchImpl(input, init);
    }) as typeof fetch;
    await assert.rejects(() => compactAndGcCloudStorage(f.repo, {...f.options, fetchImpl}), /云端版本在目录拉取后变化/);
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash));
    assert.equal((f.db.sqlite.prepare('SELECT rev FROM sync_items WHERE entity_id = ?').get(f.message.id) as {rev: number}).rev, row.rev);
  } finally {await f.close();}
});

for (const mode of ['PUT-orphan-GC', 'HEAD-record-GC', 'partial-chunk-GC'] as const) {
  test(`R2 ${mode}: push atomically rejects missing payload and reuploads before acknowledging revision`, async () => {
    const f = await gcFixture();
    const other = new Repository('gc-r2-other-' + newId());
    try {
      await f.repo.putMany([{...f.message, text: noisyText()}]);
      const record = (await f.repo.list()).find(r => r.id === f.message.id) as Message;
      const bytes = await encodeCompressedJsonBytes(compactRecordSources(record).record);
      const hash = await computeSha256Hex(bytes);
      if (mode === 'HEAD-record-GC') {
        const count = Math.ceil(bytes.length / (256 * 1024));
        for (let i = 0; i < count; i++) {
          const ciphertext = await encryptBytes(f.options.e2eeKey, bytes.subarray(i * 256 * 1024, (i + 1) * 256 * 1024), `blob:${hash}:chunk:${i}/${count}`);
          const res = await f.options.fetchImpl(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
            method: 'PUT', headers: {'X-Device-Token': f.pair.deviceToken, 'Content-Type': 'application/json'},
            body: JSON.stringify({mimeType: 'application/x-workbench-record', sizeBytes: bytes.length, chunkCount: count, chunkIndex: i, ciphertext}),
          });
          assert.equal(res.status, 200);
        }
      }
      let injected = false;
      let missingRejections = 0;
      let headDedup = false;
      let reuploadedChunks = 0;
      const fetchImpl = (async (input, init) => {
        const url = String(input);
        if (url.endsWith('/api/sync/push') && !injected) {
          injected = true;
          const body = JSON.parse(String(init?.body));
          const before = f.db.sqlite.prepare('SELECT revision FROM sync_items WHERE entity_id = ?').get(record.id) as {revision: string};
          if (mode === 'partial-chunk-GC') {
            const gc = await f.gc({action: 'pruneOrphanBlobs', baseRev: body.baseRev, keepHashes: [], batchSize: 1});
            assert.equal(gc.status, 200);
            assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash), 'Manifest remains while one chunk has been pruned');
          } else {
            const gc = await f.gc(mode === 'PUT-orphan-GC'
              ? {action: 'pruneOrphanBlobs', baseRev: body.baseRev, keepHashes: []}
              : {action: 'pruneRecordBlobs', baseRev: body.baseRev, hashes: [hash]});
            assert.equal(gc.status, 200);
          }
          const res = await f.options.fetchImpl(input, init);
          const result = await res.clone().json() as {code?: string};
          assert.equal(res.status, 409, `GC between upload/dedup and push must reject, got ${res.status}`);
          assert.equal(result.code, 'REQUIRED_BLOB_MISSING');
          missingRejections++;
          assert.equal((f.db.sqlite.prepare('SELECT revision FROM sync_items WHERE entity_id = ?').get(record.id) as {revision: string}).revision, before.revision);
          assert.equal((f.db.sqlite.prepare('SELECT current_rev FROM sync_meta').get() as {current_rev: number}).current_rev, body.baseRev);
          return res;
        }
        const res = await f.options.fetchImpl(input, init);
        if (init?.method === 'HEAD' && res.status === 200) headDedup = true;
        if (injected && init?.method === 'PUT') reuploadedChunks++;
        return res;
      }) as typeof fetch;
      const result = await cloudSyncRound(f.repo, {...f.options, fetchImpl, chunkRetryDelayMs: 1});
      assert.equal(missingRejections, 1);
      assert.ok(reuploadedChunks > 0);
      assert.equal(result.pushed, 1);
      if (mode === 'HEAD-record-GC') assert.equal(headDedup, true);
      const pair = await pairCloudDevice({repo: other, masterKey: MASTER_KEY, deviceName: 'other', syncBaseUrl: CLOUD_URL, fetchImpl: f.options.fetchImpl});
      await cloudSyncRound(other, {...f.options, deviceToken: pair.deviceToken, pullOnly: true});
      assert.deepEqual((await other.list()).find(r => r.id === record.id), compactRecordSources(record).record);
      console.log('RUNTIME_R2_PAYLOAD_RACE', JSON.stringify({mode, missingRejections, reuploadedChunks, accepted: result.pushed, crossDeviceEqual: true}));
    } finally {await other.close(); await f.close();}
  });
}

test('R2 incomplete GC protects a live multipart upload and collects it only after grace expiry', async () => {
  const f = await gcFixture();
  try {
    const hash = 'e'.repeat(64);
    const res = await f.options.fetchImpl(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
      method: 'PUT', headers: {'X-Device-Token': f.pair.deviceToken, 'Content-Type': 'application/json'},
      body: JSON.stringify({mimeType: 'image/png', sizeBytes: 10, chunkCount: 2, chunkIndex: 0, ciphertext: 'v1:fixture'}),
    });
    assert.equal(res.status, 200);
    const gc = await f.gc({action: 'pruneIncompleteChunks'});
    assert.equal((await gc.json() as {deletedChunks: number}).deletedChunks, 0);
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blob_chunks WHERE hash = ?').get(hash));
    f.db.sqlite.prepare('UPDATE sync_blob_uploads SET updated_at = ? WHERE hash = ?').run(new Date(Date.now() - 49 * 3600_000).toISOString(), hash);
    const expired = await f.gc({action: 'pruneIncompleteChunks'});
    assert.equal((await expired.json() as {deletedChunks: number}).deletedChunks, 1);
  } finally {await f.close();}
});

test('R2 recordBlobs falls back to legacy inline manifests when chunk table is absent', async () => {
  const f = await gcFixture();
  try {
    f.db.sqlite.exec('DROP TABLE sync_blob_chunks');
    f.db.sqlite.prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, 10, 1, ?, ?)')
      .run('f'.repeat(64), 'application/x-workbench-record', 'v1:legacy', new Date().toISOString());
    const res = await f.options.fetchImpl(`${CLOUD_URL}/api/sync/storage?mode=recordBlobs`, {headers: {'X-Device-Token': f.pair.deviceToken}});
    assert.equal(res.status, 200);
    const data = await res.json() as {items: Array<{hash: string; chunkCount: number; chunkBytes: number}>};
    assert.equal(data.items[0].chunkCount, 0);
    assert.equal(data.items[0].chunkBytes, 'v1:legacy'.length);
  } finally {await f.close();}
});

test('R2 obsolete cleanup runs after every push batch, and equal message text does not imply equal payload hash', async () => {
  const f = await gcFixture();
  try {
    await f.repo.putMany([{...f.message, text: noisyText()}]);
    await cloudSyncRound(f.repo, f.options);
    const oldHash = (await readCloudSyncState(f.repo, CLOUD_URL)).payloadBlobHashes![f.message.id];
    const current = (await f.repo.list()).find(r => r.id === f.message.id) as Message;
    await f.repo.putMany([{...current, text: 'now inline'}, ...Array.from({length: 30}, () => ({...f.message, id: newId(), text: 'identical text'}))]);
    const messages = (await f.repo.list()).filter(r => r.kind === 'message') as Message[];
    const sameText = messages.filter(r => r.text === 'identical text');
    assert.notEqual(await computeSha256Hex(await encodeCompressedJsonBytes(sameText[0])), await computeSha256Hex(await encodeCompressedJsonBytes(sameText[1])));
    let accepted = 0;
    let batches = 0;
    let cleanupAfterAccepted = 0;
    const fetchImpl = (async (input, init) => {
      if (String(input).endsWith('/api/sync/gc') && String(init?.body).includes('pruneRecordBlobs')) {
        cleanupAfterAccepted = accepted;
        assert.equal(accepted, 31);
      }
      const response = await f.options.fetchImpl(input, init);
      if (String(input).endsWith('/api/sync/push') && response.ok) {
        accepted += (JSON.parse(String(init?.body)).items as unknown[]).length;
        batches++;
      }
      return response;
    }) as typeof fetch;
    await cloudSyncRound(f.repo, {...f.options, fetchImpl});
    assert.ok(batches >= 2);
    assert.equal(cleanupAfterAccepted, 31);
    assert.equal(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(oldHash), undefined);
    console.log('RUNTIME_R2_BATCH_ORDER', JSON.stringify({batches, accepted, cleanupAfterAccepted, differentIdentityHashesDiffer: true}));
  } finally {await f.close();}
});

test('R2 GC statistics reflect zero actual deletes if baseRev changes after selection', async () => {
  let inject = false;
  let db: SqliteD1Database;
  const f = await gcFixture({onBeforeBatchStatement: (_index, sql) => {
    if (inject && /^DELETE FROM sync_blob_chunks/.test(sql.trim())) {
      inject = false;
      db.sqlite.prepare('UPDATE sync_meta SET current_rev = current_rev + 1').run();
    }
  }});
  db = f.db;
  try {
    const hash = 'a1'.repeat(32);
    const now = new Date().toISOString();
    db.sqlite.prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, 100, 1, ?, ?)')
      .run(hash, 'application/x-workbench-record', '', now);
    db.sqlite.prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, 0, ?)').run(hash, 'v1:fixture');
    inject = true;
    const response = await f.gc({action: 'pruneOrphanBlobs', baseRev: (await readCloudSyncState(f.repo, CLOUD_URL)).lastRev, keepHashes: []});
    const result = await response.json() as {deletedChunks: number; deletedBlobs: number; freedBytes: number};
    assert.equal(result.deletedChunks, 0);
    assert.equal(result.deletedBlobs, 0);
    assert.equal(result.freedBytes, 0);
    assert.ok(db.sqlite.prepare('SELECT hash FROM sync_blob_chunks WHERE hash = ?').get(hash));
  } finally {await f.close();}
});

test('R2 required blob validation rejects malformed input and missing chunks before touching records or rev', async () => {
  const f = await gcFixture();
  try {
    const push = (requiredBlobHashes: unknown) => f.options.fetchImpl(`${CLOUD_URL}/api/sync/push`, {
      method: 'POST', headers: {'X-Device-Token': f.pair.deviceToken, 'Content-Type': 'application/json'},
      body: JSON.stringify({baseRev: 3, items: [{entityId: newId(), kind: 'message', revision: newId(), parentRevision: null, deleted: false, ciphertext: 'v1:fixture'}], requiredBlobHashes}),
    });
    for (const input of ['not-array', null, ['wrong'], Array(41).fill('a'.repeat(64))]) assert.equal((await push(input)).status, 400);
    const hash = 'b1'.repeat(32);
    f.db.sqlite.prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, 100, 2, ?, ?)')
      .run(hash, 'application/x-workbench-record', '', new Date().toISOString());
    f.db.sqlite.prepare('INSERT INTO sync_blob_chunks (hash, chunk_index, ciphertext) VALUES (?, 0, ?)').run(hash, 'v1:fixture');
    const response = await push([hash]);
    assert.equal(response.status, 409);
    assert.equal((await response.json() as {code: string}).code, 'REQUIRED_BLOB_MISSING');
    assert.equal((f.db.sqlite.prepare('SELECT COUNT(*) AS cnt FROM sync_items').get() as {cnt: number}).cnt, 3);
    assert.equal((f.db.sqlite.prepare('SELECT current_rev FROM sync_meta').get() as {current_rev: number}).current_rev, 3);
  } finally {await f.close();}
});

test('R2 upload tracking migration and lazy upgrade are idempotent in either order', async () => {
  for (const migrations of [['migrations/0001_init.sql'], ['migrations/0001_init.sql', 'migrations/0002_chunk_upload_tracking.sql']]) {
    const db = new SqliteD1Database(migrations);
    try {
      await ensureChunkUploadTracking(db);
      await ensureChunkUploadTracking(db);
      assert.ok(db.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sync_blob_uploads'").get());
      const {readFileSync} = await import('node:fs');
      db.sqlite.exec(readFileSync('migrations/0002_chunk_upload_tracking.sql', 'utf8'));
    } finally {db.close();}
  }
});

test('R2 finish: actual PUT manifest repair uses indexed correlated probes instead of scanning other blobs', async () => {
  const f = await gcFixture();
  try {
    const prepare = f.db.prepare.bind(f.db);
    let repairSql = '';
    f.db.prepare = query => {
      if (query.startsWith('DELETE FROM sync_blobs WHERE hash = ?')) repairSql = query;
      return prepare(query);
    };
    const hash = 'c1'.repeat(32);
    const response = await f.options.fetchImpl(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
      method: 'PUT', headers: {'X-Device-Token': f.pair.deviceToken, 'Content-Type': 'application/json'},
      body: JSON.stringify({mimeType: 'application/x-workbench-record', sizeBytes: 10, chunkCount: 1, chunkIndex: 0, ciphertext: 'v1:fixture'}),
    });
    assert.equal(response.status, 200);
    assert.ok(repairSql);
    const details = (f.db.sqlite.prepare('EXPLAIN QUERY PLAN ' + repairSql).all(hash) as Array<{detail: string}>).map(row => row.detail);
    assert.ok(details.some(detail => /SEARCH b .*\(hash=\?\)/.test(detail)), 'Manifest subquery must probe b by primary key');
    assert.ok(!details.some(detail => /\bSCAN b\b/.test(detail)), 'No full manifest-table scan');
    assert.ok(details.some(detail => /SEARCH c .*hash=\?/.test(detail)), 'Chunk count stays within the selected hash');
    console.log('RUNTIME_R2_FINISH_QUERY_PLAN', JSON.stringify(details));
  } finally {await f.close();}
});

test('R2 finish: record GC accepts an empty batch without D1.batch and upgrades a missing chunk table', async () => {
  const f = await gcFixture();
  try {
    const count = f.db.batchCount;
    const rev = (await readCloudSyncState(f.repo, CLOUD_URL)).lastRev;
    const empty = await f.gc({action: 'pruneRecordBlobs', baseRev: rev, hashes: []});
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), {deletedBlobs: 0});
    assert.equal(f.db.batchCount, count);
    f.db.sqlite.exec('DROP TABLE sync_blob_chunks');
    const hash = 'd1'.repeat(32);
    const media = 'd2'.repeat(32);
    const insert = f.db.sqlite.prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, 10, 1, ?, ?)');
    insert.run(hash, 'application/x-workbench-record', 'v1:legacy', new Date().toISOString());
    insert.run(media, 'image/png', 'v1:legacy-media', new Date().toISOString());
    const stale = await f.gc({action: 'pruneRecordBlobs', baseRev: rev - 1, hashes: [hash]});
    assert.equal((await stale.json() as {deletedBlobs: number}).deletedBlobs, 0);
    const collected = await f.gc({action: 'pruneRecordBlobs', baseRev: rev, hashes: [hash, media]});
    assert.equal(collected.status, 200);
    assert.deepEqual(await collected.json(), {deletedBlobs: 1});
    assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(media));
  } finally {await f.close();}
});

test('release: a publisher finishing after PUT preflight cannot be deleted or overwritten by late chunks', async () => {
  const f = await gcFixture();
  try {
    await ensureChunkUploadTracking(f.db);
    for (const lateIndex of [0, 1, 2]) {
      const bytes = new Uint8Array([lateIndex, 1, 2, 3, 4, 5]);
      const hash = await computeSha256Hex(bytes);
      const put = async (count: number, index: number) => {
        const size = bytes.length / count;
        const ciphertext = await encryptBytes(f.options.e2eeKey, bytes.subarray(index * size, (index + 1) * size), `blob:${hash}:chunk:${index}/${count}`);
        return f.options.fetchImpl(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
          method: 'PUT', headers: {'X-Device-Token': f.pair.deviceToken, 'Content-Type': 'application/json'},
          body: JSON.stringify({mimeType: 'image/png', sizeBytes: bytes.length, chunkCount: count, chunkIndex: index, ciphertext}),
        });
      };
      const batch = f.db.batch.bind(f.db);
      let publishedRows: Array<{chunk_index: number; ciphertext: string}> = [];
      let injected = false;
      f.db.batch = async statements => {
        if (!injected && statements.some(statement => (statement as unknown as {_sql: string})._sql.includes('INSERT INTO sync_blob_chunks'))) {
          injected = true;
          f.db.batch = batch;
          assert.equal((await put(2, 0)).status, 200);
          assert.equal((await put(2, 1)).status, 200);
          publishedRows = f.db.sqlite.prepare('SELECT chunk_index, ciphertext FROM sync_blob_chunks WHERE hash = ? ORDER BY chunk_index').all(hash) as typeof publishedRows;
        }
        return batch(statements);
      };
      const response = await put(3, lateIndex);
      assert.equal(response.status, 200);
      const result = await response.json() as {completed: boolean; deduplicated: boolean; chunkCount: number};
      assert.deepEqual(result.completed, true);
      assert.equal(result.deduplicated, true);
      assert.equal(result.chunkCount, 2);
      const after = f.db.sqlite.prepare('SELECT chunk_index, ciphertext FROM sync_blob_chunks WHERE hash = ? ORDER BY chunk_index').all(hash);
      assert.deepEqual(after, publishedRows, 'Late index 0, overlap and out-of-range chunks must leave published bytes untouched');
      const restored = await Promise.all(publishedRows.map(row => decryptBytes(f.options.e2eeKey, row.ciphertext, `blob:${hash}:chunk:${row.chunk_index}/2`)));
      assert.equal(await computeSha256Hex(Buffer.concat(restored)), hash);
    }
    console.log('RUNTIME_RELEASE_PUBLISH_RACE', JSON.stringify({lateChunkIndexes: [0, 1, 2], publishedCiphertextsUnchanged: true, decryptedHashEqual: true}));
  } finally {await f.close();}
});

test('release: competing incomplete layouts cannot publish mixed AAD chunks and normal PUTs avoid DDL', async () => {
  const f = await gcFixture();
  try {
    const bytes = new Uint8Array([0, 1, 2, 3, 4, 5]);
    const hash = await computeSha256Hex(bytes);
    const prepare = f.db.prepare.bind(f.db);
    let ddl = 0;
    f.db.prepare = query => {if (/^CREATE TABLE/.test(query.trim())) ddl++; return prepare(query);};
    const put = async (count: number, index: number) => {
      const size = bytes.length / count;
      const ciphertext = await encryptBytes(f.options.e2eeKey, bytes.subarray(index * size, (index + 1) * size), `blob:${hash}:chunk:${index}/${count}`);
      const response = await f.options.fetchImpl(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
        method: 'PUT', headers: {'X-Device-Token': f.pair.deviceToken, 'Content-Type': 'application/json'},
        body: JSON.stringify({mimeType: 'application/x-workbench-record', sizeBytes: bytes.length, chunkCount: count, chunkIndex: index, ciphertext}),
      });
      assert.equal(response.status, 200);
      return await response.json() as {completed: boolean};
    };
    assert.equal((await put(2, 0)).completed, false);
    const initialDdl = ddl;
    assert.ok(initialDdl > 0, 'Unmigrated upload schema is bootstrapped once');
    assert.equal((await put(3, 0)).completed, false);
    assert.equal((await put(2, 1)).completed, false, 'Changing layout clears incompatible prior chunks');
    assert.equal((await put(2, 0)).completed, false);
    assert.equal((await put(2, 1)).completed, true);
    assert.equal(ddl, initialDdl, 'Migrated normal PUTs issue zero CREATE statements');
    const chunks = f.db.sqlite.prepare('SELECT chunk_index, ciphertext FROM sync_blob_chunks WHERE hash = ? ORDER BY chunk_index').all(hash) as Array<{chunk_index: number; ciphertext: string}>;
    const restored = await Promise.all(chunks.map(row => decryptBytes(f.options.e2eeKey, row.ciphertext, `blob:${hash}:chunk:${row.chunk_index}/2`)));
    assert.equal(await computeSha256Hex(Buffer.concat(restored)), hash);
  } finally {await f.close();}
});

test('release: incomplete final media acknowledgement stays retryable and HEAD recovery is persisted', async () => {
  const f = await gcFixture();
  try {
    const bytes = new Uint8Array([137, 80, 78, 71, 9, 8, 7]);
    const hash = await computeSha256Hex(bytes);
    await f.repo.putBlob({hash, mimeType: 'image/png', size: bytes.length, bytes, createdAt: new Date().toISOString()});
    const actor = (await f.repo.list()).find(record => record.kind === 'character') as Character;
    await f.repo.putMany([{...actor, avatar: BLOB_URI_PREFIX + hash}]);
    const fetchImpl = (async (input, init) => {
      const response = await f.options.fetchImpl(input, init);
      if (init?.method === 'PUT') {
        const body = await response.json() as Record<string, unknown>;
        return new Response(JSON.stringify({...body, completed: false}), {status: 200});
      }
      return response;
    }) as typeof fetch;
    const first = await cloudSyncRound(f.repo, {...f.options, fetchImpl});
    assert.equal(first.blobsFailed, 1);
    assert.equal((await readCloudSyncState(f.repo, CLOUD_URL)).syncedBlobHashes[hash], undefined);
    await cloudSyncRound(f.repo, f.options);
    assert.equal((await readCloudSyncState(f.repo, CLOUD_URL)).syncedBlobHashes[hash], true);
  } finally {await f.close();}
});

test('release: obsolete record GC really shrinks hash batches and advances only by the accepted slice', async () => {
  const f = await gcFixture();
  try {
    await f.repo.putMany(Array.from({length: 13}, (_, index) => ({...f.message, id: index === 0 ? f.message.id : newId(), text: 'new-' + index})));
    const records = (await f.repo.list()).filter(record => record.kind === 'message');
    const state = await readCloudSyncState(f.repo, CLOUD_URL);
    state.payloadBlobHashes = {};
    const expected = new Set<string>();
    for (const record of records) {
      const hash = await computeSha256Hex(new TextEncoder().encode(record.id));
      state.payloadBlobHashes[record.id] = hash;
      expected.add(hash);
      f.db.sqlite.prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, 10, 1, ?, ?)')
        .run(hash, 'application/x-workbench-record', 'v1:old', new Date().toISOString());
    }
    await f.repo.setSetting('cloudSyncState:' + CLOUD_URL, state, false, true);
    const accepted: string[] = [];
    const attempts: number[] = [];
    const fetchImpl = (async (input, init) => {
      if (String(input).endsWith('/api/sync/gc')) {
        const body = JSON.parse(String(init?.body));
        if (body.action === 'pruneRecordBlobs') {
          attempts.push(body.hashes.length);
          if (body.hashes.length > 1) return new Response('{}', {status: 507});
          const response = await f.options.fetchImpl(input, init);
          if (response.ok) accepted.push(...body.hashes);
          return response;
        }
      }
      return f.options.fetchImpl(input, init);
    }) as typeof fetch;
    await cloudSyncRound(f.repo, {...f.options, fetchImpl});
    assert.deepEqual(attempts.slice(0, 3), [13, 5, 1]);
    assert.equal(accepted.length, expected.size);
    assert.deepEqual(new Set(accepted), expected);
    for (const hash of expected) assert.equal(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash), undefined);
    console.log('RUNTIME_RELEASE_GC_SHRINK', JSON.stringify({firstAttempts: attempts.slice(0, 3), acceptedUniqueHashes: accepted.length}));
  } finally {await f.close();}
});

test('release: pointer 507 preserves live hashes, prunes existing orphans and drops stale local hash entries', async () => {
  const f = await gcFixture();
  try {
    await f.repo.putMany([{...f.message, text: 'body'.repeat(65_000)}, {...f.message, id: newId(), text: 'dead'.repeat(65_000), deletedAt: new Date().toISOString()}]);
    await cloudSyncRound(f.repo, f.options);
    const messages = (await f.repo.list()).filter(record => record.kind === 'message') as Message[];
    const hashes = new Set<string>();
    for (const record of messages) hashes.add((await seedLegacyPointer(f, record.deletedAt ? {...record, text: 'dead'.repeat(65_000)} : record)).hash);
    const orphan = 'e1'.repeat(32);
    f.db.sqlite.prepare('INSERT INTO sync_blobs (hash, mime_type, size_bytes, chunk_count, ciphertext, created_at) VALUES (?, ?, 10, 1, ?, ?)')
      .run(orphan, 'application/x-workbench-record', 'v1:orphan', new Date().toISOString());
    const state = await readCloudSyncState(f.repo, CLOUD_URL);
    state.payloadBlobHashes = {staleEntry: 'f1'.repeat(32)};
    await f.repo.setSetting('cloudSyncState:' + CLOUD_URL, state, false, true);
    let sorted = false;
    const fetchImpl = (async (input, init) => {
      if (String(input).endsWith('/api/sync/gc')) {
        const body = JSON.parse(String(init?.body));
        if (body.allowPointerInline) {
          if (body.items.length > 1) sorted = body.items.every((item: {ciphertext: string}, index: number) => index === 0 || item.ciphertext.length >= body.items[index - 1].ciphertext.length);
          return new Response('{}', {status: 507});
        }
      }
      return f.options.fetchImpl(input, init);
    }) as typeof fetch;
    const summary = await compactAndGcCloudStorage(f.repo, {...f.options, fetchImpl});
    assert.equal(summary.deferredPointerItems, 2);
    assert.equal(sorted, true);
    assert.equal(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(orphan), undefined);
    const saved = (await readCloudSyncState(f.repo, CLOUD_URL)).payloadBlobHashes!;
    assert.equal(saved.staleEntry, undefined);
    assert.deepEqual(new Set(Object.values(saved)), hashes);
    for (const hash of hashes) assert.ok(f.db.sqlite.prepare('SELECT hash FROM sync_blobs WHERE hash = ?').get(hash));
    const retried = await compactAndGcCloudStorage(f.repo, f.options);
    assert.equal(retried.inlinedPointerItems, 2);
    assert.deepEqual((await readCloudSyncState(f.repo, CLOUD_URL)).payloadBlobHashes, {});
    console.log('RUNTIME_RELEASE_FULL_DB', JSON.stringify({deferred: summary.deferredPointerItems, orphanCollected: true, retryInlined: retried.inlinedPointerItems, staleMapRemoved: true}));
  } finally {await f.close();}
});

test('D1_STORAGE_FULL (HTTP 507) is surfaced cleanly by formatD1ErrorResponse and fails fast in cloudSyncRound', async () => {
  const res507 = formatD1ErrorResponse(new Error('D1_ERROR: Exceeded maximum DB size'), '云端同步服务端异常');
  assert.equal(res507.status, 507);
  const body = (await res507.json()) as {code: string; error: string};
  assert.equal(body.code, 'D1_STORAGE_FULL');
  assert.ok(body.error.includes('500 MB'));
  assert.ok(body.error.includes('清理云端冗余并瘦身'));

  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const repo = new Repository('gc-507-fastfail-' + Math.random().toString(36).slice(2));
  try {
    let pushCalls = 0;
    const baseFetch = createFullCloudFetch(env);
    const fullFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const url = new URL(rawUrl.startsWith('http') ? rawUrl : `${CLOUD_URL}${rawUrl}`);
      if (url.pathname === '/api/sync/push' && (init?.method ?? 'GET').toUpperCase() === 'POST') {
        pushCalls++;
        return corsMiddleware({
          request: new Request(url.toString(), init),
          env,
          params: {},
          next: async () => {
            throw new Error('D1_ERROR: Exceeded maximum DB size');
          },
        });
      }
      return baseFetch(input, init);
    }) as typeof fetch;

    const now = new Date().toISOString();
    const charId = newId();
    const sessId = newId();
    await repo.putMany([
      {id: charId, kind: 'character', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null, name: 'A', description: 'B'},
      {id: sessId, kind: 'session', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null, characterId: charId, title: 'S', background: ''},
    ]);

    const pair = await pairCloudDevice({repo, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: fullFetch});
    const vault = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pair.meta, iterations: TEST_ITERATIONS});

    await assert.rejects(
      () =>
        cloudSyncRound(repo, {
          syncBaseUrl: CLOUD_URL,
          deviceToken: pair.deviceToken,
          e2eeKey: vault.key,
          e2eeInit: vault.e2eeInit,
          fetchImpl: fullFetch,
          chunkRetryDelayMs: 1,
        }),
      /HTTP 507.*清理云端冗余并瘦身/
    );
    assert.equal(pushCalls, 1, 'HTTP 507 D1_STORAGE_FULL must fail fast without binary-split retry storm');
  } finally {
    db.close();
    await repo.close();
  }
});
