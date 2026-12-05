import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {Repository} from '../src/data/repository';
import {SqliteD1Database} from './helpers/sqlite-d1';
import type {CloudSyncEnv} from '../functions/api/sync/_lib/types';
import {onRequestPost as pairHandler} from '../functions/api/sync/pair';
import {pairCloudDevice} from '../src/services/cloud-sync';
import {appendLog, clearLogs, exportLogs, listLogs, redactLog} from '../src/services/app-log';
import {installRuntimeLogging} from '../src/services/runtime-logging';

const SYNTH_MASTER_KEY = 'SYNTH-MASTER-KEY-9876543210';
const SYNTH_WRONG_KEY = 'SYNTH-WRONG-MASTER-KEY-0000';
const SYNTH_RECOVERY =
  'NWK1-AABBCCDD-11223344-55667788-99AABBCC-DDEEFF00-12345678-9ABCDEF0-CAFEBABE';

test('P0-3: runtime logging omits pair request/response bodies and exports ZERO credentials on both success and failure', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {url: 'https://workbench.pages.dev/'});
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: SYNTH_MASTER_KEY};
  const repo = new Repository('p0-3-log-' + Math.random().toString(36).slice(2));

  const prevWindow = globalThis.window;
  const prevLocation = globalThis.location;
  const prevLocalStorage = globalThis.localStorage;
  const prevNavigator = globalThis.navigator;
  const prevConsole = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };

  const consoleLines: string[] = [];
  const captureConsole = (...args: unknown[]) => {
    consoleLines.push(args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  };

  try {
    (globalThis as any).window = dom.window;
    (globalThis as any).location = dom.window.location;
    (globalThis as any).localStorage = dom.window.localStorage;
    Object.defineProperty(globalThis, 'navigator', {value: dom.window.navigator, configurable: true});

    // Wire real pairHandler behind window.fetch BEFORE installRuntimeLogging wraps it
    (dom.window as any).fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(typeof input === 'string' ? input : input.toString(), init);
      const url = new URL(req.url);
      if (url.pathname === '/api/sync/pair' && req.method.toUpperCase() === 'POST') {
        return pairHandler({request: req, env, params: {}});
      }
      return new Response(JSON.stringify({error: 'Not found'}), {status: 404});
    };

    console.log = captureConsole;
    console.info = captureConsole;
    console.warn = captureConsole;
    console.error = captureConsole;
    console.debug = captureConsole;

    clearLogs();
    installRuntimeLogging();

    // 1) Failed pairing attempt (403)
    await assert.rejects(
      () =>
        pairCloudDevice({
          repo,
          masterKey: SYNTH_WRONG_KEY,
          deviceName: 'Test-Browser',
          syncBaseUrl: '',
          fetchImpl: dom.window.fetch.bind(dom.window),
        }),
      /配对主密码/
    );

    // 2) Successful pairing attempt (200)
    const paired = await pairCloudDevice({
      repo,
      masterKey: SYNTH_MASTER_KEY,
      deviceName: 'Test-Browser',
      syncBaseUrl: '',
      fetchImpl: dom.window.fetch.bind(dom.window),
    });
    assert.ok(paired.deviceToken.length >= 32);

    // Give any async logging microtasks time to settle
    await new Promise(r => setTimeout(r, 30));

    const exported = exportLogs();
    const persisted = listLogs(1000);
    const consoleDump = consoleLines.join('\n');

    // No network.body should ever be recorded for /api/sync/pair
    const pairBodies = persisted.filter(l => l.event === 'network.body');
    assert.equal(pairBodies.length, 0, 'Credential route /api/sync/pair MUST NOT log network.body');

    // Neither master keys nor issued deviceToken may appear anywhere in logs, exports, or console
    for (const secret of [SYNTH_MASTER_KEY, SYNTH_WRONG_KEY, paired.deviceToken]) {
      assert.equal(exported.includes(secret), false, 'Exported logs must NOT contain credential');
      assert.equal(consoleDump.includes(secret), false, 'Console output must NOT contain credential');
      assert.equal(
        (dom.window.localStorage.getItem('narrative-workbench-logs') ?? '').includes(secret),
        false,
        'localStorage logs must NOT contain credential'
      );
    }
  } finally {
    console.log = prevConsole.log;
    console.info = prevConsole.info;
    console.warn = prevConsole.warn;
    console.error = prevConsole.error;
    console.debug = prevConsole.debug;
    (globalThis as any).window = prevWindow;
    (globalThis as any).location = prevLocation;
    (globalThis as any).localStorage = prevLocalStorage;
    Object.defineProperty(globalThis, 'navigator', {value: prevNavigator, configurable: true});
    dom.window.close();
    db.close();
    await repo.close();
  }
});

test('P0-3: app-log redactLog scrubs masterKey, deviceToken, passphrase, recoveryKey and NWK1 patterns as second defense layer', () => {
  const jsonPayload = JSON.stringify({
    masterKey: 'plain-master-1234',
    deviceToken: 'plain-dev-token-5678',
    passphrase: 'plain-e2ee-pass-9012',
    recoveryKey: SYNTH_RECOVERY,
    safeField: 'hello-world',
  });
  const redactedString = String(redactLog(jsonPayload));
  assert.equal(redactedString.includes('plain-master-1234'), false);
  assert.equal(redactedString.includes('plain-dev-token-5678'), false);
  assert.equal(redactedString.includes('plain-e2ee-pass-9012'), false);
  assert.equal(redactedString.includes(SYNTH_RECOVERY), false);
  assert.equal(redactedString.includes('hello-world'), true);

  const redactedObj = redactLog({
    masterKey: 'obj-master-1',
    deviceToken: 'obj-token-2',
    e2eePassphrase: 'obj-pass-3',
    note: `Backup key is ${SYNTH_RECOVERY}`,
  }) as Record<string, unknown>;
  assert.equal(redactedObj.masterKey, '[KEY REDACTED]');
  assert.equal(redactedObj.deviceToken, '[KEY REDACTED]');
  assert.equal(redactedObj.e2eePassphrase, '[KEY REDACTED]');
  assert.equal(String(redactedObj.note).includes(SYNTH_RECOVERY), false);

  // Verify escaped quotes inside JSON secret values do NOT truncate redaction
  const escapedSecret = 'pass"with\\quotes-999';
  const escapedPayload = JSON.stringify({masterKey: escapedSecret, deviceToken: 'tok-abc-123'});
  const redactedEscaped = String(redactLog(escapedPayload));
  assert.equal(redactedEscaped.includes('quotes-999'), false);
  assert.equal(redactedEscaped.includes('with'), false);
  assert.equal(redactedEscaped, '{"masterKey":"[KEY REDACTED]","deviceToken":"[KEY REDACTED]"}');

  // Verify appendLog doesn't throw when called without localStorage
  assert.doesNotThrow(() => appendLog({level: 'info', event: 'test', message: `key ${SYNTH_RECOVERY}`}));
});
