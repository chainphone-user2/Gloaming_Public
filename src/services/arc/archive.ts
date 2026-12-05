import type { Repository } from '../../data/repository';
import { stamp, type RecordEntity, type Session, type WorldBook, type WorldEntry } from '../../core/models';
import type { ArcEvent } from '../../core/arc';
import { memoryExportIdentity, prepareMemoryExportBook } from '../memory/export';
import { ownedBook } from '../memory/book-provenance';
import { isArcCanonEntry, memoryTextFingerprint } from '../history-book';
import { arcProjection, effectiveArcInjectionMode } from './state';

function arcCanonEntryFingerprint(entry: Pick<WorldEntry, 'title' | 'content' | 'category' | 'enabled' | 'mode' | 'keywords' | 'retrievalKeywords' | 'memoryEvidence'>) {
  return memoryTextFingerprint(JSON.stringify([
    entry.title,
    entry.content,
    entry.category,
    entry.enabled,
    entry.mode ?? 'keyword',
    entry.keywords ?? [],
    entry.retrievalKeywords ?? [],
    entry.memoryEvidence ?? [],
  ]));
}

function arcCanonEntryUnmodified(entry: WorldEntry): boolean {
  const marker = (entry.sourceData as any)?.arcCanonEntry;
  if (!marker || marker.version !== 1 || typeof marker.fingerprint !== 'string') return false;
  return marker.fingerprint === arcCanonEntryFingerprint(entry);
}

function buildCanonTitle(event: ArcEvent): string {
  const prefix = event.kind === 'lore' ? '【自设】' : event.persistent ? '【持续】' : '【稳定态】';
  return `${prefix}${event.title}`;
}

function buildCanonContent(event: ArcEvent): string {
  const lines = [event.state];
  if (event.behavior.trim()) lines.push(`后续表现：${event.behavior.trim()}`);
  const quotes = event.sources.map(s => s.quote.trim()).filter(Boolean);
  if (quotes.length) lines.push(`原话依据：${quotes.map(q => `「${q}」`).join(' / ')}`);
  return lines.join('\n');
}

export function syncArcArchiveToMemoryBook(
  records: RecordEntity[],
  session: Session,
  options: { pruneOrphans?: boolean } = {},
): RecordEntity[] {
  const projection = arcProjection(records, session);
  const valid = projection.valid;
  const completed = session.arc?.events.filter(e => e.stage === 'completed' && e.status === 'applied' && valid.has(e.id)) ?? [];
  const canonStates = projection.states.filter(
    e => e.status === 'applied' && valid.has(e.id) && (e.stage === 'established' || e.persistent === true || e.kind === 'lore'),
  );
  if (!session.conversationType || session.isGroup) return [session];

  let book = records.find((r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && ownedBook(r, session))
    ?? records.find((r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && r.id === session.historyBookId);

  const existingSessionCompleted = book
    ? records.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === book!.id && r.sessionId === session.id && Boolean(r.arcCompletionId))
    : [];
  const existingSessionCanon = book
    ? records.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === book!.id && r.historySessionId === session.id && isArcCanonEntry(r))
    : [];

  if (!completed.length && !canonStates.length && !existingSessionCompleted.length && !existingSessionCanon.length) {
    return [session];
  }

  const updates: RecordEntity[] = [];
  const now = new Date().toISOString();
  if (completed.length || canonStates.length) {
    if (!book) {
      const prepared = prepareMemoryExportBook(records, session);
      book = { ...prepared.book, enabled: true };
      const preparedBookUpdated = prepared.updates.some(r => r.kind === 'worldBook' && r.id === book!.id);
      updates.push(
        ...prepared.updates.map(r => r.kind === 'worldBook' ? { ...r, enabled: true } : r),
        ...(preparedBookUpdated ? [] : [book]),
      );
    } else if (!book.enabled) {
      book = { ...book, enabled: true };
      updates.push(book);
    }
    const hasHistoryLink = session.historyBookId === book.id;
    const hasWorldBind = !!session.worldBookIds?.includes(book.id);
    if (!hasHistoryLink || !hasWorldBind) {
      session = {
        ...session,
        historyBookId: book.id,
        worldBookIds: [...new Set([...(session.worldBookIds ?? []), book.id])],
      };
    }
  }

  if (!book) return [session];

  // A. Sync completed achievements (backward-compatible arcCompletionId semantics)
  const completedIds = new Set(completed.map(e => e.id));
  for (const event of completed) {
    if (records.some(r => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === book!.id && r.sessionId === session.id && r.arcCompletionId === event.id)) continue;
    const entryId = memoryExportIdentity('entry', book.id, session.id, event.id);
    const priorDeleted = records.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === entryId && !!r.deletedAt);
    const base = priorDeleted ? { ...priorDeleted, deletedAt: null, updatedAt: now } : { ...stamp('worldEntry'), id: entryId };
    const entry: WorldEntry = {
      ...base,
      kind: 'worldEntry',
      bookId: book.id,
      sessionId: session.id,
      arcCompletionId: event.id,
      title: '人物弧光 · ' + event.title,
      content: event.state,
      category: 'memory',
      enabled: true,
      mode: 'semantic',
      retrievalKeywords: [event.topic, event.title],
    };
    updates.push(entry);
  }
  for (const oldCompleted of existingSessionCompleted) {
    if (oldCompleted.arcCompletionId && !completedIds.has(oldCompleted.arcCompletionId)) {
      updates.push({ ...oldCompleted, deletedAt: now, updatedAt: now });
    }
  }

  // B. Sync canonical established / persistent / lore states strictly scoped to session.id (R2)
  const activeTopics = new Set<string>();
  for (const event of canonStates) {
    activeTopics.add(event.topic);
    const derivedId = memoryExportIdentity('entry', book.id, 'arc-canon', session.id, event.topic);
    const existing = existingSessionCanon.find(e => (e.sourceData as any)?.arcCanonEntry?.topic === event.topic)
      ?? existingSessionCanon.find(e => e.id === derivedId);
    if (existing && !arcCanonEntryUnmodified(existing)) continue;

    const priorDeleted = !existing
      ? records.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === derivedId && !!r.deletedAt)
      : undefined;
    // Safe tombstone revival (R2): retain ONLY id/revision/parentRevision, rebuild all business fields cleanly.
    const identityBase = existing
      ? { id: existing.id, revision: existing.revision, parentRevision: existing.parentRevision, updatedAt: now, deletedAt: null }
      : priorDeleted
        ? { id: priorDeleted.id, revision: priorDeleted.revision, parentRevision: priorDeleted.parentRevision, updatedAt: now, deletedAt: null }
        : { ...stamp('worldEntry'), id: derivedId, updatedAt: now, deletedAt: null };

    const keywords = event.keywords?.length ? [...event.keywords] : [event.topic, event.title].filter(Boolean);
    const memoryEvidence = event.sources.length
      ? event.sources.map(s => ({
          characterId: s.characterId,
          sessionId: s.sessionId,
          messageId: s.messageId,
          candidateId: s.candidateId,
          contentVersion: s.contentVersion,
          storySequence: s.storySequence,
        }))
      : undefined;
    const resolvedMode = effectiveArcInjectionMode(event);
    const candidate: WorldEntry = {
      ...identityBase,
      kind: 'worldEntry',
      bookId: book.id,
      sessionId: session.id,
      historySessionId: session.id,
      title: buildCanonTitle(event),
      content: buildCanonContent(event),
      category: 'memory',
      enabled: false,
      mode: 'keyword',
      keywords,
      retrievalKeywords: keywords,
      ...(memoryEvidence ? { memoryEvidence } : {}),
    };
    const fp = arcCanonEntryFingerprint(candidate);
    const meta = {
      version: 1 as const,
      eventId: event.id,
      topic: event.topic,
      kind: event.kind ?? ('arc' as const),
      persistent: Boolean(event.persistent),
      injectionMode: resolvedMode,
      fingerprint: fp,
    };
    candidate.sourceData = { arcCanonEntry: meta };

    if (existing) {
      const prevMeta = (existing.sourceData as any)?.arcCanonEntry;
      if (prevMeta?.fingerprint === fp
        && prevMeta?.eventId === meta.eventId
        && prevMeta?.kind === meta.kind
        && Boolean(prevMeta?.persistent) === meta.persistent
        && prevMeta?.injectionMode === meta.injectionMode) {
        continue; // Zero writes on unchanged projection
      }
    }
    updates.push(candidate);
  }

  if (options.pruneOrphans !== false) {
    for (const oldCanon of existingSessionCanon) {
      const topic = (oldCanon.sourceData as any)?.arcCanonEntry?.topic as string | undefined;
      if (!topic || !activeTopics.has(topic)) {
        if (arcCanonEntryUnmodified(oldCanon)) {
          updates.push({
            ...oldCanon,
            content: '',
            enabled: false,
            keywords: undefined,
            retrievalKeywords: undefined,
            memoryEvidence: undefined,
            sourceData: undefined,
            deletedAt: now,
            updatedAt: now,
          });
        }
      }
    }
  }

  return [session, ...updates];
}

export const completionUpdates = syncArcArchiveToMemoryBook;

export async function backfillCompletions(repository: Repository) {
  const initialRecords = await repository.list();
  const sessions = initialRecords.filter((r): r is Session =>
    r.kind === 'session' && !r.deletedAt && !!r.arc?.events.some(e => e.stage === 'completed' && e.status === 'applied'),
  );
  for (const candidate of sessions) {
    try {
      const preview = syncArcArchiveToMemoryBook(initialRecords, candidate, { pruneOrphans: false });
      const needsWrite = preview[0] !== candidate || preview.length > 1;
      if (!needsWrite) continue;
      await repository.command(records => {
        const session = records.find((r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === candidate.id);
        if (!session) return [];
        // Never prune orphans or touch unmodified session revisions during boot backfill
        // before cloud sync has pulled newer events from other devices.
        const changes = syncArcArchiveToMemoryBook(records, session, { pruneOrphans: false });
        const sessionChanged = changes[0] !== session;
        if (sessionChanged) return changes;
        return changes.length > 1 ? changes.slice(1) : [];
      });
    } catch {
      // Single-session provenance/book conflict must not block application boot.
    }
  }
}
