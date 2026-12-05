import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {Repository} from '../src/data/repository';
import type {Character, Message, Session} from '../src/core/models';
import {BLOB_URI_PREFIX, computeSha256Hex} from '../src/services/blob-store';
import {cloudSyncRound, pairCloudDevice, unlockCloudE2ee, writeSyncTransportMode} from '../src/services/cloud-sync';
import {CloudSyncRuntime} from '../src/services/cloud-sync-runtime';
import type {CloudSyncEnv} from '../functions/api/sync/_lib/types';
import {SqliteD1Database} from './helpers/sqlite-d1';
import {onRequestPost as pairHandler} from '../functions/api/sync/pair';
import {onRequestGet as pullHandler} from '../functions/api/sync/pull';
import {onRequestPost as pushHandler} from '../functions/api/sync/push';
import {
  onRequestGet as blobGetHandler,
  onRequestHead as blobHeadHandler,
  onRequestPut as blobPutHandler,
} from '../functions/api/sync/blobs/[hash]';

const newId = () => globalThis.crypto.randomUUID();
const MASTER_KEY = 'p1-1-master-key-2026';
const E2EE_PASS = 'p1-1-e2ee-passphrase-2026';
const CLOUD_URL = 'https://workbench.pages.dev';
const TEST_ITERATIONS = 10_000;

function createCloudFetch(env: CloudSyncEnv, shouldFailBlobPut?: () => boolean): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${CLOUD_URL}${rawUrl}`;
    const request = new Request(fullUrl, init);
    const url = new URL(fullUrl);
    const method = request.method.toUpperCase();

    if (url.pathname === '/api/sync/pair' && method === 'POST') return pairHandler({request, env, params: {}});
    if (url.pathname === '/api/sync/pull' && method === 'GET') return pullHandler({request, env, params: {}});
    if (url.pathname === '/api/sync/push' && method === 'POST') return pushHandler({request, env, params: {}});
    const blobMatch = /^\/api\/sync\/blobs\/([^/]+)$/.exec(url.pathname);
    if (blobMatch) {
      const ctx = {request, env, params: {hash: blobMatch[1]}};
      if (method === 'HEAD') return blobHeadHandler(ctx);
      if (method === 'GET') return blobGetHandler(ctx);
      if (method === 'PUT') {
        if (shouldFailBlobPut?.()) {
          return new Response(JSON.stringify({error: 'Injected transient blob failure'}), {status: 500});
        }
        return blobPutHandler(ctx);
      }
    }
    return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
  }) as typeof fetch;
}

test('P1-1: 5 MiB avatar syncs via <=512 KiB encrypted chunks under strict D1 2 MB row limit and round-trips byte-for-byte', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const mockFetch = createCloudFetch(env);

  const repoA = new Repository('p1-1-5mb-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('p1-1-5mb-b-' + Math.random().toString(36).slice(2));

  try {
    // Create a real 5 MiB (5,242,880 bytes) binary payload (matches character-editor.tsx max 5 MiB avatar)
    const fiveMiB = new Uint8Array(5 * 1024 * 1024);
    for (let i = 0; i < fiveMiB.length; i += 4096) {
      fiveMiB[i] = (i / 4096) & 0xff;
      fiveMiB[i + 1] = 0x5a;
    }
    const hash = await computeSha256Hex(fiveMiB);
    await repoA.putBlob({
      hash,
      mimeType: 'image/png',
      size: fiveMiB.byteLength,
      bytes: fiveMiB,
      createdAt: new Date().toISOString(),
    });

    const char5MB: Character = {
      id: newId(),
      kind: 'character',
      name: '高清5MB头像角色',
      description: '测试分块上传',
      avatar: `${BLOB_URI_PREFIX}${hash}`,
      revision: newId(),
      parentRevision: null,
      updatedAt: new Date().toISOString(),
      deletedAt: null,
    };
    await repoA.put(char5MB);

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});

    const resA = await cloudSyncRound(repoA, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      e2eeInit: vaultA.e2eeInit,
      fetchImpl: mockFetch,
    });
    assert.equal(resA.pushed, 1);
    assert.equal(resA.blobsUploaded, 1);
    assert.equal(resA.blobsFailed, 0);

    // Verify D1 stored 10 chunks, each well under 2,000,000 bytes
    const manifest = db.sqlite.prepare('SELECT chunk_count, size_bytes FROM sync_blobs WHERE hash = ?').get(hash) as {
      chunk_count: number;
      size_bytes: number;
    };
    assert.equal(Number(manifest.chunk_count), 10);
    assert.equal(Number(manifest.size_bytes), 5 * 1024 * 1024);

    const chunks = db.sqlite
      .prepare('SELECT chunk_index, length(ciphertext) AS len FROM sync_blob_chunks WHERE hash = ? ORDER BY chunk_index')
      .all(hash) as Array<{chunk_index: number; len: number}>;
    assert.equal(chunks.length, 10);
    for (const c of chunks) {
      assert.ok(Number(c.len) < 1_000_000, `Chunk ${c.chunk_index} ciphertext (${c.len}) must stay well under D1 2 MB limit`);
    }

    // Device B downloads, decrypts, reassembles, and verifies SHA-256 byte-for-byte
    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resB.pulled, 1);
    assert.equal(resB.blobsDownloaded, 1);
    assert.equal(resB.blobsFailed, 0);

    const blobOnB = await repoB.getBlob(hash);
    assert.ok(blobOnB);
    assert.equal(blobOnB.bytes.byteLength, fiveMiB.byteLength);
    assert.equal(await computeSha256Hex(blobOnB.bytes), hash);

    // Oversized single chunk (> 1,000,000 chars) rejected by server with 400 CHUNK_TOO_LARGE
    const oversizedRes = await mockFetch(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
      method: 'PUT',
      headers: {'Content-Type': 'application/json', 'X-Device-Token': pairA.deviceToken},
      body: JSON.stringify({
        mimeType: 'image/png',
        sizeBytes: 2_000_000,
        chunkIndex: 0,
        chunkCount: 1,
        ciphertext: 'v1:iv:' + 'A'.repeat(1_050_000),
      }),
    });
    assert.equal(oversizedRes.status, 400);
    assert.equal(((await oversizedRes.json()) as {code: string}).code, 'CHUNK_TOO_LARGE');
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('P1-1: blob upload failure is isolated from text sync AND missing blobs auto-reconcile on next round with zero record edits', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  let failBlobUploads = true;
  const mockFetch = createCloudFetch(env, () => failBlobUploads);

  const repoA = new Repository('p1-1-iso-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('p1-1-iso-b-' + Math.random().toString(36).slice(2));

  try {
    const imgBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42, 43, 44, 45]);
    const hash = await computeSha256Hex(imgBytes);
    await repoA.putBlob({
      hash,
      mimeType: 'image/png',
      size: imgBytes.byteLength,
      bytes: imgBytes,
      createdAt: new Date().toISOString(),
    });

    const now = new Date().toISOString();
    const char1: Character = {
      id: newId(),
      kind: 'character',
      name: '容错角色',
      description: '图片失败不能卡住文字',
      avatar: `${BLOB_URI_PREFIX}${hash}`,
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    const sess1: Session = {
      id: newId(),
      kind: 'session',
      characterId: char1.id,
      title: '容错会话',
      background: '',
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    const msg1: Message = {
      id: newId(),
      kind: 'message',
      sessionId: sess1.id,
      role: 'user',
      text: '即使头像上传失败，这条消息也必须同步上去',
      createdAt: now,
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    await repoA.putMany([char1, sess1, msg1]);

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});

    // Round 1: blob PUT fails with 500 -> text records MUST STILL push cleanly!
    const resA1 = await cloudSyncRound(repoA, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      e2eeInit: vaultA.e2eeInit,
      fetchImpl: mockFetch,
    });
    assert.equal(resA1.pushed, 3, 'All 3 text/entity records must sync despite blob failure');
    assert.equal(resA1.blobsUploaded, 0);
    assert.equal(resA1.blobsFailed, 1);

    // Device B pulls records while blob is still absent on cloud
    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB1 = await cloudSyncRound(repoB, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resB1.pulled, 3);
    assert.equal(await repoB.hasBlob(hash), false);

    // Round 2: transient blob fault clears; ZERO records are edited on either side!
    failBlobUploads = false;
    const resA2 = await cloudSyncRound(repoA, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resA2.pushed, 0);
    assert.equal(resA2.blobsUploaded, 1, 'Reconciliation scan must auto-upload missing blob with zero record edits');
    assert.equal(resA2.blobsFailed, 0);

    const resB2 = await cloudSyncRound(repoB, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resB2.pulled, 0);
    assert.equal(resB2.blobsDownloaded, 1, 'Reconciliation scan must auto-download missing blob with zero record edits');
    assert.equal(await repoB.hasBlob(hash), true);
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('Oversized uncompressible message record (>2 MiB) transparently offloads into chunked blobs and round-trips losslessly', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const mockFetch = createCloudFetch(env);

  const repoA = new Repository('oversized-msg-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('oversized-msg-b-' + Math.random().toString(36).slice(2));

  try {
    const now = new Date().toISOString();
    const charId = newId();
    const sessionId = newId();
    const msgId = newId();
    const randomChunks: string[] = [];
    for (let i = 0; i < 32; i++) {
      const buf = new Uint8Array(48 * 1024);
      crypto.getRandomValues(buf);
      randomChunks.push(Buffer.from(buf).toString('base64'));
    }
    const hugeText = 'PREFIX:' + randomChunks.join('');
    assert.ok(hugeText.length > 2_000_000, 'test payload must exceed 2MB even after gzip');

    const actor: Character = {
      id: charId, kind: 'character', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
      name: '测试角色', description: '设定',
    };
    const session: Session = {
      id: sessionId, kind: 'session', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
      characterId: charId, title: '长对话', background: '',
    };
    const msg: Message = {
      id: msgId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
      sessionId, role: 'assistant', text: hugeText, createdAt: now,
    };
    await repoA.putMany([actor, session, msg]);

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    const resA = await cloudSyncRound(repoA, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      e2eeInit: vaultA.e2eeInit,
      fetchImpl: mockFetch,
    });
    assert.equal(resA.pushed, 3, 'All 3 records including >2MB uncompressible message must push cleanly');

    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resB.pulled, 3);
    const pulledMsg = (await repoB.list()).find(r => r.id === msgId);
    assert.equal(pulledMsg?.kind, 'message');
    assert.equal(pulledMsg.text, hugeText, 'Oversized message must round-trip 100% losslessly');
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('Transient 503 + adaptive chunk shrink (256KB -> 128KB -> 64KB) succeeds without corrupting manifest', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const repoA = new Repository('adaptive-chunk-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('adaptive-chunk-b-' + Math.random().toString(36).slice(2));

  try {
    let transient64kChunk1Failures = 0;
    const seenChunkCounts: number[] = [];
    const adaptiveFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${CLOUD_URL}${rawUrl}`;
      const request = new Request(fullUrl, init);
      const url = new URL(fullUrl);
      const method = request.method.toUpperCase();

      if (url.pathname === '/api/sync/pair' && method === 'POST') return pairHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/pull' && method === 'GET') return pullHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/push' && method === 'POST') return pushHandler({request, env, params: {}});
      const blobMatch = /^\/api\/sync\/blobs\/([^/]+)$/.exec(url.pathname);
      if (blobMatch) {
        const ctx = {request, env, params: {hash: blobMatch[1]}};
        if (method === 'HEAD') return blobHeadHandler(ctx);
        if (method === 'GET') return blobGetHandler(ctx);
        if (method === 'PUT') {
          const bodyText = await request.clone().text();
          const parsed = JSON.parse(bodyText) as {chunkIndex: number; chunkCount: number};
          seenChunkCounts.push(parsed.chunkCount);
          // Reject chunks > 150 KB with non-JSON 503 (simulating Cloudflare Worker CPU/body pressure)
          if (bodyText.length > 150_000) {
            return new Response('<html>503 Service Temporarily Overloaded</html>', {
              status: 503,
              headers: {'Content-Type': 'text/html'},
            });
          }
          // Even at 64 KiB, fail chunk 1 twice transiently before succeeding
          if (parsed.chunkIndex === 1 && transient64kChunk1Failures < 2) {
            transient64kChunk1Failures++;
            return new Response('Service temporarily busy', {status: 503});
          }
          return blobPutHandler(ctx);
        }
      }
      return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
    }) as typeof fetch;

    const now = new Date().toISOString();
    const charId = newId();
    const sessionId = newId();
    const msgId = newId();
    const randomChunks: string[] = [];
    for (let i = 0; i < 32; i++) {
      const buf = new Uint8Array(48 * 1024);
      crypto.getRandomValues(buf);
      randomChunks.push(Buffer.from(buf).toString('base64'));
    }
    const hugeText = 'ADAPTIVE:' + randomChunks.join('');

    await repoA.putMany([
      {
        id: charId, kind: 'character', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
        name: '自适应分块角色', description: '测试',
      },
      {
        id: sessionId, kind: 'session', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
        characterId: charId, title: '自适应会话', background: '',
      },
      {
        id: msgId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
        sessionId, role: 'assistant', text: hugeText, createdAt: now,
      },
    ]);

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: adaptiveFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    const resA = await cloudSyncRound(repoA, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      e2eeInit: vaultA.e2eeInit,
      fetchImpl: adaptiveFetch,
      chunkRetryDelayMs: 1,
    });
    assert.equal(resA.pushed, 3);
    assert.equal(transient64kChunk1Failures, 2);
    assert.ok(new Set(seenChunkCounts).size >= 3, 'Should step down through 256KiB -> 128KiB -> 64KiB chunk counts');

    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: adaptiveFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: adaptiveFetch,
      chunkRetryDelayMs: 1,
    });
    assert.equal(resB.pulled, 3);
    const pulledMsg = (await repoB.list()).find(r => r.id === msgId);
    assert.equal(pulledMsg?.kind, 'message');
    assert.equal(pulledMsg.text, hugeText, 'Shrunk chunks must reassemble and decrypt cleanly');
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('Mixed-AAD protection: restarting PUT at chunkIndex=0 with new chunkCount clears stale chunks before publishing', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  try {
    const pairRes = await pairHandler({
      request: new Request(`${CLOUD_URL}/api/sync/pair`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({masterKey: MASTER_KEY, deviceId: 'dev-aad', deviceName: 'AAD'}),
      }),
      env,
      params: {},
    });
    const {deviceToken} = (await pairRes.json()) as {deviceToken: string};
    const hash = 'c'.repeat(64);

    // Partial upload with chunkCount=4 (chunks 0 and 1 uploaded)
    for (const chunkIndex of [0, 1]) {
      const r = await blobPutHandler({
        request: new Request(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
          method: 'PUT',
          headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
          body: JSON.stringify({mimeType: 'application/x-workbench-record', sizeBytes: 1000, chunkIndex, chunkCount: 4, ciphertext: `v1:old:c${chunkIndex}`}),
        }),
        env,
        params: {hash},
      });
      assert.equal(r.status, 200);
    }

    // Restart at chunkIndex=0 with chunkCount=2 -> stale chunkIndex=1 MUST be purged so completed stays false!
    const restartRes = await blobPutHandler({
      request: new Request(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
        body: JSON.stringify({mimeType: 'application/x-workbench-record', sizeBytes: 1000, chunkIndex: 0, chunkCount: 2, ciphertext: 'v1:new:c0'}),
      }),
      env,
      params: {hash},
    });
    const restartData = (await restartRes.json()) as {storedChunks: number; completed: boolean};
    assert.equal(restartData.storedChunks, 1, 'Stale chunk 1 from old chunkCount=4 must be deleted on chunkIndex=0 restart');
    assert.equal(restartData.completed, false, 'Must NOT prematurely publish manifest with mixed-AAD chunks');

    // Upload new chunk 1 -> now completes cleanly
    const finishRes = await blobPutHandler({
      request: new Request(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
        body: JSON.stringify({mimeType: 'application/x-workbench-record', sizeBytes: 1000, chunkIndex: 1, chunkCount: 2, ciphertext: 'v1:new:c1'}),
      }),
      env,
      params: {hash},
    });
    const finishData = (await finishRes.json()) as {storedChunks: number; completed: boolean};
    assert.equal(finishData.storedChunks, 2);
    assert.equal(finishData.completed, true);
  } finally {
    db.close();
  }
});

test('Self-healing missing sync_blob_chunks table & structured D1_ERROR JSON response', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  try {
    const pairRes = await pairHandler({
      request: new Request(`${CLOUD_URL}/api/sync/pair`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({masterKey: MASTER_KEY, deviceId: 'dev-heal', deviceName: 'Heal'}),
      }),
      env,
      params: {},
    });
    const {deviceToken} = (await pairRes.json()) as {deviceToken: string};
    const hash = 'd'.repeat(64);

    // Drop sync_blob_chunks to simulate unmigrated remote D1
    db.sqlite.exec('DROP TABLE sync_blob_chunks');

    const putRes = await blobPutHandler({
      request: new Request(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
        body: JSON.stringify({mimeType: 'image/png', sizeBytes: 128, chunkIndex: 0, chunkCount: 1, ciphertext: 'v1:iv:data'}),
      }),
      env,
      params: {hash},
    });
    assert.equal(putRes.status, 200, 'PUT should auto-create missing sync_blob_chunks table and succeed');
    const putData = (await putRes.json()) as {completed: boolean};
    assert.equal(putData.completed, true);

    // Drop sync_blobs (unrecoverable without migration) -> must return structured JSON D1_ERROR instead of throwing
    db.sqlite.exec('DROP TABLE sync_blobs');
    const errRes = await blobPutHandler({
      request: new Request(`${CLOUD_URL}/api/sync/blobs/${'e'.repeat(64)}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
        body: JSON.stringify({mimeType: 'image/png', sizeBytes: 128, chunkIndex: 0, chunkCount: 1, ciphertext: 'v1:iv:data'}),
      }),
      env,
      params: {hash: 'e'.repeat(64)},
    });
    assert.equal(errRes.status, 500);
    const errBody = (await errRes.json()) as {code: string; error: string};
    assert.equal(errBody.code, 'D1_ERROR');
    assert.ok(errBody.error.includes('写入云端大记录分块失败'));
  } finally {
    db.close();
  }
});

test('Phase 2 head-of-line failure isolation pushes healthy & local-winning conflict records, defers unpushed dependents, and updates CloudSyncRuntime rev', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};

  const repoA = new Repository('hol-iso-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('hol-iso-b-' + Math.random().toString(36).slice(2));

  try {
    let failAllOversizedPuts = false;
    const makeFetch = (): typeof fetch =>
      (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${CLOUD_URL}${rawUrl}`;
        const request = new Request(fullUrl, init);
        const url = new URL(fullUrl);
        const method = request.method.toUpperCase();
        if (url.pathname === '/api/sync/pair' && method === 'POST') return pairHandler({request, env, params: {}});
        if (url.pathname === '/api/sync/pull' && method === 'GET') return pullHandler({request, env, params: {}});
        if (url.pathname === '/api/sync/push' && method === 'POST') return pushHandler({request, env, params: {}});
        const blobMatch = /^\/api\/sync\/blobs\/([^/]+)$/.exec(url.pathname);
        if (blobMatch) {
          const ctx = {request, env, params: {hash: blobMatch[1]}};
          if (method === 'HEAD') return blobHeadHandler(ctx);
          if (method === 'GET') return blobGetHandler(ctx);
          if (method === 'PUT') {
            if (failAllOversizedPuts) {
              return new Response(JSON.stringify({error: 'Injected permanent blob failure'}), {
                status: 400,
                headers: {'Content-Type': 'application/json'},
              });
            }
            return blobPutHandler(ctx);
          }
        }
        return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
      }) as typeof fetch;

    const mockFetch = makeFetch();
    const baseTime = new Date(Date.now() - 20_000).toISOString();
    const charId = newId();
    const sessionId = newId();
    const sharedMsgId = newId();

    const baseChar: Character = {
      id: charId, kind: 'character', revision: newId(), parentRevision: null, updatedAt: baseTime, deletedAt: null,
      name: '主线角色', description: '基础设定',
    };
    const baseSess: Session = {
      id: sessionId, kind: 'session', revision: newId(), parentRevision: null, updatedAt: baseTime, deletedAt: null,
      characterId: charId, title: '主线会话', background: '',
    };
    const baseMsg: Message = {
      id: sharedMsgId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: baseTime, deletedAt: null,
      sessionId, role: 'assistant', text: '初始内容', createdAt: baseTime,
    };

    await repoA.applyMirrorSnapshot([baseChar, baseSess, baseMsg]);
    await repoB.applyMirrorSnapshot([baseChar, baseSess, baseMsg]);

    // Sync initial baseline from B so rev = 3
    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'Desktop', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairB.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repoB, {syncBaseUrl: CLOUD_URL, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, e2eeInit: vaultB.e2eeInit, fetchImpl: mockFetch});

    // B edits sharedMsg slightly earlier and pushes -> rev = 4
    const bOlderTime = new Date(Date.now() - 5_000).toISOString();
    const bMsgCurrent = (await repoB.list()).find(r => r.id === sharedMsgId) as Message;
    await repoB.applyMirrorSnapshot([{
      ...bMsgCurrent,
      text: '电脑端较旧编辑',
      parentRevision: bMsgCurrent.revision,
      revision: newId(),
      updatedAt: bOlderTime,
    }]);
    await cloudSyncRound(repoB, {syncBaseUrl: CLOUD_URL, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl: mockFetch});

    // A creates:
    // (a) a healthy new message on the already-pushed session
    // (b) a newer edit to sharedMsg (local wins conflict when pulling rev 4!)
    // (c) an unpushed oversized character + child session + grandchild message (must ALL be deferred!)
    // (d) an oversized message on the already-pushed session (must fail cleanly without blocking a/b!)
    const randomChunks: string[] = [];
    for (let i = 0; i < 32; i++) {
      const buf = new Uint8Array(48 * 1024);
      crypto.getRandomValues(buf);
      randomChunks.push(Buffer.from(buf).toString('base64'));
    }
    const hugeText = 'BROKEN_OVERSIZED:' + randomChunks.join('');

    const aNewerTime = new Date().toISOString();
    const healthyMsgId = newId();
    const failingCharId = newId();
    const dependentSessId = newId();
    const dependentMsgId = newId();
    const failingMsgId = newId();

    await repoA.applyMirrorSnapshot([
      // Put dependent child records BEFORE failing parent to verify order-independent closure!
      {
        id: dependentMsgId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: aNewerTime, deletedAt: null,
        sessionId: dependentSessId, role: 'user', text: '依赖未推送会话的子消息', createdAt: aNewerTime,
      },
      {
        id: dependentSessId, kind: 'session', revision: newId(), parentRevision: null, updatedAt: aNewerTime, deletedAt: null,
        characterId: failingCharId, title: '依赖未推送角色的子会话', background: '',
      },
      {
        id: failingCharId, kind: 'character', revision: newId(), parentRevision: null, updatedAt: aNewerTime, deletedAt: null,
        name: '超大失败新角色', description: hugeText,
      },
      {
        id: failingMsgId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: aNewerTime, deletedAt: null,
        sessionId, role: 'assistant', text: hugeText, createdAt: aNewerTime,
      },
      {
        id: healthyMsgId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: aNewerTime, deletedAt: null,
        sessionId, role: 'user', text: '正常新消息必须能推上去', createdAt: aNewerTime,
      },
      {
        ...baseMsg,
        text: '手机端最新胜出编辑',
        parentRevision: baseMsg.revision,
        revision: newId(),
        updatedAt: aNewerTime,
      },
    ]);

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'Mobile', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairA.meta, iterations: TEST_ITERATIONS});

    failAllOversizedPuts = true;
    await assert.rejects(
      () =>
        cloudSyncRound(repoA, {
          syncBaseUrl: CLOUD_URL,
          deviceToken: pairA.deviceToken,
          e2eeKey: vaultA.key,
          fetchImpl: mockFetch,
          chunkRetryDelayMs: 1,
        }),
      /已推送 2 条正常记录，但 2 条超大记录分块上传失败/
    );

    // Desktop pulls -> MUST receive BOTH healthyMsgId AND A's local-winning conflict edit, advancing past rev 4!
    const resB = await cloudSyncRound(repoB, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: mockFetch,
    });
    assert.ok(resB.currentRev > 4, `Cloud rev should advance past 4 despite oversized failure, got ${resB.currentRev}`);
    const bList = await repoB.list();
    assert.equal((bList.find(r => r.id === sharedMsgId) as Message | undefined)?.text, '手机端最新胜出编辑');
    assert.equal((bList.find(r => r.id === healthyMsgId) as Message | undefined)?.text, '正常新消息必须能推上去');
    assert.equal(bList.find(r => r.id === dependentSessId), undefined, 'Dependent child of unpushed failed character must be deferred');
    assert.equal(bList.find(r => r.id === dependentMsgId), undefined, 'Grandchild of unpushed failed character must be deferred');

    // Also verify CloudSyncRuntime.syncNow() refreshes snapshot.lastRev on partial-push error
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {url: `${CLOUD_URL}/`});
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevLocation = globalThis.location;
    const prevLocalStorage = globalThis.localStorage;
    const prevNavigator = globalThis.navigator;
    const runtime = new CloudSyncRuntime();
    try {
      (globalThis as any).window = dom.window;
      (globalThis as any).document = dom.window.document;
      (globalThis as any).location = dom.window.location;
      (globalThis as any).localStorage = dom.window.localStorage;
      Object.defineProperty(globalThis, 'navigator', {value: dom.window.navigator, configurable: true});

      const repoC = new Repository('hol-runtime-c-' + Math.random().toString(36).slice(2));
      try {
        writeSyncTransportMode('cloud');
        runtime.attach(repoC, {fetchImpl: mockFetch});
        await runtime.pair({syncBase: '', masterKey: MASTER_KEY, deviceName: 'RuntimeCheck'});
        await runtime.unlockAndSync({passphrase: E2EE_PASS, iterations: TEST_ITERATIONS});
        const revBefore = runtime.snapshot().lastRev;

        const cHealthyId = newId();
        const cFailingId = newId();
        const tNow = new Date().toISOString();
        await repoC.applyMirrorSnapshot([
          {
            id: cHealthyId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: tNow, deletedAt: null,
            sessionId, role: 'user', text: 'runtime 正常消息', createdAt: tNow,
          },
          {
            id: cFailingId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: tNow, deletedAt: null,
            sessionId, role: 'assistant', text: hugeText, createdAt: tNow,
          },
        ]);

        await assert.rejects(() => runtime.syncNow({pullOnly: false, fromScheduler: false}), /已推送 1 条正常记录/);
        assert.equal(runtime.snapshot().lastRev, revBefore + 1, 'CloudSyncRuntime snapshot.lastRev must reflect partial push');
      } finally {
        runtime.dispose();
        await repoC.close();
      }
    } finally {
      (globalThis as any).window = prevWindow;
      (globalThis as any).document = prevDocument;
      (globalThis as any).location = prevLocation;
      (globalThis as any).localStorage = prevLocalStorage;
      Object.defineProperty(globalThis, 'navigator', {value: prevNavigator, configurable: true});
      dom.window.close();
    }
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('Adaptive binary batch split + single-item retry recovers from POST /api/sync/push HTTP 500/503', async () => {
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {enforceD1RowLimit: true});
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const repoA = new Repository('push-split-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('push-split-b-' + Math.random().toString(36).slice(2));

  try {
    const pushAttempts: number[] = [];
    let transient503Count = 0;

    const splitFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${CLOUD_URL}${rawUrl}`;
      const request = new Request(fullUrl, init);
      const url = new URL(fullUrl);
      const method = request.method.toUpperCase();

      if (url.pathname === '/api/sync/pair' && method === 'POST') return pairHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/pull' && method === 'GET') return pullHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/push' && method === 'POST') {
        const body = JSON.parse(await request.clone().text()) as {items?: unknown[]};
        const count = Array.isArray(body.items) ? body.items.length : 0;
        pushAttempts.push(count);
        // Reject batches > 4 items with non-JSON 500 (forces binary splitting: 12 -> 6 -> 3)
        if (count > 4) {
          return new Response('Worker CPU limit exceeded (500)', {status: 500});
        }
        // Also inject transient 503 on a small batch once to verify split + single-item retry
        if (count >= 1 && transient503Count === 0) {
          transient503Count++;
          return new Response('D1 temporarily busy', {status: 503});
        }
        return pushHandler({request, env, params: {}});
      }
      const blobMatch = /^\/api\/sync\/blobs\/([^/]+)$/.exec(url.pathname);
      if (blobMatch) {
        const ctx = {request, env, params: {hash: blobMatch[1]}};
        if (method === 'HEAD') return blobHeadHandler(ctx);
        if (method === 'GET') return blobGetHandler(ctx);
        if (method === 'PUT') return blobPutHandler(ctx);
      }
      return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
    }) as typeof fetch;

    const now = new Date().toISOString();
    const charId = newId();
    const sessionId = newId();
    const msgIds: string[] = [];
    const records: Array<Character | Session | Message> = [
      {
        id: charId, kind: 'character', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
        name: '拆批测试角色', description: '测试',
      },
      {
        id: sessionId, kind: 'session', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
        characterId: charId, title: '拆批测试会话', background: '',
      },
    ];
    for (let i = 0; i < 10; i++) {
      const msgId = newId();
      msgIds.push(msgId);
      records.push({
        id: msgId, kind: 'message', revision: newId(), parentRevision: null, updatedAt: now, deletedAt: null,
        sessionId, role: i % 2 === 0 ? 'user' : 'assistant', text: `拆批消息-${i}`, createdAt: now,
      });
    }
    await repoA.putMany(records);

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: splitFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    const resA = await cloudSyncRound(repoA, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      e2eeInit: vaultA.e2eeInit,
      fetchImpl: splitFetch,
      chunkRetryDelayMs: 1,
    });
    assert.equal(resA.pushed, 12);
    assert.ok(pushAttempts.some(c => c > 4), 'Initial batch should have >4 items before splitting');
    assert.ok(pushAttempts.some(c => c <= 4), 'Should adaptively split into <=4 item batches');

    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: splitFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {
      syncBaseUrl: CLOUD_URL,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: splitFetch,
      chunkRetryDelayMs: 1,
    });
    assert.equal(resB.pulled, 12);
    const bList = await repoB.list();
    for (let i = 0; i < 10; i++) {
      const msg = bList.find(r => r.id === msgIds[i]) as Message | undefined;
      assert.equal(msg?.text, `拆批消息-${i}`);
    }
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});
