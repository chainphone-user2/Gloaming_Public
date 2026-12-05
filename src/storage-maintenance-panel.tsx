import {useEffect,useState} from 'react';
import type {Repository} from './data/repository';
import {Icon} from './icon';
import {DismissibleBanner} from './dismissible-notice';
import {OfflinePanel} from './offline-panel';
import {storageInfo} from './services/offline-app';
import {cloudSyncRuntime,type CloudRuntimeStatus} from './services/cloud-sync-runtime';
import type {CloudStorageReport} from './services/cloud-sync';
import {
  clearLocalCacheTarget,
  formatStorageBytes,
  inspectLocalStorage,
  runLosslessLocalSlimming,
  type LocalStorageReport,
} from './services/storage-maintenance';

export function StorageMaintenancePanel({
  repository,
  onOpenSync,
  onLogsCleared,
}: {
  repository: Repository;
  onOpenSync?: () => void;
  onLogsCleared?: () => void;
}) {
  const [report, setReport] = useState<LocalStorageReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [cloudSnap, setCloudSnap] = useState<CloudRuntimeStatus>(() => cloudSyncRuntime.snapshot());
  const [cloudReport, setCloudReport] = useState<CloudStorageReport | null>(null);
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudProgress, setCloudProgress] = useState('');

  async function refresh() {
    setLoading(true);
    try {
      const [localReport] = await Promise.all([
        inspectLocalStorage(repository),
        storageInfo().catch(() => undefined),
      ]);
      setReport(localReport);
    } catch (e) {
      setError('读取本机存储状态失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    cloudSyncRuntime.attach(repository);
    setCloudSnap(cloudSyncRuntime.snapshot());
    return cloudSyncRuntime.subscribe(() => setCloudSnap(cloudSyncRuntime.snapshot()));
  }, [repository]);

  async function handleLosslessSlim() {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await runLosslessLocalSlimming(repository, 20);
      await refresh();
      const parts: string[] = [];
      if (res.compactedRecords > 0) parts.push(`压缩资料 ${res.compactedRecords} 条`);
      if (res.compactedChanges > 0) parts.push(`压缩变更 ${res.compactedChanges} 条`);
      if (res.compactedConflicts > 0) parts.push(`压缩冲突归档 ${res.compactedConflicts} 条`);
      if (res.prunedChanges > 0) parts.push(`清理冗余变更流水 ${res.prunedChanges} 条`);
      if (res.deletedOrphanBlobs > 0) parts.push(`回收孤立图片 ${res.deletedOrphanBlobs} 个`);
      if (res.deletedExpiredLeases > 0) parts.push(`清理过期租约 ${res.deletedExpiredLeases} 项`);
      if (!parts.length) {
        setNotice('本机存储已处于紧凑状态，没有发现可回收的冗余数据。');
      } else {
        setNotice(`无损瘦身完成：${parts.join('、')}，共释放约 ${formatStorageBytes(res.totalEstimatedFreedBytes)}。`);
      }
    } catch (e) {
      setError('无损瘦身失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  async function handleClearCache(target: 'vectors' | 'logs' | 'conflicts') {
    if (busy) return;
    const confirmText =
      target === 'vectors'
        ? '确认清空当前设备的本地向量索引与未完成构建草稿？不会删除任何故事正文、图片、模型配置或自定义检索词，后续如需语义检索可随时重建。'
        : target === 'logs'
          ? '确认清空本机运行日志？'
          : '确认清空所有已保存的同步冲突归档？建议在确认不再需要旧冲突副本后再清理。';
    if (!confirm(confirmText)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const msg = await clearLocalCacheTarget(repository, target);
      if (target === 'logs') onLogsCleared?.();
      await refresh();
      setNotice(msg);
    } catch (e) {
      setError('清理失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  }

  async function handleInspectCloud() {
    if (cloudBusy || cloudSnap.running) return;
    setCloudBusy(true);
    setError('');
    setCloudProgress('正在读取云端存储统计…');
    try {
      const next = await cloudSyncRuntime.inspectCloudStorage();
      setCloudReport(next);
      setCloudProgress('');
    } catch (e) {
      setCloudProgress('');
      setError('读取云端占用失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setCloudBusy(false);
    }
  }

  async function handleCleanupCloud() {
    if (cloudBusy || cloudSnap.running) return;
    setCloudBusy(true);
    setError('');
    setNotice('');
    setCloudProgress('正在扫描并瘦身云端冗余数据…');
    try {
      const summary = await cloudSyncRuntime.cleanupCloudStorage(msg => setCloudProgress(msg));
      setCloudReport(summary.after);
      setCloudProgress('');
      const freed = Math.max(0, summary.before.estimatedTotalBytes - summary.after.estimatedTotalBytes);
      setNotice(`云端瘦身完成：当前估算占用 ${formatStorageBytes(summary.after.estimatedTotalBytes)}（本次减少约 ${formatStorageBytes(freed)}）。`);
    } catch (e) {
      setCloudProgress('');
      setError('云端瘦身失败：' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setCloudBusy(false);
    }
  }

  const s = report?.stats;
  const anyCloudBusy = cloudBusy || cloudSnap.running;

  return (
    <div className="storage-maintenance-hub">
      <DismissibleBanner kind="error" message={error} onDismiss={() => setError('')} />
      <DismissibleBanner kind="status" message={notice} onDismiss={() => setNotice('')} />

      <section className="inline-panel">
        <div className="storage-panel-header">
          <h3>本机存储全景</h3>
          <button type="button" disabled={busy || loading} onClick={() => void refresh()}>
            <Icon name="refresh" /> {loading ? '统计中…' : '刷新诊断'}
          </button>
        </div>
        <p className="hint">按类别统计本机数据库与浏览器缓存占用，便于定位长对话后的体积膨胀。</p>

        {report && s && (
          <>
            <div className="storage-stats-grid">
              <div className="storage-stat-card">
                <small>活跃故事与资料</small>
                <strong>{formatStorageBytes(report.activeRecordsBytes)}</strong>
                <span>{report.activeRecordsCount} 条有效记录</span>
              </div>
              <div className="storage-stat-card">
                <small>已删除同步墓碑</small>
                <strong>{formatStorageBytes(s.deletedRecordsBytes)}</strong>
                <span>{s.deletedRecordsCount} 条软删除占位</span>
              </div>
              <div className="storage-stat-card">
                <small>变更流水（changes）</small>
                <strong>{formatStorageBytes(s.changesBytes)}</strong>
                <span>{s.changesCount} 条{s.changesCount > 20 ? '（可无损裁剪）' : ''}</span>
              </div>
              <div className="storage-stat-card">
                <small>图片缓存（blobs）</small>
                <strong>{formatStorageBytes(s.blobsBytes)}</strong>
                <span>
                  {s.blobsCount} 个{s.orphanBlobsCount > 0 ? ` · 孤立 ${s.orphanBlobsCount} 个（${formatStorageBytes(s.orphanBlobsBytes)}）` : ' · 无孤立项'}
                </span>
              </div>
              <div className="storage-stat-card">
                <small>本地向量与草稿</small>
                <strong>{formatStorageBytes(s.vectorBytes)}</strong>
                <span>正式 {s.vectorCount} 段{s.vectorDraftCount > 0 ? ` / 草稿 ${s.vectorDraftCount} 段` : ''}</span>
              </div>
              <div className="storage-stat-card">
                <small>历史与冲突归档</small>
                <strong>{formatStorageBytes(s.historyBytes + s.conflictsBytes)}</strong>
                <span>正文历史 {s.historyCount} 份 · 冲突 {s.conflictsCount} 条</span>
              </div>
            </div>

            <p className="hint">
              IndexedDB 数据估算：{formatStorageBytes(report.indexedDbTotalBytes)}
              {' · '}运行日志：{report.logsCount} 条（{formatStorageBytes(report.logsBytes)}）
              {report.browserUsageBytes !== null && report.browserQuotaBytes !== null
                ? ` · 浏览器总占用：${formatStorageBytes(report.browserUsageBytes)} / ${formatStorageBytes(report.browserQuotaBytes)}`
                : ''}
              {report.persisted !== null ? ` · 持久保护：${report.persisted ? '已开启' : '未开启'}` : ''}
            </p>
          </>
        )}

        <div className="inline-actions-row">
          <button type="button" className="btn-primary" disabled={busy || loading} onClick={() => void handleLosslessSlim()}>
            {busy ? '正在瘦身…' : '一键无损瘦身本机存储'}
          </button>
        </div>
        <p className="hint">
          无损瘦身会压缩历史消息冗余快照与旧传输回执、裁剪变更流水、回收已删除角色/背景留下的孤立图片、清理过期生成租约；绝不删除任何正常故事、人物卡、世界书与设置。
        </p>
      </section>

      <section className="inline-panel">
        <h3>按需清理本机缓存</h3>
        <p className="hint">以下缓存均可在需要时重新生成，清理后可进一步释放手机与浏览器存储空间。</p>
        <div className="inline-actions-row">
          <button type="button" disabled={busy || loading || (s ? s.vectorBytes === 0 : false)} onClick={() => void handleClearCache('vectors')}>
            清空本机向量与草稿{s && s.vectorBytes > 0 ? `（${formatStorageBytes(s.vectorBytes)}）` : ''}
          </button>
          <button type="button" disabled={busy || loading || (report ? report.logsCount === 0 : false)} onClick={() => void handleClearCache('logs')}>
            清空运行日志{report && report.logsCount > 0 ? `（${report.logsCount} 条）` : ''}
          </button>
          <button type="button" disabled={busy || loading || (s ? s.conflictsCount === 0 && s.conflictsBytes === 0 : false)} onClick={() => void handleClearCache('conflicts')}>
            清空冲突归档{s && s.conflictsCount > 0 ? `（${s.conflictsCount} 条）` : ''}
          </button>
        </div>
      </section>

      <section className="inline-panel">
        <h3>云端存储与瘦身（Cloudflare D1）</h3>
        {cloudSnap.paired && cloudSnap.unlocked ? (
          <>
            <p className="hint">对云端历史膨胀密文重新压紧并回收不再引用的大记录/图片分块，避免免费额度用满。</p>
            <div className="inline-actions-row">
              <button type="button" disabled={anyCloudBusy} onClick={() => void handleInspectCloud()}>
                查看云端占用
              </button>
              <button type="button" className="btn-primary" disabled={anyCloudBusy} onClick={() => void handleCleanupCloud()}>
                清理云端冗余并瘦身
              </button>
            </div>
            {cloudProgress && <p className="hint" role="status">{cloudProgress}</p>}
            {cloudReport && (
              <div>
                <p className="hint">
                  云端密文估算：{formatStorageBytes(cloudReport.estimatedTotalBytes)} / {formatStorageBytes(cloudReport.dbSizeLimitBytes)}
                  {' · '}资料 {cloudReport.items.count} 条（{formatStorageBytes(cloudReport.items.ciphertextBytes)}，膨胀 {cloudReport.items.bloatedCount} 条）
                  {' · '}图片分块 {cloudReport.chunks.mediaChunkCount ?? 0} 块（{formatStorageBytes(cloudReport.chunks.mediaChunkBytes ?? 0)}）
                  {' · '}大记录分块 {cloudReport.chunks.recordChunkCount ?? 0} 块（{formatStorageBytes(cloudReport.chunks.recordChunkBytes ?? 0)}）
                  {' · '}孤立分块 {cloudReport.chunks.orphanCount} 块（{formatStorageBytes(cloudReport.chunks.orphanBytes)}）
                </p>
                <details>
                  <summary>大记录分块明细（按占用排序，最多 20 条）</summary>
                  {cloudReport.recordBlobDetails?.length ? (
                    <ul>
                      {cloudReport.recordBlobDetails.map(item => (
                        <li key={item.entityId}>
                          {item.kind}/{item.entityId.slice(0, 8)}：{formatStorageBytes(item.chunkBytes)} / {item.chunkCount} 块
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="hint">当前没有占用分块的大记录。</p>
                  )}
                </details>
              </div>
            )}
          </>
        ) : (
          <div className="inline-actions-row">
            <span className="hint">
              {cloudSnap.paired
                ? '云端同步密钥尚未解锁，解锁后可查看并瘦身云端空间。'
                : '尚未配对云端同步服务；如需管理云端存储，请先完成云端配对与解锁。'}
            </span>
            {onOpenSync && (
              <button type="button" onClick={onOpenSync}>
                前往云端同步
              </button>
            )}
          </div>
        )}
      </section>

      <OfflinePanel hideStorageSummary />
    </div>
  );
}
