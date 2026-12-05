import type {WorldEntry} from '../core/models';

export const retrievedSummaryEntryTitle = '检索总结注入';

export function isRetrievedSummaryEntry(entry: WorldEntry): boolean {
  return !!(entry.sourceData as {retrievedSummaryInjection?: unknown} | undefined)?.retrievedSummaryInjection
    || entry.title === retrievedSummaryEntryTitle;
}

export function isArcCanonEntry(entry: WorldEntry): boolean {
  return Boolean((entry.sourceData as {arcCanonEntry?: unknown} | undefined)?.arcCanonEntry);
}

export function isFloorSummaryEntry(entry: WorldEntry): boolean {
  if (isArcCanonEntry(entry) || Boolean(entry.arcCompletionId)) return false;
  return entry.category === 'memory'
    && !isRetrievedSummaryEntry(entry)
    && !!(entry.summaryIds?.length || entry.historyRange || entry.memoryEvidence?.length || entry.historySourceChecks?.length || entry.historySources?.length);
}
