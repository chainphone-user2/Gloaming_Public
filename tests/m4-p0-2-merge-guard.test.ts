import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import type {Character} from '../src/core/models';
import {storeDataUrlAsBlob} from '../src/services/blob-store';
import {
  cloudSyncRound,
  pairCloudDevice,
  readCloudSyncConflicts,
  unlockCloudE2ee,
} from '../src/services/cloud-sync';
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
const MASTER_KEY = 'p0-2-master-key-2026';
const E2EE_PASS = 'p0-2-e2ee-passphrase-2026';
const CLOUD_URL = 'https://workbench.pages.dev';
const TEST_ITERATIONS = 10_000;
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function createCloudFetch(env: CloudSyncEnv, onBlobGet?: () => Promise<void>): typeof fetch {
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
      if (method === 'GET') {
        if (onBlobGet) await onBlobGet();
        return blobGetHandler(ctx);
      }
      if (method === 'PUT') return blobPutHandler(ctx);
    }
    return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
  }) as typeof fetch;
}

test('P0-2: non-empty local DB first cloud sync preserves offline edit and offline soft-delete instead of overwriting with older cloud copy', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const mockFetch = createCloudFetch(env);

  const repoA = new Repository('p0-2-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('p0-2-b-' + Math.random().toString(36).slice(2));

  try {
    // Both A and B already have the same 2 characters (e.g. from prior LAN sync or backup restore)
    const now = new Date(Date.now() - 10_000).toISOString();
    const sharedEdit: Character = {
      id: newId(),
      kind: 'character',
      name: '林夕',
      description: '旧版设定',
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    const sharedDelete: Character = {
      id: newId(),
      kind: 'character',
      name: '待删角色',
      description: '即将被B离线删除',
      revision: newId(),
      parentRevision: null,
      updatedAt: now,
      deletedAt: null,
    };
    await repoA.applyMirrorSnapshot([sharedEdit, sharedDelete]);
    await repoB.applyMirrorSnapshot([sharedEdit, sharedDelete]);

    // Device A pairs, initializes cloud, and pushes the older versions
    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repoA, {syncBaseUrl: CLOUD_URL, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, e2eeInit: vaultA.e2eeInit, fetchImpl: mockFetch});

    // BEFORE ever connecting to cloud (!hydrated), Device B edits sharedEdit and soft-deletes sharedDelete offline
    const bList = await repoB.list();
    const bEdit = bList.find(r => r.id === sharedEdit.id) as Character;
    const bDel = bList.find(r => r.id === sharedDelete.id) as Character;
    await repoB.put({...bEdit, description: 'B离线精心修改的新设定'});
    await repoB.put({...bDel, deletedAt: new Date().toISOString()});

    // Device B pairs and runs its FIRST cloud sync
    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {syncBaseUrl: CLOUD_URL, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl: mockFetch});

    // Device B's newer offline edit and soft-delete MUST NOT be overwritten by cloud's older copy!
    assert.equal(resB.pulled, 0);
    assert.equal(resB.pushed, 2);

    const bAfter = await repoB.list();
    assert.equal((bAfter.find(r => r.id === sharedEdit.id) as Character).description, 'B离线精心修改的新设定');
    assert.equal(Boolean((bAfter.find(r => r.id === sharedDelete.id) as Character).deletedAt), true);

    // Device A pulls and receives both B's edit and B's soft-delete
    await cloudSyncRound(repoA, {syncBaseUrl: CLOUD_URL, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, fetchImpl: mockFetch});
    const aAfter = await repoA.list();
    assert.equal((aAfter.find(r => r.id === sharedEdit.id) as Character).description, 'B离线精心修改的新设定');
    assert.equal(Boolean((aAfter.find(r => r.id === sharedDelete.id) as Character).deletedAt), true);
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('P0-2: true concurrent divergence preserves newer version AND archives losing version in durable conflict log', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const mockFetch = createCloudFetch(env);

  const repoA = new Repository('p0-2-fork-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('p0-2-fork-b-' + Math.random().toString(36).slice(2));

  try {
    const baseTime = new Date(Date.now() - 20_000).toISOString();
    const shared: Character = {
      id: newId(),
      kind: 'character',
      name: '分歧角色',
      description: '初始版本',
      revision: newId(),
      parentRevision: null,
      updatedAt: baseTime,
      deletedAt: null,
    };
    await repoA.applyMirrorSnapshot([shared]);
    await repoB.applyMirrorSnapshot([shared]);

    // A edits first (older) and pushes to cloud
    const aChar = (await repoA.list())[0] as Character;
    await repoA.put({...aChar, description: 'A的较早修改'});
    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repoA, {syncBaseUrl: CLOUD_URL, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, e2eeInit: vaultA.e2eeInit, fetchImpl: mockFetch});

    // Wait 15ms so B's edit has strictly newer updatedAt
    await new Promise(r => setTimeout(r, 15));
    const bChar = (await repoB.list())[0] as Character;
    await repoB.put({...bChar, description: 'B的较新并发修改'});

    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: mockFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {syncBaseUrl: CLOUD_URL, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl: mockFetch});

    assert.equal(resB.conflictsResolved, 1);
    const bAfter = (await repoB.list()).find(r => r.id === shared.id) as Character;
    assert.equal(bAfter.description, 'B的较新并发修改');

    // Displaced remote version from A must be preserved in durable conflict log
    const conflicts = await readCloudSyncConflicts(repoB, CLOUD_URL);
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].winner, 'local');
    assert.equal((conflicts[0].remoteRecord as Character).description, 'A的较早修改');
    assert.equal((conflicts[0].localRecord as Character).description, 'B的较新并发修改');
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('P0-2: IDB transactional revision guard prevents overwriting a local edit made between compare and write', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};

  const repoA = new Repository('p0-2-race-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('p0-2-race-b-' + Math.random().toString(36).slice(2));

  try {
    const shared: Character = {
      id: newId(),
      kind: 'character',
      name: '竞态角色',
      description: '初始版本',
      revision: newId(),
      parentRevision: null,
      updatedAt: new Date(Date.now() - 10_000).toISOString(),
      deletedAt: null,
    };
    await repoA.applyMirrorSnapshot([shared]);
    await repoB.applyMirrorSnapshot([shared]);

    // Device A attaches an avatar blob and edits shared -> pushes to cloud
    const baseFetch = createCloudFetch(env);
    const avatarUri = await storeDataUrlAsBlob(repoA, TINY_PNG_DATA_URL);
    const aChar = (await repoA.list())[0] as Character;
    await repoA.put({...aChar, avatar: avatarUri, description: 'A的远端版本'});

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: baseFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repoA, {syncBaseUrl: CLOUD_URL, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, e2eeInit: vaultA.e2eeInit, fetchImpl: baseFetch});

    // When Device B pulls and downloads the avatar blob (AFTER repoB.list() comparison, BEFORE applyCloudRecords write),
    // simulate the user concurrently editing shared locally on Device B!
    let injected = false;
    const racingFetch = createCloudFetch(env, async () => {
      if (injected) return;
      injected = true;
      const currentB = (await repoB.list()).find(r => r.id === shared.id) as Character;
      await repoB.put({...currentB, description: '用户在下载图片期间刚刚保存的本地编辑'});
    });

    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: racingFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repoB, {syncBaseUrl: CLOUD_URL, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, pullOnly: true, fetchImpl: racingFetch});

    assert.equal(injected, true, 'Concurrent local edit hook must have fired during blob download');
    const bAfter = (await repoB.list()).find(r => r.id === shared.id) as Character;
    assert.equal(
      bAfter.description,
      '用户在下载图片期间刚刚保存的本地编辑',
      'IDB transaction revision guard MUST prevent overwriting the concurrent local edit'
    );
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});
