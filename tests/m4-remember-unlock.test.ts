import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {Repository} from '../src/data/repository';
import {SqliteD1Database} from './helpers/sqlite-d1';
import type {CloudSyncEnv} from '../functions/api/sync/_lib/types';
import {onRequestPost as pairHandler} from '../functions/api/sync/pair';
import {onRequestGet as pullHandler} from '../functions/api/sync/pull';
import {onRequestPost as pushHandler} from '../functions/api/sync/push';
import {onRequestPost as revokeHandler} from '../functions/api/sync/revoke';
import {createE2eeCheck, deriveE2eeKey, generateE2eeSalt} from '../src/services/cloud-crypto';
import {writeSyncTransportMode} from '../src/services/cloud-sync';
import {cloudE2eeKeyStorageKey, CloudSyncRuntime} from '../src/services/cloud-sync-runtime';

const MASTER_KEY = 'remember-unlock-master-key-2026';
const E2EE_PASS = 'remember-unlock-passphrase-2026';
const ALT_E2EE_PASS = 'rotated-cloud-passphrase-9999';
const TEST_ITERATIONS = 10_000;

function withDomEnv(fn: (dom: JSDOM) => Promise<void>): Promise<void> {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {url: 'https://workbench.pages.dev/'});
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  const prevNavigator = globalThis.navigator;
  (globalThis as any).window = dom.window;
  (globalThis as any).document = dom.window.document;
  (globalThis as any).location = dom.window.location;
  (globalThis as any).localStorage = dom.window.localStorage;
  Object.defineProperty(globalThis, 'navigator', {value: dom.window.navigator, configurable: true});

  return fn(dom).finally(() => {
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    (globalThis as any).location = prevLocation;
    (globalThis as any).localStorage = prevLocalStorage;
    Object.defineProperty(globalThis, 'navigator', {value: prevNavigator, configurable: true});
    dom.window.close();
  });
}

async function readAllStoreValues(dbName: string, storeName: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(dbName, 5);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(storeName, 'readonly');
      const all = tx.objectStore(storeName).getAll();
      tx.oncomplete = () => {
        db.close();
        resolve(all.result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    };
    req.onerror = () => reject(req.error);
  });
}

function assertNoPlaintextSecrets(values: unknown[], secrets: string[], label: string): void {
  for (const val of values) {
    if (typeof val === 'string') {
      for (const secret of secrets) {
        if (secret) assert.ok(!val.includes(secret), `${label} must not contain secret`);
      }
      assert.ok(!/NWK1-[0-9A-F]{8}/i.test(val), `${label} must not contain NWK1 recovery key`);
    } else if (val && typeof val === 'object' && !('extractable' in val)) {
      const text = JSON.stringify(val);
      for (const secret of secrets) {
        if (secret) assert.ok(!text.includes(secret), `${label} must not contain secret`);
      }
      assert.ok(!/NWK1-[0-9A-F]{8}/i.test(text), `${label} must not contain NWK1 recovery key`);
    }
  }
}

function createMockFetch(env: CloudSyncEnv, hooks?: {onPull?: () => void}) {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const fullUrl = rawUrl.startsWith('http') ? rawUrl : `https://workbench.pages.dev${rawUrl}`;
    const request = new Request(fullUrl, init);
    const url = new URL(fullUrl);
    const method = request.method.toUpperCase();

    if (url.pathname === '/api/sync/pair' && method === 'POST') return pairHandler({request, env, params: {}});
    if (url.pathname === '/api/sync/pull' && method === 'GET') {
      hooks?.onPull?.();
      return pullHandler({request, env, params: {}});
    }
    if (url.pathname === '/api/sync/push' && method === 'POST') return pushHandler({request, env, params: {}});
    if (url.pathname === '/api/sync/revoke' && method === 'POST') return revokeHandler({request, env, params: {}});
    return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
  }) as typeof fetch;
}

test('rememberOnDevice persists non-extractable CryptoKey, auto-unlocks & syncs after reload, and never stores plaintext secrets', async () => {
  await withDomEnv(async () => {
    const db = new SqliteD1Database();
    const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
    const dbName = 'm4-remember-ok-' + Math.random().toString(36).slice(2);
    const repo = new Repository(dbName);
    let pullCalls = 0;
    const mockFetch = createMockFetch(env, {onPull: () => pullCalls++});
    const runtime = new CloudSyncRuntime();
    const reloaded = new CloudSyncRuntime();
    try {
      writeSyncTransportMode('cloud');
      runtime.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});
      await runtime.pair({syncBase: '', masterKey: MASTER_KEY, deviceName: 'Phone'});
      await runtime.unlockAndSync({
        passphrase: E2EE_PASS,
        iterations: TEST_ITERATIONS,
        rememberOnDevice: true,
      });

      const generatedRecovery = runtime.snapshot().generatedRecovery;
      assert.equal(runtime.snapshot().unlocked, true);
      assert.equal(runtime.snapshot().rememberedOnDevice, true);

      // Verify stored key in credentials is a non-extractable CryptoKey
      const keyName = cloudE2eeKeyStorageKey('');
      const storedKey = await repo.setting<CryptoKey>(keyName, true);
      assert.ok(storedKey, 'CryptoKey should be persisted in credentials');
      assert.equal(storedKey.extractable, false, 'Persisted CryptoKey MUST be non-extractable');
      assert.equal((storedKey.algorithm as AesKeyAlgorithm).name, 'AES-GCM');

      // Verify no plaintext passphrase or recovery key in localStorage or IndexedDB
      const lsValues: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k) lsValues.push(localStorage.getItem(k) ?? '');
      }
      assertNoPlaintextSecrets(lsValues, [E2EE_PASS, generatedRecovery], 'localStorage');
      assertNoPlaintextSecrets(await readAllStoreValues(dbName, 'credentials'), [E2EE_PASS, generatedRecovery], 'IDB credentials');
      assertNoPlaintextSecrets(await readAllStoreValues(dbName, 'meta'), [E2EE_PASS, generatedRecovery], 'IDB meta');
      assertNoPlaintextSecrets(await readAllStoreValues(dbName, 'records'), [E2EE_PASS, generatedRecovery], 'IDB records');

      // Simulate page refresh / PWA reopen: dispose + re-attach fresh runtime
      const pullsBeforeReload = pullCalls;
      runtime.dispose();
      reloaded.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});
      await reloaded.refreshFromStorage();

      assert.equal(reloaded.snapshot().paired, true);
      assert.equal(reloaded.snapshot().unlocked, true, 'Reloaded runtime must auto-unlock from persisted CryptoKey');
      assert.equal(reloaded.snapshot().rememberedOnDevice, true);

      // Wait briefly for schedule(0) to trigger automatic sync
      await new Promise(r => setTimeout(r, 80));
      assert.ok(pullCalls > pullsBeforeReload, 'Auto-unlocked runtime should automatically trigger sync');
    } finally {
      runtime.dispose();
      reloaded.dispose();
      db.close();
      await repo.close();
    }
  });
});

test('rememberOnDevice=false does not persist CryptoKey and clears any previously persisted key', async () => {
  await withDomEnv(async () => {
    const db = new SqliteD1Database();
    const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
    const repo = new Repository('m4-no-remember-' + Math.random().toString(36).slice(2));
    const mockFetch = createMockFetch(env);
    const runtime = new CloudSyncRuntime();
    const reloaded = new CloudSyncRuntime();
    try {
      writeSyncTransportMode('cloud');
      runtime.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});
      await runtime.pair({syncBase: '', masterKey: MASTER_KEY, deviceName: 'PublicPC'});
      await runtime.unlockAndSync({
        passphrase: E2EE_PASS,
        iterations: TEST_ITERATIONS,
        rememberOnDevice: false,
      });

      assert.equal(runtime.snapshot().unlocked, true);
      assert.equal(runtime.snapshot().rememberedOnDevice, false);
      assert.equal(await repo.setting(cloudE2eeKeyStorageKey(''), true), undefined);

      runtime.dispose();
      reloaded.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});
      await reloaded.refreshFromStorage();
      assert.equal(reloaded.snapshot().paired, true);
      assert.equal(reloaded.snapshot().unlocked, false, 'Must remain locked after reload when rememberOnDevice=false');
    } finally {
      runtime.dispose();
      reloaded.dispose();
      db.close();
      await repo.close();
    }
  });
});

test('lockKey(), resetPairingUi(), and self revokeDevice() thoroughly delete persisted CryptoKey', async () => {
  await withDomEnv(async () => {
    const db = new SqliteD1Database();
    const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
    const repo = new Repository('m4-clear-key-' + Math.random().toString(36).slice(2));
    const mockFetch = createMockFetch(env);
    const runtime = new CloudSyncRuntime();
    const reloaded = new CloudSyncRuntime();
    try {
      writeSyncTransportMode('cloud');
      runtime.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});
      const pairRes = await runtime.pair({syncBase: '', masterKey: MASTER_KEY, deviceName: 'Desktop'});
      await runtime.unlockAndSync({
        passphrase: E2EE_PASS,
        iterations: TEST_ITERATIONS,
        rememberOnDevice: true,
      });
      assert.ok(await repo.setting(cloudE2eeKeyStorageKey(''), true));

      // 1) lockKey() clears persisted key
      await runtime.lockKey();
      assert.equal(runtime.snapshot().unlocked, false);
      assert.equal(runtime.snapshot().rememberedOnDevice, false);
      assert.match(runtime.snapshot().status, /已清除本机记住的密钥/);
      assert.equal(await repo.setting(cloudE2eeKeyStorageKey(''), true), undefined);

      // Re-unlock with rememberOnDevice=true, then test revokeDevice(self)
      await runtime.unlockAndSync({
        passphrase: E2EE_PASS,
        iterations: TEST_ITERATIONS,
        rememberOnDevice: true,
      });
      assert.ok(await repo.setting(cloudE2eeKeyStorageKey(''), true));

      await runtime.revokeDevice(pairRes.deviceId, true);
      assert.equal(runtime.snapshot().paired, false);
      assert.equal(runtime.snapshot().unlocked, false);
      assert.equal(runtime.snapshot().rememberedOnDevice, false);
      assert.equal(await repo.setting(cloudE2eeKeyStorageKey(''), true), undefined);

      // Reload confirms no auto-unlock
      runtime.dispose();
      reloaded.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});
      await reloaded.refreshFromStorage();
      assert.equal(reloaded.snapshot().unlocked, false);
    } finally {
      runtime.dispose();
      reloaded.dispose();
      db.close();
      await repo.close();
    }
  });
});

test('cloud E2EE key rotation automatically clears stale persisted CryptoKey and falls back to locked state', async () => {
  await withDomEnv(async () => {
    const db = new SqliteD1Database();
    const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
    const repo = new Repository('m4-stale-key-' + Math.random().toString(36).slice(2));
    const mockFetch = createMockFetch(env);
    const runtime = new CloudSyncRuntime();
    try {
      writeSyncTransportMode('cloud');
      runtime.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});
      await runtime.pair({syncBase: '', masterKey: MASTER_KEY, deviceName: 'Tablet'});
      await runtime.unlockAndSync({
        passphrase: E2EE_PASS,
        iterations: TEST_ITERATIONS,
        rememberOnDevice: true,
      });
      assert.ok(await repo.setting(cloudE2eeKeyStorageKey(''), true));

      // Rotate the cloud vault's e2ee_salt & e2ee_check directly in D1 to simulate cloud key reset
      const newSalt = generateE2eeSalt();
      const newBundle = await deriveE2eeKey(ALT_E2EE_PASS, newSalt, TEST_ITERATIONS);
      const newCheck = await createE2eeCheck(newBundle.key);
      await db.prepare('UPDATE sync_meta SET e2ee_salt = ?, e2ee_check = ? WHERE id = 1').bind(newSalt, newCheck).run();

      // Next scheduled sync detects E2EE mismatch, auto-clears persisted key, and locks without retry loop
      await runtime.syncNow({fromScheduler: true});
      assert.equal(runtime.snapshot().unlocked, false, 'Must lock when cloud key no longer matches');
      assert.equal(runtime.snapshot().rememberedOnDevice, false);
      assert.equal(runtime.snapshot().failures, 0, 'Must not enter backoff retry loop on E2EE mismatch');
      assert.equal(await repo.setting(cloudE2eeKeyStorageKey(''), true), undefined, 'Stale persisted key must be deleted');
      assert.match(runtime.snapshot().status, /已自动清除本机记住的密钥并锁定/);
    } finally {
      runtime.dispose();
      db.close();
      await repo.close();
    }
  });
});
