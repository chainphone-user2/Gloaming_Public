import type { Message, Session, Summary } from '../core/models';
import type { Repository } from '../data/repository';
import { sessionMessages } from './continuity';
import { commitFloorSummary, draftFloorSummary, previewFloorRange } from './memory/floor-summary';
import type { ModelConfig } from './provider';
import { hasUnresolvedPsychologyRecovery } from './psychology/runtime';
import { hasValidCandidate } from './state-identity';
import { activeSummaries } from './summarization';
import { formatSummaryIndexNote } from './summary-index';

function messagesAfterWatermark(messages: Message[], watermark?: { messageId: string; timestamp: string }) {
  if (!watermark) return messages;
  const anchorIndex = messages.findIndex(m => m.id === watermark.messageId);
  if (anchorIndex >= 0) return messages.slice(anchorIndex + 1);
  return messages.filter(m => (m.createdAt ?? m.updatedAt) > watermark.timestamp);
}

/**
 * Automatic floor summary triggered after a new reply.
 * Shares coverage with manual (M2) and batch (M3) summaries via activeSummaries,
 * respects autoSummaryStartAfter (starts from progress after enabling), and writes atomically to the memory book.
 */
export async function maybeSummarize(
  repository: Repository,
  session: Session,
  config: ModelConfig,
  key: string,
  signal?: AbortSignal,
) {
  const records = await repository.list();
  const live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id && !r.deletedAt);
  if (!live || !live.autoSummary) return '';
  if (live.conversationType && ((live.branchState ?? 'active') !== 'active' || hasUnresolvedPsychologyRecovery(live) || live.stateBase?.state === 'needs-recovery' || live.candidateRecovery)) {
    return '';
  }

  const messages = sessionMessages(records.filter((r): r is Message => r.kind === 'message'), live.id);
  const summaries = activeSummaries(
    records.filter((r): r is Summary => r.kind === 'summary' && r.sessionId === live.id),
    messages,
  );
  const covered = new Set(summaries.flatMap(s => s.sources.map(r => r.id)));
  const eligiblePool = messagesAfterWatermark(messages, live.autoSummaryStartAfter);
  const nativeScoped = !!live.conversationType && !live.isGroup;
  const count = live.summaryEvery ?? 20;
  if (!Number.isInteger(count) || count < 2) return '';

  // Collect all contiguous uncovered runs of eligible messages (splitting at already-covered floors).
  // Historical `incomplete` or `contextExcluded` floors are skipped just like previewFloorRange() does,
  // so a single interrupted reply never permanently deadlocks subsequent floors.
  const runs: Message[][] = [];
  let currentRun: Message[] = [];
  for (const m of eligiblePool) {
    if (covered.has(m.id)) {
      if (currentRun.length >= count) runs.push(currentRun);
      currentRun = [];
      continue;
    }
    if (m.contextExcluded || m.incomplete || nativeScoped && (m.replyDependencyInvalidated || !hasValidCandidate(m))) {
      continue;
    }
    currentRun.push(m);
  }
  if (currentRun.length >= count) runs.push(currentRun);
  if (!runs.length) return '';

  let deferredReason = '';
  for (const run of runs) {
    for (let offset = 0; offset + count <= run.length; offset += count) {
      const chosen = run.slice(offset, offset + count);
      const first = messages.findIndex(m => m.id === chosen[0].id);
      const last = messages.findIndex(m => m.id === chosen[count - 1].id) + 1;
      if (first < 0 || last <= first) continue;

      const preview = previewFloorRange(records, live.id, first + 1, last);
      if (!preview.canGenerate) continue;
      if (preview.overlapKind === 'partial' || preview.hasManualConflict) {
        deferredReason ||= '自动总结暂缓：范围内存在部分重叠或人工修改条目，请在按楼层总结中处理';
        continue;
      }

      const draft = await draftFloorSummary(repository, live, first + 1, last, {
        merge: false,
        fallback: { config, key },
        signal,
      });
      const committed = await commitFloorSummary(repository, draft, { signal });
      const indexNote = formatSummaryIndexNote(committed.indexResult);
      return indexNote ? `自动总结已保存并写入记忆书。${indexNote}` : '自动总结已保存并写入记忆书。';
    }
  }

  return deferredReason;
}
