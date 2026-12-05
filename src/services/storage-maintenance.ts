import type {Repository} from '../data/repository';
import {appendLog,clearLogs,listLogs} from './app-log';
import {revokeBlobDisplayUrls} from './blob-store';
import {STORAGE_COMPACTION_META_KEY,STORAGE_COMPACTION_VERSION} from './storage-compaction';

export type LocalStorageStats = Awaited<ReturnType<Repository['storageStats']>>;

export interface LocalStorageReport {
  stats: LocalStorageStats;
  activeRecordsCount: number;
  activeRecordsBytes: number;
  logsCount: number;
  logsBytes: number;
  localStorageTotalBytes: number;
  indexedDbTotalBytes: number;
  browserUsageBytes: number | null;
  browserQuotaBytes: number | null;
  persisted: boolean | null;
  reclaimableHintBytes: number;
}

export interface LosslessSlimmingResult {
  compactedRecords: number;
  compactedChanges: number;
  compactedConflicts: number;
  compactedSavedBytes: number;
  prunedChanges: number;
  deletedOrphanBlobs: number;
  orphanBlobsFreedBytes: number;
  skippedRecentOrphanBlobs?: number;
  skippedOrphanPruneDueToSync?: boolean;
  revokedDisplayUrls: number;
  deletedExpiredLeases: number;
  totalEstimatedFreedBytes: number;
}

export function formatStorageBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function measureLocalStorage(): {logsCount: number; logsBytes: number; totalBytes: number} {
  let logsCount = 0;
  let logsBytes = 0;
  let totalBytes = 0;
  try {
    logsCount = listLogs(300).length;
  } catch {}
  try {
    if (typeof localStorage !== 'undefined') {
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key) continue;
        const val = localStorage.getItem(key) ?? '';
        const size = (key.length + val.length) * 2;
        totalBytes += size;
        if (key === 'narrative-workbench-logs') logsBytes = size;
      }
    }
  } catch {}
  return {logsCount, logsBytes, totalBytes};
}

export async function inspectLocalStorage(repository: Repository): Promise<LocalStorageReport> {
  const stats = await repository.storageStats();
  const ls = measureLocalStorage();

  let browserUsageBytes: number | null = null;
  let browserQuotaBytes: number | null = null;
  let persisted: boolean | null = null;
  try {
    if (typeof navigator !== 'undefined' && navigator.storage) {
      if (typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate();
        if (typeof est.usage === 'number') browserUsageBytes = est.usage;
        if (typeof est.quota === 'number') browserQuotaBytes = est.quota;
      }
      if (typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
      }
    }
  } catch {}

  const activeRecordsCount = Math.max(0, stats.recordsCount - stats.deletedRecordsCount);
  const activeRecordsBytes = Math.max(0, stats.recordsBytes - stats.deletedRecordsBytes);
  const indexedDbTotalBytes =
    stats.recordsBytes +
    stats.changesBytes +
    stats.blobsBytes +
    stats.historyBytes +
    stats.vectorBytes +
    stats.conflictsBytes +
    stats.otherMetaBytes;
  const reclaimableHintBytes =
    stats.orphanBlobsBytes +
    (stats.changesCount > 20 ? Math.round((stats.changesBytes * (stats.changesCount - 20)) / Math.max(1, stats.changesCount)) : 0);

  return {
    stats,
    activeRecordsCount,
    activeRecordsBytes,
    logsCount: ls.logsCount,
    logsBytes: ls.logsBytes,
    localStorageTotalBytes: ls.totalBytes,
    indexedDbTotalBytes,
    browserUsageBytes,
    browserQuotaBytes,
    persisted,
    reclaimableHintBytes,
  };
}

/**
 * Centralized lossless local slimming pipeline:
 * 1. Runs v5 lossless record/change/conflict compaction.
 * 2. Prunes redundant change-log history beyond a 20-entry safety tail (preserving monotonic syncSequence).
 * 3. Garbage-collects unreferenced local image blobs and revokes their ObjectURLs.
 * 4. Removes expired activeGeneration:* lease keys from meta.
 */
export async function runLosslessLocalSlimming(
  repository: Repository,
  keepChangesTail = 20,
  options?: { orphanBlobGracePeriodMs?: number },
): Promise<LosslessSlimmingResult> {
  const before = await repository.storageStats();
  const compactRes = await repository.compactBloatedRecords();
  await repository.setSetting(STORAGE_COMPACTION_META_KEY, STORAGE_COMPACTION_VERSION, false, true);
  const prunedChanges = await repository.pruneChangesForCloudMode(keepChangesTail);
  const orphanRes = await repository.pruneOrphanBlobs(
    options?.orphanBlobGracePeriodMs !== undefined
      ? { gracePeriodMs: options.orphanBlobGracePeriodMs }
      : undefined,
  );
  const revokedDisplayUrls = revokeBlobDisplayUrls(orphanRes.deletedHashes);
  const leaseRes = await repository.pruneExpiredGenerationLeases();
  const after = await repository.storageStats();

  const beforeTotal = before.recordsBytes + before.changesBytes + before.blobsBytes + before.conflictsBytes;
  const afterTotal = after.recordsBytes + after.changesBytes + after.blobsBytes + after.conflictsBytes;
  const totalEstimatedFreedBytes = Math.max(
    0,
    Math.max(beforeTotal - afterTotal, compactRes.savedBytes + orphanRes.freedBytes),
  );

  const result: LosslessSlimmingResult = {
    compactedRecords: compactRes.compactedRecords,
    compactedChanges: compactRes.compactedChanges,
    compactedConflicts: compactRes.compactedConflicts,
    compactedSavedBytes: compactRes.savedBytes,
    prunedChanges,
    deletedOrphanBlobs: orphanRes.deletedBlobs,
    orphanBlobsFreedBytes: orphanRes.freedBytes,
    skippedRecentOrphanBlobs: orphanRes.skippedRecentBlobs,
    skippedOrphanPruneDueToSync: orphanRes.skippedBecauseSyncActive,
    revokedDisplayUrls,
    deletedExpiredLeases: leaseRes.deletedLeases,
    totalEstimatedFreedBytes,
  };

  const skipNotes: string[] = [];
  if (orphanRes.skippedBecauseSyncActive) skipNotes.push('云端同步进行中，已跳过孤立图片回收');
  else if (orphanRes.skippedRecentBlobs > 0) skipNotes.push(`保留 ${orphanRes.skippedRecentBlobs} 个近期写入图片`);

  appendLog({
    level: 'success',
    event: 'storage.slim',
    message: `已完成本机无损瘦身：优化 ${result.compactedRecords} 条资料、清理 ${result.prunedChanges} 条变更流水、回收 ${result.deletedOrphanBlobs} 个孤立图片${skipNotes.length ? `（${skipNotes.join('，')}）` : ''}，释放约 ${formatStorageBytes(result.totalEstimatedFreedBytes)}`,
    meta: result as unknown as Record<string, unknown>,
  });

  return result;
}

export async function clearLocalCacheTarget(
  repository: Repository,
  target: 'vectors' | 'logs' | 'conflicts',
): Promise<string> {
  if (target === 'vectors') {
    const res = await repository.clearLocalVectorStorage();
    return `已清空本机向量与草稿（释放 ${formatStorageBytes(res.freedBytes)}，已发布 ${res.clearedPublished} 条、草稿 ${res.clearedDraftItems} 条、写作缓存 ${res.clearedWritingCaches} 项）。`;
  }
  if (target === 'logs') {
    clearLogs();
    return '已清空本机运行日志。';
  }
  const res = await repository.clearCloudSyncConflicts();
  appendLog({
    level: 'info',
    event: 'storage.conflicts.cleared',
    message: `已清理 ${res.clearedConflicts} 条同步冲突归档（释放 ${formatStorageBytes(res.freedBytes)}）`,
    meta: res,
  });
  return res.clearedConflicts > 0 || res.freedBytes > 0
    ? `已清空 ${res.clearedConflicts} 条同步冲突归档（释放 ${formatStorageBytes(res.freedBytes)}）。`
    : '当前没有需要清理的同步冲突归档。';
}
