import type { RecordEntity, Session } from '../../core/models';

export class LegacyArcSyncError extends Error {}
export const psychologyEpoch = (session: Session) => (session.sourceData as { psychologyExperimentClearedAt?: string } | undefined)?.psychologyExperimentClearedAt;

/** Stop an old client from silently dropping growth or reviving cleared experimental snapshots. */
export function assertArcSyncCompatible(local: RecordEntity | undefined, remote: RecordEntity, records: Iterable<RecordEntity>) {
  if (remote.deletedAt) return;
  if (local?.kind === 'session' && remote.kind === 'session') {
    if (local.arc && !remote.arc) throw new LegacyArcSyncError('旧版本同步缺少人物弧光资料，已拒绝覆盖；请升级另一端后再同步');
    if (psychologyEpoch(local) && psychologyEpoch(local) !== psychologyEpoch(remote)) throw new LegacyArcSyncError('旧版本心理资料早于清理标记，已拒绝覆盖；请升级或使用新备份恢复');
  }
  if (remote.kind === 'message') {
    const owner = [...records].find((r): r is Session => r.kind === 'session' && r.id === remote.sessionId);
    if (owner && psychologyEpoch(owner) && (remote.sourceData as { psychologyClearEpoch?: string } | undefined)?.psychologyClearEpoch !== psychologyEpoch(owner)) throw new LegacyArcSyncError('旧消息不含心理清理版本，已暂停同步，避免实验状态回流；请在另一端升级并重新核对资料');
  }
}

/** Validate the final batch view before any record or cursor is committed. */
export function mergeArcSyncRecords(current: RecordEntity[], incoming: Iterable<RecordEntity>) {
  const original = new Map(current.map(record => [record.id, record]));
  const updates = new Map(Array.from(incoming, record => [record.id, record]));
  const merged = new Map(original);
  for (const record of updates.values()) merged.set(record.id, record);
  for (const record of updates.values()) {
    assertArcSyncCompatible(original.get(record.id), record, merged.values());
  }
  return [...merged.values()];
}
