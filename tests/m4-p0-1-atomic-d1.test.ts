import test from 'node:test';
import assert from 'node:assert/strict';
import {SqliteD1Database} from './helpers/sqlite-d1';
import type {CloudSyncEnv} from '../functions/api/sync/_lib/types';
import {onRequestPost as pairHandler} from '../functions/api/sync/pair';
import {onRequestGet as pullHandler} from '../functions/api/sync/pull';
import {onRequestPost as pushHandler} from '../functions/api/sync/push';

const MASTER_KEY = 'p0-1-test-master-key-2026';

async function pairDevice(env: CloudSyncEnv, deviceId: string, deviceName: string): Promise<string> {
  const req = new Request('https://workbench.pages.dev/api/sync/pair', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({masterKey: MASTER_KEY, deviceId, deviceName}),
  });
  const res = await pairHandler({request: req, env, params: {}});
  assert.equal(res.status, 200);
  const data = (await res.json()) as {deviceToken: string};
  return data.deviceToken;
}

async function doPush(env: CloudSyncEnv, token: string, body: unknown): Promise<{status: number; data: any}> {
  const req = new Request('https://workbench.pages.dev/api/sync/push', {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
    body: JSON.stringify(body),
  });
  const res = await pushHandler({request: req, env, params: {}});
  return {status: res.status, data: await res.json()};
}

async function doPull(env: CloudSyncEnv, token: string, afterRev = 0, limit = 200): Promise<{status: number; data: any}> {
  const req = new Request(`https://workbench.pages.dev/api/sync/pull?afterRev=${afterRev}&limit=${limit}`, {
    method: 'GET',
    headers: {'X-Device-Token': token},
  });
  const res = await pullHandler({request: req, env, params: {}});
  return {status: res.status, data: await res.json()};
}

test('P0-1: push executes items + sync_meta CAS in ONE atomic batch (no interleaving window for Pull)', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  try {
    const tokenA = await pairDevice(env, 'dev-a', 'Desktop');
    const tokenB = await pairDevice(env, 'dev-b', 'Phone');

    const batchesBefore = db.batchCount;
    const pushRes = await doPush(env, tokenA, {
      baseRev: 0,
      e2eeInit: {e2eeSalt: 'AAAAAAAAAAAAAAAAAAAAAA==', e2eeCheck: 'v1:iv:canary'},
      items: [
        {
          entityId: 'char-1',
          kind: 'character',
          revision: 'rev-a1',
          parentRevision: null,
          deleted: false,
          ciphertext: 'v1:aaaa:bbbb',
        },
      ],
    });
    assert.equal(pushRes.status, 200);
    assert.equal(pushRes.data.currentRev, 1);
    // Must be strictly 1 atomic batch call for the entire push!
    assert.equal(db.batchCount - batchesBefore, 1);

    // Pull must execute in 1 atomic batch and see BOTH currentRev=1 AND char-1
    const pullBatchesBefore = db.batchCount;
    const pullRes = await doPull(env, tokenB, 0, 200);
    assert.equal(pullRes.status, 200);
    assert.equal(db.batchCount - pullBatchesBefore, 1);
    assert.equal(pullRes.data.currentRev, 1);
    assert.equal(pullRes.data.items.length, 1);
    assert.equal(pullRes.data.items[0].entityId, 'char-1');
    assert.equal(pullRes.data.nextAfterRev, 1);
  } finally {
    db.close();
  }
});

test('P0-1: same-ID race & stale CAS failure leave ZERO side effects on sync_items and sync_meta', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  try {
    const tokenA = await pairDevice(env, 'dev-a', 'Desktop');
    const tokenB = await pairDevice(env, 'dev-b', 'Phone');

    // Seed rev=1
    const init = await doPush(env, tokenA, {
      baseRev: 0,
      e2eeInit: {e2eeSalt: 'salt-1111111111111111==', e2eeCheck: 'v1:iv:canary'},
      items: [
        {
          entityId: 'char-shared',
          kind: 'character',
          revision: 'r1',
          parentRevision: null,
          deleted: false,
          ciphertext: 'v1:init:payload',
        },
      ],
    });
    assert.equal(init.status, 200);

    // Device A wins rev=2 on char-shared
    const winA = await doPush(env, tokenA, {
      baseRev: 1,
      items: [
        {
          entityId: 'char-shared',
          kind: 'character',
          revision: 'r2-from-A',
          parentRevision: 'r1',
          deleted: false,
          ciphertext: 'v1:winA:payload',
        },
      ],
    });
    assert.equal(winA.status, 200);
    assert.equal(winA.data.currentRev, 2);

    // Device B pushes stale baseRev=1 targeting BOTH the same entity_id AND a brand new entity_id
    const loseB = await doPush(env, tokenB, {
      baseRev: 1,
      items: [
        {
          entityId: 'char-shared',
          kind: 'character',
          revision: 'r2-from-B-STALE',
          parentRevision: 'r1',
          deleted: false,
          ciphertext: 'v1:loseB:payload',
        },
        {
          entityId: 'char-orphan-B',
          kind: 'character',
          revision: 'r1-orphan',
          parentRevision: null,
          deleted: false,
          ciphertext: 'v1:orphan:payload',
        },
      ],
    });
    assert.equal(loseB.status, 409);
    assert.equal(loseB.data.code, 'BASE_REV_CONFLICT');
    assert.equal(loseB.data.currentRev, 2);

    // Verify ZERO side effects: char-shared still has A's ciphertext, char-orphan-B was NOT inserted
    const pull = await doPull(env, tokenA, 0, 200);
    assert.equal(pull.data.currentRev, 2);
    assert.equal(pull.data.items.length, 1);
    assert.equal(pull.data.items[0].entityId, 'char-shared');
    assert.equal(pull.data.items[0].revision, 'r2-from-A');
    assert.equal(pull.data.items[0].ciphertext, 'v1:winA:payload');
  } finally {
    db.close();
  }
});

test('P0-1: mid-batch failure rolls back entire transaction leaving sync_meta and sync_items intact', async () => {
  let failOnSecondInsert = false;
  const db = new SqliteD1Database(['migrations/0001_init.sql'], {
    onBeforeBatchStatement(index, sql) {
      if (failOnSecondInsert && index === 1 && sql.trim().startsWith('INSERT INTO sync_items')) {
        throw new Error('SIMULATED_D1_MID_BATCH_FAILURE');
      }
    },
  });
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  try {
    const tokenA = await pairDevice(env, 'dev-a', 'Desktop');

    // Initialize vault at rev=0
    const init = await doPush(env, tokenA, {
      baseRev: 0,
      e2eeInit: {e2eeSalt: 'salt-rollback-123456==', e2eeCheck: 'v1:iv:canary'},
      items: [],
    });
    assert.equal(init.status, 200);

    // Inject failure on 2nd item of a 2-item batch
    failOnSecondInsert = true;
    await assert.rejects(
      () =>
        doPush(env, tokenA, {
          baseRev: 0,
          items: [
            {entityId: 'm1', kind: 'message', revision: 'r1', parentRevision: null, deleted: false, ciphertext: 'v1:a:1'},
            {entityId: 'm2', kind: 'message', revision: 'r2', parentRevision: null, deleted: false, ciphertext: 'v1:a:2'},
          ],
        }),
      /SIMULATED_D1_MID_BATCH_FAILURE/
    );
    failOnSecondInsert = false;

    // Verify full rollback: neither m1 nor m2 exists, and currentRev is still 0
    const pull = await doPull(env, tokenA, 0, 200);
    assert.equal(pull.data.currentRev, 0);
    assert.equal(pull.data.items.length, 0);
  } finally {
    db.close();
  }
});

test('P0-1: zero-item concurrent E2EE vault init CAS rejects second initializer with 409', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  try {
    const tokenA = await pairDevice(env, 'dev-a', 'Desktop');
    const tokenB = await pairDevice(env, 'dev-b', 'Phone');

    const initA = await doPush(env, tokenA, {
      baseRev: 0,
      e2eeInit: {e2eeSalt: 'salt-device-A-123456==', e2eeCheck: 'v1:iv:checkA'},
      items: [],
    });
    assert.equal(initA.status, 200);

    const initB = await doPush(env, tokenB, {
      baseRev: 0,
      e2eeInit: {e2eeSalt: 'salt-device-B-654321==', e2eeCheck: 'v1:iv:checkB'},
      items: [],
    });
    assert.equal(initB.status, 409);
    assert.equal(initB.data.code, 'E2EE_ALREADY_INITIALIZED');

    const pull = await doPull(env, tokenB, 0, 200);
    assert.equal(pull.data.e2eeSalt, 'salt-device-A-123456==');
  } finally {
    db.close();
  }
});

test('P0-1: paginated pull confirms only covered rev range across page boundaries', async () => {
  const db = new SqliteD1Database();
  const env: CloudSyncEnv = {SYNC_DB: db, MASTER_SYNC_KEY: MASTER_KEY};
  try {
    const tokenA = await pairDevice(env, 'dev-a', 'Desktop');
    const items = Array.from({length: 5}, (_, i) => ({
      entityId: `msg-${i + 1}`,
      kind: 'message',
      revision: `rev-${i + 1}`,
      parentRevision: null,
      deleted: false,
      ciphertext: `v1:iv${i}:ct${i}`,
    }));
    const push = await doPush(env, tokenA, {
      baseRev: 0,
      e2eeInit: {e2eeSalt: 'salt-paging-12345678==', e2eeCheck: 'v1:iv:canary'},
      items,
    });
    assert.equal(push.status, 200);
    assert.equal(push.data.currentRev, 5);

    const p1 = await doPull(env, tokenA, 0, 2);
    assert.deepEqual(p1.data.items.map((x: any) => x.rev), [1, 2]);
    assert.equal(p1.data.hasMore, true);
    assert.equal(p1.data.nextAfterRev, 2);

    const p2 = await doPull(env, tokenA, p1.data.nextAfterRev, 2);
    assert.deepEqual(p2.data.items.map((x: any) => x.rev), [3, 4]);
    assert.equal(p2.data.hasMore, true);
    assert.equal(p2.data.nextAfterRev, 4);

    const p3 = await doPull(env, tokenA, p2.data.nextAfterRev, 2);
    assert.deepEqual(p3.data.items.map((x: any) => x.rev), [5]);
    assert.equal(p3.data.hasMore, false);
    assert.equal(p3.data.nextAfterRev, 5);

    const p4 = await doPull(env, tokenA, p3.data.nextAfterRev, 2);
    assert.deepEqual(p4.data.items, []);
    assert.equal(p4.data.hasMore, false);
    assert.equal(p4.data.nextAfterRev, 5);
  } finally {
    db.close();
  }
});
