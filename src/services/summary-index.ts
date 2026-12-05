import {newId} from '../core/id';
import type {RecordEntity,Session,Summary,WorldEntry} from '../core/models';
import type {Repository} from '../data/repository';
import {appendLog} from './app-log';
import {indexBuildSelection,INDEX_BUILD_PREFERENCES} from './index-build-selection';
import {indexSources} from './index-sources';
import {buildIndex,defaultRag,IndexBudgetReached,matchesEmbedding,previewIndexBuild,type IndexSource,type RagConfig,type VectorIndex} from './rag';
import {isRetrievedSummaryEntry} from './summary-entry-kinds';

const MANUAL_INDEX_LEASE_PREFIX = 'gloaming-manual-index-lease:';
const MANUAL_INDEX_LEASE_TTL_MS = 30_000;
const MANUAL_INDEX_LEASE_HEARTBEAT_MS = 10_000;

interface ManualIndexLease {
  ownerId: string;
  expiresAt: number;
}

/**
 * In-memory & cross-tab coordinator preventing post-summary auto-indexing from
 * racing with an active manual indexing task (RagPanel / IndexInspector / WorldBookIndex),
 * plus a per-Repository serial queue for concurrent auto-indexing calls.
 */
const activeManualTasks = new WeakMap<Repository, {count: number; ownerId: string; timer?: ReturnType<typeof setInterval>}>();
const autoIndexQueue = new WeakMap<Repository, Promise<void>>();

export function manualIndexLeaseKey(repository: Repository): string {
  return MANUAL_INDEX_LEASE_PREFIX + repository.dbName;
}

function readCrossTabManualLease(repository: Repository): ManualIndexLease | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(manualIndexLeaseKey(repository));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ManualIndexLease> | null;
    if (!parsed || typeof parsed.ownerId !== 'string' || typeof parsed.expiresAt !== 'number') return null;
    return {ownerId: parsed.ownerId, expiresAt: parsed.expiresAt};
  } catch {
    return null;
  }
}

function writeCrossTabManualLease(repository: Repository, ownerId: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const lease: ManualIndexLease = {ownerId, expiresAt: Date.now() + MANUAL_INDEX_LEASE_TTL_MS};
    localStorage.setItem(manualIndexLeaseKey(repository), JSON.stringify(lease));
  } catch {}
}

function clearCrossTabManualLease(repository: Repository, ownerId: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const current = readCrossTabManualLease(repository);
    if (!current || current.ownerId === ownerId) {
      localStorage.removeItem(manualIndexLeaseKey(repository));
    }
  } catch {}
}

export function isManualIndexTaskActive(repository: Repository): boolean {
  if ((activeManualTasks.get(repository)?.count ?? 0) > 0) return true;
  const lease = readCrossTabManualLease(repository);
  return Boolean(lease && lease.expiresAt > Date.now());
}

export async function runWithExclusiveManualIndexLock<T>(
  repository: Repository,
  fn: () => Promise<T>,
  busyMessage = '当前已有索引构建任务正在运行，请等待完成或取消后再试。',
): Promise<T> {
  if (isManualIndexTaskActive(repository)) {
    throw new Error(busyMessage);
  }
  return runWithManualIndexLock(repository, fn);
}

export async function runWithManualIndexLock<T>(repository: Repository, fn: () => Promise<T>): Promise<T> {
  let state = activeManualTasks.get(repository);
  if (!state) {
    const ownerId = newId();
    writeCrossTabManualLease(repository, ownerId);
    const timer = setInterval(() => writeCrossTabManualLease(repository, ownerId), MANUAL_INDEX_LEASE_HEARTBEAT_MS);
    if (typeof timer === 'object' && timer && 'unref' in timer && typeof (timer as {unref?: () => void}).unref === 'function') {
      (timer as {unref: () => void}).unref();
    }
    state = {count: 1, ownerId, timer};
    activeManualTasks.set(repository, state);
  } else {
    state.count += 1;
    writeCrossTabManualLease(repository, state.ownerId);
  }
  try {
    return await fn();
  } finally {
    const current = activeManualTasks.get(repository);
    if (current) {
      current.count -= 1;
      if (current.count <= 0) {
        if (current.timer !== undefined) clearInterval(current.timer);
        activeManualTasks.delete(repository);
        clearCrossTabManualLease(repository, current.ownerId);
      }
    }
  }
}

export type SummaryIndexStatus =
  | 'skipped-disabled'
  | 'skipped-busy'
  | 'skipped-empty'
  | 'indexed'
  | 'budget-paused'
  | 'failed';

export interface SummaryIndexResult {
  status: SummaryIndexStatus;
  targetIds: string[];
  indexedCount: number;
  reusedCount: number;
  generatedCount: number;
  requests: number;
  message: string;
}

export interface SummaryIndexOptions {
  sessionId: string;
  summaryIds?: string[];
  entryIds?: string[];
  signal?: AbortSignal;
  maxRequests?: number;
}

function normalizeSummaryBody(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Resolve authoritative index target IDs for the given saved summary/entry records.
 * - For native sessions (`session.conversationType` defined), `prepareContext ->
 *   memorySearchEligibility -> retrieve` consumes the versioned `Summary` source
 *   (`sourceId === summary.id`), NOT the default `enabled: false, mode: 'always'`
 *   memory-book WorldEntry. Prefer `summary.id`, and only also index a backing
 *   WorldEntry when it is explicitly enabled with `mode === 'semantic'` (consumed
 *   by the `worldIds` semantic channel) or when no `Summary` source exists.
 * - For legacy unclassified sessions (`!session.conversationType`), `historyStored`
 *   summaries are absent from `indexSources`, so prefer the active backing WorldEntry
 *   and fall back to `summary.id` only when not covered.
 */
export function selectAuthoritativeSummaryIndexIds(
  records: RecordEntity[],
  sources: IndexSource[],
  options: Pick<SummaryIndexOptions, 'summaryIds' | 'entryIds'>,
): string[] {
  const summaryIdSet = new Set((options.summaryIds ?? []).filter(Boolean));
  const explicitEntryIdSet = new Set((options.entryIds ?? []).filter(Boolean));
  if (!summaryIdSet.size && !explicitEntryIdSet.size) return [];

  const sourceByBaseId = new Map<string, IndexSource[]>();
  for (const source of sources) {
    const baseId = source.sourceId ?? source.id;
    const list = sourceByBaseId.get(baseId) ?? [];
    list.push(source);
    sourceByBaseId.set(baseId, list);
  }

  const sessionsById = new Map(
    records
      .filter((r): r is Session => r.kind === 'session' && !r.deletedAt)
      .map(s => [s.id, s] as const),
  );
  const worldEntries = records.filter(
    (r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && !isRetrievedSummaryEntry(r),
  );
  const worldEntryById = new Map(worldEntries.map(e => [e.id, e] as const));
  const summariesById = new Map(
    records
      .filter((r): r is Summary => r.kind === 'summary' && !r.deletedAt)
      .map(s => [s.id, s] as const),
  );

  const isNativeSessionId = (sessionId?: string) => Boolean(sessionId && sessionsById.get(sessionId)?.conversationType);
  const isSemanticWorldEntry = (entry: WorldEntry) => Boolean(entry.enabled && entry.mode === 'semantic');

  const selectedIds: string[] = [];
  const seenIds = new Set<string>();
  const seenNormalizedBodies = new Set<string>();

  const addCandidate = (id: string, bodyForDedup?: string, allowDuplicateBody = false) => {
    if (seenIds.has(id)) return;
    const rows = sourceByBaseId.get(id);
    if (!rows?.length) return;
    const body = normalizeSummaryBody(bodyForDedup ?? rows.map(r => r.text).join('\n'));
    if (!allowDuplicateBody && body && seenNormalizedBodies.has(body)) return;
    seenIds.add(id);
    if (body) seenNormalizedBodies.add(body);
    selectedIds.push(id);
  };

  // Expand summaryIds referenced by explicit WorldEntry records for native sessions
  // so callers passing only entryIds still target the active native Summary view.
  for (const entryId of explicitEntryIdSet) {
    const entry = worldEntryById.get(entryId);
    if (entry && isNativeSessionId(entry.historySessionId)) {
      for (const sid of entry.summaryIds ?? []) {
        if (summariesById.has(sid)) summaryIdSet.add(sid);
      }
    }
  }

  // 1. Native sessions prefer Summary view; legacy unclassified sessions prefer backing WorldEntry.
  for (const summaryId of summaryIdSet) {
    const summary = summariesById.get(summaryId);
    const native = isNativeSessionId(summary?.sessionId);
    const backingEntries = worldEntries.filter(
      e => !!e.summaryIds?.includes(summaryId) && sourceByBaseId.has(e.id),
    );

    if (native) {
      if (sourceByBaseId.has(summaryId)) {
        addCandidate(summaryId, summary?.text);
      }
      for (const entry of backingEntries) {
        if (isSemanticWorldEntry(entry)) {
          addCandidate(entry.id, entry.content, true);
        } else if (!sourceByBaseId.has(summaryId)) {
          addCandidate(entry.id, entry.content);
        }
      }
    } else if (backingEntries.length > 0) {
      let coveredSummaryBody = false;
      const summaryNorm = summary ? normalizeSummaryBody(summary.text) : '';
      for (const entry of backingEntries) {
        addCandidate(entry.id, entry.content);
        if (summaryNorm && normalizeSummaryBody(entry.content) === summaryNorm) {
          coveredSummaryBody = true;
        }
      }
      if (!coveredSummaryBody && sourceByBaseId.has(summaryId)) {
        addCandidate(summaryId, summary?.text);
      }
    } else if (sourceByBaseId.has(summaryId)) {
      addCandidate(summaryId, summary?.text);
    }
  }

  // 2. Process explicit WorldEntry IDs not already covered above (e.g. legacy books or edited entries).
  for (const entryId of explicitEntryIdSet) {
    const entry = worldEntryById.get(entryId);
    if (!entry) {
      addCandidate(entryId);
      continue;
    }
    if (isNativeSessionId(entry.historySessionId) && !isSemanticWorldEntry(entry)) {
      const hasIndexedSummary = (entry.summaryIds ?? []).some(sid => seenIds.has(sid));
      if (hasIndexedSummary) continue;
    }
    addCandidate(entryId, entry.content, isSemanticWorldEntry(entry));
  }

  return selectedIds;
}

async function runIndexSummaryRecords(
  repository: Repository,
  options: SummaryIndexOptions,
): Promise<SummaryIndexResult> {
  const {sessionId, signal} = options;
  let targetIds: string[] = [];
  let lastProgress = {total: 0, completed: 0, reused: 0, generated: 0, requests: 0};
  try {
    const rag = (await repository.setting<RagConfig>('ragConfig')) ?? defaultRag;
    if (!rag.enabled) {
      return {
        status: 'skipped-disabled',
        targetIds: [],
        indexedCount: 0,
        reusedCount: 0,
        generatedCount: 0,
        requests: 0,
        message: '',
      };
    }

    if (isManualIndexTaskActive(repository)) {
      const message = '总结已保存；检测到手动索引正在进行，本次跳过自动增量索引，可稍后在本地检索中继续。';
      appendLog({
        level: 'info',
        event: 'summary.index.skipped_busy',
        message,
        sessionId,
        meta: {summaryIds: options.summaryIds, entryIds: options.entryIds},
      });
      return {
        status: 'skipped-busy',
        targetIds: [],
        indexedCount: 0,
        reusedCount: 0,
        generatedCount: 0,
        requests: 0,
        message,
      };
    }

    signal?.throwIfAborted();
    const [records, pref, storedIndex] = await Promise.all([
      repository.list(),
      repository.setting(INDEX_BUILD_PREFERENCES),
      repository.setting<VectorIndex>('vectorIndex'),
    ]);
    signal?.throwIfAborted();

    const sources = indexSources(records);
    targetIds = selectAuthoritativeSummaryIndexIds(records, sources, options);
    if (!targetIds.length) {
      return {
        status: 'skipped-empty',
        targetIds: [],
        indexedCount: 0,
        reusedCount: 0,
        generatedCount: 0,
        requests: 0,
        message: '',
      };
    }

    if (storedIndex && !matchesEmbedding(storedIndex, rag)) {
      const message = '总结已保存；当前向量索引属于其他模型，未覆盖旧索引，请在本地索引与重排中预览并重建。';
      appendLog({
        level: 'warn',
        event: 'summary.index.model_mismatch',
        message,
        sessionId,
        meta: {targetCount: targetIds.length, storedModel: storedIndex.model, currentModel: rag.model},
      });
      return {
        status: 'failed',
        targetIds,
        indexedCount: 0,
        reusedCount: 0,
        generatedCount: 0,
        requests: 0,
        message,
      };
    }

    const budget = options.maxRequests ?? indexBuildSelection(pref).maxRequests;
    const preview = await previewIndexBuild(repository, rag, sources, targetIds, {maxRequests: budget});
    if (!preview.total) {
      return {
        status: 'skipped-empty',
        targetIds,
        indexedCount: 0,
        reusedCount: 0,
        generatedCount: 0,
        requests: 0,
        message: '',
      };
    }

    lastProgress = {total: preview.total, completed: preview.reused, reused: preview.reused, generated: 0, requests: 0};
    await buildIndex(
      repository,
      rag,
      sources,
      signal,
      targetIds,
      progress => {
        lastProgress = progress;
      },
      {
        maxRequests: budget,
        expectedPreview: preview.signature,
        replaceIncompatibleIndex: false,
      },
    );

    const message =
      lastProgress.generated > 0
        ? `增量向量索引已更新（新增 ${lastProgress.generated} 段，复用 ${lastProgress.reused} 段）。`
        : '向量索引已是最新（全部复用已有向量）。';
    appendLog({
      level: 'success',
      event: 'summary.index.complete',
      message,
      sessionId,
      meta: {targetCount: targetIds.length, generated: lastProgress.generated, reused: lastProgress.reused, requests: lastProgress.requests},
    });
    return {
      status: 'indexed',
      targetIds,
      indexedCount: lastProgress.completed,
      reusedCount: lastProgress.reused,
      generatedCount: lastProgress.generated,
      requests: lastProgress.requests,
      message,
    };
  } catch (error) {
    if (error instanceof IndexBudgetReached) {
      const progressNote = lastProgress.generated > 0 ? `（已保存 ${lastProgress.generated} 段新向量，进度保留）` : '（已保存进度保留）';
      const message = `总结已保存；增量向量索引达到单次请求预算并暂停${progressNote}，可在本地检索中预览后继续。`;
      appendLog({
        level: 'warn',
        event: 'summary.index.budget_paused',
        message,
        sessionId,
        meta: {
          reason: error.message,
          targetCount: targetIds.length,
          generated: lastProgress.generated,
          reused: lastProgress.reused,
          requests: lastProgress.requests,
        },
      });
      return {
        status: 'budget-paused',
        targetIds,
        indexedCount: lastProgress.completed,
        reusedCount: lastProgress.reused,
        generatedCount: lastProgress.generated,
        requests: lastProgress.requests,
        message,
      };
    }
    const reason = error instanceof Error ? error.message : String(error);
    const message = signal?.aborted
      ? '总结已保存；增量向量索引已停止（已保存进度保留），可在本地检索中继续。'
      : `总结已保存，增量向量索引未完成（${reason}）；已保存进度保留，可在本地检索中继续。`;
    appendLog({
      level: 'warn',
      event: 'summary.index.failed',
      message,
      sessionId,
      meta: {
        reason,
        targetCount: targetIds.length,
        generated: lastProgress.generated,
        reused: lastProgress.reused,
        requests: lastProgress.requests,
      },
    });
    return {
      status: 'failed',
      targetIds,
      indexedCount: lastProgress.completed,
      reusedCount: lastProgress.reused,
      generatedCount: lastProgress.generated,
      requests: lastProgress.requests,
      message,
    };
  }
}

/**
 * Unified non-destructive post-summary incremental vector indexing.
 * Serializes concurrent auto-indexing calls per Repository so rapid saves do not
 * collide on CAS, yields to active local or cross-tab manual index tasks, and
 * never throws or rolls back already-persisted summaries.
 */
export function indexSummaryRecords(
  repository: Repository,
  options: SummaryIndexOptions,
): Promise<SummaryIndexResult> {
  const previous = autoIndexQueue.get(repository) ?? Promise.resolve();
  const resultPromise = previous.catch(() => {}).then(() => runIndexSummaryRecords(repository, options));
  const tail = resultPromise.then(() => undefined, () => undefined);
  autoIndexQueue.set(repository, tail);
  void tail.finally(() => {
    if (autoIndexQueue.get(repository) === tail) {
      autoIndexQueue.delete(repository);
    }
  });
  return resultPromise;
}

export function formatSummaryIndexNote(result?: SummaryIndexResult): string {
  if (!result || !result.message) return '';
  if (result.status === 'skipped-disabled' || result.status === 'skipped-empty') return '';
  return result.message;
}
