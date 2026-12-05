import type {EntityKind, RecordEntity} from './models';

/** Enumerates identities only. Missing/deleted target policy remains with each caller. */
export function entityParentRefs(record: RecordEntity, usage: 'write' | 'sync' = 'write'): Array<[string, EntityKind]> {
  return record.deletedAt ? [] :
    usage === 'sync' && record.kind === 'character' && record.mainSessionId ? [[record.mainSessionId,'session']] :
    record.kind === 'memory' || record.kind === 'session' ? [[record.characterId,'character']] :
    record.kind === 'message' || record.kind === 'summary' ? [[record.sessionId,'session']] :
    record.kind === 'chapter' || record.kind === 'writingAssistantMessage' || record.kind === 'writingAssistantMemory' ? [[record.projectId,'project']] :
    record.kind === 'writingNote' && record.projectId ? [[record.projectId,'project']] : [];
}

/** Ordinary selection links. Undefined parts means legacy kind-based snapshot selection.
 * Backup projections, frozen memory evidence, permissions and deep remapping stay with their owners.
 * Preserve encounter order and optional links, including links on tombstones in legacy snapshots.
 */
export function visitSelectionReferences(record: RecordEntity, add: (id: string | null | undefined) => void, parts?: ReadonlySet<string>): void {
  const backup = parts !== undefined;
  switch (record.kind) {
    case 'character':
      if (!parts || parts.has('persona')) add(record.personaId);
      if (!parts || parts.has('world')) {record.worldBookIds?.forEach(add);record.auxiliaryWorldBookIds?.forEach(add);} break;
    case 'session':
      if (!parts || parts.has('arc')) {
        record.arc?.events.forEach(e=>{e.sources.forEach(source=>add(source.messageId));add(e.atMessageId);add(e.promotedWorldEntryId);});
        record.arc?.processed.forEach(p=>add(p.messageId));
        record.arc?.history?.remaining.forEach(p=>add(p.messageId));
        if (parts?.has('arc')) record.psychology?.initialEntryIds?.forEach(add);
      }
      if (backup && record.presetMacros) add('auxiliary-global-v1');
      add(record.characterId);if (!parts || parts.has('persona')) add(record.personaId);
      if (backup) {record.sceneState?.sources.forEach(s=>add(s.id));add(record.autoSummaryStartAfter?.messageId);}
      else {record.worldBookIds?.forEach(add);record.worldIds?.forEach(add);} break;
    case 'project':
      if (backup && record.presetMacros) add('auxiliary-global-v1');
      if (!parts || parts.has('character')) add(record.assistantConfig?.characterId);break;
    case 'chapter': case 'writingNote': add(record.projectId);break;
    case 'writingAssistantMessage': add(record.projectId);add(record.chapterId);record.sources?.forEach(s=>add(s.id));break;
    case 'writingAssistantMemory': add(record.projectId);record.sourceMessageIds?.forEach(add);break;
    case 'message': add(record.sessionId);break;
    case 'summary': add(record.sessionId);if (backup) record.sources.forEach(s=>add(s.id));break;
    case 'worldEntry':
      add(record.bookId);if (parts) {add(record.sessionId);if (parts.has('summary')) record.summaryIds?.forEach(add);if (parts.has('chat')) {record.historySources?.forEach(s=>add(s.id));record.historySourceChecks?.forEach(s=>add(s.id));record.memoryEvidence?.forEach(s=>{add(s.messageId);add(s.sessionId);add(s.characterId);});}} break;
    case 'worldBook': if (record.binding !== 'manual') add(record.targetId);
  }
}
