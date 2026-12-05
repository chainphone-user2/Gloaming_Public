import type { MemorySource, Message, RecordEntity, Session, SourceRef, Summary, WorldBook, WorldEntry } from '../../core/models';
import type { Repository } from '../../data/repository';
import { appendLog } from '../app-log';
import { createSummary, sessionMessages, sourceRefOf } from '../continuity';
import { historyEntryUnmodified, historySummaryRecords, isRetrievedSummaryEntry, parseMemoryResult, type MemoryIndex } from '../history-book';
import { messageViews } from '../message-views';
import { modelFor } from '../model-profiles';
import { generate } from '../provider';
import { hasUnresolvedPsychologyRecovery } from '../psychology/runtime';
import { assertSessionWritable } from '../session-policy';
import { assertStateReady } from '../state-recovery';
import { activeSummaries } from '../summarization';
import { indexSummaryRecords, type SummaryIndexResult } from '../summary-index';
import { summaryValid } from '../summary-valid';
import { bookOwner, ownedBook } from './book-provenance';
import { evidenceChecker, readConversationEvidence, type EvidenceChange, type EvidenceReference } from './evidence-access';
import { memoryExportIdentity } from './export';
import { messageSources } from './frame';
import {
  MEMORY_DESENSITIZE_SETTING_KEY,
  MEMORY_SAFE_DESENSITIZE_PROMPT,
  sanitizeMemoryPayload,
} from './desensitize';

export type FloorOverlapKind = 'none' | 'exact' | 'contains' | 'partial';

export interface FloorReplacedEntry {
  id: string;
  title: string;
  content: string;
  historyRange?: { from: number; to: number };
  manuallyEdited: boolean;
  revision: string;
}

export interface FloorRangePreview {
  sessionId: string;
  from: number;
  to: number;
  totalFloors: number;
  selectedFloors: number[];
  skippedFloors: number[];
  selectedMessages: Message[];
  evidenceReferences: EvidenceReference[];
  estimatedChars: number;
  snippets: Array<{ floor: number; speaker: string; text: string }>;
  targetBook: {
    id: string | null;
    title: string;
    exists: boolean;
    enabled: boolean;
    bound: boolean;
    scopeLabel: string;
  };
  overlapKind: FloorOverlapKind;
  overlappingSummaryIds: string[];
  replacedEntries: FloorReplacedEntry[];
  suggestedRange?: { from: number; to: number };
  hasManualConflict: boolean;
  canGenerate: boolean;
  reason?: string;
}

export interface NextFloorRangeSuggestion {
  hasMore: boolean;
  coveredCount: number;
  uncoveredCount: number;
  from: number;
  to: number;
  preview: FloorRangePreview | null;
}

export interface FloorSummaryDraft {
  sessionId: string;
  characterId: string;
  from: number;
  to: number;
  merge: boolean;
  model: string;
  text: string;
  memoryIndex: MemoryIndex;
  sources: SourceRef[];
  memorySources?: MemorySource[];
  evidenceReferences: EvidenceReference[];
  supersedes: string[];
  targetBookTitle: string;
  replacedEntries: FloorReplacedEntry[];
  hasManualConflict: boolean;
  snapshot: {
    lifecycle: string;
    activeSummaryIds: string[];
    sourceFloors: Record<string, number>;
    targetBookId: string | null;
    targetBookRevision: string | null;
    targetEntryRevisions: Record<string, string>;
  };
}

export interface FloorSummaryCommitResult {
  summary: Summary;
  entry: WorldEntry;
  book: WorldBook;
  indexResult?: SummaryIndexResult;
}

function resolveTargetBookInfo(records: RecordEntity[], session: Session) {
  const actor = records.find(r => r.kind === 'character' && r.id === session.characterId && !r.deletedAt);
  const actorName = actor?.kind === 'character' ? actor.name : '角色';
  if (session.conversationType) {
    const owned = records.find((r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && ownedBook(r, session))
      ?? records.find((r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && r.id === session.historyBookId && r.historyForSessionId === session.id && records.some(e => e.kind === 'worldEntry' && e.bookId === r.id && e.arcCompletionId && e.sessionId === session.id));
    const derivedId = memoryExportIdentity('book', session.conversationType, bookOwner(session));
    const title = owned?.title ?? (session.conversationType === 'main'
      ? `[主线记忆] ${actorName}`
      : `[小剧场记忆] ${actorName}｜${session.title}`);
    const scopeLabel = session.conversationType === 'main' ? '人物主线唯一记忆书' : '小剧场独立记忆书';
    return {
      book: owned ?? null,
      id: owned?.id ?? derivedId,
      title,
      exists: !!owned,
      enabled: owned ? owned.enabled : true,
      bound: owned ? !!session.worldBookIds?.includes(owned.id) : true,
      scopeLabel,
    };
  }
  const existing = records.find((r): r is WorldBook => r.kind === 'worldBook' && r.id === session.historyBookId && !r.deletedAt);
  const title = existing?.title ?? `${actorName}-${session.title}-历史`;
  return {
    book: existing ?? null,
    id: existing?.id ?? null,
    title,
    exists: !!existing,
    enabled: existing ? existing.enabled : true,
    bound: existing ? !!session.worldBookIds?.includes(existing.id) : true,
    scopeLabel: '旧会话历史世界书',
  };
}

function isLegacyEligible(message: Message, session: Session) {
  return !message.deletedAt && !message.contextExcluded
    && (!session.conversationType || !message.incomplete && !message.replyDependencyInvalidated);
}

function selectEligibleInSession(records: RecordEntity[], session: Session, messages: Message[]) {
  if (session.conversationType && !session.isGroup) {
    const rows = readConversationEvidence(records, { characterId: session.characterId, sessionId: session.id });
    const byId = new Map(rows.map(row => [row.reference.messageId, row.reference]));
    return {
      isEligible: (message: Message) => byId.has(message.id),
      evidenceOf: (message: Message) => byId.get(message.id),
    };
  }
  return {
    isEligible: (message: Message) => isLegacyEligible(message, session),
    evidenceOf: (_message: Message) => undefined as EvidenceReference | undefined,
  };
}

function rangesOverlap(aFrom: number, aTo: number, bFrom: number, bTo: number) {
  return aFrom <= bTo && bFrom <= aTo;
}

function liveRangeForMessageIds(
  messageIds: string[],
  floorById: ReadonlyMap<string, number>,
  fallback: { from: number; to: number },
): { from: number; to: number } {
  const floors = messageIds.map(id => floorById.get(id)).filter((n): n is number => n !== undefined);
  if (!floors.length) return fallback;
  return { from: Math.min(...floors), to: Math.max(...floors) };
}

function entryLiveRange(entry: WorldEntry, floorById: ReadonlyMap<string, number>): { from: number; to: number } {
  return liveRangeForMessageIds(
    entry.memoryEvidence?.map(ref => ref.messageId)
      ?? entry.historySourceChecks?.map(s => s.id)
      ?? entry.historySources?.map(s => s.id)
      ?? [],
    floorById,
    entry.historyRange!,
  );
}

/** Local, free preview of a floor range before calling any model. */
export function previewFloorRange(
  records: RecordEntity[],
  sessionId: string,
  from: number,
  to: number,
): FloorRangePreview {
  const session = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
  if (!session) throw Error('会话已不存在');
  const messages = sessionMessages(records.filter((r): r is Message => r.kind === 'message'), session.id);
  const target = resolveTargetBookInfo(records, session);
  const baseTarget = {
    id: target.id,
    title: target.title,
    exists: target.exists,
    enabled: target.enabled,
    bound: target.bound,
    scopeLabel: target.scopeLabel,
  };

  if (!messages.length) {
    return {
      sessionId, from, to, totalFloors: 0,
      selectedFloors: [], skippedFloors: [], selectedMessages: [], evidenceReferences: [],
      estimatedChars: 0, snippets: [], targetBook: baseTarget,
      overlapKind: 'none', overlappingSummaryIds: [], replacedEntries: [],
      hasManualConflict: false, canGenerate: false, reason: '当前会话尚无消息',
    };
  }
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > messages.length) {
    return {
      sessionId, from, to, totalFloors: messages.length,
      selectedFloors: [], skippedFloors: [], selectedMessages: [], evidenceReferences: [],
      estimatedChars: 0, snippets: [], targetBook: baseTarget,
      overlapKind: 'none', overlappingSummaryIds: [], replacedEntries: [],
      hasManualConflict: false, canGenerate: false, reason: `楼层范围无效（当前共 ${messages.length} 楼）`,
    };
  }

  let selector: ReturnType<typeof selectEligibleInSession>;
  try {
    selector = selectEligibleInSession(records, session, messages);
  } catch (error) {
    return {
      sessionId, from, to, totalFloors: messages.length,
      selectedFloors: [], skippedFloors: [], selectedMessages: [], evidenceReferences: [],
      estimatedChars: 0, snippets: [], targetBook: baseTarget,
      overlapKind: 'none', overlappingSummaryIds: [], replacedEntries: [],
      hasManualConflict: false, canGenerate: false,
      reason: error instanceof Error ? error.message : '会话来源暂不可读取',
    };
  }

  const selectedMessages: Message[] = [];
  const selectedFloors: number[] = [];
  const skippedFloors: number[] = [];
  const evidenceReferences: EvidenceReference[] = [];
  for (let floor = from; floor <= to; floor++) {
    const message = messages[floor - 1];
    if (selector.isEligible(message)) {
      selectedMessages.push(message);
      selectedFloors.push(floor);
      const ref = selector.evidenceOf(message);
      if (ref) evidenceReferences.push(ref);
    } else {
      skippedFloors.push(floor);
    }
  }

  const floorById = new Map(messages.map((m, idx) => [m.id, idx + 1]));
  const summaries = activeSummaries(
    records.filter((r): r is Summary => r.kind === 'summary' && r.sessionId === session.id),
    messages,
  );
  const summaryRanges = summaries.map(s => ({
    summary: s,
    range: liveRangeForMessageIds(s.sources.map(p => p.id), floorById, { from: s.from, to: s.to }),
  }));
  const overlappingSummaries = summaryRanges
    .filter(({ range }) => rangesOverlap(range.from, range.to, from, to))
    .map(({ summary, range }) => ({ summary, range }));

  const bookEntries = target.book
    ? records.filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === target.book!.id
      && (!r.historySessionId || r.historySessionId === session.id) && !!r.historyRange)
    : [];
  const entryRanges = bookEntries.map(e => ({
    entry: e,
    range: entryLiveRange(e, floorById),
  }));
  const overlappingEntries = entryRanges
    .filter(({ range }) => rangesOverlap(range.from, range.to, from, to))
    .map(({ entry, range }) => ({ entry, range }));

  const allRanges: Array<{ from: number; to: number }> = [
    ...overlappingSummaries.map(({ range }) => range),
    ...overlappingEntries.map(({ range }) => range),
  ];

  let overlapKind: FloorOverlapKind = 'none';
  let suggestedRange: { from: number; to: number } | undefined;
  if (allRanges.length > 0) {
    const anyOutside = allRanges.some(r => r.from < from || r.to > to);
    if (anyOutside) {
      overlapKind = 'partial';
      suggestedRange = {
        from: Math.min(from, ...allRanges.map(r => r.from)),
        to: Math.max(to, ...allRanges.map(r => r.to)),
      };
    } else if (allRanges.some(r => r.from === from && r.to === to)) {
      overlapKind = 'exact';
    } else {
      overlapKind = 'contains';
    }
  }

  const replacedEntries: FloorReplacedEntry[] = overlappingEntries.map(({ entry }) => ({
    id: entry.id,
    title: entry.title,
    content: entry.content,
    historyRange: entry.historyRange,
    manuallyEdited: !historyEntryUnmodified(entry, records),
    revision: entry.revision,
  }));

  const estimatedChars = selectedMessages.reduce((sum, message) => sum + messageViews(message, session).extraction.length, 0);
  const snippetIndexes = selectedMessages.length <= 2
    ? selectedMessages.map((_, idx) => idx)
    : [0, selectedMessages.length - 1];
  const snippets = snippetIndexes.map(idx => {
    const message = selectedMessages[idx];
    const body = messageViews(message, session).extraction.replace(/\s+/g, ' ').trim();
    return {
      floor: selectedFloors[idx],
      speaker: message.speakerName ?? message.role,
      text: body.length > 100 ? body.slice(0, 100) + '…' : body,
    };
  });

  const hasManualConflict = replacedEntries.some(e => e.manuallyEdited);
  const canGenerate = selectedMessages.length > 0;
  const reason = !selectedMessages.length
    ? '所选范围没有可发送消息（已跳过不可用或未完成楼层）'
    : overlapKind === 'partial'
      ? `所选范围与已有条目部分重叠，建议扩大到第 ${suggestedRange!.from}—${suggestedRange!.to} 楼以完整替换`
      : undefined;

  return {
    sessionId, from, to, totalFloors: messages.length,
    selectedFloors, skippedFloors, selectedMessages, evidenceReferences,
    estimatedChars, snippets, targetBook: baseTarget,
    overlapKind,
    overlappingSummaryIds: overlappingSummaries.map(({ summary }) => summary.id),
    replacedEntries,
    suggestedRange,
    hasManualConflict,
    canGenerate,
    reason,
  };
}

/** Local, free calculation of the next uncovered floor segment. */
export function suggestNextFloorRange(
  records: RecordEntity[],
  sessionId: string,
  step?: number,
): NextFloorRangeSuggestion {
  const session = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
  if (!session) throw Error('会话已不存在');
  const messages = sessionMessages(records.filter((r): r is Message => r.kind === 'message'), session.id);
  const summaries = activeSummaries(
    records.filter((r): r is Summary => r.kind === 'summary' && r.sessionId === session.id),
    messages,
  );
  const coveredIds = new Set(summaries.flatMap(s => s.sources.map(p => p.id)));
  const selector = selectEligibleInSession(records, session, messages);
  const eligibleFloors = messages
    .map((message, index) => ({ message, floor: index + 1 }))
    .filter(({ message }) => selector.isEligible(message));
  const uncovered = eligibleFloors.filter(({ message }) => !coveredIds.has(message.id));
  const coveredCount = eligibleFloors.length - uncovered.length;
  if (!uncovered.length) {
    return { hasMore: false, coveredCount, uncoveredCount: 0, from: 0, to: 0, preview: null };
  }
  const chunk = Math.max(1, Math.min(500, Math.floor(step ?? session.summaryEvery ?? 20)));
  const from = uncovered[0].floor;
  const floorById = new Map(messages.map((m, idx) => [m.id, idx + 1]));
  const nextCoveredAfterFrom = summaries
    .flatMap(s => s.sources.map(p => floorById.get(p.id)).filter((n): n is number => n !== undefined))
    .filter(floor => floor > from)
    .sort((a, b) => a - b)[0];
  const maxFloor = nextCoveredAfterFrom !== undefined ? nextCoveredAfterFrom - 1 : messages.length;
  const segment = uncovered.filter(item => item.floor <= maxFloor).slice(0, chunk);
  const to = segment.at(-1)?.floor ?? from;
  return {
    hasMore: true,
    coveredCount,
    uncoveredCount: uncovered.length,
    from,
    to,
    preview: previewFloorRange(records, sessionId, from, to),
  };
}

/** Generate a summary draft with the model without writing to the repository. */
export async function draftFloorSummary(
  repository: Repository,
  session: Session,
  from: number,
  to: number,
  options: {
    merge?: boolean;
    fallback?: Parameters<typeof modelFor>[3];
    signal?: AbortSignal;
    allowPartialOverlap?: boolean;
  } = {},
): Promise<FloorSummaryDraft> {
  if (session.conversationType && ((session.branchState ?? 'active') !== 'active' || hasUnresolvedPsychologyRecovery(session))) {
    throw Error('会话已结束或心理状态待恢复，不能生成摘要');
  }
  const records = await repository.list();
  const live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id && !r.deletedAt);
  if (!live) throw Error('会话已不存在');
  assertSessionWritable(live);
  if (live.conversationType) assertStateReady(live);

  const effectiveSession: Session = {
    ...live,
    summaryProfileId: session.summaryProfileId !== undefined ? session.summaryProfileId : live.summaryProfileId,
    summaryModel: session.summaryModel !== undefined ? session.summaryModel : live.summaryModel,
    summaryLength: session.summaryLength ?? live.summaryLength,
    overviewLength: session.overviewLength ?? live.overviewLength,
  };

  const preview = previewFloorRange(records, live.id, from, to);
  if (!preview.canGenerate) throw Error(preview.reason ?? '所选范围不可总结');
  if (preview.overlapKind === 'partial' && !options.allowPartialOverlap) {
    throw Error(preview.reason ?? '所选范围与已有条目部分重叠，请扩大到完整旧条目范围');
  }

  const messages = sessionMessages(records.filter((r): r is Message => r.kind === 'message'), live.id);
  const floorById = new Map(messages.map((m, idx) => [m.id, idx + 1]));
  const activeList = activeSummaries(
    records.filter((r): r is Summary => r.kind === 'summary' && r.sessionId === live.id),
    messages,
  );
  const activeWithRanges = activeList.map(summary => ({
    summary,
    range: liveRangeForMessageIds(summary.sources.map(p => p.id), floorById, { from: summary.from, to: summary.to }),
  }));
  const merge = !!options.merge;
  const previousItems = merge ? activeWithRanges.filter(item => item.range.to < from) : [];
  const previous = previousItems.map(item => item.summary);
  if (merge && previousItems.length > 0) {
    const prevEnd = Math.max(...previousItems.map(item => item.range.to));
    const coveredByPrev = new Set(previous.flatMap(s => s.sources.map(p => p.id)));
    const selector = selectEligibleInSession(records, live, messages);
    const gapFloors: number[] = [];
    for (let floor = prevEnd + 1; floor < from; floor++) {
      const msg = messages[floor - 1];
      if (msg && selector.isEligible(msg) && !coveredByPrev.has(msg.id)) gapFloors.push(floor);
    }
    if (gapFloors.length > 0) {
      throw Error(`整合范围存在未覆盖的中间楼层（第 ${gapFloors[0]}—${gapFloors.at(-1)} 楼），请先总结中间楼层或将起始楼扩大到第 ${gapFloors[0]} 楼`);
    }
  }
  const selected = preview.selectedMessages;

  const { config, key } = await modelFor(repository, effectiveSession, 'summary', options.fallback);
  const sourceText = selected.map(message =>
    `第${messages.findIndex(item => item.id === message.id) + 1}楼 [${message.speakerName ?? message.role}] (${message.role}; messageId=${message.id}): ${messageViews(message, effectiveSession).extraction}`
  ).join('\n');
  const oldText = previous.map(s => s.text).join('\n');
  const lengthSetting = merge ? effectiveSession.overviewLength : effectiveSession.summaryLength;
  const lengths = { short: 300, standard: 800, detailed: 1800, custom: lengthSetting?.characters ?? 800 };
  const target = lengthSetting
    ? lengths[lengthSetting.mode]
    : Math.max(80, Math.min(1800, Math.floor((sourceText.length + oldText.length) * 0.35)));
  const safeDesensitize = effectiveSession.memorySafeDesensitize !== false;
  const customRules = effectiveSession.memoryDesensitizeRules
    ?? (await repository.setting<string>(MEMORY_DESENSITIZE_SETTING_KEY));
  const instruction = `你是剧情记忆编辑。将旧摘要和新增对话合并提炼成一份可替代旧摘要的中文摘要，目标不超过${target}字。分为：事件与决定、关系与人物变化、关键承诺与未决事项、当前状态。保留因果、归属、关键细节，区分事实/传闻/推测；删除寒暄、重复和过时状态。不得逐楼复制或添加剧情。没有的栏目省略。只输出JSON：{"summary":"摘要正文","title":"本段标题","keywords":["人物、地点、物品、承诺检索词"],"dictionary":[{"term":"名词或别名","description":"仅依据原文的含义或对应关系"}]}。词典不编造，每项简短，最多20词。` + (safeDesensitize ? '\n' + MEMORY_SAFE_DESENSITIZE_PROMPT : '');

  const timeoutSignal = (signal?: AbortSignal) => signal
    ? AbortSignal.any([signal, AbortSignal.timeout(120000)])
    : AbortSignal.timeout(120000);

  let text = await generate(
    config, key, instruction,
    [{ role: 'user', text: '旧摘要：\n' + (oldText || '无') + '\n新增对话：\n' + sourceText }],
    timeoutSignal(options.signal),
  );
  let parsed = parseMemoryResult(text);
  text = parsed.text;
  let memoryIndex = parsed.index;
  const limit = Math.max(160, Math.floor((sourceText.length + oldText.length) * 0.75));
  if (text.length > limit) {
    text = await generate(
      config, key,
      `将以下摘要再次压缩至${Math.max(80, Math.floor(limit * 0.7))}字内，保留重要事实/关系/决定/承诺，禁止复述整段原话。只返回摘要。` + (safeDesensitize ? '\n' + MEMORY_SAFE_DESENSITIZE_PROMPT : ''),
      [{ role: 'user', text }],
      timeoutSignal(options.signal),
    );
    parsed = parseMemoryResult(text);
    text = parsed.text;
    if (parsed.index.keywords.length) memoryIndex = parsed.index;
    if (text.length > limit) throw Error('模型未有效压缩，未替换旧总结。请换总结模型或缩小范围后重试。');
  }
  if (safeDesensitize) {
    const cleaned = sanitizeMemoryPayload(text, memoryIndex, customRules);
    text = cleaned.text;
    memoryIndex = cleaned.index;
  }
  options.signal?.throwIfAborted();

  const combinedSources = [...previous.flatMap(s => s.sources), ...selected.map(sourceRefOf)];
  const sources = [...new Map(combinedSources.map(s => [s.id, s])).values()];
  const effectiveFrom = Math.min(from, ...previousItems.map(item => item.range.from));
  const targetBook = resolveTargetBookInfo(records, live);
  const replacedEntries = merge && targetBook.book
    ? previewFloorRange(records, live.id, effectiveFrom, to).replacedEntries
    : preview.replacedEntries;
  const replacedIds = new Set(replacedEntries.map(item => item.id));
  const replacedEntrySummaryIds = records
    .filter((r): r is WorldEntry => r.kind === 'worldEntry' && replacedIds.has(r.id))
    .flatMap(r => r.summaryIds ?? []);

  const supersedes = [...new Set([
    ...previous.map(s => s.id),
    ...preview.overlappingSummaryIds,
    ...replacedEntrySummaryIds,
    ...records
      .filter((record): record is Summary => {
        if (record.kind !== 'summary' || record.sessionId !== live.id || record.deletedAt) return false;
        const r = liveRangeForMessageIds(record.sources.map(p => p.id), floorById, { from: record.from, to: record.to });
        return r.from === effectiveFrom && r.to === to;
      })
      .map(record => record.id),
  ])];

  const sourceFloors: Record<string, number> = {};
  for (const source of sources) {
    const floor = floorById.get(source.id);
    if (floor !== undefined) sourceFloors[source.id] = floor;
  }

  let evidenceReferences = preview.evidenceReferences;
  if (merge && live.conversationType && !live.isGroup && previous.length) {
    const allEvidence = readConversationEvidence(records, { characterId: live.characterId, sessionId: live.id });
    const byId = new Map(allEvidence.map(row => [row.reference.messageId, row.reference]));
    evidenceReferences = sources.flatMap(s => {
      const ref = byId.get(s.id);
      return ref ? [ref] : [];
    });
  }

  const targetEntryRevisions: Record<string, string> = {};
  for (const item of replacedEntries) targetEntryRevisions[item.id] = item.revision;

  return {
    sessionId: live.id,
    characterId: live.characterId,
    from: effectiveFrom,
    to,
    merge,
    model: config.model,
    text,
    memoryIndex,
    sources,
    memorySources: live.conversationType
      ? messageSources(records)
          .filter(s => sources.some(p => p.id === s.id))
          .map(s => (s.candidateId && typeof s.contentVersion === 'string' && /^sha256:[a-f0-9]{64}$/.test(s.contentVersion) ? { ...s, text: '' } : s))
      : undefined,
    evidenceReferences,
    supersedes,
    targetBookTitle: preview.targetBook.title,
    replacedEntries,
    hasManualConflict: replacedEntries.some(e => e.manuallyEdited),
    snapshot: {
      lifecycle: JSON.stringify(live.lifecycle),
      activeSummaryIds: activeList.map(item => item.id).sort(),
      sourceFloors,
      targetBookId: targetBook.book?.id ?? null,
      targetBookRevision: targetBook.book?.revision ?? null,
      targetEntryRevisions,
    },
  };
}

/** Atomically verify evidence & target book state, then commit Summary + Memory Book Entry together. */
export async function commitFloorSummary(
  repository: Repository,
  draft: FloorSummaryDraft,
  options: { forceOverwriteManual?: boolean; signal?: AbortSignal; skipIncrementalIndex?: boolean } = {},
): Promise<FloorSummaryCommitResult> {
  options.signal?.throwIfAborted();
  let committedSummaryId = '';
  let committedEntryId = '';
  let committedBookId = '';

  await repository.command(current => {
    options.signal?.throwIfAborted();
    const live = current.find((r): r is Session => r.kind === 'session' && r.id === draft.sessionId && !r.deletedAt);
    if (!live || JSON.stringify(live.lifecycle) !== draft.snapshot.lifecycle) {
      throw Error('草稿期间会话生命周期已变化，未写入记忆书');
    }
    assertSessionWritable(live);
    if (live.conversationType) assertStateReady(live);

    const currentMessages = sessionMessages(current.filter((r): r is Message => r.kind === 'message'), live.id);
    if (live.conversationType && !live.isGroup) {
      if (!draft.evidenceReferences.length || draft.evidenceReferences.length !== draft.sources.length) {
        throw Error('草稿缺少完整原文来源引用，未写入记忆书');
      }
      const checkEvidence = evidenceChecker(current);
      for (const ref of draft.evidenceReferences) {
        const change = checkEvidence({ characterId: live.characterId, sessionId: live.id }, ref);
        if (change !== 'unchanged') {
          const reasonMap: Record<Exclude<EvidenceChange, 'unchanged'>, string> = {
            edited: '原文已编辑',
            deleted: '原楼层已删除',
            'candidate-changed': '原楼层已切换回复候选',
            unavailable: '原文来源暂不可用',
          };
          throw Error(`草稿期间${reasonMap[change]}，未写入记忆书，请重新生成`);
        }
      }
    }

    const commitFloorById = new Map(currentMessages.map((m, idx) => [m.id, idx + 1]));
    for (const [sourceId, expectedFloor] of Object.entries(draft.snapshot.sourceFloors)) {
      if (commitFloorById.get(sourceId) !== expectedFloor) {
        throw Error('草稿期间楼层顺序已变化，未写入记忆书，请重新预览后生成');
      }
    }

    const candidate = createSummary(live.id, draft.text, currentMessages, draft.from, draft.to, draft.model);
    candidate.sources = draft.sources;
    candidate.memorySources = draft.memorySources;
    candidate.memoryIndex = draft.memoryIndex;
    candidate.supersedes = draft.supersedes;
    candidate.summaryRole = draft.merge ? 'overview' : 'segment';
    candidate.historyStored = true;
    if (!summaryValid(candidate, currentMessages)) {
      throw Error('草稿期间原消息已变化，未写入记忆书，请重新生成');
    }

    const currentSummaries = current.filter((r): r is Summary => r.kind === 'summary' && r.sessionId === live.id);
    const currentActiveIds = activeSummaries(currentSummaries, currentMessages).map(item => item.id).sort();
    if (JSON.stringify(currentActiveIds) !== JSON.stringify(draft.snapshot.activeSummaryIds)) {
      throw Error('总结已在其他窗口更新，本次未覆盖，请刷新后重试');
    }

    const currentTarget = resolveTargetBookInfo(current, live);
    if ((currentTarget.book?.id ?? null) !== draft.snapshot.targetBookId
      || (currentTarget.book?.revision ?? null) !== draft.snapshot.targetBookRevision) {
      throw Error('目标记忆书在草稿期间已变化，请重新预览后写入');
    }
    for (const [entryId, expectedRev] of Object.entries(draft.snapshot.targetEntryRevisions)) {
      const liveEntry = current.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === entryId);
      if (!liveEntry || liveEntry.deletedAt || liveEntry.revision !== expectedRev) {
        throw Error('目标记忆书条目在草稿期间已变化，请重新预览后写入');
      }
    }
    if (currentTarget.book) {
      const floorById = new Map(currentMessages.map((m, idx) => [m.id, idx + 1]));
      const unexpectedOverlap = current.find((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt
        && r.bookId === currentTarget.book!.id && (!r.historySessionId || r.historySessionId === live.id)
        && !!r.historyRange && rangesOverlap(entryLiveRange(r, floorById).from, entryLiveRange(r, floorById).to, draft.from, draft.to)
        && !draft.snapshot.targetEntryRevisions[r.id]);
      if (unexpectedOverlap) {
        throw Error('目标记忆书已新增重叠范围条目，请重新预览后写入');
      }
    }

    const historyUpdates = historySummaryRecords(current, live.id, candidate, {
      forceOverwriteManual: options.forceOverwriteManual,
      enableNewBook: true,
      attachToSession: true,
      memoryEvidence: draft.evidenceReferences.length ? draft.evidenceReferences : undefined,
    });
    const entry = historyUpdates.find((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && !isRetrievedSummaryEntry(r))!;
    committedSummaryId = candidate.id;
    committedEntryId = entry.id;
    committedBookId = entry.bookId!;
    return [candidate, ...historyUpdates];
  });

  const savedRecords = await repository.list();
  const summary = savedRecords.find((r): r is Summary => r.kind === 'summary' && r.id === committedSummaryId)!;
  const entry = savedRecords.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === committedEntryId)!;
  const book = savedRecords.find((r): r is WorldBook => r.kind === 'worldBook' && r.id === committedBookId)!;

  appendLog({
    level: 'success',
    event: 'summary.saved',
    message: '按楼层总结已保存并写入记忆书',
    sessionId: draft.sessionId,
    meta: { summary, entryId: entry.id, bookId: book.id },
  });

  const indexResult = options.skipIncrementalIndex
    ? undefined
    : await indexSummaryRecords(repository, {
        sessionId: draft.sessionId,
        summaryIds: [summary.id],
        entryIds: [entry.id],
        signal: options.signal,
      });

  return { summary, entry, book, indexResult };
}

/**
 * Roll back / restore a historical (superseded) summary version:
 * - Soft-deletes the newer summary/summaries that superseded it so this summary becomes active again.
 * - Re-writes this summary's content and evidence to the memory book entry (and updates `检索总结注入`).
 */
export async function rollbackFloorSummary(
  repository: Repository,
  sessionId: string,
  targetSummaryId: string,
  options: { forceOverwriteManual?: boolean; signal?: AbortSignal; skipIncrementalIndex?: boolean } = {},
): Promise<FloorSummaryCommitResult> {
  let restoredSummaryId = '';
  let restoredEntryId = '';
  let restoredBookId = '';

  await repository.command(current => {
    const live = current.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
    if (!live) throw Error('会话已不存在');
    assertSessionWritable(live);
    if (live.conversationType) assertStateReady(live);

    const target = current.find((r): r is Summary => r.kind === 'summary' && r.id === targetSummaryId && r.sessionId === live.id && !r.deletedAt);
    if (!target) throw Error('目标历史摘要已不存在');

    const currentMessages = sessionMessages(current.filter((r): r is Message => r.kind === 'message'), live.id);
    if (!summaryValid(target, currentMessages)) {
      throw Error('该历史摘要的原文来源或候选版本已变更，无法直接回滚，请重做此范围');
    }

    // Find all active/valid summaries that directly or transitively supersede `target`
    const allSummaries = current.filter((r): r is Summary => r.kind === 'summary' && r.sessionId === live.id && !r.deletedAt);
    const toRetire = new Set<string>();
    let added = true;
    while (added) {
      added = false;
      for (const s of allSummaries) {
        if (s.id === target.id || toRetire.has(s.id)) continue;
        if (s.supersedes?.some(id => id === target.id || toRetire.has(id))) {
          toRetire.add(s.id);
          added = true;
        }
      }
    }

    const now = new Date().toISOString();
    const retiredSummaries = allSummaries
      .filter(s => toRetire.has(s.id))
      .map(s => ({ ...s, deletedAt: now }));

    const nextTarget: Summary = { ...target, historyStored: true, updatedAt: now };
    const workingRecords = current.map(r => (r.kind === 'summary' && toRetire.has(r.id) ? { ...r, deletedAt: now } : r.id === target.id ? nextTarget : r));

    // Also retire any WorldEntry whose summaryIds are exclusively in `toRetire` and outside target's range
    const historyUpdates = historySummaryRecords(workingRecords, live.id, nextTarget, {
      forceOverwriteManual: options.forceOverwriteManual ?? true,
      enableNewBook: true,
      attachToSession: true,
    });
    const entry = historyUpdates.find((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && !isRetrievedSummaryEntry(r))!;
    const extraRetiredEntries = current
      .filter((r): r is WorldEntry =>
        r.kind === 'worldEntry' && !r.deletedAt && r.id !== entry.id && !isRetrievedSummaryEntry(r)
        && r.bookId === entry.bookId && (!r.historySessionId || r.historySessionId === live.id)
        && !!r.summaryIds?.some(id => toRetire.has(id))
        && !historyUpdates.some(u => u.id === r.id),
      )
      .map(r => ({ ...r, deletedAt: now }));

    restoredSummaryId = nextTarget.id;
    restoredEntryId = entry.id;
    restoredBookId = entry.bookId!;
    return [nextTarget, ...retiredSummaries, ...extraRetiredEntries, ...historyUpdates];
  });

  const savedRecords = await repository.list();
  const summary = savedRecords.find((r): r is Summary => r.kind === 'summary' && r.id === restoredSummaryId)!;
  const entry = savedRecords.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === restoredEntryId)!;
  const book = savedRecords.find((r): r is WorldBook => r.kind === 'worldBook' && r.id === restoredBookId)!;
  const indexResult = options.skipIncrementalIndex
    ? undefined
    : await indexSummaryRecords(repository, {
        sessionId,
        summaryIds: [summary.id],
        entryIds: [entry.id],
        signal: options.signal,
      });
  return { summary, entry, book, indexResult };
}

/** Inspect M5 formal evidence references on a memory-book WorldEntry. */
export function inspectMemoryEntryEvidence(records: RecordEntity[], entry: WorldEntry): {
  status: 'unchanged' | 'changed' | 'legacy';
  details: Array<{ reference: EvidenceReference; change: EvidenceChange }>;
} {
  if (!entry.memoryEvidence?.length) {
    return { status: 'legacy', details: [] };
  }
  const checkEvidence = evidenceChecker(records);
  const details = entry.memoryEvidence.map(reference => {
    let change: EvidenceChange = 'unavailable';
    try {
      change = checkEvidence({ characterId: reference.characterId, sessionId: reference.sessionId }, reference);
    } catch {
      change = 'unavailable';
    }
    return { reference, change };
  });
  return {
    status: details.every(item => item.change === 'unchanged') ? 'unchanged' : 'changed',
    details,
  };
}
