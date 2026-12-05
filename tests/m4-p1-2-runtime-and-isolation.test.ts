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
import {
  readCloudDeviceToken,
  readCloudSyncBaseUrl,
  readDeviceToken,
  readSyncBaseUrl,
  writeCloudDeviceToken,
  writeCloudSyncBaseUrl,
  writeDeviceToken,
  writeSyncBaseUrl,
} from '../src/services/endpoints';
import {writeSyncTransportMode} from '../src/services/cloud-sync';
import {CloudSyncRuntime} from '../src/services/cloud-sync-runtime';
import {AutoSyncEngine, autoEnabledKey} from '../src/services/auto-sync';

const MASTER_KEY = 'p1-2-master-key-2026';
const E2EE_PASS = 'p1-2-e2ee-passphrase-2026';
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

test('P1-2 & P1-4: Cloud and LAN sync URLs/tokens are strictly isolated and Cloud rejects non-local HTTP', async () => {
  await withDomEnv(async () => {
    writeSyncBaseUrl('http://192.168.1.50:8790');
    writeDeviceToken('lan-token-111', 'http://192.168.1.50:8790');

    // Cloud URL rejects non-local plain HTTP
    assert.throws(() => writeCloudSyncBaseUrl('http://192.168.1.50:8790'), /HTTPS/);
    assert.throws(() => writeCloudSyncBaseUrl('http://sync.example.com'), /HTTPS/);

    // Cloud URL accepts HTTPS, localhost, and empty (same-origin)
    assert.equal(writeCloudSyncBaseUrl('https://workbench.pages.dev'), 'https://workbench.pages.dev');
    writeCloudDeviceToken('cloud-token-222', 'https://workbench.pages.dev');

    // LAN and Cloud configs do not clobber each other
    assert.equal(readSyncBaseUrl(), 'http://192.168.1.50:8790');
    assert.equal(readDeviceToken('http://192.168.1.50:8790'), 'lan-token-111');
    assert.equal(readCloudSyncBaseUrl(), 'https://workbench.pages.dev');
    assert.equal(readCloudDeviceToken('https://workbench.pages.dev'), 'cloud-token-222');
  });
});

test('P1-2: AutoSyncEngine (LAN) pauses completely in cloud mode without sending LAN requests', async () => {
  await withDomEnv(async () => {
    const repo = new Repository('p1-2-lan-mute-' + Math.random().toString(36).slice(2));
    const prevFetch = globalThis.fetch;
    let fetchCalls = 0;
    (globalThis as any).fetch = async () => {
      fetchCalls++;
      return new Response('{}', {status: 404});
    };
    try {
      localStorage.setItem(autoEnabledKey, 'true');
      writeDeviceToken('lan-tok', '');
      writeSyncTransportMode('cloud');

      const engine = new AutoSyncEngine(repo);
      engine.now();
      await new Promise(r => setTimeout(r, 40));
      assert.equal(fetchCalls, 0, 'LAN AutoSyncEngine must NOT send requests while in cloud mode');
      engine.dispose();
    } finally {
      (globalThis as any).fetch = prevFetch;
      await repo.close();
    }
  });
});

test('P1-2 & P1-3: CloudSyncRuntime survives modal unmount, enforces single-flight mutex, backs off on error, and blocks empty masterKey after reload', async () => {
  await withDomEnv(async () => {
    const db = new SqliteD1Database();
    const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
    const repo = new Repository('p1-2-runtime-' + Math.random().toString(36).slice(2));

    let pullCalls = 0;
    let failPull = false;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `https://workbench.pages.dev${rawUrl}`;
      const request = new Request(fullUrl, init);
      const url = new URL(fullUrl);
      const method = request.method.toUpperCase();

      if (url.pathname === '/api/sync/pair' && method === 'POST') return pairHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/pull' && method === 'GET') {
        pullCalls++;
        if (failPull) {
          return new Response(JSON.stringify({error: 'Simulated outage'}), {status: 503});
        }
        // Small artificial delay so concurrent syncNow() calls exercise the single-flight mutex
        await new Promise(r => setTimeout(r, 25));
        return pullHandler({request, env, params: {}});
      }
      if (url.pathname === '/api/sync/push' && method === 'POST') return pushHandler({request, env, params: {}});
      return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
    }) as typeof fetch;

    const runtime = new CloudSyncRuntime();
    try {
      writeSyncTransportMode('cloud');
      runtime.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});

      // 1) Pair device
      await runtime.pair({syncBase: '', masterKey: MASTER_KEY, deviceName: 'Desktop'});
      assert.equal(runtime.snapshot().paired, true);
      assert.equal(runtime.snapshot().needsVaultInit, true);

      // 2) Simulate page reload before E2EE vault init (new runtime instance: paired token in localStorage, sessionMasterKey is null)
      runtime.dispose();
      const reloadedRuntime = new CloudSyncRuntime();
      reloadedRuntime.attach(repo, {fetchImpl: mockFetch, baseIntervalMs: 60_000});
      await reloadedRuntime.refreshFromStorage();
      assert.equal(reloadedRuntime.snapshot().paired, true);
      assert.equal(reloadedRuntime.snapshot().hasSessionMasterKey, false);

      // P1-3: Attempting to initialize a brand-new vault without confirming masterKey MUST fail
      await assert.rejects(
        () => reloadedRuntime.unlockAndSync({passphrase: E2EE_PASS, iterations: TEST_ITERATIONS}),
        /重新输入服务端配对主密码/
      );
      // P1-3: Supplying masterKey === passphrase MUST fail
      await assert.rejects(
        () =>
          reloadedRuntime.unlockAndSync({
            passphrase: MASTER_KEY,
            confirmMasterKey: MASTER_KEY,
            iterations: TEST_ITERATIONS,
          }),
        /不能与服务端配对主密码/
      );

      // Supplying distinct confirmMasterKey + passphrase succeeds
      await reloadedRuntime.unlockAndSync({
        passphrase: E2EE_PASS,
        confirmMasterKey: MASTER_KEY,
        iterations: TEST_ITERATIONS,
      });
      assert.equal(reloadedRuntime.snapshot().unlocked, true);

      // 3) Simulate closing Settings modal (unsubscribe UI listener) -> runtime stays unlocked!
      const unsub = reloadedRuntime.subscribe(() => {});
      unsub();
      assert.equal(reloadedRuntime.snapshot().unlocked, true, 'Closing modal must NOT lock key or stop runtime');

      // 4) Single-flight mutex: two concurrent syncNow() calls execute only ONE pull round
      const callsBefore = pullCalls;
      await Promise.all([reloadedRuntime.syncNow(), reloadedRuntime.syncNow()]);
      assert.equal(pullCalls - callsBefore, 1, 'Concurrent syncNow calls must share single-flight mutex');

      // 5) Exponential backoff on failure (no swallowed errors!)
      failPull = true;
      await reloadedRuntime.syncNow({fromScheduler: true});
      assert.equal(reloadedRuntime.snapshot().failures, 1);
      assert.ok(reloadedRuntime.snapshot().nextRetryAt, 'Backoff must schedule nextRetryAt after failure');

      await reloadedRuntime.syncNow({fromScheduler: true});
      assert.equal(reloadedRuntime.snapshot().failures, 2);

      // Recovery resets failure count to 0
      failPull = false;
      await reloadedRuntime.syncNow({fromScheduler: true});
      assert.equal(reloadedRuntime.snapshot().failures, 0);
      assert.equal(reloadedRuntime.snapshot().nextRetryAt, '');

      reloadedRuntime.dispose();
    } finally {
      runtime.dispose();
      db.close();
      await repo.close();
    }
  });
});
