import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArcEvent } from '../src/core/arc';
import { stamp, type Message, type Session, type Summary, type WorldBook, type WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import { arcProjection, emptyArc } from '../src/services/arc/state';
import { branchSession } from '../src/services/branches';
import { historyEntryValid, isRetrievedSummaryEntry, mergeWorldBookIntoMainMemory } from '../src/services/history-book';
import { createConversation } from '../src/services/memory/conversations';
import { readConversationEvidence } from '../src/services/memory/evidence-access';
import {
  commitFloorSummary,
  draftFloorSummary,
  inspectMemoryEntryEvidence,
  previewFloorRange,
  rollbackFloorSummary,
  suggestNextFloorRange,
} from '../src/services/memory/floor-summary';
import { createDefaultPreset } from '../src/services/preset';
import { prepareContext } from '../src/services/request-context';
import { exportSnapshot, parseSnapshot, restoreCopies } from '../src/services/snapshot';
import { selectBackup } from '../src/services/backup-selection';
import { effectiveWorldEntries } from '../src/services/world-books';
import { Workspace } from '../src/services/workspace';

function mockSummaryFetch(responses: Array<string | { summary: string; title: string; keywords?: string[]; dictionary?: Array<{ term: string; description: string }> }>) {
  let index = 0;
  const original = globalThis.fetch;
  globalThis.fetch = async () => {
    const item = responses[Math.min(index++, responses.length - 1)];
    const content = typeof item === 'string' ? item : JSON.stringify({ keywords: [], dictionary: [], ...item });
    return Response.json({ choices: [{ message: { content } }] });
  };
  return {
    get calls() { return index; },
    restore() { globalThis.fetch = original; },
  };
}

async function setupMainFixture() {
  const repository = new Repository(crypto.randomUUID());
  const workspace = new Workspace(repository);
  await repository.setSetting('modelConfig', { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'fake-summary' });
  await repository.setSetting('modelKey', 'fake-key', true);
  const actor = await workspace.character('林舟', '灯塔看守人');
  const session = await createConversation(repository, actor.id, '主线对话', '', { type: 'main' });
  return { repository, workspace, actor, session };
}

test('M2+M5: local preview, draft without writing, atomic commit with evidence refs, prompt dedup, and same-range redo', async () => {
  const { repository, workspace, actor, session } = await setupMainFixture();
  const mock = mockSummaryFetch([
    { summary: '两人约定明日带铜钥匙去灯塔调查。', title: '灯塔约定', keywords: ['灯塔', '铜钥匙'], dictionary: [{ term: '铜钥匙', description: '开启灯塔顶层的钥匙' }] },
    { summary: '两人确认明日携铜钥匙赴灯塔，并检查海图。', title: '灯塔约定修订', keywords: ['灯塔', '铜钥匙', '海图'], dictionary: [{ term: '海图', description: '标注暗礁的旧海图' }] },
  ]);
  try {
    const m1 = await workspace.message(session.id, '明天我们带着铜钥匙去灯塔调查吧。'.repeat(12), 'user');
    const m2 = await workspace.message(session.id, '好，我把铜钥匙和旧海图都收在抽屉里。'.repeat(12), 'assistant');
    const m3 = await workspace.message(session.id, '今晚先休息，天亮出发。'.repeat(12), 'user');

    const recordsBefore = await repository.list();
    const next = suggestNextFloorRange(recordsBefore, session.id, 2);
    assert.equal(next.hasMore, true);
    assert.equal(next.from, 1);
    assert.equal(next.to, 2);
    assert.equal(next.coveredCount, 0);
    assert.equal(next.uncoveredCount, 3);
    assert.equal(mock.calls, 0);

    const preview = previewFloorRange(recordsBefore, session.id, 1, 2);
    assert.equal(preview.canGenerate, true);
    assert.equal(preview.overlapKind, 'none');
    assert.equal(preview.targetBook.title, '[主线记忆] 林舟');
    assert.equal(preview.targetBook.exists, false);
    assert.equal(preview.evidenceReferences.length, 2);
    assert.deepEqual(preview.evidenceReferences.map(r => r.messageId), [m1.id, m2.id]);

    // Draft must NOT write anything to repository
    const draft1 = await draftFloorSummary(repository, session, 1, 2);
    assert.equal(mock.calls, 1);
    assert.deepEqual(await repository.list(), recordsBefore);

    // Commit writes Summary + WorldBook + WorldEntry + session link atomically
    const committed1 = await commitFloorSummary(repository, draft1);
    assert.equal(committed1.summary.historyStored, true);
    assert.equal(committed1.book.enabled, true);
    assert.equal(committed1.entry.bookId, committed1.book.id);
    assert.deepEqual(committed1.entry.historyRange, { from: 1, to: 2 });
    assert.equal(committed1.entry.memoryEvidence?.length, 2);
    assert.equal(committed1.entry.memoryEvidence![0].characterId, actor.id);
    assert.equal(committed1.entry.memoryEvidence![0].sessionId, session.id);
    assert.equal(committed1.entry.memoryEvidence![0].messageId, m1.id);
    assert.ok(committed1.entry.memoryEvidence![0].candidateId);
    assert.match(committed1.entry.memoryEvidence![0].contentVersion, /^sha256:/);

    // Prompt injects summary entry once and replaces early floors when keepRecent=1
    const afterCommit = await repository.list();
    const liveSession = afterCommit.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(liveSession.historyBookId, committed1.book.id);
    assert.ok(liveSession.worldBookIds?.includes(committed1.book.id));
    const keepOne = await workspace.save({ ...liveSession, summaryKeepRecent: 1 });
    const ctxRecords = await repository.list();
    const ctx = await prepareContext(repository, actor, keepOne, createDefaultPreset(), ctxRecords, [m1, m2, m3]);
    const joined = ctx.turns.map(t => t.text).join('\n');
    assert.equal(joined.split(committed1.summary.text).length - 1, 1);
    assert.ok(!ctx.turns.some(t => t.text === m1.text));
    assert.ok(ctx.turns.some(t => t.text === m3.text));

    // Next segment now suggests floor 3 only
    const next2 = suggestNextFloorRange(ctxRecords, session.id, 2);
    assert.equal(next2.from, 3);
    assert.equal(next2.to, 3);
    assert.equal(next2.coveredCount, 2);
    assert.equal(next2.uncoveredCount, 1);

    // Same-range redo reuses WorldEntry ID and Book ID, supersedes old summary, preserves raw messages
    const redoPreview = previewFloorRange(ctxRecords, session.id, 1, 2);
    assert.equal(redoPreview.overlapKind, 'exact');
    assert.equal(redoPreview.hasManualConflict, false);
    const draft2 = await draftFloorSummary(repository, keepOne, 1, 2);
    const committed2 = await commitFloorSummary(repository, draft2);
    assert.equal(committed2.book.id, committed1.book.id);
    assert.equal(committed2.entry.id, committed1.entry.id);
    assert.ok(committed2.summary.supersedes?.includes(committed1.summary.id));
    assert.equal(committed2.entry.content, '两人确认明日携铜钥匙赴灯塔，并检查海图。');
    assert.deepEqual(committed2.entry.memoryEvidence, committed1.entry.memoryEvidence);
    const finalRecords = await repository.list();
    assert.equal(finalRecords.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === committed1.book.id && !isRetrievedSummaryEntry(r)).length, 1);
    assert.equal(finalRecords.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === committed1.book.id && isRetrievedSummaryEntry(r)).length, 1);

    // Rollback to superseded summary committed1 -> restores content & retires committed2
    const rolledBack = await rollbackFloorSummary(repository, keepOne.id, committed1.summary.id);
    assert.equal(rolledBack.summary.id, committed1.summary.id);
    assert.equal(rolledBack.entry.id, committed1.entry.id);
    assert.equal(rolledBack.entry.content, '两人约定明日带铜钥匙去灯塔调查。');
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('M2: partial overlap prompts expansion, manual edit conflict blocks silent overwrite, and commit-time changes reject', async () => {
  const { repository, workspace, session } = await setupMainFixture();
  const mock = mockSummaryFetch([
    { summary: '前两楼约定去灯塔。', title: '第一段' },
    { summary: '前三楼完整约定并准备出发。', title: '完整三楼' },
    { summary: '尝试覆盖人工修改。', title: '覆盖测试' },
    { summary: '草稿期间原文变更测试。', title: '源变更测试' },
    { summary: '草稿期间目标条目变更测试。', title: '目标变更测试' },
  ]);
  try {
    const m1 = await workspace.message(session.id, '第一楼灯塔内容。'.repeat(12), 'user');
    await workspace.message(session.id, '第二楼钥匙内容。'.repeat(12), 'assistant');
    await workspace.message(session.id, '第三楼出发内容。'.repeat(12), 'user');

    const d1 = await draftFloorSummary(repository, session, 1, 2);
    const c1 = await commitFloorSummary(repository, d1);

    // Partial overlap [2, 3] suggests expanding to [1, 3] and blocks draft by default
    const partial = previewFloorRange(await repository.list(), session.id, 2, 3);
    assert.equal(partial.overlapKind, 'partial');
    assert.deepEqual(partial.suggestedRange, { from: 1, to: 3 });
    await assert.rejects(() => draftFloorSummary(repository, session, 2, 3), /部分重叠/);

    // Adopting suggested range [1, 3] succeeds and replaces [1, 2] cleanly
    const dExpanded = await draftFloorSummary(repository, session, 1, 3);
    const cExpanded = await commitFloorSummary(repository, dExpanded);
    assert.deepEqual(cExpanded.entry.historyRange, { from: 1, to: 3 });
    const afterExpand = await repository.list();
    const activeEntries = afterExpand.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === c1.book.id && !isRetrievedSummaryEntry(r));
    assert.equal(activeEntries.length, 1);
    assert.equal(activeEntries[0].id, cExpanded.entry.id);

    // Manual edit conflict blocks silent overwrite, succeeds only with explicit confirmation
    await workspace.save({ ...activeEntries[0], content: '用户手工补充的灯塔笔记' });
    const conflictPreview = previewFloorRange(await repository.list(), session.id, 1, 3);
    assert.equal(conflictPreview.hasManualConflict, true);
    const dManual = await draftFloorSummary(repository, session, 1, 3);
    assert.equal(dManual.hasManualConflict, true);
    const beforeReject = await repository.list();
    await assert.rejects(() => commitFloorSummary(repository, dManual), /人工修改/);
    assert.deepEqual(await repository.list(), beforeReject);

    const cForced = await commitFloorSummary(repository, dManual, { forceOverwriteManual: true });
    assert.equal(cForced.entry.content, '尝试覆盖人工修改。');

    // Concurrent target entry change during draft blocks commit
    const dTargetRace = await draftFloorSummary(repository, session, 1, 3);
    const latestEntry = (await repository.list()).find((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === cForced.entry.id)!;
    await workspace.save({ ...latestEntry, content: '另一个窗口刚修改过' });
    await assert.rejects(() => commitFloorSummary(repository, dTargetRace), /目标记忆书条目在草稿期间已变化/);

    // Source message edited during draft blocks commit
    const dSourceRace = await draftFloorSummary(repository, session, 1, 3);
    await workspace.editMessage(m1, '第一楼被编辑了');
    await assert.rejects(() => commitFloorSummary(repository, dSourceRace), /原文已编辑/);
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('M5+Arc (A11): same-source redo keeps Arc valid; edit/candidate-switch/delete invalidate entry & pause Arc; branch isolation & restore remap', async () => {
  const { repository, workspace, actor, session } = await setupMainFixture();
  const mock = mockSummaryFetch([
    { summary: '林舟决定不再逃避，承诺明日修好灯塔。', title: '初始决心' },
    { summary: '同源重总结：林舟立誓明日修缮灯塔。', title: '重总结决心' },
  ]);
  try {
    const m1 = await workspace.message(session.id, '你真的决定留下来修灯塔吗？'.repeat(10), 'user');
    const m2 = await workspace.message(session.id, '我决定了，这次不再逃避，明天一定修好灯塔。'.repeat(10), 'assistant');

    // Attach an applied ArcEvent citing m2 via readConversationEvidence
    const evidence = readConversationEvidence(await repository.list(), { characterId: actor.id, sessionId: session.id });
    const m2Row = evidence.find(row => row.reference.messageId === m2.id)!;
    const arcEvent: ArcEvent = {
      id: 'arc-evt-1',
      key: 'responsibility:1',
      topic: '责任感',
      title: '决定承担修缮灯塔责任',
      state: '愿意留下来面对问题',
      behavior: '主动承诺修好灯塔',
      stage: 'decision',
      author: 'system',
      status: 'applied',
      sequence: m2Row.reference.storySequence,
      createdAt: new Date().toISOString(),
      sources: [{ ...m2Row.reference, text: m2Row.text, quote: '不再逃避' }],
    };
    const withArc = await workspace.save({ ...session, arc: { ...emptyArc(), enabled: true, events: [arcEvent] } });

    // Commit summary 1 and redo same-source summary 2 -> Arc MUST stay valid
    const c1 = await commitFloorSummary(repository, await draftFloorSummary(repository, withArc, 1, 2));
    const c2 = await commitFloorSummary(repository, await draftFloorSummary(repository, withArc, 1, 2));
    const recordsAfterRedo = await repository.list();
    const liveWithArc = recordsAfterRedo.find((r): r is Session => r.kind === 'session' && r.id === withArc.id)!;
    const projAfterRedo = arcProjection(recordsAfterRedo, liveWithArc);
    assert.equal(projAfterRedo.valid.has(arcEvent.id), true);
    assert.equal(projAfterRedo.issues.size, 0);
    assert.equal(historyEntryValid(c2.entry, recordsAfterRedo), true);
    assert.equal(inspectMemoryEntryEvidence(recordsAfterRedo, c2.entry).status, 'unchanged');

    // Cross-branch isolation: branch at m1 cannot see mainline m2 or later messages
    const branch = await branchSession(repository, liveWithArc, m1.id, '灯塔小剧场');
    await workspace.message(liveWithArc.id, '主线后续秘密剧情，小剧场不可见。'.repeat(10), 'user');
    const branchRecords = await repository.list();
    const branchPreview = previewFloorRange(branchRecords, branch.id, 1, 1);
    assert.equal(branchPreview.canGenerate, true);
    assert.ok(branchPreview.targetBook.title.includes('[小剧场记忆]'));
    assert.notEqual(branchPreview.targetBook.id, c1.book.id);
    assert.ok(!branchPreview.evidenceReferences.some(ref => ref.messageId === m2.id));

    // Backup/restore remaps memoryEvidence and stays idempotent
    const snap = parseSnapshot(await exportSnapshot(repository));
    const restored = restoreCopies(snap, []);
    const restoredEntry = restored.records.find((r): r is WorldEntry => r.kind === 'worldEntry' && !!r.memoryEvidence?.length)!;
    const restoredSession = restored.records.find((r): r is Session => r.kind === 'session' && r.id === restoredEntry.historySessionId)!;
    assert.equal(restoredEntry.memoryEvidence![0].sessionId, restoredSession.id);
    assert.equal(restoredEntry.memoryEvidence![0].characterId, restoredSession.characterId);
    assert.ok(restored.records.some(r => r.kind === 'message' && r.id === restoredEntry.memoryEvidence![0].messageId));
    assert.equal(restoreCopies(snap, restored.records).records.length, 0);

    // Switch reply candidate on m2 (even with identical text!) -> entry invalid & Arc paused
    const liveM2 = (await repository.list()).find((r): r is Message => r.kind === 'message' && r.id === m2.id)!;
    await workspace.save({ ...liveM2, replyIdentity: { version: 1, candidateId: 'alt-candidate-2', variant: 1 } });
    const afterCandidate = await repository.list();
    assert.equal(historyEntryValid(c2.entry, afterCandidate), false);
    const candInspect = inspectMemoryEntryEvidence(afterCandidate, c2.entry);
    assert.equal(candInspect.status, 'changed');
    assert.equal(candInspect.details.find(d => d.reference.messageId === m2.id)?.change, 'candidate-changed');
    const projAfterCand = arcProjection(afterCandidate, afterCandidate.find((r): r is Session => r.kind === 'session' && r.id === withArc.id)!);
    assert.equal(projAfterCand.valid.has(arcEvent.id), false);
    assert.ok(projAfterCand.issues.has(arcEvent.id));

    // Deleting m1 -> inspect reports 'deleted'
    await workspace.deleteMessage(m1);
    const afterDelete = await repository.list();
    assert.equal(inspectMemoryEntryEvidence(afterDelete, c2.entry).details.find(d => d.reference.messageId === m1.id)?.change, 'deleted');
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('P0-1/P0-2/P0-3 & P1 regressions: branch/deleted-session isolation, unsaved profile, stale entry cleanup, merge gap, and snapshot validation', async () => {
  const { repository, workspace, actor, session } = await setupMainFixture();
  const mock = mockSummaryFetch([
    { summary: '主线前两楼摘要。', title: '前两楼' },
    { summary: '扩大范围重写前三楼，清理失效旧条目。', title: '前三楼完整' },
    { summary: '自定义连接生成的摘要。', title: '自定义连接' },
  ]);
  try {
    const m1 = await workspace.message(session.id, '第一楼初始内容。'.repeat(12), 'user');
    await workspace.message(session.id, '第二楼初始内容。'.repeat(12), 'assistant');
    await workspace.message(session.id, '第三楼补充内容。'.repeat(12), 'user');
    await workspace.message(session.id, '第四楼后续内容。'.repeat(12), 'assistant');

    // Commit [1, 2]
    const c1 = await commitFloorSummary(repository, await draftFloorSummary(repository, session, 1, 2));

    // P0-1: Theatre branch manually bound to mainline book MUST NOT read mainline entries
    const theatre = await createConversation(repository, actor.id, '独立小剧场', '', { type: 'theatre' });
    const boundTheatre = await workspace.save({ ...theatre, worldBookIds: [c1.book.id] });
    assert.equal(effectiveWorldEntries(await repository.list(), boundTheatre).some(e => e.id === c1.entry.id), false);

    // P0-1: Legacy unclassified session bound to mainline book MUST NOT read mainline entries
    const legacy = await workspace.session(actor.id, '旧未分类会话', '');
    const boundLegacy = await workspace.save({ ...legacy, worldBookIds: [c1.book.id] });
    assert.equal(effectiveWorldEntries(await repository.list(), boundLegacy).some(e => e.id === c1.entry.id), false);

    // P1: merge:true with uncovered gap (floor 3 uncovered, merging [1,2] with [4,4]) MUST reject
    await assert.rejects(() => draftFloorSummary(repository, session, 4, 4, { merge: true }), /未覆盖的中间楼层/);

    // P0-3: Edit m1 so [1, 2] becomes invalid, then summarize [1, 3] -> old invalid [1, 2] entry MUST be soft-deleted
    await workspace.editMessage(m1, '第一楼已修改后的完整内容。'.repeat(12));
    assert.equal(historyEntryValid(c1.entry, await repository.list()), false);
    const dExpanded = await draftFloorSummary(repository, session, 1, 3);
    assert.ok(dExpanded.supersedes.includes(c1.summary.id));
    const cExpanded = await commitFloorSummary(repository, dExpanded);
    const liveEntries = (await repository.list()).filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === c1.book.id && !isRetrievedSummaryEntry(r));
    assert.equal(liveEntries.length, 1);
    assert.equal(liveEntries[0].id, cExpanded.entry.id);

    // P0-2: central summary assignment overrides a stale session profile
    await repository.setSetting('modelProfiles', [
      { id: 'prof-custom', name: '独立总结模型', config: { kind: 'openai', baseUrl: 'https://custom.test/v1', model: 'custom-summary-model' } },
    ]);
    await repository.setSetting('profile:prof-custom', 'custom-key', true);
    await repository.setSetting('globalRoleProfiles',{summaryProfileId:'prof-custom'});
    const draftCustom = await draftFloorSummary(repository, { ...session, summaryProfileId: 'obsolete' }, 4, 4);
    assert.equal(draftCustom.model, 'custom-summary-model');

    // P1: parseSnapshot rejects malformed memoryEvidence
    const snap = parseSnapshot(await exportSnapshot(repository));
    const badSnap = structuredClone(snap);
    const badEntry = badSnap.records.find((r): r is WorldEntry => r.kind === 'worldEntry' && !!r.memoryEvidence?.length)!;
    (badEntry.memoryEvidence as any)[0].storySequence = -1;
    assert.throws(() => parseSnapshot(badSnap), /世界书来源引用格式无效/);

    // P1: Full backup restore remaps memoryEvidence and stays idempotent on second restore
    const firstRestore = restoreCopies(snap, []);
    const secondRestore = restoreCopies(snap, firstRestore.records);
    assert.equal(secondRestore.records.length, 0);
    // Partial world-only backup restores cleanly without throwing
    const worldOnly = selectBackup(snap, ['world']).snapshot;
    assert.ok(restoreCopies(worldOnly, []).records.some(r => r.kind === 'worldEntry'));

    // P0-1: Deleting mainline session invalidates memoryEvidence entries
    const liveMain = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    await workspace.save({ ...liveMain, deletedAt: new Date().toISOString() });
    assert.equal(historyEntryValid(cExpanded.entry, await repository.list()), false);
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('P0-2 & P1 regressions: deleting early floor does not false-block later commit, and theatre entry cannot leak into mainline via worldIds', async () => {
  const { repository, workspace, actor, session } = await setupMainFixture();
  const mock = mockSummaryFetch([
    { summary: '第2至3楼摘要。', title: '中段' },
    { summary: '删楼后新第3楼摘要。', title: '后段' },
    { summary: '小剧场独立摘要。', title: '小剧场段' },
  ]);
  try {
    const m1 = await workspace.message(session.id, '一楼将被删除。'.repeat(12), 'user');
    await workspace.message(session.id, '二楼保留内容。'.repeat(12), 'assistant');
    await workspace.message(session.id, '三楼保留内容。'.repeat(12), 'user');
    await workspace.message(session.id, '四楼后续内容。'.repeat(12), 'assistant');

    // Summarize [2, 3] first
    const cMid = await commitFloorSummary(repository, await draftFloorSummary(repository, session, 2, 3));
    assert.deepEqual(cMid.entry.historyRange, { from: 2, to: 3 });

    // Delete floor 1 -> cMid's live range shifts to [1, 2], and old floor 4 is now floor 3!
    await workspace.deleteMessage(m1);
    const next = suggestNextFloorRange(await repository.list(), session.id, 2);
    assert.equal(next.from, 3);
    assert.equal(next.to, 3);

    // Committing [3, 3] MUST NOT be falsely blocked by cMid's static historyRange { from: 2, to: 3 }
    const dAfterDelete = await draftFloorSummary(repository, session, 3, 3);
    const cAfterDelete = await commitFloorSummary(repository, dAfterDelete);
    assert.deepEqual(cAfterDelete.entry.historyRange, { from: 3, to: 3 });

    // P1: Theatre memoryEvidence entry manually linked to mainline via worldIds MUST NOT leak into mainline
    const theatre = await createConversation(repository, actor.id, '独立小剧场', '', { type: 'theatre' });
    await workspace.message(theatre.id, '小剧场专属秘密。'.repeat(12), 'user');
    const cTheatre = await commitFloorSummary(repository, await draftFloorSummary(repository, theatre, 1, 1));
    const liveMain = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const mainWithWorldId = await workspace.save({ ...liveMain, worldIds: [cTheatre.entry.id] });
    assert.equal(effectiveWorldEntries(await repository.list(), mainWithWorldId).some(e => e.id === cTheatre.entry.id), false);
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('P0-1 final regression: deleting floors prevents static historyRange collision overwrite, reuses live-range entry ID, and guards floor shift during draft', async () => {
  const { repository, workspace, session } = await setupMainFixture();
  const mock = mockSummaryFetch([
    { summary: '原3至4楼（m3, m4）摘要。', title: '原3-4' },
    { summary: '新3至4楼（m5, m6）摘要。', title: '新3-4' },
    { summary: '重做现1至2楼（m3, m4）摘要。', title: '重做1-2' },
    { summary: '草稿期间删楼位移测试。', title: '位移测试' },
  ]);
  try {
    const m1 = await workspace.message(session.id, '一楼将删。'.repeat(12), 'user');
    const m2 = await workspace.message(session.id, '二楼将删。'.repeat(12), 'assistant');
    const m3 = await workspace.message(session.id, '三楼核心剧情。'.repeat(12), 'user');
    const m4 = await workspace.message(session.id, '四楼核心剧情。'.repeat(12), 'assistant');

    // Summarize [3, 4] -> m3, m4 (static historyRange { from: 3, to: 4 })
    const cOrig = await commitFloorSummary(repository, await draftFloorSummary(repository, session, 3, 4));
    assert.deepEqual(cOrig.entry.historyRange, { from: 3, to: 4 });

    // Delete m1, m2 and add m5, m6 -> live floors: m3(1), m4(2), m5(3), m6(4)
    await workspace.deleteMessage(m1);
    await workspace.deleteMessage(m2);
    await workspace.message(session.id, '五楼新剧情。'.repeat(12), 'user');
    await workspace.message(session.id, '六楼新剧情。'.repeat(12), 'assistant');

    // Summarizing live [3, 4] (m5, m6) MUST NOT overwrite cOrig (m3, m4)!
    const cNew34 = await commitFloorSummary(repository, await draftFloorSummary(repository, session, 3, 4));
    assert.notEqual(cNew34.entry.id, cOrig.entry.id);
    const liveEntries = (await repository.list()).filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === cOrig.book.id && !isRetrievedSummaryEntry(r));
    assert.equal(liveEntries.length, 2);
    assert.equal(liveEntries.find(e => e.id === cOrig.entry.id)?.content, '原3至4楼（m3, m4）摘要。');

    // Redoing live [1, 2] (m3, m4) MUST reuse cOrig.entry.id!
    const cRedo12 = await commitFloorSummary(repository, await draftFloorSummary(repository, session, 1, 2));
    assert.equal(cRedo12.entry.id, cOrig.entry.id);
    assert.equal(cRedo12.entry.content, '重做现1至2楼（m3, m4）摘要。');

    // Deleting an earlier floor while a draft is open MUST reject commit due to floor shift
    const dShift = await draftFloorSummary(repository, session, 3, 4);
    await workspace.deleteMessage(m3);
    await assert.rejects(() => commitFloorSummary(repository, dShift), /楼层顺序已变化/);
    void m4;
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('Memory safe desensitization: injects desensitize prompt and scrubs built-in + custom high-risk terms from summary, title, keywords and dictionary', async () => {
  const { repository, workspace, session } = await setupMainFixture();
  const originalFetch = globalThis.fetch;
  try {
    await workspace.message(session.id, '地下室里漫长的亲密互动剧情原文。'.repeat(15), 'user');
    await workspace.message(session.id, 'Shane 确认了银戒指誓约与安全边界。'.repeat(15), 'assistant');

    const withCustom = await workspace.save({
      ...session,
      memorySafeDesensitize: true,
      memoryDesensitizeRules: '特制危词=安全叙事词\n高潮=情动巅峰',
    });

    let capturedPrompt = '';
    globalThis.fetch = async (_url, init) => {
      capturedPrompt = String(init?.body ?? '');
      return Response.json({
        choices: [{
          message: {
            content: JSON.stringify({
              summary: '在地下室进行了性交与自渎互动，经历高潮与失禁后触发特制危词，双方确认了银戒誓约。',
              title: '地下室高潮与失禁节点',
              keywords: ['地下室', '自渎', '特制危词', '银戒誓约'],
              dictionary: [{ term: '特制危词', description: '伴随肉棒与爱液的描写' }],
            }),
          },
        }],
      });
    };

    const draft = await draftFloorSummary(repository, withCustom, 1, 2);
    assert.ok(capturedPrompt.includes('记忆安全脱敏规则'), 'Summary request must include safe desensitization instruction');
    assert.ok(!draft.text.includes('性交') && draft.text.includes('亲密交融'));
    assert.ok(!draft.text.includes('自渎') && draft.text.includes('自我抚慰'));
    assert.ok(!draft.text.includes('失禁') && draft.text.includes('生理失控反应'));
    assert.ok(!draft.text.includes('特制危词') && draft.text.includes('安全叙事词'));
    assert.equal(draft.memoryIndex.title, '地下室情动巅峰与生理失控反应节点');
    assert.deepEqual(draft.memoryIndex.keywords, ['地下室', '自我抚慰', '安全叙事词', '银戒誓约']);
    assert.equal(draft.memoryIndex.dictionary[0].term, '安全叙事词');
    assert.equal(draft.memoryIndex.dictionary[0].description, '伴随私密部位与湿润反应的描写');
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('Resurrecting soft-deleted floor summary & retrieved-summary-injection keeps revision and succeeds', async () => {
  const { repository, workspace, session } = await setupMainFixture();
  const mock = mockSummaryFetch([
    { summary: '第一次第1至2楼摘要。', title: '首次' },
    { summary: '删除后重做第1至2楼摘要。', title: '重做' },
  ]);
  try {
    await workspace.message(session.id, '一楼剧情正文。'.repeat(12), 'user');
    await workspace.message(session.id, '二楼剧情正文。'.repeat(12), 'assistant');

    const first = await commitFloorSummary(repository, await draftFloorSummary(repository, session, 1, 2));
    // Simulate legacy bug state: soft-delete BOTH the summary/entry AND the retrieved-summary-injection entry
    const time = new Date().toISOString();
    await repository.command(current => current
      .filter(r => r.id === first.summary.id || (r.kind === 'worldEntry' && r.bookId === first.book.id))
      .map(r => ({ ...r, deletedAt: time })));

    // Redoing exact same [1, 2] range MUST resurrect both entries cleanly without "资料已变化，请刷新后重试"
    const second = await commitFloorSummary(repository, await draftFloorSummary(repository, session, 1, 2));
    assert.equal(second.entry.id, first.entry.id);
    assert.equal(second.entry.deletedAt, null);
    assert.equal(second.entry.content, '删除后重做第1至2楼摘要。');
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('mergeWorldBookIntoMainMemory skips empty/macro placeholders, desensitizes chapters, and feeds 检索总结注入', async () => {
  const { repository, workspace, actor, session } = await setupMainFixture();
  try {
    const extBook: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: 'Shane-旧记忆导出', enabled: true, binding: 'manual' };
    const eEmpty: WorldEntry = { ...stamp('worldEntry'), kind: 'worldEntry', bookId: extBook.id, title: '[ANIMA_Chat_History_Container]', content: '', category: 'setting', enabled: true, mode: 'always' };
    const eMacro: WorldEntry = { ...stamp('worldEntry'), kind: 'worldEntry', bookId: extBook.id, title: '[anima_status]', content: '【当前状态信息】\n{{ANIMA_BASE_STATUS}}', category: 'setting', enabled: true, mode: 'always' };
    const eChap0: WorldEntry = { ...stamp('worldEntry'), kind: 'worldEntry', bookId: extBook.id, title: 'chapter_0', content: 'Rosa在星落谷地酒吧请Shane喝精酿啤酒，经历高潮般的感动。', category: 'setting', enabled: false, mode: 'always', priority: 100 };
    await repository.putMany([extBook, eEmpty, eMacro, eChap0]);

    const res = await mergeWorldBookIntoMainMemory(repository, extBook.id, session.id);
    assert.equal(res.mergedCount, 1);
    assert.equal(res.skippedCount, 2);

    const recs = await repository.list();
    const liveSess = recs.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const mergedEntry = recs.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.bookId === liveSess.historyBookId && r.title === 'chapter_0')!;
    assert.ok(mergedEntry);
    assert.equal(mergedEntry.category, 'memory');
    assert.equal(mergedEntry.enabled, false);
    assert.ok(!mergedEntry.content.includes('高潮') && mergedEntry.content.includes('生理巅峰'));

    // prepareContext should dynamically retrieve chapter_0 into 检索总结注入 when queried
    const ctx = await prepareContext(repository, actor, liveSess, createDefaultPreset(), recs, [{ role: 'user', text: '还记得星落谷地酒吧和精酿啤酒吗？' }]);
    const injected = ctx.turns.map(t => t.text).join('\n');
    assert.ok(injected.includes('检索总结注入'));
    assert.ok(injected.includes('星落谷地酒吧'));
  } finally {
    await repository.close();
  }
});
