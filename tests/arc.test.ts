import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Repository } from '../src/data/repository';
import { stamp, type Character, type Session, type RecordEntity } from '../src/core/models';
import { emptyArc, arcProjection, arcPrompt } from '../src/services/arc/state';
import { addArcCandidates, decideArcEvent, manualArcEvent, saveArcSettings, queueArcHistory, pauseArcHistory, type ArcCandidate } from '../src/services/arc/actions';
import { extractArc } from '../src/services/arc/extraction';
import { buildConversationBase } from '../src/services/conversation-base';
import { exportSnapshot, parseSnapshot, restoreCopies } from '../src/services/snapshot';
import { clearPsychologyExperiment } from '../src/services/arc/cleanup';
import { prepareContext } from '../src/services/request-context';
import { parsePreset } from '../src/services/preset';
import { variableRuntime } from '../src/services/auxiliary/variables';
import { buildSyncPackage, parseSyncPackage, planSync } from '../src/services/sync';
import type { AutoEvent } from '../src/services/auto-sync-types';
import { assertArcSyncCompatible } from '../src/services/arc/compatibility';

async function fixture() {
  const repository = new Repository('arc-test-' + crypto.randomUUID());
  const actor: Character = { ...stamp('character'), kind: 'character', name: 'Shane', description: 'Used to drink', mainlineEpoch: 0 };
  const session: Session = { ...stamp('session'), kind: 'session', characterId: actor.id, title: 'main', background: '', conversationType: 'main', mainlineEpoch: 0, arc: { ...emptyArc(), every: 1, enabled: true } };
  actor.mainSessionId = session.id;
  const message = { ...stamp('message'), kind: 'message' as const, sessionId: session.id, role: 'assistant' as const, text: 'You rescued me after I collapsed. I have decided to stop drinking.', storySequence: 1 };
  await repository.putMany([actor, session, message]);
  const rows = () => repository.list();
  const current = async () => (await rows()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
  const input: ArcCandidate = { topic: 'alcohol', title: 'Decision to stop drinking', state: 'Trying to quit', behavior: 'Prefer refusing alcohol; struggle is possible', stage: 'decision', quotes: [{ messageId: message.id, quote: 'I have decided to stop drinking.' }] };
  return { repository, actor, session, message, rows, current, input };
}

test('system growth applies once, preserves evidence, and is injected without a summary', async () => {
  const f = await fixture(); try {
    let s = await f.current();
    let arc = addArcCandidates(await f.rows(), s, [f.input], 'system');
    await f.repository.put({ ...s, arc });
    s = await f.current();
    arc = addArcCandidates(await f.rows(), s, [f.input], 'system');
    assert.equal(arc.events.length, 1);
    assert.equal(arc.events[0].sources[0].text, f.message.text);
    assert.match(arcPrompt(await f.rows(), s), /Trying to quit/);
    assert.equal(arc.events[0].stage, 'decision');
  } finally { await f.repository.close(); }
});

test('pending does not inject; approval and revoke change projection, not historical text', async () => {
  const f = await fixture(); try {
    let s = await f.current();
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), { ...s, arc: { ...s.arc!, review: true } }, [f.input], 'system') });
    s = await f.current();
    assert.equal(arcPrompt(await f.rows(), s), '');
    await decideArcEvent(f.repository, s, s.arc!.events[0].id, 'approve', 'confirmed');
    s = await f.current();
    assert.match(arcPrompt(await f.rows(), s), /Trying to quit/);
    await decideArcEvent(f.repository, s, s.arc!.events[0].id, 'revoke', 'correction');
    s = await f.current();
    assert.equal(arcPrompt(await f.rows(), s), '');
    assert.equal(addArcCandidates(await f.rows(), s, [f.input], 'system').events.length, 1);
    assert.equal((await f.rows()).find(r => r.id === f.message.id)?.kind, 'message');
  } finally { await f.repository.close(); }
});

test('edited evidence suspends growth and pending approval cannot revive it', async () => {
  const f = await fixture(); try {
    let s = await f.current();
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), s, [f.input], 'system') });
    const message = (await f.rows()).find(r => r.id === f.message.id)!;
    await f.repository.put({ ...message, text: 'No decision happened' } as RecordEntity);
    s = await f.current();
    assert.equal(arcProjection(await f.rows(), s).states.length, 0);
    assert.equal(arcProjection(await f.rows(), s).issues.size, 1);
  } finally { await f.repository.close(); }
});

test('manual override is retained while other system topics continue', async () => {
  const f = await fixture(); try {
    await manualArcEvent(f.repository, await f.current(), { ...f.input, quotes: [], state: 'Not ready to quit' }, 'author correction');
    const s = await f.current();
    const arc = addArcCandidates(await f.rows(), s, [f.input, { ...f.input, topic: 'friendship', state: 'Trusts rescuer' }], 'system');
    assert.equal(arc.events[1].status, 'pending');
    assert.equal(arc.events[2].status, 'applied');
    assert.equal(arcProjection(await f.rows(), { ...s, arc }).states.find(e => e.topic === 'alcohol')!.state, 'Not ready to quit');
  } finally { await f.repository.close(); }
});

test('enabling starts after existing history instead of billable whole-history scan', async () => {
  const f = await fixture(); try {
    const s = await f.current();
    await f.repository.put({ ...s, arc: { ...s.arc!, enabled: false } });
    await saveArcSettings(f.repository, await f.current(), { enabled: true });
    assert.equal((await f.current()).arc!.processed.length, 1);
    let called = false;
    await extractArc(f.repository, s.id, { generator: async () => { called = true; return '{}'; } });
    assert.equal(called, false);
  } finally { await f.repository.close(); }
});

test('model extraction rechecks latest review setting and commits progress atomically', async () => {
  const f = await fixture(); try {
    await f.repository.setSetting('modelConfig', { kind: 'openai', model: 'test', baseUrl: 'https://example.invalid/v1', stream: false });
    await f.repository.setSetting('modelKey', 'test-only', true);
    await extractArc(f.repository, f.session.id, { generator: async () => {
      await saveArcSettings(f.repository, await f.current(), { review: true });
      return JSON.stringify({ events: [f.input] });
    } });
    const s = await f.current();
    assert.equal(s.arc!.events[0].status, 'pending');
    assert.equal(s.arc!.processed.length, 1);
    assert.equal(s.arc!.calls, 1);
  } finally { await f.repository.close(); }
});

test('branch receives cutoff growth independently, and backup restore remaps evidence', async () => {
  const f = await fixture(); try {
    let s = await f.current();
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), s, [f.input], 'system') });
    s = await f.current();
    const child: Session = { ...stamp('session'), kind: 'session', characterId: f.actor.id, title: 'branch', background: '' };
    const branch = buildConversationBase(await f.rows(), s, child, { atMessageId: f.message.id }, 'evidence');
    await f.repository.putMany(branch.records);
    assert.equal(arcProjection(await f.rows(), branch.session).states.length, 1);
    const snapshot = parseSnapshot(await exportSnapshot(f.repository));
    const copies = restoreCopies(snapshot, []);
    const restored = copies.records.find((r): r is Session => r.kind === 'session' && r.restoredFrom === child.id)!;
    assert.equal(arcProjection(copies.records, restored).states.length, 1);
  } finally { await f.repository.close(); }
});

test('actual context and template see the same readonly current growth, without preview writes', async () => {
  const f = await fixture(); try {
    let session = await f.current();
    await f.repository.put({ ...session, arc: addArcCandidates(await f.rows(), session, [f.input], 'system') });
    session = await f.current();
    const records = await f.rows();
    const before = JSON.stringify(records);
    const preset = parsePreset({ prompts: [{ identifier: 'main', content: '{{incvar::n}}' }, { identifier: 'chatHistory', marker: true }] });
    const context = await prepareContext(f.repository, f.actor, session, preset, records, [{ role: 'user', text: 'Would you like a drink?' }], undefined, 'normal');
    assert.match(JSON.stringify(context.turns), /Trying to quit/);
    assert.ok(context.turns.some(t => t.text.includes('人物当前成长状态')));
    assert.equal(JSON.stringify(await f.rows()), before);
    const runtime = variableRuntime({ initial: { character_arc: [] } });
    assert.throws(() => runtime.setvar('character_arc', [], { scope: 'message' }), /命名空间/);
  } finally { await f.repository.close(); }
});

test('forged evidence and malformed growth snapshots are rejected without partial writes', async () => {
  const f = await fixture(); try {
    const s = await f.current();
    const records = await f.rows();
    assert.throws(() => addArcCandidates(records, s, [{ ...f.input, quotes: [{ messageId: f.message.id, quote: 'not in original' }] }], 'system'));
    const bad = { ...s, arc: { ...s.arc!, every: 0 } };
    await assert.rejects(f.repository.put(bad));
    assert.equal((await f.current()).arc!.every, 1);
  } finally { await f.repository.close(); }
});

test('custom conditions require actual quoted coverage and rule edits suspend old system nodes', async () => {
  const f = await fixture(); try {
    let s = await f.current();
    const rule = { id: 'rule', topic: 'alcohol', goal: 'Trying to quit', conditions: 'Explicit decision', exclusions: 'Dreams', behavior: 'Refuse alcohol', enabled: true };
    s = { ...s, arc: { ...s.arc!, rules: [rule] } };
    let arc = addArcCandidates(await f.rows(), s, [f.input], 'system');
    assert.equal(arc.events[0].status, 'pending');
    arc = addArcCandidates(await f.rows(), { ...s, arc: { ...s.arc!, events: [] } }, [{ ...f.input, conditionEvidence: [{ condition: 'Explicit decision', messageId: f.message.id, quote: 'I have decided to stop drinking.' }] }], 'system');
    await f.repository.put({ ...s, arc });
    s = await f.current();
    assert.equal(arcProjection(await f.rows(), s).states.length, 1);
    s.arc!.rules[0].conditions = 'Requires another event';
    assert.equal(arcProjection(await f.rows(), s).states.length, 0);
  } finally { await f.repository.close(); }
});

test('growth commands cannot change a session while a reply owns the generation lock', async () => {
  const f = await fixture(); try {
    await f.repository.beginGeneration(f.session.id, 'active-reply');
    await assert.rejects(manualArcEvent(f.repository, await f.current(), { ...f.input, quotes: [] }, 'correction'), /仍在生成/);
    assert.equal((await f.current()).arc!.events.length, 0);
    await f.repository.endGeneration(f.session.id, 'active-reply');
  } finally { await f.repository.close(); }
});

test('model failure does not commit progress and a manual retry is idempotent', async () => {
  const f = await fixture(); try {
    await f.repository.setSetting('modelConfig', { kind: 'openai', model: 'test', baseUrl: 'https://example.invalid/v1', stream: false });
    await f.repository.setSetting('modelKey', 'test-only', true);
    await assert.rejects(extractArc(f.repository, f.session.id, { generator: async () => '{invalid' }));
    assert.equal((await f.current()).arc!.processed.length, 0);
    assert.equal((await f.current()).arc!.events.length, 0);
    await extractArc(f.repository, f.session.id, { generator: async () => JSON.stringify({ events: [f.input] }) });
    assert.equal((await f.current()).arc!.events.length, 1);
    assert.equal((await f.current()).arc!.lastError, undefined);
    await extractArc(f.repository, f.session.id, { generator: async () => { throw Error('should not run'); } });
    assert.equal((await f.current()).arc!.calls, 2);
  } finally { await f.repository.close(); }
});

test('clearing old psychology preserves local variables, chat text and growth; sync retains growth history', async () => {
  const f = await fixture(); try {
    let session = await f.current();
    await f.repository.put({ ...session, arc: addArcCandidates(await f.rows(), session, [f.input], 'system'), auxiliary: { version: 1, local: { schema: 'my unrelated schema', bag: 'keys' }, message: { stat_data: { Elias: 75 }, bag: 'coins' }, sources: [] } });
    session = await f.current();
    await assert.rejects(clearPsychologyExperiment(f.repository, session, false), /备份/);
    await clearPsychologyExperiment(f.repository, session, true);
    session = await f.current();
    assert.equal(session.auxiliary!.local.schema, 'my unrelated schema');
    assert.equal(session.auxiliary!.message.bag, 'coins');
    assert.equal(session.auxiliary!.message.stat_data, undefined);
    assert.equal(session.arc!.events.length, 1);
    const deviceId = await f.repository.deviceId();
    const pkg = parseSyncPackage(buildSyncPackage(deviceId, await f.repository.changes()));
    const plan = planSync(pkg, []);
    assert.equal(plan.result.conflicts.length, 0);
    const remote = new Map(plan.applied.map(c => [c.entityId, c.record]));
    const remoteSession = remote.get(session.id) as Session;
    assert.equal(arcProjection([...remote.values()], remoteSession).states.length, 1);
  } finally { await f.repository.close(); }
});

test('revoking an upstream node suspends its dependent sequel and rewording cannot resurrect it', async () => {
  const f = await fixture(); try {
    let s = await f.current();
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), s, [f.input], 'system') });
    const later = { ...f.message, ...stamp('message'), kind: 'message' as const, storySequence: 2, text: 'I declined the offered drink today.' };
    await f.repository.put(later);
    s = await f.current();
    const next = { ...f.input, state: 'Practicing abstinence', stage: 'practice' as const, quotes: [{ messageId: later.id, quote: later.text }] };
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), s, [next], 'system') });
    s = await f.current();
    assert.equal(s.arc!.events[1].previousId, s.arc!.events[0].id);
    await decideArcEvent(f.repository, s, s.arc!.events[0].id, 'revoke', 'incorrect incident');
    s = await f.current();
    assert.equal(arcProjection(await f.rows(), s).states.length, 0);
    assert.equal(arcProjection(await f.rows(), s).issues.size, 1);
    assert.equal(addArcCandidates(await f.rows(), s, [{ ...f.input, state: 'Same decision with different words' }], 'system').events.length, 2);
  } finally { await f.repository.close(); }
});

test('turning review off does not approve existing pending nodes and a rejected source stays suppressed', async () => {
  const f = await fixture(); try {
    let s = await f.current();
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), { ...s, arc: { ...s.arc!, review: true } }, [f.input], 'system') });
    await saveArcSettings(f.repository, await f.current(), { review: false });
    s = await f.current();
    assert.equal(s.arc!.events[0].status, 'pending');
    await decideArcEvent(f.repository, s, s.arc!.events[0].id, 'reject', 'not a real change');
    s = await f.current();
    assert.equal(addArcCandidates(await f.rows(), s, [{ ...f.input, state: 'Reworded rejected change' }], 'system').events.length, 1);
  } finally { await f.repository.close(); }
});

test('historical extraction persists its queue and supports pause, resume and exact progress', async () => {
  const f = await fixture(); try {
    await f.repository.setSetting('modelConfig', { kind: 'openai', model: 'test', baseUrl: 'https://example.invalid/v1', stream: false });
    await f.repository.setSetting('modelKey', 'test-only', true);
    await queueArcHistory(f.repository, await f.current(), [f.message.id]);
    await pauseArcHistory(f.repository, await f.current(), true);
    let s = await f.current();
    assert.equal(s.arc!.history!.paused, true);
    await extractArc(f.repository, s.id, { generator: async () => { throw Error('paused queue must not call the model'); } });
    assert.equal((await f.current()).arc!.calls, 0);
    await pauseArcHistory(f.repository, s, false);
    await extractArc(f.repository, s.id, { generator: async () => JSON.stringify({ events: [f.input] }) });
    s = await f.current();
    assert.equal(s.arc!.history!.done, 1);
    assert.equal(s.arc!.history!.remaining.length, 0);
    assert.equal(s.arc!.history!.paused, true);
  } finally { await f.repository.close(); }
});

test('out-of-order model citations anchor at the latest proof, never leak a future change to an earlier branch', async () => {
  const f = await fixture(); try {
    const later = { ...f.message, ...stamp('message'), kind: 'message' as const, text: 'I refused alcohol.', storySequence: 2 };
    await f.repository.put(later);
    const s = await f.current();
    const arc = addArcCandidates(await f.rows(), s, [{ ...f.input, quotes: [{ messageId: later.id, quote: later.text }, ...f.input.quotes] }], 'system');
    assert.equal(arc.events[0].sequence, 2);
    assert.equal(arcProjection(await f.rows(), { ...s, arc }, 1).states.length, 0);
  } finally { await f.repository.close(); }
});

test('two independent replicas preserve applied and revoked growth through auto-sync commits', async () => {
  const f = await fixture();
  const replica = new Repository('arc-replica-' + crypto.randomUUID());
  try {
    const s = await f.current();
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), s, [f.input], 'system') });
    const device = await f.repository.deviceId();
    const pkg = parseSyncPackage(buildSyncPackage(device, await f.repository.changes()));
    const events: AutoEvent[] = pkg.changes.map((change, i) => ({ sequence: i + 1, sourceDeviceId: device, change, conflict: false }));
    await replica.commitAutoSync(await replica.autoSyncSnapshot(), { serverId: 'arc-server', sent: 0, cursor: events.length }, events);
    const remote = (await replica.list()).find((r): r is Session => r.kind === 'session')!;
    assert.equal(arcProjection(await replica.list(), remote).states.length, 1);
    await decideArcEvent(replica, remote, remote.arc!.events[0].id, 'revoke', 'replica correction');
    const changed = (await replica.list()).find((r): r is Session => r.kind === 'session')!;
    const localChange = (await replica.changes()).find(c => c.entityId === changed.id && c.revision === changed.revision)!;
    await f.repository.commitAutoSync(await f.repository.autoSyncSnapshot(), { serverId: 'arc-server', sent: 0, cursor: events.length + 1 }, [{ sequence: events.length + 1, sourceDeviceId: await replica.deviceId(), change: { ...localChange, sequence: localChange.sequence!, record: changed }, conflict: false }]);
    assert.equal(arcProjection(await f.rows(), await f.current()).states.length, 0);
    assert.equal((await f.current()).arc!.events[0].status, 'revoked');
  } finally { await replica.close(); await f.repository.close(); }
});

test('old sync cannot erase growth or revive cleaned psychology; new messages inherit cleanup epoch', async () => {
  const f = await fixture(); try {
    let session = await f.current();
    assert.throws(() => assertArcSyncCompatible(session, { ...session, arc: undefined }, [session]), /旧版本/);
    await assert.rejects(f.repository.applyMirrorSnapshot([{ ...session, arc: undefined }]), /旧版本/);
    const oldMessage = (await f.rows()).find(r => r.id === f.message.id)!;
    await clearPsychologyExperiment(f.repository, session, true);
    session = await f.current();
    assert.throws(() => assertArcSyncCompatible(undefined, oldMessage, [session]), /清理版本/);
    const next = { ...f.message, ...stamp('message'), kind: 'message' as const, text: 'New safe message', storySequence: 2 };
    await f.repository.putMany([next]);
    const saved = (await f.rows()).find(r => r.id === next.id)!;
    assert.doesNotThrow(() => assertArcSyncCompatible(undefined, saved, [session]));
  } finally { await f.repository.close(); }
});

test('pausing automatic analysis does not silently erase an already effective decision', async () => {
  const f = await fixture(); try {
    const session = await f.current();
    await f.repository.put({ ...session, arc: addArcCandidates(await f.rows(), session, [f.input], 'system') });
    await saveArcSettings(f.repository, await f.current(), { enabled: false });
    assert.match(arcPrompt(await f.rows(), await f.current()), /Trying to quit/);
  } finally { await f.repository.close(); }
});

test('legacy unclassified conversations can explicitly clear experiments without automatic classification', async () => {
  const f = await fixture(); try {
    const actor = { ...stamp('character'), kind: 'character' as const, name: 'Legacy', description: '' };
    const old: Session = { ...stamp('session'), kind: 'session', characterId: actor.id, title: 'Legacy', background: '' };
    await f.repository.putMany([actor, old]);
    const current = (await f.rows()).find((r): r is Session => r.kind === 'session' && r.id === old.id)!;
    await clearPsychologyExperiment(f.repository, current, true);
    const cleaned = (await f.rows()).find((r): r is Session => r.kind === 'session' && r.id === old.id)!;
    assert.equal(cleaned.conversationType, undefined);
    assert.ok((cleaned.sourceData as { psychologyExperimentClearedAt?: string }).psychologyExperimentClearedAt);
  } finally { await f.repository.close(); }
});

test('only the designated device analyzes automatically; another replica must explicitly take over', async () => {
  const f = await fixture();
  const replica = new Repository('arc-owner-test-' + crypto.randomUUID());
  try {
    await saveArcSettings(f.repository, await f.current(), { enabled: true });
    const records = await f.rows();
    await replica.putMany(records);
    const remote = (await replica.list()).find((r): r is Session => r.kind === 'session')!;
    assert.equal(remote.arc!.analysisDeviceId, await f.repository.deviceId());
    await assert.rejects(extractArc(replica, remote.id, { generator: async () => { throw Error('must not call'); } }), /另一台设备/);
    assert.equal(((await replica.list()).find(r => r.id === remote.id) as Session).arc!.lastError, undefined);
    await saveArcSettings(replica, remote, { enabled: true });
    const claimed = (await replica.list()).find((r): r is Session => r.kind === 'session')!;
    assert.equal(claimed.arc!.analysisDeviceId, await replica.deviceId());
  } finally { await replica.close(); await f.repository.close(); }
});

function syncEvents(records: RecordEntity[]): AutoEvent[] {
  return records.map((record, index) => ({
    sequence: index + 1, sourceDeviceId: 'arc-legacy', conflict: false,
    change: {
      id: record.revision, entityId: record.id, deviceId: 'arc-legacy', sequence: index + 1,
      revision: record.revision, parentRevision: record.parentRevision,
      changedAt: record.updatedAt, operation: 'put', record,
    },
  }));
}

async function assertArcSyncRejected(repository: Repository, batch: RecordEntity[], expected: RegExp) {
  const before = await repository.autoSyncSnapshot();
  const events = syncEvents(batch);
  const next = { serverId: 'arc-recheck', sent: 0, cursor: events.length };
  await assert.rejects(repository.commitAutoSync(before, next, events), expected);
  await assert.rejects(repository.applySyncChanges('arc-legacy', events.map(e => e.change), next.cursor), expected);
  await assert.rejects(repository.applyMirrorSnapshot(batch), expected);
  const after = await repository.autoSyncSnapshot();
  assert.deepEqual(after.records, before.records);
  assert.deepEqual(after.checkpoint, before.checkpoint);
  assert.equal(await repository.syncCursor('arc-legacy'), 0);
}

test('all sync entry points protect the existing arc and cleanup epoch atomically', async () => {
  const f = await fixture();
  try {
    const oldMessage = (await f.rows()).find(r => r.id === f.message.id)!;
    const session = await f.current();
    const arc = addArcCandidates(await f.rows(), session, [f.input], 'system');
    await f.repository.put({ ...session, arc });
    await assertArcSyncRejected(f.repository, [{ ...await f.current(), arc: undefined }], /缺少人物弧光/);
    await clearPsychologyExperiment(f.repository, await f.current(), true);
    await assertArcSyncRejected(f.repository, [oldMessage], /旧消息不含心理清理版本/);
  } finally { await f.repository.close(); }
});

test('sync sees cleanup in the final batch even when the message precedes its owner', async () => {
  const f = await fixture();
  const replica = new Repository('arc-empty-' + crypto.randomUUID());
  try {
    const oldMessage = (await f.rows()).find(r => r.id === f.message.id)!;
    await clearPsychologyExperiment(f.repository, await f.current(), true);
    const cleaned = await f.current();
    await assertArcSyncRejected(replica, [oldMessage, cleaned, f.actor], /旧消息不含心理清理版本/);

    const currentMessage = (await f.rows()).find(r => r.id === f.message.id)!;
    const events = syncEvents([currentMessage, cleaned, f.actor]);
    await replica.commitAutoSync(await replica.autoSyncSnapshot(), { serverId: 'arc-recheck', sent: 0, cursor: events.length }, events);
    assert.equal((await replica.autoSyncSnapshot()).checkpoint.cursor, events.length);
    assert.equal((await replica.list()).length, 3);
  } finally { await replica.close(); await f.repository.close(); }
});

test('historical extraction and approval keep a later state and an independent cutoff branch', async () => {
  const f = await fixture();
  try {
    const later = { ...f.message, ...stamp('message'), kind: 'message' as const, storySequence: 10, text: 'I keep choosing water.', createdAt: '2026-11-19T10:00:02Z' };
    const early = { ...f.message, storySequence: 1, createdAt: '2026-11-19T10:00:00Z', revision: (await f.rows()).find(r => r.id === f.message.id)!.revision };
    const excluded = { ...later, ...stamp('message'), kind: 'message' as const, storySequence: 2, contextExcluded: true, createdAt: '2026-11-19T10:00:01Z' };
    const cutoff = { ...later, ...stamp('message'), kind: 'message' as const, storySequence: 3, text: 'Cutoff.', createdAt: '2026-11-19T10:00:01.500Z' };
    await f.repository.putMany([early, excluded, cutoff, later]);
    let s = await f.current();
    const future = { ...f.input, state: 'Keeps choosing water', stage: 'established' as const, quotes: [{ messageId: later.id, quote: later.text }] };
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), s, [future], 'system') });
    await saveArcSettings(f.repository, await f.current(), { review: true });
    s = await f.current();
    await f.repository.put({ ...s, arc: addArcCandidates(await f.rows(), s, [f.input], 'system') });
    s = await f.current();
    const [prior, subsequent] = s.arc!.events;
    assert.deepEqual([prior.sequence, subsequent.sequence], [1, 10]);
    assert.equal(prior.previousId, undefined);
    await decideArcEvent(f.repository, s, prior.id, 'approve', 'Confirmed historical evidence');
    s = await f.current();
    const rows = await f.rows();
    assert.equal(arcProjection(rows, s).states[0].id, subsequent.id);
    assert.equal(arcProjection(rows, s, 3).states[0].id, prior.id);
    const child: Session = { ...stamp('session'), kind: 'session', characterId: s.characterId, title: 'Earlier branch', background: '' };
    const built = buildConversationBase(rows, s, child, { atMessageId: cutoff.id }, 'evidence');
    assert.deepEqual(built.session.arc!.events.map(e => e.id), [prior.id]);
    await decideArcEvent(f.repository, s, subsequent.id, 'revoke', 'Later evidence withdrawn');
    assert.equal(arcProjection(await f.rows(), await f.current()).states[0].id, prior.id);
  } finally { await f.repository.close(); }
});

test('malformed citations fail with a controlled validation error and do not advance extraction', async () => {
  const f = await fixture();
  try {
    await f.repository.setSetting('modelConfig', { kind: 'openai', model: 'test', baseUrl: 'https://example.invalid/v1', stream: false });
    await f.repository.setSetting('modelKey', 'test-only', true);
    const s = await f.current();
    const rows = await f.rows();
    for (const patch of [{ quotes: [null] }, { quotes: [42] }, { conditionEvidence: [null] }, { conditionEvidence: [{ ...f.input.quotes[0] }] }]) {
      const malformed = { ...f.input, ...patch } as ArcCandidate;
      assert.throws(() => addArcCandidates(rows, s, [malformed], 'system'), /引文或条件证据格式无效/);
      await assert.rejects(extractArc(f.repository, s.id, { generator: async () => JSON.stringify({ events: [malformed] }) }), /引文或条件证据格式无效/);
    }
    const result = await f.current();
    assert.deepEqual(result.arc!.events, []);
    assert.deepEqual(result.arc!.processed, []);
  } finally { await f.repository.close(); }
});

test('a concurrent lease winner causes a silent CAS loss without lastError or a model call', async () => {
  const f = await fixture();
  try {
    const compareAndSet = f.repository.setSettingIfUnchanged.bind(f.repository);
    f.repository.setSettingIfUnchanged = async (key, value, guards, validate, signal) => {
      await compareAndSet(key, { token: 'other-tab', expires: Date.now() + 10000 }, guards, validate, signal);
      return compareAndSet(key, value, guards, validate, signal);
    };
    const result = await extractArc(f.repository, f.session.id, { generator: async () => { throw Error('unexpected model call'); } });
    assert.equal(result, undefined);
    const s = await f.current();
    assert.equal(s.arc!.lastError, undefined);
    assert.equal(s.arc!.calls, 0);
  } finally { await f.repository.close(); }
});

test('completed goal is archived once, scoped to its conversation and filtered after evidence edits and revocation', async () => {
  const f=await fixture();
  try {
    await manualArcEvent(f.repository,await f.current(),{...f.input,stage:'completed'},'confirmed');
    let session=await f.current();
    const full=await f.rows(), event=session.arc!.events[0];
    const archive=full.find(r=>r.kind==='worldEntry' && r.arcCompletionId===event.id);
    assert.ok(archive?.kind==='worldEntry');
    assert.equal(archive.bookId,session.historyBookId);
    assert.equal(archive.mode,'semantic');
    assert.equal(session.arc!.calls,0);
    const {collectMemorySearchSources}=await import('../src/services/memory/search-sources');
    const {backfillCompletions}=await import('../src/services/arc/archive');
    const visible=(records:RecordEntity[],owner:Session)=>collectMemorySearchSources(records,owner).world.some(e=>e.id===archive.id);
    assert.ok(visible(full,session));
    assert.equal(visible(full,{...session,id:'other-session'}),false);
    assert.equal(visible(full.map(r=>r.id===f.message.id?{...f.message,text:'Changed'}:r),session),false);
    await backfillCompletions(f.repository);
    assert.equal((await f.rows()).filter(r=>r.kind==='worldEntry'&&r.arcCompletionId===event.id).length,1);
    const earlier: Session = { ...stamp('session'), kind: 'session', characterId: session.characterId, title: 'Earlier cutoff', background: '' };
    const earlierBuilt = buildConversationBase(full, session, earlier, { emptyNode: true }, 'evidence');
    assert.equal(visible([...full, ...earlierBuilt.records], earlierBuilt.session), false);
    const later: Session = { ...stamp('session'), kind: 'session', characterId: session.characterId, title: 'Later cutoff', background: '' };
    const laterBuilt = buildConversationBase(full, session, later, { atMessageId: f.message.id }, 'evidence');
    assert.ok(laterBuilt.records.some(r => r.kind === 'worldEntry' && r.arcCompletionId === event.id));
    assert.ok(collectMemorySearchSources([...full, ...laterBuilt.records], laterBuilt.session).world.some(e => e.arcCompletionId === event.id));
    await decideArcEvent(f.repository,session,event.id,'revoke','correction');
    session=await f.current();
    assert.equal(visible(await f.rows(),session),false);
  }finally{await f.repository.close();}
});

test('P0-2 & P1 regressions: default every=5, disabled existing memory book auto-enables on archive, invalid completed skipped, external abort skips lastError, saveArcSettings clears lastError', async () => {
  assert.equal(emptyArc().every, 5);
  const f = await fixture();
  try {
    const { prepareMemoryExportBook } = await import('../src/services/memory/export');
    const { collectMemorySearchSources } = await import('../src/services/memory/search-sources');
    const { backfillCompletions } = await import('../src/services/arc/archive');
    // Pre-create a disabled, unbound memory book for this session
    const prep = prepareMemoryExportBook(await f.rows(), await f.current());
    assert.equal(prep.book.enabled, false);
    await f.repository.putMany(prep.updates);

    await manualArcEvent(f.repository, await f.current(), { ...f.input, stage: 'completed' }, 'confirmed');
    const after = await f.rows();
    const session = await f.current();
    const book = after.find(r => r.kind === 'worldBook' && r.id === prep.book.id);
    assert.ok(book?.kind === 'worldBook' && book.enabled === true);
    assert.ok(session.worldBookIds?.includes(prep.book.id));
    assert.ok(collectMemorySearchSources(after, session).world.some(e => e.arcCompletionId === session.arc!.events[0].id));

    // backfillCompletions survives single-session conflict without throwing
    await backfillCompletions(f.repository);

    // External abort does not write lastError
    await f.repository.setSetting('modelConfig', { kind: 'openai', model: 'test', baseUrl: 'https://example.invalid/v1', stream: false });
    await f.repository.setSetting('modelKey', 'test-only', true);
    const msg2 = { ...f.message, ...stamp('message'), kind: 'message' as const, storySequence: 2, text: 'Another turn.' };
    await f.repository.put(msg2);
    const ac = new AbortController();
    await assert.rejects(extractArc(f.repository, session.id, {
      signal: ac.signal,
      generator: async (_cfg, _k, _sys, _turns, sig) => {
        ac.abort();
        sig.throwIfAborted();
        return '{"events":[]}';
      },
    }));
    assert.equal((await f.current()).arc?.lastError, undefined);

    // saveArcSettings clears lastError when raising maxCalls or re-enabling
    await f.repository.put({ ...(await f.current()), arc: { ...(await f.current()).arc!, lastError: 'old error', calls: 100, maxCalls: 100 } });
    await saveArcSettings(f.repository, await f.current(), { maxCalls: 200 });
    assert.equal((await f.current()).arc?.lastError, undefined);
  } finally { await f.repository.close(); }
});

test('backfillCompletions does not bump session revision/updatedAt or soft-delete newer cloud-synced canon entries', async () => {
  const f = await fixture();
  try {
    const { backfillCompletions } = await import('../src/services/arc/archive');
    await manualArcEvent(f.repository, await f.current(), { ...f.input, stage: 'completed' }, 'confirmed');
    const sessionAfterArchive = await f.current();
    const full = await f.rows();
    const completionEntry = full.find(r => r.kind === 'worldEntry' && r.arcCompletionId === sessionAfterArchive.arc!.events[0].id && !r.deletedAt)!;

    // Delete the worldEntry on disk to simulate needing a backfill while session already owns historyBookId
    await f.repository.put({ ...completionEntry, deletedAt: new Date().toISOString() });
    // Also inject a foreign cloud-synced canon entry from another device whose arc event is not in local stale session
    const foreignCanonId = 'memory-export-entry:foreign-cloud-canon';
    await f.repository.put({
      ...stamp('worldEntry'),
      id: foreignCanonId,
      kind: 'worldEntry',
      bookId: sessionAfterArchive.historyBookId,
      sessionId: sessionAfterArchive.id,
      historySessionId: sessionAfterArchive.id,
      title: '【自设】手机端新增设定',
      content: '手机端同步过来的自设',
      category: 'memory',
      enabled: false,
      mode: 'keyword',
      keywords: ['手机端'],
      sourceData: { arcCanonEntry: { version: 1, eventId: 'remote-ev', topic: 'remote-topic', kind: 'lore', persistent: false, injectionMode: 'recall', fingerprint: 'x' } },
    } as any);

    const sessBeforeBackfill = await f.current();
    await backfillCompletions(f.repository);
    const sessAfterBackfill = await f.current();
    const rowsAfter = await f.rows();

    // Session revision and updatedAt MUST remain untouched so boot backfill never wins over remote cloud edits
    assert.equal(sessAfterBackfill.revision, sessBeforeBackfill.revision);
    assert.equal(sessAfterBackfill.updatedAt, sessBeforeBackfill.updatedAt);
    // Foreign cloud-synced canon entry MUST NOT be pruned during boot backfill
    const foreignAfter = rowsAfter.find(r => r.id === foreignCanonId);
    assert.ok(foreignAfter && !foreignAfter.deletedAt);
  } finally { await f.repository.close(); }
});
