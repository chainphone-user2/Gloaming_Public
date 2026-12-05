import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {type Character, type Message, type Session} from '../src/core/models';
const newId = () => globalThis.crypto.randomUUID();
import {isBlobUri, resolveBlobToDataUrl, storeDataUrlAsBlob} from '../src/services/blob-store';
import {
  cloudSyncRound,
  listCloudDevices,
  pairCloudDevice,
  revokeCloudDevice,
  unlockCloudE2ee,
} from '../src/services/cloud-sync';
import type {CloudSyncEnv} from '../functions/api/sync/_lib/types';
import {SqliteD1Database} from './helpers/sqlite-d1';
import {onRequestPost as pairHandler} from '../functions/api/sync/pair';
import {onRequestGet as devicesHandler} from '../functions/api/sync/devices';
import {onRequestPost as revokeHandler} from '../functions/api/sync/revoke';
import {onRequestGet as pullHandler} from '../functions/api/sync/pull';
import {onRequestPost as pushHandler} from '../functions/api/sync/push';
import {
  onRequestGet as blobGetHandler,
  onRequestHead as blobHeadHandler,
  onRequestPut as blobPutHandler,
} from '../functions/api/sync/blobs/[hash]';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const MASTER_KEY = 'cf-master-sync-key-2026';
const E2EE_PASS = 'my-private-e2ee-passphrase-2026';
const TEST_ITERATIONS = 10_000;

function stamp(kind: string) {
  const now = new Date().toISOString();
  return {id: newId(), revision: newId(), parentRevision: null, updatedAt: now, kind};
}

function createMockCloudFetch(env: CloudSyncEnv): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const fullUrl = rawUrl.startsWith('http') ? rawUrl : `https://workbench.pages.dev${rawUrl}`;
    const request = new Request(fullUrl, init);
    const url = new URL(fullUrl);
    const method = request.method.toUpperCase();

    if (url.pathname === '/api/sync/pair' && method === 'POST') {
      return pairHandler({request, env, params: {}});
    }
    if (url.pathname === '/api/sync/devices' && method === 'GET') {
      return devicesHandler({request, env, params: {}});
    }
    if (url.pathname === '/api/sync/revoke' && method === 'POST') {
      return revokeHandler({request, env, params: {}});
    }
    if (url.pathname === '/api/sync/pull' && method === 'GET') {
      return pullHandler({request, env, params: {}});
    }
    if (url.pathname === '/api/sync/push' && method === 'POST') {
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
}

test('M4 Cloud Sync E2E: pairing, E2EE blindness, empty-DB Pull-only hydration, base_rev conflict retry, blob dedup, recovery key, and revocation', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const mockFetch = createMockCloudFetch(env);
  const cloudUrl = 'https://workbench.pages.dev';

  const repoA = new Repository('m4-dev-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('m4-dev-b-' + Math.random().toString(36).slice(2));
  const repoC = new Repository('m4-dev-c-' + Math.random().toString(36).slice(2));

  try {
    // 1) Wrong MASTER_SYNC_KEY rejected
    await assert.rejects(
      () => pairCloudDevice({repo: repoA, masterKey: 'wrong-master-key', syncBaseUrl: cloudUrl, fetchImpl: mockFetch}),
      /配对主密码/
    );

    // 2) Device A pairs and initializes E2EE vault
    const pairA = await pairCloudDevice({
      repo: repoA,
      masterKey: MASTER_KEY,
      deviceName: 'Desktop-A',
      syncBaseUrl: cloudUrl,
      fetchImpl: mockFetch,
    });
    assert.equal(pairA.meta.currentRev, 0);
    assert.equal(pairA.meta.e2eeSalt, null);

    // Verify D1 stores ONLY token_hash, never plaintext deviceToken
    const storedDevA = db.sqlite.prepare('SELECT token_hash FROM devices WHERE device_id = ?').get(pairA.deviceId) as {token_hash: string};
    assert.notEqual(storedDevA.token_hash, pairA.deviceToken);
    assert.equal(storedDevA.token_hash.length, 64);

    // Reusing MASTER_SYNC_KEY as E2EE passphrase must be rejected
    await assert.rejects(
      () =>
        unlockCloudE2ee({
          passphrase: MASTER_KEY,
          masterKeyForCheck: MASTER_KEY,
          meta: pairA.meta,
          iterations: TEST_ITERATIONS,
        }),
      /不能与服务端配对主密码/
    );

    const vaultA = await unlockCloudE2ee({
      passphrase: E2EE_PASS,
      masterKeyForCheck: MASTER_KEY,
      meta: pairA.meta,
      iterations: TEST_ITERATIONS,
    });
    assert.equal(vaultA.isNewVault, true);
    assert.ok(vaultA.e2eeInit);
    assert.ok(vaultA.recoveryKey);

    // 3) Device A writes a character with offloaded blob avatar + session + 2 messages (single-message granularity)
    const avatarUri = await storeDataUrlAsBlob(repoA, TINY_PNG_DATA_URL);
    assert.equal(isBlobUri(avatarUri), true);

    const char1: Character = {
      ...(stamp('character') as any),
      kind: 'character',
      name: '秘密角色林夕',
      description: '绝密背景设定',
      avatar: avatarUri,
    };
    const sess1: Session = {
      ...(stamp('session') as any),
      kind: 'session',
      characterId: char1.id,
      title: '测试会话',
    };
    const msg1: Message = {
      ...(stamp('message') as any),
      kind: 'message',
      sessionId: sess1.id,
      role: 'user',
      text: '第一条私密消息',
      createdAt: new Date(Date.now() - 2000).toISOString(),
    };
    const msg2: Message = {
      ...(stamp('message') as any),
      kind: 'message',
      sessionId: sess1.id,
      role: 'assistant',
      text: '第二条私密回复',
      createdAt: new Date(Date.now() - 1000).toISOString(),
    };
    await repoA.putMany([char1, sess1, msg1, msg2]);

    const resA1 = await cloudSyncRound(repoA, {
      syncBaseUrl: cloudUrl,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      e2eeInit: vaultA.e2eeInit,
      fetchImpl: mockFetch,
    });
    assert.equal(resA1.pushed, 4);
    assert.equal(resA1.blobsUploaded, 1);
    assert.equal(resA1.currentRev, 4);
    const itemRows = db.sqlite.prepare('SELECT * FROM sync_items').all();
    const blobRows = db.sqlite.prepare('SELECT * FROM sync_blobs').all();
    assert.equal(itemRows.length, 4);
    assert.equal(blobRows.length, 1);

    // Verify E2EE blindness: D1 contains zero plaintext strings
    const allCloudDump = JSON.stringify([...itemRows, ...blobRows]);
    assert.equal(allCloudDump.includes('秘密角色林夕'), false);
    assert.equal(allCloudDump.includes('第一条私密消息'), false);
    assert.equal(allCloudDump.includes('iVBORw0KGgo'), false);

    // 4) Empty Device B pairs -> wrong E2EE passphrase fails immediately -> correct passphrase hydrates Pull-only without wiping cloud
    const pairB = await pairCloudDevice({
      repo: repoB,
      masterKey: MASTER_KEY,
      deviceName: 'Phone-B',
      syncBaseUrl: cloudUrl,
      fetchImpl: mockFetch,
    });
    assert.equal(pairB.meta.currentRev, 4);
    assert.ok(pairB.meta.e2eeSalt && pairB.meta.e2eeCheck);

    await assert.rejects(
      () => unlockCloudE2ee({passphrase: 'wrong-e2ee-pass-999', meta: pairB.meta, iterations: TEST_ITERATIONS}),
      /不正确/
    );

    const vaultB = await unlockCloudE2ee({
      passphrase: E2EE_PASS,
      meta: pairB.meta,
      iterations: TEST_ITERATIONS,
    });
    assert.equal(vaultB.isNewVault, false);

    const resB1 = await cloudSyncRound(repoB, {
      syncBaseUrl: cloudUrl,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resB1.pulled, 4);
    assert.equal(resB1.pushed, 0, 'Empty device MUST NOT push or wipe cloud during hydration');
    assert.equal(resB1.blobsDownloaded, 1);
    assert.equal(resB1.currentRev, 4);
    const metaRow = db.sqlite.prepare('SELECT current_rev FROM sync_meta WHERE id = 1').get() as {current_rev: number};
    assert.equal(Number(metaRow.current_rev), 4);

    // Verify Device B decrypted both records and the avatar blob losslessly
    const charOnB = (await repoB.list()).find(r => r.id === char1.id) as Character;
    assert.equal(charOnB.name, '秘密角色林夕');
    assert.equal(await resolveBlobToDataUrl(repoB, charOnB.avatar), TINY_PNG_DATA_URL);

    // 5) Base-rev optimistic locking: Device A pushes msg3 (rev=5); stale direct push with baseRev=4 returns 409; Device B cloudSyncRound auto-merges and pushes msg4 (rev=6)
    const msg3: Message = {
      ...(stamp('message') as any),
      kind: 'message',
      sessionId: sess1.id,
      role: 'user',
      text: '设备A新增消息3',
      createdAt: new Date().toISOString(),
    };
    await repoA.put(msg3);
    const resA2 = await cloudSyncRound(repoA, {
      syncBaseUrl: cloudUrl,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resA2.pushed, 1, 'Only the 1 new message should be pushed (single-message granularity)');
    assert.equal(resA2.blobsUploaded, 0, 'Existing avatar blob must not be re-uploaded');
    assert.equal(resA2.currentRev, 5);

    // Prove raw stale push from Device B with baseRev=4 is rejected with 409
    const staleRes = await mockFetch(`${cloudUrl}/api/sync/push`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Device-Token': pairB.deviceToken},
      body: JSON.stringify({
        baseRev: 4,
        items: [
          {
            entityId: 'stale-test',
            kind: 'message',
            revision: 'r1',
            parentRevision: null,
            deleted: false,
            ciphertext: 'v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==',
          },
        ],
      }),
    });
    assert.equal(staleRes.status, 409);

    // Device B writes msg4 offline and runs cloudSyncRound -> pulls msg3 (rev 5) and pushes msg4 (rev 6)
    const msg4: Message = {
      ...(stamp('message') as any),
      kind: 'message',
      sessionId: sess1.id,
      role: 'user',
      text: '设备B离线新增消息4',
      createdAt: new Date().toISOString(),
    };
    await repoB.put(msg4);
    const resB2 = await cloudSyncRound(repoB, {
      syncBaseUrl: cloudUrl,
      deviceToken: pairB.deviceToken,
      e2eeKey: vaultB.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resB2.pulled, 1);
    assert.equal(resB2.pushed, 1);
    assert.equal(resB2.currentRev, 6);

    // Device A pulls msg4 -> both devices have all 4 messages
    const resA3 = await cloudSyncRound(repoA, {
      syncBaseUrl: cloudUrl,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resA3.pulled, 1);
    assert.equal((await repoA.query({kind: 'message', sessionId: sess1.id})).length, 4);
    assert.equal((await repoB.query({kind: 'message', sessionId: sess1.id})).length, 4);

    // 6) Device C unlocks using ONLY Recovery Key (NWK1-...) without passphrase
    const pairC = await pairCloudDevice({
      repo: repoC,
      masterKey: MASTER_KEY,
      deviceName: 'Tablet-C',
      syncBaseUrl: cloudUrl,
      fetchImpl: mockFetch,
    });
    const vaultC = await unlockCloudE2ee({
      recoveryKey: vaultA.recoveryKey,
      meta: pairC.meta,
    });
    const resC1 = await cloudSyncRound(repoC, {
      syncBaseUrl: cloudUrl,
      deviceToken: pairC.deviceToken,
      e2eeKey: vaultC.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resC1.pulled, 6);
    assert.equal(resC1.blobsDownloaded, 1);

    // 7) Device A lists devices and revokes Device B -> Device B is locked out (401), Device A still works
    const devList = await listCloudDevices({
      syncBaseUrl: cloudUrl,
      deviceToken: pairA.deviceToken,
      fetchImpl: mockFetch,
    });
    assert.equal(devList.devices.length, 3);

    const revRes = await revokeCloudDevice({
      deviceId: pairB.deviceId,
      syncBaseUrl: cloudUrl,
      deviceToken: pairA.deviceToken,
      fetchImpl: mockFetch,
    });
    assert.equal(revRes.revoked, true);

    await assert.rejects(
      () =>
        cloudSyncRound(repoB, {
          syncBaseUrl: cloudUrl,
          deviceToken: pairB.deviceToken,
          e2eeKey: vaultB.key,
          fetchImpl: mockFetch,
        }),
      /吊销/
    );

    // Device A continues syncing unaffected
    const resA4 = await cloudSyncRound(repoA, {
      syncBaseUrl: cloudUrl,
      deviceToken: pairA.deviceToken,
      e2eeKey: vaultA.key,
      fetchImpl: mockFetch,
    });
    assert.equal(resA4.currentRev, 6);
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
    await repoC.close();
  }
});

test('Cloud sync propagates presetLibrary and userGuideTags across devices and merges divergent presets without loss', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const cloudUrl = 'https://workbench.pages.dev';
  const mockFetch = createMockCloudFetch(env);

  const repoA = new Repository('cloud-preset-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('cloud-preset-b-' + Math.random().toString(36).slice(2));
  try {
    const presetA = {id: 'preset-a', preset: {version: 1, name: '电脑导入预设', blocks: []}};
    const presetB = {id: 'preset-b', preset: {version: 1, name: '手机本地预设', blocks: []}};
    await repoA.setSetting('presetLibrary', {activeId: 'preset-a', items: [presetA]});
    await repoA.setSetting('userGuideTags', [{id: 'tag-1', label: '慢热推进', instruction: '放慢节奏'}]);

    // Device B also has its own local preset before syncing
    await repoB.setSetting('presetLibrary', {activeId: 'preset-b', items: [presetB]});

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'PC', syncBaseUrl: cloudUrl, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    const resA = await cloudSyncRound(repoA, {syncBaseUrl: cloudUrl, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, e2eeInit: vaultA.e2eeInit, fetchImpl: mockFetch});
    assert.equal(resA.pushed, 2);

    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'Phone', syncBaseUrl: cloudUrl, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {syncBaseUrl: cloudUrl, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl: mockFetch});
    assert.equal(resB.pulled, 2);

    const libB = await repoB.setting<{activeId: string; items: Array<{id: string}>}>('presetLibrary');
    assert.ok(libB?.items.some(i => i.id === 'preset-a'), 'Phone must receive PC preset');
    assert.ok(libB?.items.some(i => i.id === 'preset-b'), 'Phone local-only preset must be preserved during merge');
    const tagsB = await repoB.setting<Array<{id: string}>>('userGuideTags');
    assert.equal(tagsB?.[0]?.id, 'tag-1');

    // Next sync on PC receives the merged library containing preset-b as well
    await cloudSyncRound(repoA, {syncBaseUrl: cloudUrl, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, fetchImpl: mockFetch});
    const libA = await repoA.setting<{activeId: string; items: Array<{id: string}>}>('presetLibrary');
    assert.ok(libA?.items.some(i => i.id === 'preset-a'));
    assert.ok(libA?.items.some(i => i.id === 'preset-b'), 'PC must also receive merged Phone preset');

    // Subsequent sync rounds on BOTH PC and Phone must converge cleanly with 0 pulls and 0 pushes (no ping-pong!)
    const quietB = await cloudSyncRound(repoB, {syncBaseUrl: cloudUrl, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl: mockFetch});
    const quietA = await cloudSyncRound(repoA, {syncBaseUrl: cloudUrl, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, fetchImpl: mockFetch});
    assert.equal(quietB.pushed, 0, 'Phone must not re-push converged presetLibrary');
    assert.equal(quietA.pushed, 0, 'PC must not re-push converged presetLibrary');
    assert.equal(quietA.currentRev, quietB.currentRev);
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('Equal-timestamp conflict converges deterministically without ping-pong, applyCloudRecords notifies UI (external=true), and idle sync does not self-trigger onChange', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const cloudUrl = 'https://workbench.pages.dev';
  const mockFetch = createMockCloudFetch(env);

  const repoA = new Repository('cloud-conv-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('cloud-conv-b-' + Math.random().toString(36).slice(2));
  try {
    const sharedId = newId();
    const sameTime = '2026-11-25T20:55:30.000Z';
    const recA: Character = {
      id: sharedId, kind: 'character', revision: 'rev-aaaa-1111', parentRevision: null,
      updatedAt: sameTime, deletedAt: null, name: 'A版本', description: '来自A',
    };
    const recB: Character = {
      id: sharedId, kind: 'character', revision: 'rev-zzzz-9999', parentRevision: null,
      updatedAt: sameTime, deletedAt: null, name: 'B版本', description: '来自B',
    };
    await repoA.applyMirrorSnapshot([recA]);
    await repoB.applyMirrorSnapshot([recB]);

    let externalNotificationsOnA = 0;
    let allNotificationsOnA = 0;
    const unsubA = repoA.onChange(external => {
      allNotificationsOnA++;
      if (external) externalNotificationsOnA++;
    });

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: cloudUrl, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repoA, {syncBaseUrl: cloudUrl, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, e2eeInit: vaultA.e2eeInit, fetchImpl: mockFetch});

    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: cloudUrl, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    // B has higher revision ('rev-zzzz-9999' > 'rev-aaaa-1111') with identical updatedAt -> B wins deterministically and pushes
    await cloudSyncRound(repoB, {syncBaseUrl: cloudUrl, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl: mockFetch});

    // A pulls B's winning revision -> deterministic tie-breaker agrees B wins, applies to A, and emits external=true for UI refresh
    externalNotificationsOnA = 0;
    const resA2 = await cloudSyncRound(repoA, {syncBaseUrl: cloudUrl, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, fetchImpl: mockFetch});
    assert.equal(resA2.pulled, 1);
    assert.equal(resA2.pushed, 0, 'Losing side must accept deterministic winner and NOT push back');
    assert.ok(externalNotificationsOnA >= 1, 'applyCloudRecords must emit external=true so UI refreshes immediately');

    // Idle sync round on A must NOT fire repo.onChange (writeCloudSyncState is silent) and rev stays frozen
    allNotificationsOnA = 0;
    const idleA = await cloudSyncRound(repoA, {syncBaseUrl: cloudUrl, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, fetchImpl: mockFetch});
    const idleB = await cloudSyncRound(repoB, {syncBaseUrl: cloudUrl, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl: mockFetch});
    assert.equal(allNotificationsOnA, 0, 'Idle cloud sync must NOT trigger repo.onChange self-loop');
    assert.equal(idleA.pushed, 0);
    assert.equal(idleB.pushed, 0);
    assert.equal(idleA.currentRev, idleB.currentRev);

    unsubA();
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('Orphan __cloud_setting:* ghost row leaked into records store is auto-purged and never causes 1-item push ping-pong', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const cloudUrl = 'https://workbench.pages.dev';
  const mockFetch = createMockCloudFetch(env);

  const dbName = 'cloud-orphan-ghost-' + Math.random().toString(36).slice(2);
  const repo = new Repository(dbName);
  try {
    await repo.setSetting('presetLibrary', [{id: 'p1', name: 'Preset A', category: 'general', content: 'hello', updatedAt: '2026-11-25T10:00:00.000Z'}]);

    const pair = await pairCloudDevice({repo, masterKey: MASTER_KEY, deviceName: 'PC', syncBaseUrl: cloudUrl, fetchImpl: mockFetch});
    const vault = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pair.meta, iterations: TEST_ITERATIONS});

    // First sync pushes presetLibrary normally
    const first = await cloudSyncRound(repo, {syncBaseUrl: cloudUrl, deviceToken: pair.deviceToken, e2eeKey: vault.key, e2eeInit: vault.e2eeInit, fetchImpl: mockFetch});
    assert.equal(first.pushed, 1);

    // Simulate legacy build leaking a ghost __cloud_setting:presetLibrary row directly into IDB `records`
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.open(dbName);
      req.onsuccess = () => {
        const idb = req.result;
        const tx = idb.transaction('records', 'readwrite');
        tx.objectStore('records').put({
          id: '__cloud_setting:presetLibrary',
          kind: 'cloudSetting',
          settingKey: 'presetLibrary',
          revision: 'legacy-ghost-rev-76dd24d4',
          parentRevision: null,
          updatedAt: '2026-11-25T10:00:00.000Z',
          deletedAt: null,
          value: [],
        });
        tx.oncomplete = () => { idb.close(); resolve(); };
        tx.onerror = () => { idb.close(); reject(tx.error); };
      };
      req.onerror = () => reject(req.error);
    });

    // Next sync must auto-purge the ghost row and push 0 items (no infinite ping-pong)
    const afterPurge = await cloudSyncRound(repo, {syncBaseUrl: cloudUrl, deviceToken: pair.deviceToken, e2eeKey: vault.key, fetchImpl: mockFetch});
    assert.equal(afterPurge.pushed, 0, 'Ghost __cloud_setting row must be purged and NOT pushed');
    assert.equal(afterPurge.pulled, 0);

    // Verify ghost row is physically gone from records store
    const remaining = await repo.list();
    assert.equal(remaining.some(r => r.id.startsWith('__cloud_setting:')), false, 'Ghost row must be removed from IDB records');

    // Subsequent sync also stays at 0/0
    const steady = await cloudSyncRound(repo, {syncBaseUrl: cloudUrl, deviceToken: pair.deviceToken, e2eeKey: vault.key, fetchImpl: mockFetch});
    assert.equal(steady.pushed, 0);
    assert.equal(steady.pulled, 0);
  } finally {
    db.close();
    await repo.close();
  }
});
