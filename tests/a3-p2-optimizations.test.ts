import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { stamp, type Message, type RecordEntity, type Session, type WorldBook, type WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { createConversation } from '../src/services/memory/conversations';
import { buildConversationBase } from '../src/services/conversation-base';
import { evidenceChecker, readConversationEvidence } from '../src/services/memory/evidence-access';
import { effectiveWorldEntries } from '../src/services/world-books';
import { arcProjection, recalledArcCandidates } from '../src/services/arc/state';
import { recallCanonAndSpecialMemories } from '../src/services/arc/recall';
import { injectionRegistry } from '../src/services/memory/injection';
import { commitFloorSummary, draftFloorSummary, inspectMemoryEntryEvidence } from '../src/services/memory/floor-summary';
import { fallbackSha256 } from '../src/services/chunk-transfer';
import { defaultRag } from '../src/services/rag';
import type { ArcEvent } from '../src/core/arc';

test('A3 P2: recallCanonAndSpecialMemories shares read-frame EvidenceChecker with world books and arc projection', () => {
  const actor = { ...stamp('character'), kind: 'character' as const, id: 'char-a', name: '林渊', description: '' };
  const main: Session = {
    ...stamp('session'),
    kind: 'session',
    id: 'main-a',
    characterId: actor.id,
    title: '主线',
    background: '',
    conversationType: 'main',
    mainlineEpoch: 2,
    worldBookIds: ['book-a'],
  };
  const otherMain: Session = {
    ...stamp('session'),
    kind: 'session',
    id: 'main-b',
    characterId: 'char-b',
    title: '其他角色',
    background: '',
    conversationType: 'main',
    mainlineEpoch: 1,
  };
  const futureMain: Session = {
    ...stamp('session'),
    kind: 'session',
    id: 'main-future',
    characterId: actor.id,
    title: '未来主线',
    background: '',
    conversationType: 'main',
    mainlineEpoch: 99,
  };
  const messages: Message[] = Array.from({ length: 6 }, (_, i) => ({
    ...stamp('message'),
    kind: 'message',
    id: 'm-' + i,
    sessionId: main.id,
    role: i % 2 ? 'assistant' : 'user',
    text: `第 ${i + 1} 轮灯塔守望记录`,
    storySequence: i + 1,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(),
  }));
  const book: WorldBook = {
    ...stamp('worldBook'),
    kind: 'worldBook',
    id: 'book-a',
    title: '主线记忆书',
    binding: 'manual',
    enabled: true,
    historyForSessionId: main.id,
  };
  const childSeed: Session = {
    ...stamp('session'),
    kind: 'session',
    id: 'branch-a',
    characterId: actor.id,
    title: '分支小剧场',
    background: '',
    branchOf: main.id,
    branchAt: 'm-5',
    worldBookIds: ['book-a'],
  };
  const baseRecords: RecordEntity[] = [actor, main, otherMain, futureMain, book, ...messages];
  const builtBranch = buildConversationBase(baseRecords, main, childSeed, { atMessageId: 'm-5' }, 'transcript');
  const records: RecordEntity[] = [...baseRecords, ...builtBranch.records];
  const branch = { ...records.find((r): r is Session => r.kind === 'session' && r.id === childSeed.id)!, worldBookIds: ['book-a'] };
  const branchRecords = records.map(r => (r.id === branch.id ? branch : r));
  const evidence = readConversationEvidence(branchRecords, { characterId: actor.id, sessionId: branch.id });
  const mainEvidence = readConversationEvidence(branchRecords, { characterId: actor.id, sessionId: main.id });
  assert.ok(evidence.length >= 3, 'expected at least 3 evidence rows from branched session');

  // Valid entry in current theatre branch
  const validEntry: WorldEntry = {
    ...stamp('worldEntry'),
    kind: 'worldEntry',
    id: 'entry-valid',
    bookId: book.id,
    title: '灯塔记录',
    content: '灯塔守望有效条目',
    category: 'memory',
    enabled: true,
    mode: 'keyword',
    keywords: ['灯塔'],
    historySessionId: branch.id,
    memoryEvidence: evidence.slice(0, 3).map(e => e.reference),
  };

  // Cross-character / cross-branch / future-epoch entries that MUST be rejected BEFORE historyEntryValid
  const crossCharEntry: WorldEntry = {
    ...validEntry,
    id: 'entry-cross-char',
    memoryEvidence: [{ ...mainEvidence[0].reference, characterId: 'char-b' }],
  };
  const futureEpochEntry: WorldEntry = {
    ...validEntry,
    id: 'entry-future-epoch',
    historySessionId: main.id,
    memoryEvidence: [{ ...mainEvidence[0].reference, sessionId: futureMain.id }],
  };
  const crossBranchEntry: WorldEntry = {
    ...validEntry,
    id: 'entry-cross-branch',
    historySessionId: main.id,
    memoryEvidence: [{ ...mainEvidence[0].reference, sessionId: otherMain.id }],
  };

  const event: ArcEvent = {
    id: 'arc-1',
    key: 'lighthouse-goal',
    title: '守望灯塔',
    createdAt: '2026-11-29T00:00:00.000Z',
    topic: 'goal',
    status: 'applied',
    author: 'user',
    sequence: 6,
    state: '持续推进',
    behavior: '保持灯塔信号',
    stage: 'practice',
    sources: evidence.slice(0, 2).map(e => ({ ...e.reference, text: e.text, quote: '灯塔' })),
  };
  const sessionWithArc: Session = {
    ...branch,
    arc: { version: 1, enabled: true, review: true, every: 1, maxCalls: 100, rules: [], events: [event], processed: [], calls: 0 },
  };

  const baseWithArc = branchRecords.map(r => (r.id === branch.id ? sessionWithArc : r));

  // 1. Test hoisted pre-check on cross-character / cross-branch / future-epoch entries on main session (0 evidence checks!)
  const onlyBadRecords: RecordEntity[] = [...baseWithArc, crossCharEntry, futureEpochEntry, crossBranchEntry];
  const badChecker = evidenceChecker(onlyBadRecords);
  assert.deepEqual(effectiveWorldEntries(onlyBadRecords, main, badChecker), []);
  assert.equal(badChecker.stats.checks, 0, 'cross-branch/cross-char/future-epoch entries must be hoisted before historyEntryValid');
  assert.equal(badChecker.stats.graphBuilds, 0);

  // 2. Test single read-frame checker shared across effectiveWorldEntries + arcProjection + recalledArcCandidates + recallCanonAndSpecialMemories
  const fullRecords: RecordEntity[] = [...baseWithArc, validEntry, crossCharEntry, futureEpochEntry, crossBranchEntry];
  const shared = evidenceChecker(fullRecords);
  const worldHits = effectiveWorldEntries(fullRecords, sessionWithArc, shared);
  assert.deepEqual(worldHits.map(e => e.id), ['entry-valid']);
  arcProjection(fullRecords, sessionWithArc, Infinity, undefined, shared);
  recalledArcCandidates(fullRecords, sessionWithArc, shared);
  recallCanonAndSpecialMemories({
    records: fullRecords,
    session: sessionWithArc,
    messages,
    recentTurns: [{ text: '灯塔守望' }],
    ragItems: [],
    selectedWorldIds: new Set<string>(),
    registry: injectionRegistry(),
    sourceFor: () => undefined,
    checker: shared,
  });
  assert.equal(shared.stats.graphBuilds, 1, 'all four consumers must share exactly one branch graph build');
  assert.equal(shared.stats.baseChecks, 1);

  // 3. Stale read-frame checker is rejected
  const mutatedRecords = [...fullRecords];
  assert.throws(
    () =>
      recallCanonAndSpecialMemories({
        records: mutatedRecords,
        session: sessionWithArc,
        messages,
        recentTurns: [{ text: '灯塔' }],
        ragItems: [],
        selectedWorldIds: new Set<string>(),
        registry: injectionRegistry(),
        sourceFor: () => undefined,
        checker: shared,
      }),
    /不属于当前读帧/,
  );
});

test('A3 P2: floor-summary commitFloorSummary and inspectMemoryEntryEvidence validate multi-floor evidence in one read frame', async () => {
  const repository = new Repository(crypto.randomUUID());
  const originalFetch = globalThis.fetch;
  try {
    const workspace = new Workspace(repository);
    const actor = await workspace.character('沈知', '档案员');
    const session = await createConversation(repository, actor.id, '主线', '钟楼', { type: 'main' });
    await repository.setSetting('ragConfig', { ...defaultRag, enabled: false });
    await repository.setSetting('modelConfig', { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'synthetic' });

    for (let i = 0; i < 6; i++) {
      await workspace.message(session.id, `钟楼第 ${i + 1} 段线索记录`, i % 2 ? 'assistant' : 'user');
    }

    globalThis.fetch = async () =>
      Response.json({
        choices: [{ message: { content: JSON.stringify({ summary: '钟楼前六楼关键线索已整理。', title: '钟楼初探', keywords: ['钟楼', '线索'], dictionary: [] }) } }],
      });

    const records = await repository.list();
    const live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const draft = await draftFloorSummary(repository, live, 1, 6, {
      merge: false,
      fallback: { config: { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'synthetic' }, key: 'synthetic-key' },
    });
    assert.equal(draft.evidenceReferences.length, 6);

    const committed = await commitFloorSummary(repository, draft);
    const savedRecords = await repository.list();
    const inspection = inspectMemoryEntryEvidence(savedRecords, committed.entry);
    assert.equal(inspection.status, 'unchanged');
    assert.equal(inspection.details.length, 6);

    // Edit one source message -> inspectMemoryEntryEvidence detects 'changed'
    const firstMsg = savedRecords.find((r): r is Message => r.kind === 'message' && r.sessionId === session.id)!;
    await workspace.save({ ...firstMsg, text: '被篡改的钟楼记录' });
    const afterEdit = await repository.list();
    const changedInspection = inspectMemoryEntryEvidence(afterEdit, committed.entry);
    assert.equal(changedInspection.status, 'changed');
    assert.ok(changedInspection.details.some(d => d.change === 'edited'));
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('A3 P2: fallbackSha256 hoisted SHA256_K and unsigned bit-length math match Node crypto across boundaries', () => {
  const sizes = [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128, 4096, 131072];
  for (const size of sizes) {
    const buf = new Uint8Array(size);
    for (let i = 0; i < size; i++) buf[i] = (i * 31 + 17) & 0xff;
    const expected = createHash('sha256').update(buf).digest('hex');
    assert.equal(fallbackSha256(buf.buffer), expected, `mismatch at size=${size}`);
  }
  // Ensure child branch isolation fixture compiles and matches as well
  const actor = { ...stamp('character'), kind: 'character' as const, id: 'c1', name: 'A', description: '' };
  const parent: Session = { ...stamp('session'), kind: 'session', id: 's1', characterId: 'c1', title: 'P', background: '', conversationType: 'main' };
  const msg: Message = { ...stamp('message'), kind: 'message', id: 'm1', sessionId: 's1', role: 'user', text: 'hello', storySequence: 1 };
  const child: Session = { ...stamp('session'), kind: 'session', id: 's2', characterId: 'c1', title: 'C', background: '', branchOf: 's1', branchAt: 'm1' };
  const built = buildConversationBase([actor, parent, msg], parent, child, { atMessageId: 'm1' }, 'evidence');
  assert.ok(built.records.length > 0);
});
