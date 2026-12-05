import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import type {CloudSyncEnv} from '../functions/api/sync/_lib/types';
import {
  onRequestGet as blobGetHandler,
  onRequestHead as blobHeadHandler,
  onRequestPut as blobPutHandler,
} from '../functions/api/sync/blobs/[hash]';
import {onRequestPost as pairHandler} from '../functions/api/sync/pair';
import {onRequestGet as pullHandler} from '../functions/api/sync/pull';
import {onRequestPost as pushHandler} from '../functions/api/sync/push';
import {Repository} from '../src/data/repository';
import {blobHashFromUri, storeDataUrlAsBlob} from '../src/services/blob-store';
import {
  SYNCED_SETTING_KEYS,
  cloudSyncRound,
  pairCloudDevice,
  unlockCloudE2ee,
} from '../src/services/cloud-sync';
import {SqliteD1Database} from './helpers/sqlite-d1';

const MASTER_KEY = 'all-settings-sync-master-key-2026';
const E2EE_PASS = 'all-settings-e2ee-pass-2026';
const CLOUD_URL = 'https://workbench.pages.dev';
const TEST_ITERATIONS = 10_000;
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function makeCloudFetch(env: CloudSyncEnv): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${CLOUD_URL}${rawUrl}`;
    const request = new Request(fullUrl, init);
    const url = new URL(fullUrl);
    const method = request.method.toUpperCase();
    if (url.pathname === '/api/sync/pair' && method === 'POST') return pairHandler({request, env, params: {}});
    if (url.pathname === '/api/sync/pull' && method === 'GET') return pullHandler({request, env, params: {}});
    if (url.pathname === '/api/sync/push' && method === 'POST') return pushHandler({request, env, params: {}});
    const m = /^\/api\/sync\/blobs\/([^/]+)$/.exec(url.pathname);
    if (m) {
      const ctx = {request, env, params: {hash: m[1]}};
      if (method === 'HEAD') return blobHeadHandler(ctx);
      if (method === 'GET') return blobGetHandler(ctx);
      if (method === 'PUT') return blobPutHandler(ctx);
    }
    return new Response('{}', {status: 404});
  }) as typeof fetch;
}

test('Cloud sync replicates all backupable settings (workshop library/notebook/draft, model/rag configs, uiSettings + background blob) while keeping API keys local-only', async t => {
  const db = new SqliteD1Database();
  const repoA = new Repository('all-settings-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('all-settings-b-' + Math.random().toString(36).slice(2));
  t.after(async () => {
    await repoA.close();
    await repoB.close();
    db.close();
  });

  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const fetchImpl = makeCloudFetch(env);

  // Store API keys in device A credentials (MUST NEVER sync to cloud or device B)
  await repoA.setSetting('modelKey', 'secret-model-key-A', true);
  await repoA.setSetting('profile:prof-1', 'secret-profile-key-A', true);
  await repoA.setSetting('retrievalKey:embedding', 'secret-embed-key-A', true);

  // Populate non-secret backupable settings on device A (including uiSettings inline background image)
  const sampleWorkshopLibrary = [
    {
      id: 'wl-1',
      kind: 'character',
      name: '沈知微 · SPEC v2.0',
      summary: '人物「沈知微」',
      payloadJson: '{"character":{"name":"沈知微"}}',
      createdAt: '2026-12-02T10:00:00.000Z',
      updatedAt: '2026-12-02T10:00:00.000Z',
    },
  ];
  const sampleScratchpad = {
    version: 2,
    activeNoteId: 'note-1',
    notes: [
      {
        id: 'note-1',
        title: '灵感记录',
        content: '雨夜书店铜铃声',
        createdAt: '2026-12-02T10:01:00.000Z',
        updatedAt: '2026-12-02T10:01:00.000Z',
      },
    ],
  };
  const sampleCharDraft = {
    version: 1,
    content: '姓名- 沈知微\n身份- 修复师',
    finalized: false,
    updatedAt: '2026-12-02T10:02:00.000Z',
  };
  const sampleCoreTemplates = [
    {id: 'tpl-1', name: '慢热古籍模板', fields: [], rules: [], profile: {}, updatedAt: '2026-12-02T10:03:00.000Z'},
  ];
  const sampleModelProfiles = [
    {
      id: 'prof-1',
      name: '主力模型',
      config: {kind: 'openai', baseUrl: 'https://api.example/v1', model: 'gpt-4o', temperature: 0.7, maxTokens: 4096, contextTokens: 16384},
      updatedAt: '2026-12-02T10:04:00.000Z',
    },
  ];
  const sampleRagConfig = {enabled: true, rerank: false, embedFormat: 'openai', model: 'bge-m3', embedUrl: 'http://127.0.0.1:11434/api/embed', topK: 6};
  const sampleGlobalRoles = {assistantProfileId: 'prof-1'};
  const sampleUiSettings = {theme: 'night', fontSize: 16, background: TINY_PNG_DATA_URL};

  await repoA.setSetting('workshopLibrary', sampleWorkshopLibrary);
  await repoA.setSetting('workshopScratchpad', sampleScratchpad);
  await repoA.setSetting('workshopCharacterDraft', sampleCharDraft);
  await repoA.setSetting('userCoreTemplates', sampleCoreTemplates);
  await repoA.setSetting('modelProfiles', sampleModelProfiles);
  await repoA.setSetting('activeModelProfile', 'prof-1');
  await repoA.setSetting('globalRoleProfiles', sampleGlobalRoles);
  await repoA.setSetting('ragConfig', sampleRagConfig);
  await repoA.setSetting('uiSettings', sampleUiSettings);

  // Also ensure snapshot whitelist setting keys are covered
  assert.ok(SYNCED_SETTING_KEYS.includes('workshopLibrary'));
  assert.ok(SYNCED_SETTING_KEYS.includes('workshopScratchpad'));
  assert.ok(SYNCED_SETTING_KEYS.includes('workshopCharacterDraft'));
  assert.ok(SYNCED_SETTING_KEYS.includes('userCoreTemplates'));
  assert.ok(SYNCED_SETTING_KEYS.includes('modelProfiles'));
  assert.ok(SYNCED_SETTING_KEYS.includes('ragConfig'));
  assert.ok(SYNCED_SETTING_KEYS.includes('uiSettings'));

  // Device A pairs & pushes
  const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'PC', syncBaseUrl: CLOUD_URL, fetchImpl});
  const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
  const pushA = await cloudSyncRound(repoA, {
    syncBaseUrl: CLOUD_URL,
    deviceToken: pairA.deviceToken,
    e2eeKey: vaultA.key,
    e2eeInit: vaultA.e2eeInit,
    fetchImpl,
  });
  assert.ok(pushA.pushed >= 9);
  assert.equal(pushA.blobsUploaded, 1);

  // Device B pairs & pulls into empty DB
  const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'Phone', syncBaseUrl: CLOUD_URL, fetchImpl});
  const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairB.meta, iterations: TEST_ITERATIONS});
  const pullB = await cloudSyncRound(repoB, {
    syncBaseUrl: CLOUD_URL,
    deviceToken: pairB.deviceToken,
    e2eeKey: vaultB.key,
    fetchImpl,
  });
  assert.ok(pullB.pulled >= 9);
  assert.equal(pullB.blobsDownloaded, 1);

  // Verify all synced settings + background blob arrived intact on Device B
  assert.deepEqual(await repoB.setting('workshopLibrary'), sampleWorkshopLibrary);
  assert.deepEqual(await repoB.setting('workshopScratchpad'), sampleScratchpad);
  assert.deepEqual(await repoB.setting('workshopCharacterDraft'), sampleCharDraft);
  assert.deepEqual(await repoB.setting('userCoreTemplates'), sampleCoreTemplates);
  assert.deepEqual(await repoB.setting('modelProfiles'), sampleModelProfiles);
  assert.equal(await repoB.setting('activeModelProfile'), 'prof-1');
  assert.deepEqual(await repoB.setting('globalRoleProfiles'), sampleGlobalRoles);
  assert.deepEqual(await repoB.setting('ragConfig'), sampleRagConfig);

  const uiB = await repoB.setting<{theme: string; fontSize: number; background: string}>('uiSettings');
  assert.ok(uiB && typeof uiB.background === 'string');
  const bgHash = blobHashFromUri(uiB.background);
  assert.ok(bgHash, 'uiSettings.background must be offloaded to blob://sha256/*');
  assert.equal(await repoB.hasBlob(bgHash!), true);

  // Verify API keys stayed strictly local on Device A and never leaked to Device B
  assert.equal(await repoB.setting('modelKey', true), undefined);
  assert.equal(await repoB.setting('profile:prof-1', true), undefined);
  assert.equal(await repoB.setting('retrievalKey:embedding', true), undefined);
});

test('Cloud sync losslessly merges concurrent workshopLibrary and workshopScratchpad edits across two devices', async t => {
  const db = new SqliteD1Database();
  const repoA = new Repository('merge-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('merge-b-' + Math.random().toString(36).slice(2));
  t.after(async () => {
    await repoA.close();
    await repoB.close();
    db.close();
  });

  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  const fetchImpl = makeCloudFetch(env);

  // Seed shared initial workshop items & notebook on A, sync to B
  const sharedItem = {
    id: 'shared-wl',
    kind: 'character',
    name: '初始角色',
    summary: '初始',
    payloadJson: '{}',
    createdAt: '2026-12-02T09:00:00.000Z',
    updatedAt: '2026-12-02T09:00:00.000Z',
  };
  await repoA.setSetting('workshopLibrary', [sharedItem]);
  await repoA.setSetting('workshopScratchpad', {
    version: 2,
    activeNoteId: 'n-shared',
    notes: [{id: 'n-shared', title: '共用便签', content: '初始内容', createdAt: '2026-12-02T09:00:00.000Z', updatedAt: '2026-12-02T09:00:00.000Z'}],
  });

  const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'PC', syncBaseUrl: CLOUD_URL, fetchImpl});
  const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
  await cloudSyncRound(repoA, {syncBaseUrl: CLOUD_URL, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, e2eeInit: vaultA.e2eeInit, fetchImpl});

  const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'Phone', syncBaseUrl: CLOUD_URL, fetchImpl});
  const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairB.meta, iterations: TEST_ITERATIONS});
  await cloudSyncRound(repoB, {syncBaseUrl: CLOUD_URL, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl});

  // Device A adds item-a and updates shared-wl at 10:00; Device B adds item-b and updates shared-wl newer at 10:05
  await repoA.setSetting('workshopLibrary', [
    {...sharedItem, name: 'A改旧版', updatedAt: '2026-12-02T10:00:00.000Z'},
    {id: 'only-a', kind: 'preset', name: 'A新建风格包', summary: 'A', payloadJson: '{}', createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z'},
  ]);
  await repoA.setSetting('workshopScratchpad', {
    version: 2,
    activeNoteId: 'n-a',
    notes: [
      {id: 'n-shared', title: '共用便签', content: 'A旧改', createdAt: '2026-12-02T09:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z'},
      {id: 'n-a', title: 'PC新便签', content: 'PC记录', createdAt: '2026-12-02T10:00:00.000Z', updatedAt: '2026-12-02T10:00:00.000Z'},
    ],
  });

  await repoB.setSetting('workshopLibrary', [
    {...sharedItem, name: 'B改新版', updatedAt: '2026-12-02T10:05:00.000Z'},
    {id: 'only-b', kind: 'worldbook', name: 'B新建世界书', summary: 'B', payloadJson: '{}', createdAt: '2026-12-02T10:05:00.000Z', updatedAt: '2026-12-02T10:05:00.000Z'},
  ]);
  await repoB.setSetting('workshopScratchpad', {
    version: 2,
    activeNoteId: 'n-b',
    notes: [
      {id: 'n-shared', title: '共用便签', content: 'B新改', createdAt: '2026-12-02T09:00:00.000Z', updatedAt: '2026-12-02T10:05:00.000Z'},
      {id: 'n-b', title: '手机新便签', content: '手机记录', createdAt: '2026-12-02T10:05:00.000Z', updatedAt: '2026-12-02T10:05:00.000Z'},
    ],
  });

  // Sync A -> Sync B -> Sync A
  await cloudSyncRound(repoA, {syncBaseUrl: CLOUD_URL, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, fetchImpl});
  await cloudSyncRound(repoB, {syncBaseUrl: CLOUD_URL, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl});
  await cloudSyncRound(repoA, {syncBaseUrl: CLOUD_URL, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, fetchImpl});

  const libA = (await repoA.setting<Array<{id: string; name: string}>>('workshopLibrary')) ?? [];
  const libB = (await repoB.setting<Array<{id: string; name: string}>>('workshopLibrary')) ?? [];
  assert.equal(libA.length, 3);
  assert.equal(libB.length, 3);
  assert.equal(libA.find(x => x.id === 'shared-wl')?.name, 'B改新版');
  assert.ok(libA.some(x => x.id === 'only-a') && libA.some(x => x.id === 'only-b'));
  assert.deepEqual(libA, libB);

  const nbA = (await repoA.setting<{notes: Array<{id: string; content: string}>}>('workshopScratchpad'))!;
  const nbB = (await repoB.setting<{notes: Array<{id: string; content: string}>}>('workshopScratchpad'))!;
  assert.equal(nbA.notes.length, 3);
  assert.equal(nbB.notes.length, 3);
  assert.equal(nbA.notes.find(n => n.id === 'n-shared')?.content, 'B新改');
  assert.ok(nbA.notes.some(n => n.id === 'n-a') && nbA.notes.some(n => n.id === 'n-b'));
});
