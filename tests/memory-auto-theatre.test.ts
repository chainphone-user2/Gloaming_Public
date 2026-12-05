import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Session, WorldBook, WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import { maybeSummarize } from '../src/services/auto-summary';
import { branchSession } from '../src/services/branches';
import { sessionMessages } from '../src/services/continuity';
import { historyEntryValid, isRetrievedSummaryEntry } from '../src/services/history-book';
import { createConversation } from '../src/services/memory/conversations';
import { commitFloorSummary, draftFloorSummary, inspectMemoryEntryEvidence } from '../src/services/memory/floor-summary';
import { createDefaultPreset } from '../src/services/preset';
import { prepareContext } from '../src/services/request-context';
import { exportSnapshot, parseSnapshot, restoreCopies } from '../src/services/snapshot';
import { effectiveWorldEntries } from '../src/services/world-books';
import { Workspace } from '../src/services/workspace';

async function setupM4Fixture() {
  const repository = new Repository(crypto.randomUUID());
  const workspace = new Workspace(repository);
  const config = { kind: 'openai' as const, baseUrl: 'https://example.test/v1', model: 'fake-auto' };
  await repository.setSetting('modelConfig', config);
  await repository.setSetting('modelKey', 'fake-key', true);
  const actor = await workspace.character('顾沉', '档案馆长');
  return { repository, workspace, actor, config };
}

test('M4: defaults (main & base-theatre enabled, no-base disabled), shared manual/auto coverage, unique mainline book, and start-after watermark', async () => {
  const { repository, workspace, actor, config } = await setupM4Fixture();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ summary: `自动或手动摘要#${calls}。`, title: `阶段${calls}`, keywords: ['档案'], dictionary: [] }) } }],
    });
  };
  try {
    // 1. Defaults check
    const main = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    assert.equal(main.autoSummary, true);
    assert.equal(main.summaryEvery, 20);

    const noBaseTheatre = await createConversation(repository, actor.id, '无底本小剧场', '', { type: 'theatre' });
    assert.equal(noBaseTheatre.autoSummary, false);

    // 2. Shared manual/auto coverage on mainline
    const mainEvery2 = await workspace.save({ ...main, summaryEvery: 2 });
    const m1 = await workspace.message(mainEvery2.id, '第一楼手动总结内容。'.repeat(12), 'user');
    const m2 = await workspace.message(mainEvery2.id, '第二楼手动总结内容。'.repeat(12), 'assistant');
    const cManual = await commitFloorSummary(repository, await draftFloorSummary(repository, mainEvery2, 1, 2));
    assert.equal(calls, 1);

    // Already covered [1, 2] -> maybeSummarize MUST do nothing
    assert.equal(await maybeSummarize(repository, mainEvery2, config, 'fake-key'), '');
    assert.equal(calls, 1);

    // Add 2 new messages -> maybeSummarize summarizes [3, 4] into the SAME mainline memory book
    const m3 = await workspace.message(mainEvery2.id, '第三楼自动总结内容。'.repeat(12), 'user');
    const m4 = await workspace.message(mainEvery2.id, '第四楼自动总结内容。'.repeat(12), 'assistant');
    const note = await maybeSummarize(repository, mainEvery2, config, 'fake-key');
    assert.match(note, /已保存并写入记忆书/);
    assert.equal(calls, 2);
    // Repeated call does nothing
    assert.equal(await maybeSummarize(repository, mainEvery2, config, 'fake-key'), '');
    assert.equal(calls, 2);

    const afterMainAuto = await repository.list();
    const mainEntries = afterMainAuto.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === cManual.book.id && !isRetrievedSummaryEntry(r));
    assert.equal(mainEntries.length, 2);
    assert.ok(mainEntries.every(e => (e.memoryEvidence?.length ?? 0) === 2 && e.enabled === false));

    // Verify recent raw messages & summary dedup still preserved
    const liveMain = afterMainAuto.find((r): r is Session => r.kind === 'session' && r.id === mainEvery2.id)!;
    const keepOne = await workspace.save({ ...liveMain, summaryKeepRecent: 1 });
    const ctx = await prepareContext(repository, actor, keepOne, createDefaultPreset(), await repository.list(), [m1, m2, m3, m4]);
    const joined = ctx.turns.map(t => t.text).join('\n');
    assert.equal(joined.split(cManual.summary.text).length - 1, 1);
    assert.ok(!ctx.turns.some(t => t.text === m1.text));
    assert.ok(ctx.turns.some(t => t.text === m4.text));

    // 3. First-time enable watermark (autoSummaryStartAfter) on no-base theatre
    for (let i = 1; i <= 4; i++) {
      await workspace.message(noBaseTheatre.id, `无底本历史第${i}楼。`.repeat(12), i % 2 ? 'user' : 'assistant');
    }
    const histMsgs = sessionMessages((await repository.list()).filter((r): r is Message => r.kind === 'message'), noBaseTheatre.id);
    const lastHist = histMsgs.at(-1)!;
    const enabledTheatre = await workspace.save({
      ...noBaseTheatre,
      autoSummary: true,
      summaryEvery: 2,
      autoSummaryStartAfter: { messageId: lastHist.id, timestamp: lastHist.createdAt ?? lastHist.updatedAt },
    });
    // Historical 4 messages MUST NOT trigger auto-summary
    assert.equal(await maybeSummarize(repository, enabledTheatre, config, 'fake-key'), '');
    assert.equal(calls, 2);

    // Add 2 new messages -> triggers auto-summary for [5, 6] only
    await workspace.message(enabledTheatre.id, '启用后新增第5楼。'.repeat(12), 'user');
    await workspace.message(enabledTheatre.id, '启用后新增第6楼。'.repeat(12), 'assistant');
    assert.match(await maybeSummarize(repository, enabledTheatre, config, 'fake-key'), /已保存/);
    assert.equal(calls, 3);
    const theatreEntries = (await repository.list()).filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.historySessionId === enabledTheatre.id && !isRetrievedSummaryEntry(r));
    assert.equal(theatreEntries.length, 1);
    assert.deepEqual(theatreEntries[0].historyRange, { from: 5, to: 6 });

    // 4. Replacing mainline reuses the SAME character-owned mainline logical book ID
    const newMain = await createConversation(repository, actor.id, '第二季主线', '', { type: 'main', replaceMain: true });
    assert.equal(newMain.autoSummary, true);
    await workspace.message(newMain.id, '第二季第1楼内容。'.repeat(12), 'user');
    const cNewMain = await commitFloorSummary(repository, await draftFloorSummary(repository, newMain, 1, 1));
    assert.equal(cNewMain.book.id, cManual.book.id);
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('M4: theatre freezes independent memory book at cutoff, excludes cross-cutoff summaries, and isolates branch writes from mainline', async () => {
  const { repository, workspace, actor, config } = await setupM4Fixture();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ summary: `剧情摘要#${calls}。`, title: `章${calls}`, keywords: ['钥匙'], dictionary: [] }) } }],
    });
  };
  try {
    const main = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    await workspace.message(main.id, '主线第1楼：发现档案馆铜钥匙。'.repeat(10), 'user');
    await workspace.message(main.id, '主线第2楼：约定午夜查档。'.repeat(10), 'assistant');
    const m3 = await workspace.message(main.id, '主线第3楼：到达档案馆门口。'.repeat(10), 'user');
    await workspace.message(main.id, '主线第4楼：门内发现失踪日记。'.repeat(10), 'assistant');
    await workspace.message(main.id, '主线第5楼：日记揭示幕后黑手。'.repeat(10), 'user');

    // Entry A: [1, 2] strictly <= cutoff (floor 3)
    const entryA = await commitFloorSummary(repository, await draftFloorSummary(repository, main, 1, 2));
    // Entry B: [3, 5] crosses PAST cutoff (floor 3) -> MUST NOT be copied into theatre!
    const entryB = await commitFloorSummary(repository, await draftFloorSummary(repository, main, 3, 5));

    // A) Evidence-mode theatre at cutoff m3
    const evTheatre = await createConversation(repository, actor.id, '证据底本小剧场', '', {
      type: 'theatre',
      baseSessionId: main.id,
      atMessageId: m3.id,
    });
    assert.equal(evTheatre.autoSummary, true);
    assert.ok(evTheatre.historyBookId);
    assert.notEqual(evTheatre.historyBookId, entryA.book.id);

    let records = await repository.list();
    const evEntries = records.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === evTheatre.historyBookId && !isRetrievedSummaryEntry(r));
    assert.equal(evEntries.length, 1);
    assert.equal(evEntries[0].content, entryA.entry.content);
    assert.ok(!evEntries.some(e => e.content === entryB.entry.content));
    assert.equal(historyEntryValid(evEntries[0], records), true);
    assert.equal(effectiveWorldEntries(records, evTheatre).some(e => e.id === evEntries[0].id), true);

    // B) Transcript-mode branch at cutoff m3
    const liveMain = records.find((r): r is Session => r.kind === 'session' && r.id === main.id)!;
    const trBranch = await branchSession(repository, liveMain, m3.id, '可见分支小剧场');
    assert.equal(trBranch.autoSummary, true);
    assert.ok(trBranch.historyBookId);
    assert.notEqual(trBranch.historyBookId, entryA.book.id);
    assert.ok(trBranch.autoSummaryStartAfter); // starts after copied prefix

    records = await repository.list();
    const trEntries = records.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === trBranch.historyBookId && !isRetrievedSummaryEntry(r));
    assert.equal(trEntries.length, 1);
    assert.equal(trEntries[0].content, entryA.entry.content);
    assert.equal(historyEntryValid(trEntries[0], records), true);
    assert.equal(effectiveWorldEntries(records, trBranch).some(e => e.id === trEntries[0].id), true);

    // Writing new auto-summary in evTheatre MUST write to evTheatre's own book and NOT flow back to mainline!
    const evEvery2 = await workspace.save({ ...evTheatre, summaryEvery: 2 });
    await workspace.message(evEvery2.id, '小剧场新增第1楼：决定不进档案馆。'.repeat(10), 'user');
    await workspace.message(evEvery2.id, '小剧场新增第2楼：改去海边喝咖啡。'.repeat(10), 'assistant');
    assert.match(await maybeSummarize(repository, evEvery2, config, 'fake-key'), /已保存/);

    const finalRecords = await repository.list();
    const evEntriesAfter = finalRecords.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === evTheatre.historyBookId && !isRetrievedSummaryEntry(r));
    assert.equal(evEntriesAfter.length, 2);
    const mainEntriesAfter = finalRecords.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === entryA.book.id && !isRetrievedSummaryEntry(r));
    assert.equal(mainEntriesAfter.length, 2);
    // Mainline cannot read any entry from evTheatre's book
    const latestMain = finalRecords.find((r): r is Session => r.kind === 'session' && r.id === main.id)!;
    assert.equal(effectiveWorldEntries(finalRecords, latestMain).some(e => e.bookId === evTheatre.historyBookId), false);
    // Theatre cannot read any entry from mainline's book
    assert.equal(effectiveWorldEntries(finalRecords, evEvery2).some(e => e.bookId === entryA.book.id), false);
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('M4 P1 regressions: nested evidence->transcript branch remaps local ranges, and maybeSummarize skips permanently invalidated messages', async () => {
  const { repository, workspace, actor, config } = await setupM4Fixture();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ summary: `嵌套或跳过测试摘要#${calls}。`, title: `阶段${calls}`, keywords: [], dictionary: [] }) } }],
    });
  };
  try {
    const main = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    const m1 = await workspace.message(main.id, '主线一楼。'.repeat(12), 'user');
    await workspace.message(main.id, '主线二楼。'.repeat(12), 'assistant');

    // Create evidence-mode theatre from main at m1, add 2 local messages, summarize local [1, 2], then branch in transcript mode
    const evTheatre = await createConversation(repository, actor.id, '一级证据小剧场', '', {
      type: 'theatre',
      baseSessionId: main.id,
      atMessageId: m1.id,
    });
    await workspace.message(evTheatre.id, '一级本地第1楼。'.repeat(12), 'user');
    const local2 = await workspace.message(evTheatre.id, '一级本地第2楼。'.repeat(12), 'assistant');
    await commitFloorSummary(repository, await draftFloorSummary(repository, evTheatre, 1, 2));

    const liveEv = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === evTheatre.id)!;
    const nestedBranch = await branchSession(repository, liveEv, local2.id, '二级可见分支');
    const nestedRecords = await repository.list();
    const nestedEntries = nestedRecords.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === nestedBranch.historyBookId && !isRetrievedSummaryEntry(r));
    assert.equal(nestedEntries.length, 1);
    assert.deepEqual(nestedEntries[0].historyRange, { from: 1, to: 2 });

    // P1: permanently invalidated message (replyDependencyInvalidated) MUST NOT block maybeSummarize
    const mainEvery2 = await workspace.save({ ...main, summaryEvery: 2 });
    const invalidMsg = await workspace.message(mainEvery2.id, '失效依赖回复。'.repeat(12), 'assistant');
    await workspace.save({ ...invalidMsg, replyDependencyInvalidated: { messageId: m1.id, candidateId: 'old', at: new Date().toISOString() } });
    const note = await maybeSummarize(repository, mainEvery2, config, 'fake-key');
    assert.match(note, /已保存并写入记忆书/);
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('P0-2 & P1-1 final regressions: evidence-mode theatre frozen entries survive restoreCopies idempotently, and maybeSummarize never crosses covered segments', async () => {
  const { repository, workspace, actor, config } = await setupM4Fixture();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ summary: `恢复与防跨段摘要#${calls}。`, title: `段${calls}`, keywords: [], dictionary: [] }) } }],
    });
  };
  try {
    const main = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    await workspace.message(main.id, '一楼未覆盖碎片。'.repeat(12), 'user');
    const m2 = await workspace.message(main.id, '二楼手动总结。'.repeat(12), 'assistant');
    const m3 = await workspace.message(main.id, '三楼手动总结。'.repeat(12), 'user');
    await workspace.message(main.id, '四楼新增内容。'.repeat(12), 'assistant');
    await workspace.message(main.id, '五楼新增内容。'.repeat(12), 'user');

    // Manually summarize [2, 3] (leaving floor 1 uncovered, [2, 3] covered, [4, 5] uncovered)
    const cMid = await commitFloorSummary(repository, await draftFloorSummary(repository, main, 2, 3));
    // Manually edit [2, 3] to also verify maybeSummarize does NOT deadlock on manual edit in middle!
    await workspace.save({ ...cMid.entry, content: '用户手工精修的中段摘要' });

    // P1-1: maybeSummarize with summaryEvery=2 MUST skip floor 1 + covered [2,3] and summarize [4, 5] cleanly!
    const liveMain = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === main.id)!;
    const mainEvery2 = await workspace.save({ ...liveMain, summaryEvery: 2 });
    const note = await maybeSummarize(repository, mainEvery2, config, 'fake-key');
    assert.match(note, /已保存并写入记忆书/);
    const afterAuto = await repository.list();
    const midEntry = afterAuto.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === cMid.entry.id)!;
    assert.equal(midEntry.content, '用户手工精修的中段摘要');
    const autoEntries = afterAuto.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === cMid.book.id && !isRetrievedSummaryEntry(r));
    assert.equal(autoEntries.length, 2);
    assert.ok(autoEntries.some(e => e.historyRange?.from === 4 && e.historyRange?.to === 5));

    // P0-2: Evidence-mode theatre at m3 freezes cMid (<= cutoff m3) into stateBase.evidence -> restoreCopies MUST preserve validity & idempotency!
    const evTheatre = await createConversation(repository, actor.id, '证据恢复测试小剧场', '', {
      type: 'theatre',
      baseSessionId: main.id,
      atMessageId: m3.id,
    });
    const snap = parseSnapshot(await exportSnapshot(repository));
    const firstRestore = restoreCopies(snap, []);
    const restoredTheatre = firstRestore.records.find((r): r is Session => r.kind === 'session' && r.restoredFrom === evTheatre.id)!;
    const restoredFrozenEntry = firstRestore.records.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.bookId === restoredTheatre.historyBookId && !isRetrievedSummaryEntry(r))!;
    assert.ok(restoredFrozenEntry);
    assert.ok(!restoredFrozenEntry.memoryEvidence!.some(ref => ref.messageId.startsWith('missing:')));
    assert.equal(historyEntryValid(restoredFrozenEntry, firstRestore.records), true);
    assert.equal(inspectMemoryEntryEvidence(firstRestore.records, restoredFrozenEntry).status, 'unchanged');

    // Second restore MUST be idempotent (0 new records)
    const secondRestore = restoreCopies(snap, firstRestore.records);
    assert.equal(secondRestore.records.length, 0);
    void m2;
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});
