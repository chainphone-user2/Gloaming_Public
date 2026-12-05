import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {Repository} from '../src/data/repository';
import type {Character} from '../src/core/models';
import {storeDataUrlAsBlob} from '../src/services/blob-store';
import {
  cloudSyncRound,
  pairCloudDevice,
  readCloudSyncConflicts,
  unlockCloudE2ee,
  writeSyncTransportMode,
} from '../src/services/cloud-sync';
import {CloudSyncRuntime} from '../src/services/cloud-sync-runtime';
import {clearLogs, listLogs} from '../src/services/app-log';
import {installRuntimeLogging} from '../src/services/runtime-logging';
import {SqliteD1Database} from './helpers/sqlite-d1';
import type {CloudSyncEnv} from '../functions/api/sync/_lib/types';
import {authenticateDevice} from '../functions/api/sync/_lib/auth';
import {onRequest as corsMiddleware} from '../functions/api/sync/_middleware';
import {onRequestPost as pairHandler} from '../functions/api/sync/pair';
import {onRequestGet as pullHandler} from '../functions/api/sync/pull';
import {onRequestPost as pushHandler} from '../functions/api/sync/push';
import {
  onRequestGet as blobGetHandler,
  onRequestHead as blobHeadHandler,
  onRequestPut as blobPutHandler,
} from '../functions/api/sync/blobs/[hash]';

const newId = () => globalThis.crypto.randomUUID();
const MASTER_KEY = 'audit-fix-master-key-2026-strong';
const E2EE_PASS = 'audit-fix-e2ee-passphrase-2026';
const CLOUD_URL = 'https://workbench.pages.dev';
const TEST_ITERATIONS = 10_000;
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('Audit P0-1: CORS middleware handles OPTIONS preflight and allows configured ALLOWED_ORIGINS while rejecting unknown origins', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {
    SYNC_DB: db,
    MASTER_SYNC_KEY: MASTER_KEY,
    ALLOWED_ORIGINS: 'http://localhost:8790, http://127.0.0.1:8790',
  };
  try {
    // 1) Allowed OPTIONS preflight -> 204 + CORS headers
    const preflightOk = await corsMiddleware({
      request: new Request(`${CLOUD_URL}/api/sync/pull`, {
        method: 'OPTIONS',
        headers: {Origin: 'http://localhost:8790'},
      }),
      env,
      params: {},
    });
    assert.equal(preflightOk.status, 204);
    assert.equal(preflightOk.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8790');
    assert.equal(preflightOk.headers.get('Vary'), 'Origin');
    assert.ok(preflightOk.headers.get('Access-Control-Allow-Headers')?.includes('X-Device-Token'));
    assert.equal(preflightOk.headers.get('Access-Control-Expose-Headers'), 'X-Blob-Chunks');

    // 2) Disallowed OPTIONS preflight -> 403
    const preflightBad = await corsMiddleware({
      request: new Request(`${CLOUD_URL}/api/sync/pull`, {
        method: 'OPTIONS',
        headers: {Origin: 'https://evil.example.com'},
      }),
      env,
      params: {},
    });
    assert.equal(preflightBad.status, 403);
    assert.equal(preflightBad.headers.get('Access-Control-Allow-Origin'), null);

    // 3) Actual POST /api/sync/pair through middleware adds CORS headers
    const pairReq = new Request(`${CLOUD_URL}/api/sync/pair`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json', Origin: 'http://localhost:8790'},
      body: JSON.stringify({masterKey: MASTER_KEY, deviceId: 'cors-dev', deviceName: 'Local-8790'}),
    });
    const pairRes = await corsMiddleware({
      request: pairReq,
      env,
      params: {},
      next: () => pairHandler({request: pairReq, env, params: {}}),
    });
    assert.equal(pairRes.status, 200);
    assert.equal(pairRes.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8790');
  } finally {
    db.close();
  }
});

test('Audit P0-2: skippedIds during IDB revision race archives remote version in cloudSyncConflicts instead of silently dropping it', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};

  const repoA = new Repository('audit-p0-2-a-' + Math.random().toString(36).slice(2));
  const repoB = new Repository('audit-p0-2-b-' + Math.random().toString(36).slice(2));

  try {
    const baseTime = new Date(Date.now() - 10_000).toISOString();
    const shared: Character = {
      id: newId(),
      kind: 'character',
      name: '竞态归档角色',
      description: '初始版本',
      revision: newId(),
      parentRevision: null,
      updatedAt: baseTime,
      deletedAt: null,
    };
    await repoA.applyMirrorSnapshot([shared]);
    await repoB.applyMirrorSnapshot([shared]);

    const makeFetch = (onBlobGet?: () => Promise<void>): typeof fetch =>
      (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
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
          if (method === 'GET') {
            if (onBlobGet) await onBlobGet();
            return blobGetHandler(ctx);
          }
          if (method === 'PUT') return blobPutHandler(ctx);
        }
        return new Response('{}', {status: 404});
      }) as typeof fetch;

    const baseFetch = makeFetch();
    const avatarUri = await storeDataUrlAsBlob(repoA, TINY_PNG_DATA_URL);
    const aChar = (await repoA.list())[0] as Character;
    await repoA.put({...aChar, avatar: avatarUri, description: '远端A的重要新剧情'});

    const pairA = await pairCloudDevice({repo: repoA, masterKey: MASTER_KEY, deviceName: 'A', syncBaseUrl: CLOUD_URL, fetchImpl: baseFetch});
    const vaultA = await unlockCloudE2ee({passphrase: E2EE_PASS, masterKeyForCheck: MASTER_KEY, meta: pairA.meta, iterations: TEST_ITERATIONS});
    await cloudSyncRound(repoA, {syncBaseUrl: CLOUD_URL, deviceToken: pairA.deviceToken, e2eeKey: vaultA.key, e2eeInit: vaultA.e2eeInit, fetchImpl: baseFetch});

    // Inject a concurrent local edit on B right during blob GET (triggers skippedIds in applyCloudRecords!)
    let editedDuringPull = false;
    const racingFetch = makeFetch(async () => {
      if (editedDuringPull) return;
      editedDuringPull = true;
      await new Promise(r => setTimeout(r, 15));
      const bCurrent = (await repoB.list()).find(r => r.id === shared.id) as Character;
      await repoB.put({...bCurrent, description: '本地B在拉图期间保存的编辑'});
    });

    const pairB = await pairCloudDevice({repo: repoB, masterKey: MASTER_KEY, deviceName: 'B', syncBaseUrl: CLOUD_URL, fetchImpl: racingFetch});
    const vaultB = await unlockCloudE2ee({passphrase: E2EE_PASS, meta: pairB.meta, iterations: TEST_ITERATIONS});
    const resB = await cloudSyncRound(repoB, {syncBaseUrl: CLOUD_URL, deviceToken: pairB.deviceToken, e2eeKey: vaultB.key, fetchImpl: racingFetch});

    assert.equal(editedDuringPull, true);
    assert.equal(resB.conflictsResolved, 1, 'Skipped record must be re-evaluated and recorded as conflict');

    // Local fresh edit won, AND remote A's edit MUST be archived in cloudSyncConflicts (never silently dropped!)
    const bAfter = (await repoB.list()).find(r => r.id === shared.id) as Character;
    assert.equal(bAfter.description, '本地B在拉图期间保存的编辑');

    const conflicts = await readCloudSyncConflicts(repoB, CLOUD_URL);
    assert.equal(conflicts.length, 1);
    assert.equal((conflicts[0].remoteRecord as Character).description, '远端A的重要新剧情');
    assert.equal((conflicts[0].localRecord as Character).description, '本地B在拉图期间保存的编辑');
  } finally {
    db.close();
    await repoA.close();
    await repoB.close();
  }
});

test('Audit P0-3: runtime-logging omits large cloud sync ciphertexts and silences empty /api/sync/pull polling', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {url: `${CLOUD_URL}/`});
  const prevWindow = globalThis.window;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  const prevNavigator = globalThis.navigator;
  const prevConsole = {log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug};

  try {
    (globalThis as any).window = dom.window;
    (globalThis as any).location = dom.window.location;
    (globalThis as any).localStorage = dom.window.localStorage;
    Object.defineProperty(globalThis, 'navigator', {value: dom.window.navigator, configurable: true});
    console.log = console.info = console.warn = console.error = console.debug = () => {};

    (dom.window as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(typeof input === 'string' ? input : input.toString(), init);
      const url = new URL(req.url);
      if (url.pathname === '/api/sync/pull') {
        return new Response(JSON.stringify({currentRev: 10, items: [], hasMore: false, nextAfterRev: 10}), {
          status: 200,
          headers: {'Content-Type': 'application/json'},
        });
      }
      return new Response(JSON.stringify({stored: true, ciphertext: 'v1:resp:' + 'Z'.repeat(300_000)}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    };

    clearLogs();
    installRuntimeLogging();
    const countAfterStart = listLogs(1000).length;

    // 1) Empty /api/sync/pull must write ZERO log entries
    await dom.window.fetch('/api/sync/pull?afterRev=10&limit=200');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(listLogs(1000).length, countAfterStart, 'Empty cloud pull must not spam localStorage logs');

    // 2) Large 500 KB blob PUT and push requests must NOT write ciphertext into localStorage
    const bigPayload = JSON.stringify({ciphertext: 'v1:iv:' + 'X'.repeat(500_000)});
    await dom.window.fetch('/api/sync/blobs/' + 'a'.repeat(64), {method: 'PUT', body: bigPayload});
    await dom.window.fetch('/api/sync/push', {method: 'POST', body: bigPayload});
    await new Promise(r => setTimeout(r, 20));

    const storedLogsRaw = dom.window.localStorage.getItem('narrative-workbench-logs') ?? '';
    const allLogs = listLogs(1000);
    const allLogsJson = JSON.stringify(allLogs);
    assert.ok(storedLogsRaw.length < 15_000, `localStorage logs must stay compact (<15KB), got ${storedLogsRaw.length}`);
    assert.ok(allLogsJson.length < 25_000, `in-memory logs must stay compact, got ${allLogsJson.length}`);
    assert.equal(storedLogsRaw.includes('XXXX'), false);
    assert.equal(storedLogsRaw.includes('ZZZZ'), false);
    assert.equal(allLogsJson.includes('ZZZZ'), false);
    assert.equal(allLogs.some(e => e.event === 'network.body' && JSON.stringify(e.meta).includes('ZZZZ')), false);
  } finally {
    Object.assign(console, prevConsole);
    (globalThis as any).window = prevWindow;
    (globalThis as any).location = prevLocation;
    (globalThis as any).localStorage = prevLocalStorage;
    Object.defineProperty(globalThis, 'navigator', {value: prevNavigator, configurable: true});
    dom.window.close();
  }
});

test('Audit P1-1, P1-2, P1-4, P2: byte-budgeted push/pull, chunk overwrite before publish, last_seen_at 5-min throttle, and 16-char MASTER_SYNC_KEY', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};

  try {
    // P2: short MASTER_SYNC_KEY (< 16 chars) rejected with 503
    const shortEnv: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: 'too-short-12'};
    const shortPair = await pairHandler({
      request: new Request(`${CLOUD_URL}/api/sync/pair`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({masterKey: 'too-short-12', deviceId: 'd0', deviceName: 'D0'}),
      }),
      env: shortEnv,
      params: {},
    });
    assert.equal(shortPair.status, 503);

    // Pair valid device
    const pairRes = await pairHandler({
      request: new Request(`${CLOUD_URL}/api/sync/pair`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({masterKey: MASTER_KEY, deviceId: 'd1', deviceName: 'D1'}),
      }),
      env,
      params: {},
    });
    const {deviceToken} = (await pairRes.json()) as {deviceToken: string};

    // P1-4: last_seen_at throttled to 5 minutes
    const t0 = Date.now() + 10 * 60 * 1000;
    await authenticateDevice(db, new Request(`${CLOUD_URL}/api/sync/pull`, {headers: {'X-Device-Token': deviceToken}}), t0);
    const seen1 = (db.sqlite.prepare('SELECT last_seen_at FROM devices WHERE device_id = ?').get('d1') as {last_seen_at: string}).last_seen_at;

    // 20 seconds later -> NOT updated
    await authenticateDevice(db, new Request(`${CLOUD_URL}/api/sync/pull`, {headers: {'X-Device-Token': deviceToken}}), t0 + 20_000);
    const seen2 = (db.sqlite.prepare('SELECT last_seen_at FROM devices WHERE device_id = ?').get('d1') as {last_seen_at: string}).last_seen_at;
    assert.equal(seen2, seen1, 'last_seen_at must NOT be rewritten within 5-minute throttle window');

    // 6 minutes later -> updated
    await authenticateDevice(db, new Request(`${CLOUD_URL}/api/sync/pull`, {headers: {'X-Device-Token': deviceToken}}), t0 + 6 * 60 * 1000);
    const seen3 = (db.sqlite.prepare('SELECT last_seen_at FROM devices WHERE device_id = ?').get('d1') as {last_seen_at: string}).last_seen_at;
    assert.notEqual(seen3, seen1, 'last_seen_at must update after 5-minute throttle window');

    // P1-1: pull byte-budget truncation (3 items of 200KB each, maxBytes=350KB -> returns 1 item + hasMore: true)
    const bigCt = 'v1:iv:' + 'B'.repeat(200_000);
    await pushHandler({
      request: new Request(`${CLOUD_URL}/api/sync/push`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
        body: JSON.stringify({
          baseRev: 0,
          e2eeInit: {e2eeSalt: 'salt-budget-1234567890==', e2eeCheck: 'v1:iv:canary'},
          items: [
            {entityId: 'big-1', kind: 'message', revision: 'r1', parentRevision: null, deleted: false, ciphertext: bigCt},
            {entityId: 'big-2', kind: 'message', revision: 'r2', parentRevision: null, deleted: false, ciphertext: bigCt},
            {entityId: 'big-3', kind: 'message', revision: 'r3', parentRevision: null, deleted: false, ciphertext: bigCt},
          ],
        }),
      }),
      env,
      params: {},
    });

    const pull1 = await pullHandler({
      request: new Request(`${CLOUD_URL}/api/sync/pull?afterRev=0&limit=200&maxBytes=350000`, {
        headers: {'X-Device-Token': deviceToken},
      }),
      env,
      params: {},
    });
    const p1Data = (await pull1.json()) as {items: any[]; hasMore: boolean; nextAfterRev: number};
    assert.equal(p1Data.items.length, 1);
    assert.equal(p1Data.hasMore, true);
    assert.equal(p1Data.nextAfterRev, 1);

    // P1-2: incomplete blob chunk 0 can be overwritten before sync_blobs is published
    const hash = 'b'.repeat(64);
    await blobPutHandler({
      request: new Request(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
        body: JSON.stringify({mimeType: 'image/png', sizeBytes: 100, chunkIndex: 0, chunkCount: 2, ciphertext: 'v1:bad:chunk0'}),
      }),
      env,
      params: {hash},
    });
    await blobPutHandler({
      request: new Request(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
        body: JSON.stringify({mimeType: 'image/png', sizeBytes: 100, chunkIndex: 0, chunkCount: 2, ciphertext: 'v1:good:chunk0'}),
      }),
      env,
      params: {hash},
    });
    await blobPutHandler({
      request: new Request(`${CLOUD_URL}/api/sync/blobs/${hash}`, {
        method: 'PUT',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': deviceToken},
        body: JSON.stringify({mimeType: 'image/png', sizeBytes: 100, chunkIndex: 1, chunkCount: 2, ciphertext: 'v1:good:chunk1'}),
      }),
      env,
      params: {hash},
    });
    const chunk0Res = await blobGetHandler({
      request: new Request(`${CLOUD_URL}/api/sync/blobs/${hash}?chunk=0`, {headers: {'X-Device-Token': deviceToken}}),
      env,
      params: {hash},
    });
    const chunk0Data = (await chunk0Res.json()) as {ciphertext: string};
    assert.equal(chunk0Data.ciphertext, 'v1:good:chunk0', 'Incomplete chunk 0 must be overwritable before publish');
  } finally {
    db.close();
  }
});

test('Audit P1-3: unlockAndSync throws immediately when cloud meta probe fails instead of creating a fake new vault', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {url: `${CLOUD_URL}/`});
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  const prevNavigator = globalThis.navigator;

  const repo = new Repository('audit-p1-3-' + Math.random().toString(36).slice(2));
  const runtime = new CloudSyncRuntime();

  try {
    (globalThis as any).window = dom.window;
    (globalThis as any).document = dom.window.document;
    (globalThis as any).location = dom.window.location;
    (globalThis as any).localStorage = dom.window.localStorage;
    Object.defineProperty(globalThis, 'navigator', {value: dom.window.navigator, configurable: true});

    const db = new SqliteD1Database();
    const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
    let failProbe = false;
    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const fullUrl = rawUrl.startsWith('http') ? rawUrl : `${CLOUD_URL}${rawUrl}`;
      const request = new Request(fullUrl, init);
      const url = new URL(fullUrl);
      if (url.pathname === '/api/sync/pair') return pairHandler({request, env, params: {}});
      if (url.pathname === '/api/sync/pull' && failProbe) {
        return new Response(JSON.stringify({error: 'Service temporarily unavailable'}), {status: 503});
      }
      return pullHandler({request, env, params: {}});
    }) as typeof fetch;

    writeSyncTransportMode('cloud');
    runtime.attach(repo, {fetchImpl: mockFetch});
    await runtime.pair({syncBase: '', masterKey: MASTER_KEY, deviceName: 'Desktop'});

    failProbe = true;
    await assert.rejects(
      () => runtime.unlockAndSync({passphrase: E2EE_PASS, iterations: TEST_ITERATIONS}),
      /Service temporarily unavailable|无法连接云端/
    );
    assert.equal(runtime.snapshot().unlocked, false);
    assert.equal(runtime.snapshot().generatedRecovery, '', 'Must NOT generate fake recovery key when probe fails');
    db.close();
  } finally {
    runtime.dispose();
    (globalThis as any).window = prevWindow;
    (globalThis as any).document = prevDocument;
    (globalThis as any).location = prevLocation;
    (globalThis as any).localStorage = prevLocalStorage;
    Object.defineProperty(globalThis, 'navigator', {value: prevNavigator, configurable: true});
    dom.window.close();
    await repo.close();
  }
});

test('Middleware catches uncaught D1 errors as structured D1_ERROR JSON with CORS headers, and authenticateDevice tolerates last_seen_at failure', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {
    SYNC_DB: db,
    MASTER_SYNC_KEY: MASTER_KEY,
    ALLOWED_ORIGINS: 'http://localhost:8790',
  };
  try {
    // 1) _middleware catches uncaught D1 error and preserves CORS headers
    const errRes = await corsMiddleware({
      request: new Request(`${CLOUD_URL}/api/sync/push`, {
        method: 'POST',
        headers: {Origin: 'http://localhost:8790'},
      }),
      env,
      params: {},
      next: async () => {
        throw new Error('D1_ERROR: database is busy');
      },
    });
    assert.equal(errRes.status, 503);
    assert.equal(errRes.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8790');
    const errBody = (await errRes.json()) as {code: string; error: string};
    assert.equal(errBody.code, 'D1_ERROR');
    assert.ok(errBody.error.includes('云端同步服务端异常'));
    assert.ok(errBody.error.includes('database is busy'));

    // 2) authenticateDevice succeeds even if best-effort last_seen_at UPDATE fails
    const pairRes = await pairHandler({
      request: new Request(`${CLOUD_URL}/api/sync/pair`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({masterKey: MASTER_KEY, deviceId: 'auth-resilient-1', deviceName: 'Phone'}),
      }),
      env,
      params: {},
    });
    assert.equal(pairRes.status, 200);
    const {deviceToken} = (await pairRes.json()) as {deviceToken: string};

    const failingLastSeenDb = {
      prepare(query: string) {
        if (/UPDATE\s+devices\s+SET\s+last_seen_at/i.test(query)) {
          return {
            bind() {
              return this;
            },
            async first() {
              throw new Error('D1_ERROR: overloaded');
            },
            async all() {
              throw new Error('D1_ERROR: overloaded');
            },
            async run() {
              throw new Error('D1_ERROR: overloaded');
            },
          };
        }
        return db.prepare(query);
      },
      batch: db.batch.bind(db),
    };

    const auth = await authenticateDevice(
      failingLastSeenDb,
      new Request(`${CLOUD_URL}/api/sync/push`, {headers: {'X-Device-Token': deviceToken}}),
      Date.now() + 10 * 60 * 1000
    );
    assert.equal(auth instanceof Response, false, 'Failed last_seen_at telemetry update must not block auth');
    if (!(auth instanceof Response)) {
      assert.equal(auth.deviceId, 'auth-resilient-1');
    }
  } finally {
    db.close();
  }
});
