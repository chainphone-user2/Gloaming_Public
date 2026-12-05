import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {
  blobHashFromUri,
  isBlobUri,
  migrateInlineMediaToBlobs,
  resolveBlobToDataUrl,
  storeDataUrlAsBlob,
} from '../src/services/blob-store';
import {
  isPrivateHost,
  isSyncTargetAllowed,
  normalizeEndpointBase,
  readDeviceToken,
  resolveProxyUrl,
  resolveSyncUrl,
  writeApiProxyBaseUrl,
  writeDeviceToken,
  writeSyncBaseUrl,
} from '../src/services/endpoints';
import {exportSnapshot,parseSnapshot,restoreCopies} from '../src/services/snapshot';
import {defaultBackupParts,selectBackup} from '../src/services/backup-selection';
import {applyRestoreReview,inspectRestore} from '../src/services/restore-review';
import {buildSyncPackage,parseSyncPackage,planSync} from '../src/services/sync';
import {syncRound} from '../src/services/auto-sync';
import {providerBase} from '../src/services/provider';
import {stamp, type Character, type Persona} from '../src/core/models';

test('M3.1: prepareCommand detects concurrent mutations via dbMutationVersion without full-DB stringify', async () => {
  const repo = new Repository('m3-version-' + Math.random().toString(36).slice(2));
  const actor: Character = {...stamp('character'), kind: 'character', name: '林医生', description: '初始'};
  await repo.put(actor);

  const staged = await repo.prepareCommand(records => [
    {...(records.find(r => r.id === actor.id) as Character), description: '预发送修改'},
  ]);

  // Concurrent mutation before staged.commit()
  const latest = (await repo.list()).find(r => r.id === actor.id) as Character;
  await repo.put({...latest, description: '并发修改'});

  await assert.rejects(() => staged.commit(), /编译期间资料已变化/);
  const final = (await repo.list()).find(r => r.id === actor.id) as Character;
  assert.equal(final.description, '并发修改');
  await repo.close();
});

test('M3.2: pruneAckedChanges removes old acknowledged local changes while keeping tail buffer and sequence', async () => {
  const repo = new Repository('m3-prune-' + Math.random().toString(36).slice(2));
  let actor: Character = {...stamp('character'), kind: 'character', name: '测试角色', description: 'v0'};
  actor = await repo.put(actor);
  for (let i = 1; i <= 15; i++) {
    actor = await repo.put({...actor, description: `v${i}`});
  }

  const beforeChanges = await repo.changes();
  assert.equal(beforeChanges.length, 16);

  // Acknowledge up to sequence 12, keep tail of 3 => prune sequences <= 9 (9 items)
  const removed = await repo.pruneAckedChanges(12, 3);
  assert.equal(removed, 9);

  const afterChanges = await repo.changes();
  assert.equal(afterChanges.length, 7);
  assert.equal(afterChanges[0].sequence, 10);
  assert.equal(afterChanges.at(-1)?.sequence, 16);

  // Next write continues monotonic sequence 17
  actor = await repo.put({...actor, description: 'v16'});
  const finalChanges = await repo.changes();
  assert.equal(finalChanges.at(-1)?.sequence, 17);
  await repo.close();
});

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

test('M3.3: blob store deduplicates by sha256 and round-trips losslessly', async () => {
  const repo = new Repository('m3-blob-roundtrip-' + Math.random().toString(36).slice(2));
  const uri1 = await storeDataUrlAsBlob(repo, TINY_PNG_DATA_URL);
  const uri2 = await storeDataUrlAsBlob(repo, TINY_PNG_DATA_URL);
  assert.equal(isBlobUri(uri1), true);
  assert.equal(uri1, uri2);
  const hash = blobHashFromUri(uri1);
  assert.ok(hash && hash.length === 64);
  assert.equal(await repo.hasBlob(hash), true);

  const restored = await resolveBlobToDataUrl(repo, uri1);
  assert.equal(restored, TINY_PNG_DATA_URL);
  await repo.close();
});

test('M3.3: migrateInlineMediaToBlobs offloads legacy Base64 avatars and appearance background', async () => {
  const repo = new Repository('m3-blob-migrate-' + Math.random().toString(36).slice(2));
  const actor: Character = {...stamp('character'), kind: 'character', name: '旧卡', description: 'd', avatar: TINY_PNG_DATA_URL};
  const persona: Persona = {...stamp('persona'), kind: 'persona', name: '旧人设', description: 'p', avatar: TINY_PNG_DATA_URL};
  await repo.putMany([actor, persona]);
  await repo.setSetting('uiSettings', {theme: 'grayscale', fontSize: 14, background: TINY_PNG_DATA_URL});

  const stats = await migrateInlineMediaToBlobs(repo);
  assert.equal(stats.migratedRecords, 2);
  assert.equal(stats.migratedBlobs, 1); // deduplicated!

  const records = await repo.list();
  const migratedActor = records.find(r => r.id === actor.id) as Character;
  const migratedPersona = records.find(r => r.id === persona.id) as Persona;
  assert.equal(isBlobUri(migratedActor.avatar), true);
  assert.equal(migratedActor.avatar, migratedPersona.avatar);

  const uiSettings = await repo.setting<{background?: string}>('uiSettings');
  assert.equal(isBlobUri(uiSettings?.background), true);
  assert.equal(await resolveBlobToDataUrl(repo, migratedActor.avatar), TINY_PNG_DATA_URL);

  // New character creation via Workspace also stores avatar in blobs automatically
  const ws = new Workspace(repo);
  const created = await ws.createCharacter({
    name: '新卡',
    description: 'desc',
    personality: '',
    scenario: '',
    firstMessage: '',
    exampleDialogue: '',
    creatorNotes: '',
    tags: [],
    avatar: TINY_PNG_DATA_URL,
  });
  assert.equal(isBlobUri(created.avatar), true);
  await repo.close();
});

test('M3.4: syncBaseUrl and apiProxyBaseUrl decouple sync endpoints from local model proxy', () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
  try {
    // Default empty => same-origin relative paths
    assert.equal(resolveSyncUrl('/api/sync/exchange'), '/api/sync/exchange');
    assert.equal(resolveProxyUrl('/local-models/embed'), '/local-models/embed');

    // Configure independent cloud sync + local PC proxy
    assert.equal(writeSyncBaseUrl('https://sync.example.com/'), 'https://sync.example.com');
    assert.equal(writeApiProxyBaseUrl('http://localhost:8790/'), 'http://localhost:8790');
    assert.equal(resolveSyncUrl('/api/sync/exchange'), 'https://sync.example.com/api/sync/exchange');
    assert.equal(resolveProxyUrl('/local-models/embed'), 'http://localhost:8790/local-models/embed');

    // Official Gemini proxy respects decoupled apiProxyBaseUrl
    (globalThis as any).window = {location: {port: '8790'}};
    assert.equal(
      providerBase({kind: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'm'}, false),
      'http://localhost:8790/official-gemini/v1beta'
    );
    delete (globalThis as any).window;

    // Transport security checks
    assert.equal(isSyncTargetAllowed('https://sync.example.com'), true);
    assert.equal(isSyncTargetAllowed('http://192.168.1.10:8790'), true);
    assert.equal(isSyncTargetAllowed('http://public.example.com'), false);
    assert.throws(() => normalizeEndpointBase('https://user:pass@sync.example.com'));

    // Clearing restores same-origin
    writeSyncBaseUrl('');
    writeApiProxyBaseUrl('');
    assert.equal(resolveSyncUrl('/api/sync/exchange'), '/api/sync/exchange');

    // Spoofed private-prefix hostnames must be rejected
    assert.equal(isPrivateHost('10.evil.com'), false);
    assert.equal(isPrivateHost('192.168.evil.com'), false);
    assert.equal(isPrivateHost('172.16.evil.com'), false);
    assert.equal(isSyncTargetAllowed('http://10.evil.com:8790'), false);
    assert.equal(isPrivateHost('192.168.1.25'), true);
    assert.equal(isPrivateHost('172.20.0.1'), true);

    // Per-server device token isolation
    writeSyncBaseUrl('https://sync-a.example.com');
    writeDeviceToken('token-for-a');
    assert.equal(readDeviceToken(), 'token-for-a');
    writeSyncBaseUrl('https://sync-b.example.com');
    assert.equal(readDeviceToken(), '');
    writeSyncBaseUrl('https://sync-a.example.com');
    assert.equal(readDeviceToken(), 'token-for-a');
  } finally {
    delete (globalThis as any).window;
    delete (globalThis as any).localStorage;
  }
});

test('M3 Blocker-1: full snapshot export & restore to empty DB preserves blob avatar and theme background bytes', async () => {
  const sourceRepo = new Repository('m3-snap-src-' + Math.random().toString(36).slice(2));
  const targetRepo = new Repository('m3-snap-dst-' + Math.random().toString(36).slice(2));
  const sourceWs = new Workspace(sourceRepo);

  const persona = await sourceWs.persona('带头像人设', '简介', TINY_PNG_DATA_URL);
  assert.equal(isBlobUri(persona.avatar), true);
  const originalHash = blobHashFromUri(persona.avatar!)!;
  const bgUri = await storeDataUrlAsBlob(sourceRepo, TINY_PNG_DATA_URL);
  await sourceRepo.setSetting('uiSettings', {theme: 'sage', fontSize: 15, background: bgUri});

  // Export & parse must succeed without rejecting externalized background
  const exported = await exportSnapshot(sourceRepo);
  const parsed = parseSnapshot(JSON.parse(JSON.stringify(exported)));
  await sourceRepo.close();

  // Restore into brand-new empty DB
  const plan = restoreCopies(parsed, await targetRepo.list(), await targetRepo.history());
  await targetRepo.restoreBatch(plan.records, plan.history, parsed.settings ?? {});

  const restoredRecords = await targetRepo.list();
  const restoredPersona = restoredRecords.find(r => r.kind === 'persona') as Persona | undefined;
  assert.ok(restoredPersona);
  assert.equal(isBlobUri(restoredPersona.avatar), true);
  assert.equal(blobHashFromUri(restoredPersona.avatar!), originalHash);
  assert.equal(await targetRepo.hasBlob(originalHash), true);
  assert.equal(await resolveBlobToDataUrl(targetRepo, restoredPersona.avatar), TINY_PNG_DATA_URL);

  const restoredUi = await targetRepo.setting<{background?: string; theme?: string}>('uiSettings');
  assert.equal(restoredUi?.theme, 'sage');
  assert.equal(isBlobUri(restoredUi?.background), true);
  assert.equal(await resolveBlobToDataUrl(targetRepo, restoredUi?.background), TINY_PNG_DATA_URL);

  await targetRepo.close();
});

test('M3 Blocker-2: manual incremental sync rejects when receiver cursor falls behind pruned change-log', async () => {
  const sourceRepo = new Repository('m3-prune-guard-' + Math.random().toString(36).slice(2));
  const items: Character[] = Array.from({length: 105}, (_, i) => ({
    ...stamp('character'),
    kind: 'character',
    name: `角色-${i + 1}`,
    description: `d-${i + 1}`,
  }));
  await sourceRepo.putMany(items);

  const removed = await sourceRepo.pruneAckedChanges(105, 100);
  assert.equal(removed, 5);
  assert.equal(await sourceRepo.prunedThroughSequence(), 5);

  const deviceId = await sourceRepo.deviceId();
  const changes = await sourceRepo.prepareSyncChanges();

  // Manual sync starting from 0 (< prunedThroughSequence 5) must be explicitly rejected
  assert.throws(
    () => buildSyncPackage(deviceId, changes, 0, ['character'], {}, 5),
    /已裁剪/
  );

  // Incremental sync starting at/after 5 is allowed, and planSync rejects if receiver is behind fromSequence
  const pkgFrom5 = buildSyncPackage(deviceId, changes, 5, ['character'], {}, 5);
  assert.equal(pkgFrom5.changes.length, 100);
  assert.throws(
    () => planSync(pkgFrom5, [], 0),
    /存在缺失历史/
  );

  // Legacy gapped package (claims fromSequence=0, first actual sequence=6) must be rejected without advancing cursor
  const legacyGappedPkg = parseSyncPackage({...pkgFrom5, fromSequence: 0});
  assert.throws(
    () => planSync(legacyGappedPkg, [], 0),
    /缺失的变更序号/
  );

  // Full backup initialization advances target syncCursor so next incremental sync (#106) continues seamlessly
  const targetRepo = new Repository('m3-full-init-target-' + Math.random().toString(36).slice(2));
  const fullSnap = parseSnapshot(JSON.parse(JSON.stringify(await exportSnapshot(sourceRepo))));
  assert.equal(fullSnap.syncBaseline?.sourceDeviceId, deviceId);
  assert.equal(fullSnap.syncBaseline?.sequence, 105);
  const mirrorPlan = restoreCopies({...fullSnap, mirror: true}, await targetRepo.list(), await targetRepo.history());
  await targetRepo.restoreBatch(mirrorPlan.records, mirrorPlan.history, fullSnap.settings ?? {}, undefined, {}, fullSnap.syncBaseline);
  assert.equal(await targetRepo.syncCursor(deviceId), 105);
  assert.equal((await targetRepo.list()).filter(r => r.kind === 'character').length, 105);

  // Source adds record #106 -> incremental sync from 105 applies cleanly and reaches 106/106 exact match
  const item106: Character = {...stamp('character'), kind: 'character', name: '角色-106', description: 'd-106'};
  await sourceRepo.put(item106);
  const nextPkg = buildSyncPackage(deviceId, await sourceRepo.prepareSyncChanges(), 105, ['character'], {}, await sourceRepo.prunedThroughSequence());
  assert.equal(nextPkg.changes.length, 1);
  assert.equal(nextPkg.changes[0].sequence, 106);
  const nextPlan = planSync(nextPkg, await targetRepo.list(), await targetRepo.syncCursor(deviceId));
  await targetRepo.applySyncChanges(deviceId, nextPlan.applied, nextPlan.result.nextCursor);
  assert.equal(await targetRepo.syncCursor(deviceId), 106);
  assert.equal((await targetRepo.list()).filter(r => r.kind === 'character').length, 106);

  await targetRepo.close();
  await sourceRepo.close();
});

test('M3 Blocker-1 edge: dangling blob URIs without bytes are rejected on export and parseSnapshot', async () => {
  const repo = new Repository('m3-dangling-blob-' + Math.random().toString(36).slice(2));
  const danglingUri = 'blob://sha256/' + 'a'.repeat(64);
  const brokenPersona: Persona = {...stamp('persona'), kind: 'persona', name: '缺图人设', description: 'd', avatar: danglingUri};
  await repo.put(brokenPersona);

  await assert.rejects(() => exportSnapshot(repo), /外置图片字节缺失/);
  assert.throws(
    () => parseSnapshot({format: 'narrative-workbench-snapshot', version: 1, records: [brokenPersona], history: []}),
    /未内联的外置图片引用/
  );
  await repo.close();
});

test('M3 Boundary-2: syncRound pins syncBaseUrl atomically against concurrent server switch', async () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
  const repo = new Repository('m3-pin-url-' + Math.random().toString(36).slice(2));
  try {
    writeSyncBaseUrl('https://sync-a.example.com');
    const captured: {url?: string; token?: string} = {};
    const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.url = String(input);
      captured.token = (init?.headers as Record<string, string>)?.['X-Device-Token'];
      return new Response(JSON.stringify({serverId: 'srv-a', accepted: 0, cursor: 0, hasMore: false, events: []}), {
        status: 200,
        headers: {'Content-Type': 'application/json'},
      });
    }) as typeof fetch;

    // Mutate localStorage syncBaseUrl to Server B right before fetch happens
    const origSnap = repo.autoSyncSnapshot.bind(repo);
    repo.autoSyncSnapshot = async () => {
      const snap = await origSnap();
      writeSyncBaseUrl('https://sync-b.example.com');
      return snap;
    };

    await syncRound(repo, 'token-a', fetcher, undefined, 'https://sync-a.example.com');
    assert.equal(captured.url, 'https://sync-a.example.com/api/sync/exchange');
    assert.equal(captured.token, 'token-a');
  } finally {
    await repo.close();
    delete (globalThis as any).localStorage;
  }
});

test('M3 Final Closure: copy restore and partial backup never advance syncCursor; full mirror converges on update+delete+add', async () => {
  const sourceRepo = new Repository('m3-final-src-' + Math.random().toString(36).slice(2));
  const copyTarget = new Repository('m3-final-copy-' + Math.random().toString(36).slice(2));
  const partialTarget = new Repository('m3-final-part-' + Math.random().toString(36).slice(2));
  const mirrorTarget = new Repository('m3-final-mirror-' + Math.random().toString(36).slice(2));
  try {
    const ws = new Workspace(sourceRepo);
    const c1 = await ws.character('角色A', '初始描述');
    const c2 = await ws.character('角色B', '待删除描述');
    await ws.persona('人设P', '人设内容');
    const sourceDeviceId = await sourceRepo.deviceId();

    const fullExport = parseSnapshot(JSON.parse(JSON.stringify(await exportSnapshot(sourceRepo))));
    assert.equal(fullExport.syncBaseline?.sourceDeviceId, sourceDeviceId);
    assert.equal(fullExport.syncBaseline?.sequence, 3);

    // 1) Ordinary copy restore via official applyRestoreReview must NOT advance syncCursor
    const review = await inspectRestore(copyTarget, fullExport);
    await applyRestoreReview(copyTarget, review, true);
    assert.equal(await copyTarget.syncCursor(sourceDeviceId), 0);

    // 2) Partial backup (only 'character') must strip syncBaseline and NOT advance syncCursor
    const partialSelection = selectBackup(fullExport, ['character']);
    assert.equal(partialSelection.snapshot.syncBaseline, undefined);
    const partialReview = await inspectRestore(partialTarget, partialSelection.snapshot);
    await applyRestoreReview(partialTarget, partialReview, true);
    assert.equal(await partialTarget.syncCursor(sourceDeviceId), 0);

    // 3) Full mirror initialization advances syncCursor to 3, then update c1 + delete c2 + add c3 converge 100%
    const mirrorPlan = restoreCopies({...fullExport, mirror: true}, await mirrorTarget.list(), await mirrorTarget.history());
    await mirrorTarget.restoreBatch(mirrorPlan.records, mirrorPlan.history, fullExport.settings ?? {}, undefined, {}, fullExport.syncBaseline);
    assert.equal(await mirrorTarget.syncCursor(sourceDeviceId), 3);

    const updatedC1 = await ws.save({...c1, description: '更新后的描述'});
    await ws.save({...c2, deletedAt: new Date().toISOString()});
    const c3 = await ws.character('角色C', '新增描述');

    const incPkg = buildSyncPackage(sourceDeviceId, await sourceRepo.prepareSyncChanges(), 3, ['character', 'persona'], {}, await sourceRepo.prunedThroughSequence());
    const incPlan = planSync(incPkg, await mirrorTarget.list(), await mirrorTarget.syncCursor(sourceDeviceId));
    await mirrorTarget.applySyncChanges(sourceDeviceId, incPlan.applied, incPlan.result.nextCursor);
    assert.equal(await mirrorTarget.syncCursor(sourceDeviceId), 6);

    const srcChars = (await sourceRepo.list()).filter((r): r is Character => r.kind === 'character').sort((a, b) => a.id.localeCompare(b.id));
    const dstChars = (await mirrorTarget.list()).filter((r): r is Character => r.kind === 'character').sort((a, b) => a.id.localeCompare(b.id));
    assert.equal(dstChars.length, srcChars.length);
    for (let i = 0; i < srcChars.length; i++) {
      assert.equal(dstChars[i].id, srcChars[i].id);
      assert.equal(dstChars[i].description, srcChars[i].description);
      assert.equal(Boolean(dstChars[i].deletedAt), Boolean(srcChars[i].deletedAt));
    }
    assert.equal(dstChars.find(c => c.id === updatedC1.id)?.description, '更新后的描述');
    assert.ok(dstChars.find(c => c.id === c2.id)?.deletedAt);
    assert.equal(dstChars.find(c => c.id === c3.id)?.description, '新增描述');
  } finally {
    await sourceRepo.close();
    await copyTarget.close();
    await partialTarget.close();
    await mirrorTarget.close();
  }
});

test('M3 Final Closure: concurrent write during exportSnapshot is never lost between snapshot and next incremental sync', async () => {
  const sourceRepo = new Repository('m3-concurrent-exp-' + Math.random().toString(36).slice(2));
  try {
    const ws = new Workspace(sourceRepo);
    await ws.character('角色1', 'd1');
    await ws.character('角色2', 'd2');
    await ws.character('角色3', 'd3');

    // Launch export and concurrent write #4 simultaneously
    const [exported, created4] = await Promise.all([
      exportSnapshot(sourceRepo),
      ws.character('角色4', '并发写入'),
    ]);

    const inSnapshot = exported.records.some(r => r.id === created4.id);
    const baselineSeq = exported.syncBaseline!.sequence;
    const changes = await sourceRepo.changes();
    const change4 = changes.find(c => c.entityId === created4.id)!;

    if (inSnapshot) {
      assert.ok((change4.sequence ?? 0) <= baselineSeq);
    } else {
      assert.ok((change4.sequence ?? 0) > baselineSeq);
      const nextPkg = buildSyncPackage(exported.syncBaseline!.sourceDeviceId, changes, baselineSeq);
      assert.ok(nextPkg.changes.some(c => c.entityId === created4.id));
    }
  } finally {
    await sourceRepo.close();
  }
});

test('M3 LAN Mirror Closure: full 10-part applyMirrorSnapshot + ack handoff lets normal incremental sync send #106 without manual cursor', async () => {
  const sender = new Repository('m3-lan-sender-' + Math.random().toString(36).slice(2));
  const receiver = new Repository('m3-lan-receiver-' + Math.random().toString(36).slice(2));
  try {
    // 1) Sender creates 105 records (including avatar) and prunes first 5 changes
    const items: Character[] = Array.from({length: 105}, (_, i) => ({
      ...stamp('character'),
      kind: 'character',
      name: `角色-${i + 1}`,
      description: `desc-${i + 1}`,
      ...(i === 0 ? {avatar: TINY_PNG_DATA_URL} : {}),
    }));
    await sender.putMany(items);
    assert.equal(await sender.pruneAckedChanges(105, 100), 5);
    assert.equal(await sender.prunedThroughSequence(), 5);

    const senderId = await sender.deviceId();
    const receiverId = await receiver.deviceId();

    // 2) Full 10-part mirror export (exact path used by DataPanel -> LanTransfer)
    const mirrorPayload = {
      ...selectBackup(await exportSnapshot(sender), defaultBackupParts).snapshot,
      mirror: true,
    };
    assert.equal(mirrorPayload.syncBaseline?.sourceDeviceId, senderId);
    assert.equal(mirrorPayload.syncBaseline?.sequence, 105);

    // 3) Receiver applies via applyMirrorSnapshot (exact path used by DataPanel onReceive)
    const received = {...parseSnapshot(JSON.parse(JSON.stringify(mirrorPayload))), mirror: true};
    const fullMirrorBaseline =
      received.syncBaseline &&
      (!received.selection || defaultBackupParts.every(part => received.selection!.parts.includes(part)))
        ? received.syncBaseline
        : undefined;
    await receiver.applyMirrorSnapshot(received.records, fullMirrorBaseline);
    assert.equal(await receiver.syncCursor(senderId), 105);
    assert.equal((await receiver.list()).filter(r => r.kind === 'character').length, 105);

    // Verify mirrored avatar bytes were offloaded into receiver's blobs store
    const mirroredChar1 = (await receiver.list()).find(r => r.id === items[0].id) as Character;
    assert.equal(isBlobUri(mirroredChar1.avatar), true);
    assert.equal(await resolveBlobToDataUrl(receiver, mirroredChar1.avatar), TINY_PNG_DATA_URL);

    // 4) Receiver sends acknowledgement via normal SyncTransfer path -> Sender updates syncSendCursor to 105
    const ackPkg = parseSyncPackage(
      buildSyncPackage(receiverId, await receiver.prepareSyncChanges(), await receiver.syncSendCursor(), [], await receiver.syncCursors())
    );
    assert.equal(ackPkg.acknowledgements?.[senderId], 105);
    await sender.recordSyncAcknowledgements(ackPkg.acknowledgements ?? {});
    assert.equal(await sender.syncSendCursor(), 105);

    // 5) Sender updates existing #1, soft-deletes existing #2, and adds #106, then sends incremental using NORMAL syncSendCursor()
    const currentSenderList = await sender.list();
    const char1 = currentSenderList.find(r => r.id === items[0].id) as Character;
    const char2 = currentSenderList.find(r => r.id === items[1].id) as Character;
    const updatedChar1: Character = {...char1, description: 'desc-1-updated-after-mirror'};
    const deletedChar2: Character = {...char2, deletedAt: new Date().toISOString()};
    const item106: Character = {...stamp('character'), kind: 'character', name: '角色-106', description: 'desc-106'};
    await sender.put(updatedChar1);
    await sender.put(deletedChar2);
    await sender.put(item106);

    const incPkg = parseSyncPackage(
      buildSyncPackage(
        senderId,
        await sender.prepareSyncChanges(),
        await sender.syncSendCursor(),
        ['character'],
        await sender.syncCursors(),
        await sender.prunedThroughSequence()
      )
    );
    assert.equal(incPkg.fromSequence, 105);
    assert.equal(incPkg.changes.length, 3);
    assert.deepEqual(
      incPkg.changes.map(c => c.sequence),
      [106, 107, 108]
    );

    const plan = planSync(incPkg, await receiver.list(), await receiver.syncCursor(senderId));
    await receiver.applySyncChanges(senderId, plan.applied, plan.result.nextCursor);
    assert.equal(await receiver.syncCursor(senderId), 108);

    // 6) Verify ID, content, and deletedAt match 1:1 across all 106 characters on both sides
    const senderChars = (await sender.list())
      .filter((r): r is Character => r.kind === 'character')
      .sort((a, b) => a.id.localeCompare(b.id));
    const receiverChars = (await receiver.list())
      .filter((r): r is Character => r.kind === 'character')
      .sort((a, b) => a.id.localeCompare(b.id));
    assert.equal(senderChars.length, 106);
    assert.equal(receiverChars.length, 106);
    assert.deepEqual(
      receiverChars.map(c => ({id: c.id, name: c.name, description: c.description, deleted: Boolean(c.deletedAt)})),
      senderChars.map(c => ({id: c.id, name: c.name, description: c.description, deleted: Boolean(c.deletedAt)}))
    );
    assert.equal(receiverChars.find(c => c.id === items[0].id)?.description, 'desc-1-updated-after-mirror');
    assert.equal(Boolean(receiverChars.find(c => c.id === items[1].id)?.deletedAt), true);
    assert.equal(receiverChars.find(c => c.id === item106.id)?.name, '角色-106');
  } finally {
    await sender.close();
    await receiver.close();
  }
});
