import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import {
  clearBatchSummaryJob,
  createBatchSummaryJob,
  pauseBatchSummaryJob,
  planNextBatchSegment,
  readBatchSummaryJob,
  runBatchSummary,
  runBatchSummaryStep,
} from '../src/services/memory/batch-summary';
import { createConversation } from '../src/services/memory/conversations';
import { isRetrievedSummaryEntry } from '../src/services/history-book';
import { commitFloorSummary, draftFloorSummary } from '../src/services/memory/floor-summary';
import { Workspace } from '../src/services/workspace';

async function setupBatchFixture() {
  const repository = new Repository(crypto.randomUUID());
  const workspace = new Workspace(repository);
  await repository.setSetting('modelConfig', { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'fake-batch' });
  await repository.setSetting('modelKey', 'fake-key', true);
  const actor = await workspace.character('苏晴', '航海日志记录者');
  const session = await createConversation(repository, actor.id, '远航主线', '', { type: 'main' });
  return { repository, workspace, actor, session };
}

test('M3: persisted range/progress, free next-segment preview, step commit, pause and resume', async () => {
  const { repository, workspace, session } = await setupBatchFixture();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ summary: `第${calls}段远航纪要。`, title: `阶段${calls}`, keywords: [`关键词${calls}`], dictionary: [] }) } }],
    });
  };
  try {
    for (let i = 1; i <= 5; i++) {
      await workspace.message(session.id, `第${i}楼航海记录正文内容。`.repeat(12), i % 2 ? 'user' : 'assistant');
    }

    // Free local preview before creating job
    const initialPlan = planNextBatchSegment(await repository.list(), session.id, 1, 5, 2);
    assert.equal(initialPlan.done, false);
    assert.deepEqual(initialPlan.segment?.from, 1);
    assert.deepEqual(initialPlan.segment?.to, 2);
    assert.equal(initialPlan.remainingUncoveredCount, 5);
    assert.equal(initialPlan.remainingSegmentsEstimate, 3);
    assert.equal(calls, 0);

    // Create persisted job & run 1 step
    const created = await createBatchSummaryJob(repository, session.id, 1, 5, 2);
    assert.equal(created.status, 'paused');
    const step1 = await runBatchSummaryStep(repository, session);
    assert.equal(step1.outcome, 'step-done');
    assert.equal(step1.job.completedSegments, 1);
    assert.deepEqual(step1.job.currentSegment?.from, 3);
    assert.deepEqual(step1.job.currentSegment?.to, 4);
    assert.equal(calls, 1);

    // Pause persists state and releases lease
    const paused = await pauseBatchSummaryJob(repository, session.id);
    assert.equal(paused?.status, 'paused');
    assert.equal(paused?.lease, undefined);

    // Resume runs remaining segments [3,4] and [5,5] to completion
    const progressEvents: number[] = [];
    const finished = await runBatchSummary(repository, session, {
      onProgress: job => progressEvents.push(job.completedSegments),
    });
    assert.equal(finished.status, 'completed');
    assert.equal(finished.completedSegments, 3);
    assert.deepEqual(progressEvents, [2, 3]);
    assert.equal(calls, 3);

    const entries = (await repository.list()).filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && !isRetrievedSummaryEntry(r));
    assert.equal(entries.length, 3);
    assert.ok(entries.every(e => (e.memoryEvidence?.length ?? 0) > 0 && e.enabled === false));

    // Re-running completed job does zero model calls
    const noop = await runBatchSummaryStep(repository, session);
    assert.equal(noop.outcome, 'completed');
    assert.equal(calls, 3);

    await clearBatchSummaryJob(repository, session.id);
    assert.equal((await readBatchSummaryJob(repository, session.id)).job, null);
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('M3: failure persists failed segment and retry resumes without duplicating prior segments', async () => {
  const { repository, workspace, session } = await setupBatchFixture();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let failOnSecond = true;
  globalThis.fetch = async () => {
    calls++;
    if (calls === 2 && failOnSecond) {
      failOnSecond = false;
      throw Error('模拟网络超时');
    }
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ summary: `成功摘要#${calls}。`, title: `段${calls}`, keywords: [], dictionary: [] }) } }],
    });
  };
  try {
    for (let i = 1; i <= 5; i++) {
      await workspace.message(session.id, `第${i}楼剧情内容用于失败重试测试。`.repeat(12), i % 2 ? 'user' : 'assistant');
    }
    await createBatchSummaryJob(repository, session.id, 1, 5, 2);

    // Run until segment 2 fails
    await assert.rejects(() => runBatchSummary(repository, session), /无法连接模型服务/);
    const failedState = (await readBatchSummaryJob(repository, session.id)).job!;
    assert.equal(failedState.status, 'failed');
    assert.equal(failedState.completedSegments, 1);
    assert.equal(failedState.currentSegment?.from, 3);
    assert.equal(failedState.currentSegment?.to, 4);
    assert.match(failedState.lastError ?? '', /无法连接模型服务/);
    assert.equal(failedState.lease, undefined);

    // Retry from failed segment -> finishes [3,4] and [5,5] without re-running [1,2]
    const retried = await runBatchSummary(repository, session);
    assert.equal(retried.status, 'completed');
    assert.equal(retried.completedSegments, 3);
    assert.equal(calls, 4); // 1 ok + 1 fail + 2 ok
    const entries = (await repository.list()).filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && !isRetrievedSummaryEntry(r));
    assert.equal(entries.length, 3);
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('M3: shared manual/batch coverage skips covered floors, lease blocks concurrent runner, and source mutation fails safely', async () => {
  const { repository, workspace, session } = await setupBatchFixture();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let onFetchHook: (() => Promise<void>) | null = null;
  globalThis.fetch = async () => {
    calls++;
    if (onFetchHook) {
      const hook = onFetchHook;
      onFetchHook = null;
      await hook();
    }
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ summary: `摘要文本#${calls}。`, title: `标题${calls}`, keywords: [], dictionary: [] }) } }],
    });
  };
  try {
    await workspace.message(session.id, '一楼已手动总结。'.repeat(12), 'user');
    await workspace.message(session.id, '二楼已手动总结。'.repeat(12), 'assistant');
    const m3 = await workspace.message(session.id, '三楼待连续总结。'.repeat(12), 'user');
    await workspace.message(session.id, '四楼待连续总结。'.repeat(12), 'assistant');

    // Manually summarize [1, 2] first (M2)
    await commitFloorSummary(repository, await draftFloorSummary(repository, session, 1, 2));
    assert.equal(calls, 1);

    // Create batch job over [1, 4] -> automatically skips [1, 2] and plans [3, 4]!
    const job = await createBatchSummaryJob(repository, session.id, 1, 4, 2);
    assert.equal(job.currentSegment?.from, 3);
    assert.equal(job.currentSegment?.to, 4);

    // While runner A is mid-flight on [3, 4], concurrent runner B MUST be rejected AND editing m3 MUST abort commit
    let concurrentError: unknown;
    onFetchHook = async () => {
      try {
        await runBatchSummaryStep(repository, session, { ownerId: 'other-window' });
      } catch (err) {
        concurrentError = err;
      }
      await workspace.editMessage(m3, '三楼在模型生成期间被修改了！'.repeat(12));
    };
    await assert.rejects(() => runBatchSummaryStep(repository, session, { ownerId: 'window-a' }), /原文已编辑/);
    assert.match(String(concurrentError), /其他窗口正在执行连续总结任务/);
    const afterMutation = (await readBatchSummaryJob(repository, session.id)).job!;
    assert.equal(afterMutation.status, 'failed');
    assert.equal(afterMutation.completedSegments, 0);

    // Retry after edit -> reads updated m3, succeeds cleanly, total 2 entries ([1,2] + [3,4])
    const completed = await runBatchSummary(repository, session, { ownerId: 'window-a' });
    assert.equal(completed.status, 'completed');
    assert.equal(completed.completedSegments, 1);
    const entries = (await repository.list()).filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && !isRetrievedSummaryEntry(r));
    assert.equal(entries.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('P0-1 regression: concurrent AbortSignal and pauseBatchSummaryJob settles cleanly as paused without CAS error', async () => {
  const { repository, workspace, session } = await setupBatchFixture();
  const originalFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = async (_url, init) => {
    // Simulate UI/external pause racing with AbortSignal during in-flight model call
    await pauseBatchSummaryJob(repository, session.id);
    controller.abort();
    init?.signal?.throwIfAborted();
    throw Object.assign(new Error('aborted'), { name: 'AbortError' });
  };
  try {
    await workspace.message(session.id, '一楼竞态暂停测试。'.repeat(12), 'user');
    await workspace.message(session.id, '二楼竞态暂停测试。'.repeat(12), 'assistant');
    await createBatchSummaryJob(repository, session.id, 1, 2, 2);

    const res = await runBatchSummaryStep(repository, session, { signal: controller.signal });
    assert.equal(res.outcome, 'paused');
    assert.equal(res.job.status, 'paused');
    assert.equal(res.job.lease, undefined);
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('P1-3 regression: planNextBatchSegment returns done when from exceeds remaining message count after deletion', async () => {
  const { repository, workspace, session } = await setupBatchFixture();
  try {
    await workspace.message(session.id, '第一楼。'.repeat(10), 'user');
    await workspace.message(session.id, '第二楼。'.repeat(10), 'assistant');
    const plan = planNextBatchSegment(await repository.list(), session.id, 6, 10, 2);
    assert.equal(plan.done, true);
    assert.equal(plan.segment, null);
    assert.equal(plan.remainingUncoveredCount, 0);
  } finally {
    await repository.close();
  }
});
