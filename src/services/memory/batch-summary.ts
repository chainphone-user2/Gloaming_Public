import { newId } from '../../core/id';
import type { Message, RecordEntity, Session, Summary } from '../../core/models';
import type { Repository } from '../../data/repository';
import { sessionMessages } from '../continuity';
import type { modelFor } from '../model-profiles';
import { hasUnresolvedPsychologyRecovery } from '../psychology/runtime';
import { assertSessionWritable } from '../session-policy';
import { assertStateReady } from '../state-recovery';
import { activeSummaries } from '../summarization';
import { indexSummaryRecords, type SummaryIndexResult } from '../summary-index';
import { readConversationEvidence } from './evidence-access';
import {
  commitFloorSummary,
  draftFloorSummary,
  previewFloorRange,
  type FloorRangePreview,
  type FloorSummaryCommitResult,
} from './floor-summary';

export type BatchSummaryStatus = 'paused' | 'running' | 'failed' | 'completed';

export interface BatchSummarySegment {
  from: number;
  to: number;
  messageIds: string[];
}

export interface BatchSummaryJob {
  version: 1;
  id: string;
  sessionId: string;
  from: number;
  to: number;
  step: number;
  status: BatchSummaryStatus;
  completedSegments: number;
  totalEstimatedSegments: number;
  currentSegment?: BatchSummarySegment;
  lastCommittedSummaryId?: string;
  lastError?: string;
  lease?: { ownerId: string; expiresAt: number };
  createdAt: string;
  updatedAt: string;
}

export interface BatchSegmentPlan {
  done: boolean;
  coveredInRange: number;
  remainingUncoveredCount: number;
  remainingSegmentsEstimate: number;
  segment: BatchSummarySegment | null;
  preview: FloorRangePreview | null;
}

const LEASE_TTL_MS = 300_000;
export const batchSummaryKey = (sessionId: string) => `summaryBatch:${sessionId}`;

function isLeaseActive(lease: BatchSummaryJob['lease'], now = Date.now(), ownerId?: string) {
  return !!lease && lease.expiresAt > now && (!ownerId || lease.ownerId !== ownerId);
}

function selectEligibleSet(records: RecordEntity[], session: Session, messages: Message[]): Set<string> {
  if (session.conversationType && !session.isGroup) {
    const rows = readConversationEvidence(records, { characterId: session.characterId, sessionId: session.id });
    return new Set(rows.map(row => row.reference.messageId));
  }
  return new Set(
    messages
      .filter(m => !m.deletedAt && !m.contextExcluded && (!session.conversationType || !m.incomplete && !m.replyDependencyInvalidated))
      .map(m => m.id),
  );
}

/** Pure, local, free planner for the next uncovered segment within [from, to]. */
export function planNextBatchSegment(
  records: RecordEntity[],
  sessionId: string,
  from: number,
  to: number,
  step: number,
): BatchSegmentPlan {
  const session = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
  if (!session) throw Error('会话已不存在');
  const messages = sessionMessages(records.filter((r): r is Message => r.kind === 'message'), session.id);
  if (!messages.length || Math.floor(from) > messages.length) {
    return { done: true, coveredInRange: 0, remainingUncoveredCount: 0, remainingSegmentsEstimate: 0, segment: null, preview: null };
  }
  const safeFrom = Math.max(1, Math.floor(from));
  const safeTo = Math.max(safeFrom, Math.min(messages.length, Math.floor(to)));
  const chunk = Math.max(1, Math.min(500, Math.floor(step)));

  const summaries = activeSummaries(
    records.filter((r): r is Summary => r.kind === 'summary' && r.sessionId === session.id),
    messages,
  );
  const coveredIds = new Set(summaries.flatMap(s => s.sources.map(p => p.id)));
  const eligibleIds = selectEligibleSet(records, session, messages);

  const inRangeEligible: Array<{ floor: number; message: Message }> = [];
  for (let floor = safeFrom; floor <= safeTo; floor++) {
    const message = messages[floor - 1];
    if (message && eligibleIds.has(message.id)) {
      inRangeEligible.push({ floor, message });
    }
  }
  const uncovered = inRangeEligible.filter(item => !coveredIds.has(item.message.id));
  const coveredInRange = inRangeEligible.length - uncovered.length;
  if (!uncovered.length) {
    return {
      done: true,
      coveredInRange,
      remainingUncoveredCount: 0,
      remainingSegmentsEstimate: 0,
      segment: null,
      preview: null,
    };
  }

  const segFrom = uncovered[0].floor;
  const floorById = new Map(messages.map((m, idx) => [m.id, idx + 1]));
  const nextCoveredFloor = summaries
    .flatMap(s => s.sources.map(p => floorById.get(p.id)).filter((n): n is number => n !== undefined))
    .filter(floor => floor > segFrom && floor <= safeTo)
    .sort((a, b) => a - b)[0];
  const segmentBound = nextCoveredFloor !== undefined ? nextCoveredFloor - 1 : safeTo;

  const picked = uncovered.filter(item => item.floor <= segmentBound).slice(0, chunk);
  const segTo = picked.at(-1)?.floor ?? segFrom;
  const segment: BatchSummarySegment = {
    from: segFrom,
    to: segTo,
    messageIds: picked.map(item => item.message.id),
  };
  const preview = previewFloorRange(records, sessionId, segFrom, segTo);
  return {
    done: false,
    coveredInRange,
    remainingUncoveredCount: uncovered.length,
    remainingSegmentsEstimate: Math.ceil(uncovered.length / chunk),
    segment,
    preview,
  };
}

export async function readBatchSummaryJob(repository: Repository, sessionId: string) {
  const key = batchSummaryKey(sessionId);
  const state = await repository.settingState<BatchSummaryJob | null>(key);
  return {
    job: state.value && state.value.version === 1 ? state.value : null,
    revision: state.revision,
  };
}

async function saveBatchJobCas(
  repository: Repository,
  sessionId: string,
  job: BatchSummaryJob | null,
  expectedRevision: string | undefined,
) {
  const key = batchSummaryKey(sessionId);
  await repository.settingsBatch({ [key]: job }, {}, [{ key, revision: expectedRevision }]);
}

/** Create and persist a new continuous summary task over [from, to] with segment size `step`. */
export async function createBatchSummaryJob(
  repository: Repository,
  sessionId: string,
  from: number,
  to: number,
  step: number,
): Promise<BatchSummaryJob> {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) {
    throw Error('连续总结起止楼层无效');
  }
  if (!Number.isInteger(step) || step < 1 || step > 500) {
    throw Error('每段楼层数须为 1—500 的整数');
  }
  const records = await repository.list();
  const session = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
  if (!session) throw Error('会话已不存在');
  assertSessionWritable(session);
  if (session.conversationType) {
    if ((session.branchState ?? 'active') !== 'active' || hasUnresolvedPsychologyRecovery(session)) {
      throw Error('会话已结束或心理状态待恢复，不能创建连续总结任务');
    }
    assertStateReady(session);
  }
  const messages = sessionMessages(records.filter((r): r is Message => r.kind === 'message'), session.id);
  if (to > messages.length) {
    throw Error(`结束楼层超出当前消息总数（共 ${messages.length} 楼）`);
  }

  const existing = await readBatchSummaryJob(repository, sessionId);
  if (existing.job && isLeaseActive(existing.job.lease)) {
    throw Error('当前会话已有正在执行的连续总结任务，请先暂停或等待完成');
  }

  const plan = planNextBatchSegment(records, sessionId, from, to, step);
  if (plan.done || !plan.segment) {
    throw Error('所选范围内所有可用楼层均已被有效总结覆盖，无需重复执行');
  }

  const now = new Date().toISOString();
  const job: BatchSummaryJob = {
    version: 1,
    id: newId(),
    sessionId,
    from,
    to,
    step,
    status: 'paused',
    completedSegments: 0,
    totalEstimatedSegments: plan.remainingSegmentsEstimate,
    currentSegment: plan.segment,
    createdAt: now,
    updatedAt: now,
  };
  await saveBatchJobCas(repository, sessionId, job, existing.revision);
  return job;
}

/** Pause an active or pending continuous summary task. */
export async function pauseBatchSummaryJob(repository: Repository, sessionId: string): Promise<BatchSummaryJob | null> {
  const { job, revision } = await readBatchSummaryJob(repository, sessionId);
  if (!job || job.status === 'completed') return job;
  const updated: BatchSummaryJob = {
    ...job,
    status: 'paused',
    lease: undefined,
    updatedAt: new Date().toISOString(),
  };
  await saveBatchJobCas(repository, sessionId, updated, revision);
  return updated;
}

/** Remove a paused/failed/completed continuous summary task. */
export async function clearBatchSummaryJob(repository: Repository, sessionId: string): Promise<void> {
  const { job, revision } = await readBatchSummaryJob(repository, sessionId);
  if (!job) return;
  if (isLeaseActive(job.lease)) {
    throw Error('连续总结任务正在运行中，请先暂停后再清除');
  }
  await saveBatchJobCas(repository, sessionId, null, revision);
}

/** Execute exactly one segment of the persisted batch summary job with lease & dedup guards. */
export async function runBatchSummaryStep(
  repository: Repository,
  session: Session,
  options: {
    ownerId?: string;
    fallback?: Parameters<typeof modelFor>[3];
    signal?: AbortSignal;
    skipIncrementalIndex?: boolean;
    keepLeaseOnStepDone?: boolean;
  } = {},
): Promise<{
  outcome: 'step-done' | 'completed' | 'paused';
  job: BatchSummaryJob;
  committed?: FloorSummaryCommitResult;
}> {
  const ownerId = options.ownerId ?? newId();
  const loaded = await readBatchSummaryJob(repository, session.id);
  if (!loaded.job) throw Error('当前会话没有待执行的连续总结任务');
  if (loaded.job.status === 'completed') {
    return { outcome: 'completed', job: loaded.job };
  }
  if (isLeaseActive(loaded.job.lease, Date.now(), ownerId)) {
    throw Error('当前会话已有其他窗口正在执行连续总结任务');
  }
  if (options.signal?.aborted) {
    const paused: BatchSummaryJob = {
      ...loaded.job,
      status: 'paused',
      lease: undefined,
      updatedAt: new Date().toISOString(),
    };
    await saveBatchJobCas(repository, session.id, paused, loaded.revision);
    return { outcome: 'paused', job: paused };
  }

  const records = await repository.list();
  const plan = planNextBatchSegment(records, session.id, loaded.job.from, loaded.job.to, loaded.job.step);
  if (plan.done || !plan.segment || !plan.preview) {
    const completed: BatchSummaryJob = {
      ...loaded.job,
      status: 'completed',
      currentSegment: undefined,
      lastError: undefined,
      lease: undefined,
      totalEstimatedSegments: loaded.job.completedSegments,
      updatedAt: new Date().toISOString(),
    };
    await saveBatchJobCas(repository, session.id, completed, loaded.revision);
    return { outcome: 'completed', job: completed };
  }

  if (plan.preview.overlapKind === 'partial') {
    const reason = plan.preview.reason ?? '下一段与已有条目部分重叠，请先手动处理或调整范围';
    const failed: BatchSummaryJob = {
      ...loaded.job,
      status: 'failed',
      currentSegment: plan.segment,
      lastError: reason,
      lease: undefined,
      updatedAt: new Date().toISOString(),
    };
    await saveBatchJobCas(repository, session.id, failed, loaded.revision);
    throw Error(reason);
  }
  if (plan.preview.hasManualConflict) {
    const reason = `第 ${plan.segment.from}—${plan.segment.to} 楼对应记忆书条目已人工修改，连续任务已暂停；请在手动模式核对差异后处理`;
    const failed: BatchSummaryJob = {
      ...loaded.job,
      status: 'failed',
      currentSegment: plan.segment,
      lastError: reason,
      lease: undefined,
      updatedAt: new Date().toISOString(),
    };
    await saveBatchJobCas(repository, session.id, failed, loaded.revision);
    throw Error(reason);
  }

  // Acquire lease atomically before calling the model
  const runningJob: BatchSummaryJob = {
    ...loaded.job,
    status: 'running',
    currentSegment: plan.segment,
    totalEstimatedSegments: loaded.job.completedSegments + plan.remainingSegmentsEstimate,
    lastError: undefined,
    lease: { ownerId, expiresAt: Date.now() + LEASE_TTL_MS },
    updatedAt: new Date().toISOString(),
  };
  await saveBatchJobCas(repository, session.id, runningJob, loaded.revision);

  try {
    const draft = await draftFloorSummary(repository, session, plan.segment.from, plan.segment.to, {
      merge: false,
      fallback: options.fallback,
      signal: options.signal,
    });
    options.signal?.throwIfAborted();

    // Check if another call paused the task while model was generating
    const preCommit = await readBatchSummaryJob(repository, session.id);
    if (!preCommit.job || preCommit.job.id !== runningJob.id || preCommit.job.status === 'paused' || preCommit.job.lease?.ownerId !== ownerId) {
      return { outcome: 'paused', job: preCommit.job ?? { ...runningJob, status: 'paused', lease: undefined } };
    }

    const committed = await commitFloorSummary(repository, draft, {
      signal: options.signal,
      skipIncrementalIndex: options.skipIncrementalIndex,
    });

    const afterRecords = await repository.list();
    const afterPlan = planNextBatchSegment(afterRecords, session.id, runningJob.from, runningJob.to, runningJob.step);
    const latest = await readBatchSummaryJob(repository, session.id);
    const completedSegments = runningJob.completedSegments + 1;
    const aborted = Boolean(options.signal?.aborted);
    const stillOwned = latest.job?.id === runningJob.id && latest.job.lease?.ownerId === ownerId && latest.job.status === 'running';
    const keepRunning = !afterPlan.done && stillOwned && !aborted && Boolean(options.keepLeaseOnStepDone);
    const nextJob: BatchSummaryJob = {
      ...runningJob,
      completedSegments,
      totalEstimatedSegments: completedSegments + afterPlan.remainingSegmentsEstimate,
      currentSegment: afterPlan.segment ?? undefined,
      lastCommittedSummaryId: committed.summary.id,
      lastError: undefined,
      status: afterPlan.done ? 'completed' : keepRunning ? 'running' : 'paused',
      lease: keepRunning ? { ownerId, expiresAt: Date.now() + LEASE_TTL_MS } : undefined,
      updatedAt: new Date().toISOString(),
    };
    if (latest.job?.id === runningJob.id) {
      await saveBatchJobCas(repository, session.id, nextJob, latest.revision);
    }
    return {
      outcome: afterPlan.done ? 'completed' : stillOwned && !aborted ? 'step-done' : 'paused',
      job: nextJob,
      committed,
    };
  } catch (error) {
    const latest = await readBatchSummaryJob(repository, session.id);
    const aborted = !!options.signal?.aborted || (error instanceof Error && error.name === 'AbortError');
    const message = error instanceof Error ? error.message : '连续总结执行失败';
    if (latest.job?.id === runningJob.id && latest.job.lease?.ownerId === ownerId) {
      const updated: BatchSummaryJob = {
        ...latest.job,
        status: aborted ? 'paused' : 'failed',
        lastError: aborted ? undefined : message,
        lease: undefined,
        updatedAt: new Date().toISOString(),
      };
      try {
        await saveBatchJobCas(repository, session.id, updated, latest.revision);
        if (aborted) return { outcome: 'paused', job: updated };
      } catch (casError) {
        if (aborted) {
          const reloaded = await readBatchSummaryJob(repository, session.id);
          if (!reloaded.job || reloaded.job.status === 'paused' || reloaded.job.lease?.ownerId !== ownerId) {
            return { outcome: 'paused', job: reloaded.job ?? { ...runningJob, status: 'paused', lease: undefined } };
          }
        }
        throw casError;
      }
    } else if (aborted) {
      return { outcome: 'paused', job: latest.job ?? { ...runningJob, status: 'paused', lease: undefined } };
    }
    throw error;
  }
}

/** Run persisted continuous summary segments sequentially until completed, paused, or failed. */
export async function runBatchSummary(
  repository: Repository,
  session: Session,
  options: {
    ownerId?: string;
    fallback?: Parameters<typeof modelFor>[3];
    signal?: AbortSignal;
    onProgress?: (job: BatchSummaryJob) => void;
    onIndexResult?: (result: SummaryIndexResult) => void;
  } = {},
): Promise<BatchSummaryJob> {
  const ownerId = options.ownerId ?? newId();
  const committedSummaryIds: string[] = [];
  const committedEntryIds: string[] = [];
  try {
    while (true) {
      const result = await runBatchSummaryStep(repository, session, {
        ownerId,
        fallback: options.fallback,
        signal: options.signal,
        skipIncrementalIndex: true,
        keepLeaseOnStepDone: true,
      });
      if (result.committed) {
        committedSummaryIds.push(result.committed.summary.id);
        committedEntryIds.push(result.committed.entry.id);
      }
      options.onProgress?.(result.job);
      if (result.outcome !== 'step-done') return result.job;
    }
  } finally {
    const latest = await readBatchSummaryJob(repository, session.id);
    if (latest.job && latest.job.lease?.ownerId === ownerId && latest.job.status === 'running') {
      const paused: BatchSummaryJob = {
        ...latest.job,
        status: 'paused',
        lease: undefined,
        updatedAt: new Date().toISOString(),
      };
      await saveBatchJobCas(repository, session.id, paused, latest.revision).catch(() => {});
    }
    if (committedSummaryIds.length > 0 || committedEntryIds.length > 0) {
      const indexResult = await indexSummaryRecords(repository, {
        sessionId: session.id,
        summaryIds: committedSummaryIds,
        entryIds: committedEntryIds,
        signal: options.signal,
      });
      options.onIndexResult?.(indexResult);
    }
  }
}
