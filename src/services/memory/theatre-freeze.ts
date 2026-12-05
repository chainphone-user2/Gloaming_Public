import { stamp, type RecordEntity, type Session, type WorldBook, type WorldEntry } from '../../core/models';
import { historyEntryValid, isArcCanonEntry, isFloorSummaryEntry, isRetrievedSummaryEntry, upsertRetrievedSummaryEntry } from '../history-book';
import { ownedBook } from './book-provenance';
import { memoryExportIdentity } from './export';

export function findParentMemoryBook(records: RecordEntity[], parent: Session): WorldBook | undefined {
  if (!parent.conversationType) return undefined;
  return records.find((r): r is WorldBook =>
    r.kind === 'worldBook' && !r.deletedAt && (ownedBook(r, parent) || r.id === parent.historyBookId),
  );
}

/**
 * Freeze an independent theatre memory book copy at the branch cutoff.
 * Entries spanning past the cutoff (any source missing from `mapping`) are NEVER copied.
 * Writes in the theatre go to its own logical theatre book and never flow back to mainline.
 */
export function freezeTheatreMemoryBook(
  records: RecordEntity[],
  projection: RecordEntity[],
  parent: Session,
  nextSession: Session,
  mapping: ReadonlyMap<string, string>,
  summaryIdMap: ReadonlyMap<string, string>,
  emptyNode?: boolean,
  evidenceMode?: boolean,
  copiedFloorById?: ReadonlyMap<string, number>,
): RecordEntity[] {
  const parentBook = findParentMemoryBook(records, parent);
  if (parentBook) {
    nextSession.worldBookIds = nextSession.worldBookIds?.filter(id => id !== parentBook.id);
    nextSession.worldIds = nextSession.worldIds?.filter(id => {
      const rec = records.find(r => r.id === id);
      return rec?.kind !== 'worldEntry' || rec.bookId !== parentBook.id;
    });
  }
  if (!parentBook || emptyNode) return [];

  const eligibleEntries = records
    .filter((r): r is WorldEntry =>
      r.kind === 'worldEntry' && !r.deletedAt && r.bookId === parentBook.id
      && !isRetrievedSummaryEntry(r)
      && !isArcCanonEntry(r)
      && !r.arcCompletionId
      && (!r.historySessionId || r.historySessionId === parent.id),
    )
    .filter(entry => {
      const srcIds = entry.memoryEvidence?.map(e => e.messageId)
        ?? entry.historySourceChecks?.map(s => s.id)
        ?? entry.historySources?.map(s => s.id)
        ?? [];
      return srcIds.length > 0 && srcIds.every(id => mapping.has(id)) && historyEntryValid(entry, projection);
    });

  if (!eligibleEntries.length) return [];

  const actor = records.find(r => r.kind === 'character' && r.id === nextSession.characterId && !r.deletedAt);
  const actorName = actor?.kind === 'character' ? actor.name : '角色';
  const theatreBookId = memoryExportIdentity('book', 'theatre', nextSession.id);
  const theatreBookTitle = `[小剧场记忆] ${actorName}｜${nextSession.title}`;
  const theatreBook: WorldBook = {
    ...stamp('worldBook'),
    id: theatreBookId,
    kind: 'worldBook',
    title: theatreBookTitle,
    enabled: parentBook.enabled,
    binding: 'manual',
    sourceData: {
      nativeMemoryBook: {
        version: 1,
        scope: 'theatre',
        ownerId: nextSession.id,
        characterId: nextSession.characterId,
        sessionId: nextSession.id,
        generatedTitle: theatreBookTitle,
      },
    },
  };

  nextSession.historyBookId = theatreBook.id;
  nextSession.worldBookIds = [...new Set([...(nextSession.worldBookIds ?? []), theatreBook.id])];

  const created: RecordEntity[] = [theatreBook];
  for (const entry of eligibleEntries) {
    const mappedSummaryIds = entry.summaryIds?.map(id => summaryIdMap.get(id)).filter((id): id is string => !!id);
    const mappedEvidence = entry.memoryEvidence?.map(ref => ({
      ...ref,
      characterId: nextSession.characterId,
      sessionId: nextSession.id,
      messageId: mapping.get(ref.messageId)!,
    }));
    const mappedChecks = entry.historySourceChecks?.map(s => ({ ...s, id: mapping.get(s.id)! }));
    const mappedSources = entry.historySources?.map(s => ({ ...s, id: mapping.get(s.id)! }));
    let nextRange = evidenceMode ? undefined : entry.historyRange;
    if (!evidenceMode && copiedFloorById) {
      const mappedIds = mappedEvidence?.map(r => r.messageId) ?? mappedChecks?.map(s => s.id) ?? mappedSources?.map(s => s.id) ?? [];
      const floors = mappedIds.map(id => copiedFloorById.get(id)).filter((n): n is number => n !== undefined);
      if (floors.length > 0) nextRange = { from: Math.min(...floors), to: Math.max(...floors) };
    }
    const nextSourceData: Record<string, unknown> = { ...(entry.sourceData as Record<string, unknown> ?? {}), memoryBookCopiedFrom: { sourceBookId: parentBook.id, sourceEntryId: entry.id } };
    if (evidenceMode) delete nextSourceData.historyGenerated;
    const copiedEntry: WorldEntry = {
      ...structuredClone(entry),
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: theatreBook.id,
      title: evidenceMode && !entry.title.startsWith('【底本】') ? `【底本】${entry.title}` : entry.title,
      historyRange: nextRange,
      historySessionId: nextSession.id,
      summaryIds: mappedSummaryIds?.length ? mappedSummaryIds : undefined,
      historySources: mappedSources,
      historySourceChecks: mappedChecks,
      memoryEvidence: mappedEvidence,
      sourceData: nextSourceData,
    };
    created.push(copiedEntry);
  }
  const copiedFloorEntries = created.filter((r): r is WorldEntry => r.kind === 'worldEntry' && isFloorSummaryEntry(r));
  if (copiedFloorEntries.length > 0) {
    const initialInjected = copiedFloorEntries.slice(-3);
    created.push(upsertRetrievedSummaryEntry(
      [],
      theatreBook.id,
      nextSession.id,
      initialInjected.map(e => `[${e.title}]\n${e.content}`).join('\n\n'),
      initialInjected.flatMap(e => e.summaryIds ?? []),
    ));
  }
  return created;
}
