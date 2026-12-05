import type { RecordEntity, Session } from '../../core/models';
import type { Repository } from '../../data/repository';
import { assertLifecycleActive } from '../session-policy';

/** Removes only psychology-owned fields; messages and unrelated local/global variables remain intact. */
function scrub(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(scrub);
  const result: Record<string, unknown> = {};
  const owned = new Set(['stat_data', 'schema', '_schema', 'initialized_lorebooks', 'psychology', 'psychologyReport', 'psychologyBoundary']);
  for (const [key, child] of Object.entries(value)) {
    if (['local', 'global', 'globalBefore', 'globalAfter'].includes(key)) { result[key] = structuredClone(child); continue; }
    if (owned.has(key)) continue;
    if (key === 'baselineOwner' && child === 'psychology') result[key] = 'auxiliary';
    else result[key] = scrub(child);
  }
  return result;
}
export async function clearPsychologyExperiment(repository: Repository, expected: Session, backupConfirmed: boolean) {
  if (!backupConfirmed) throw Error('请先导出完整备份，再确认清理实验心理数据');
  await repository.command(records => {
    const session = records.find((r): r is Session => r.kind === 'session' && r.id === expected.id && !r.deletedAt);
    if (!session) throw Error('清理会话不存在');
    assertLifecycleActive(session);
    if (session.revision !== expected.revision) throw Error('清理前会话已变化，请刷新');
    const epoch = new Date().toISOString();
    return records.filter(r => r.id === session.id || r.kind === 'message' && r.sessionId === session.id).map(record => {
      const copy = structuredClone(record);
      // Do not recursively walk text, world entries, character cards or ordinary variable values.
      if (copy.kind === 'session') {
        copy.psychology = undefined;
        if (copy.auxiliary) copy.auxiliary = scrub(copy.auxiliary) as typeof copy.auxiliary;
        if (copy.stateBase) copy.stateBase = scrub(copy.stateBase) as typeof copy.stateBase;
        copy.candidateRecovery = copy.candidateRecovery ? { ...copy.candidateRecovery, psychology: false } : undefined;
        copy.sourceData = scrub(copy.sourceData);
        copy.sourceData = { ...(copy.sourceData as object ?? {}), psychologyExperimentClearedAt: epoch };
      } else if (copy.kind === 'message') {
        copy.psychologyReport = undefined;
        if (copy.auxiliary) copy.auxiliary = scrub(copy.auxiliary) as typeof copy.auxiliary;
        if (copy.auxiliaryBaseline) copy.auxiliaryBaseline = scrub(copy.auxiliaryBaseline) as typeof copy.auxiliaryBaseline;
        if (copy.replyCandidates) copy.replyCandidates = scrub(copy.replyCandidates) as typeof copy.replyCandidates;
        copy.sourceData = scrub(copy.sourceData);
        copy.sourceData = { ...(copy.sourceData as object ?? {}), psychologyClearEpoch: epoch };
      }
      return copy;
    });
  }, { idleSessions: [expected.id] });
}
