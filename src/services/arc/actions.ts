import { completionUpdates } from './archive';
import { newId } from '../../core/id';
import type { ArcClaimLevel, ArcEvent, ArcEventKind, ArcInjectionMode, ArcRule, ArcStage, ArcState } from '../../core/arc';
import { stamp, type RecordEntity, type Session, type WorldBook, type WorldEntry } from '../../core/models';
import type { Repository } from '../../data/repository';
import { assertSessionWritable } from '../session-policy';
import { readConversationEvidence } from '../memory/evidence-access';
import { memoryExportIdentity } from '../memory/export';
import { arcProjection, captureArcSources, effectiveArcInjectionMode, emptyArc, orderedArcEvents, sanitizeKeywords, validateArc } from './state';

export interface ArcCandidate {
  topic: string;
  title: string;
  state: string;
  behavior: string;
  stage: ArcStage;
  quotes: Array<{ messageId: string; quote: string }>;
  conditionEvidence?: Array<{ condition: string; messageId: string; quote: string }>;
  persistent?: boolean;
  kind?: ArcEventKind;
  injectionMode?: ArcInjectionMode;
  keywords?: string[];
  claimLevel?: ArcClaimLevel;
}
export function currentArcSession(records: RecordEntity[], id: string) {
  const session = records.find((r): r is Session => r.kind === 'session' && r.id === id && !r.deletedAt);
  if (!session) throw Error('成长会话不存在');
  assertSessionWritable(session);
  if (!session.conversationType || session.isGroup) throw Error('请先明确主线或小剧场归属；本版不处理群聊成长');
  return session;
}
function validQuote(value: unknown): value is ArcCandidate['quotes'][number] {
  if (!value || typeof value !== 'object') return false;
  const {messageId, quote} = value as Partial<ArcCandidate['quotes'][number]>;
  return typeof messageId === 'string' && !!messageId.trim() && messageId.length <= 512
    && typeof quote === 'string' && !!quote.trim() && quote.length <= 6000;
}

export function checkedDraft(raw: unknown): ArcCandidate {
  const input = raw as ArcCandidate;
  if (!input || typeof input.topic !== 'string' || !input.topic.trim() || input.topic.length > 120
    || typeof input.title !== 'string' || !input.title.trim() || input.title.length > 300
    || typeof input.state !== 'string' || !input.state.trim() || input.state.length > 6000
    || typeof input.behavior !== 'string' || input.behavior.length > 6000
    || !['intention', 'decision', 'practice', 'established', 'completed', 'abandoned'].includes(input.stage) || !Array.isArray(input.quotes)
    || (input.persistent !== undefined && typeof input.persistent !== 'boolean')
    || (input.kind !== undefined && !['arc', 'lore'].includes(input.kind))
    || (input.injectionMode !== undefined && !['always', 'recall'].includes(input.injectionMode))
    || (input.claimLevel !== undefined && !['fact', 'claimed'].includes(input.claimLevel))) throw Error('成长提议格式无效');
  if (!input.quotes.every(validQuote) || input.conditionEvidence !== undefined
    && (!Array.isArray(input.conditionEvidence) || !input.conditionEvidence.every(item =>
      validQuote(item) && typeof item.condition === 'string' && !!item.condition.trim()
      && item.condition.length <= 6000))
    || input.quotes.length + (input.conditionEvidence?.length ?? 0) > 20) throw Error('成长引文或条件证据格式无效');
  const keywords = input.keywords !== undefined ? sanitizeKeywords(input.keywords) : undefined;
  return {
    ...input,
    topic: input.topic.trim(),
    title: input.title.trim(),
    state: input.state.trim(),
    ...(keywords?.length ? { keywords } : { keywords: undefined }),
  };
}

export function addArcCandidates(records: RecordEntity[], session: Session, inputs: ArcCandidate[], author: 'system' | 'user', reason = '') {
  const arc = structuredClone(session.arc ?? emptyArc());
  arc.events = orderedArcEvents(arc.events);
  if (inputs.length > 12) throw Error('单次最多12个成长与自设节点');
  const working = records.map(r => r.id === session.id ? { ...session, arc } : r);
  for (const raw of inputs) {
    const input = checkedDraft(raw);
    const rule = arc.rules.find(r => r.enabled && r.topic === input.topic);
    const conditions = rule?.conditions.split(/\r?\n/).map(v => v.trim()).filter(Boolean) ?? [];
    const checks = Array.isArray(input.conditionEvidence) ? input.conditionEvidence : [];
    const conditionQuotes = checks.map(c => ({ messageId: c.messageId, quote: c.quote }));
    const sources = author === 'system' || input.quotes.length ? captureArcSources(records, session, [...input.quotes, ...conditionQuotes]) : [];
    const sourceIdentity = (items: typeof sources) => JSON.stringify([...new Set(items.map(s => JSON.stringify([s.messageId, s.candidateId, s.contentVersion])))].sort());
    if (author === 'system' && arc.events.some(e => e.topic === input.topic && sourceIdentity(e.sources) === sourceIdentity(sources))) continue;
    const identity = author === 'user' ? 'manual:' + newId() : JSON.stringify([input.topic, sourceIdentity(sources)]);
    if (arc.events.some(e => e.key === identity)) continue;
    const rows = readConversationEvidence(records, { characterId: session.characterId, sessionId: session.id });
    const cited = new Set(sources.map(source => source.messageId));
    const anchor = sources.length ? rows.filter(row => cited.has(row.reference.messageId)).sort((a,b)=>a.reference.storySequence-b.reference.storySequence).at(-1)?.reference : rows.at(-1)?.reference;
    const sequence = anchor?.storySequence ?? 0;
    const current = arcProjection(working, { ...session, arc }, sequence).states.find(e => e.topic === input.topic);
    // Persistent or self-lore topics cannot be silently completed by system suggestions.
    if (author === 'system' && (current?.persistent === true || current?.kind === 'lore') && input.stage === 'completed') continue;

    // Inherit attributes from current applied node on the same topic (R1).
    const resolvedPersistent = author === 'system' && current ? (input.persistent ?? current.persistent) : input.persistent;
    const resolvedKind = author === 'system' && current ? (current.kind ?? input.kind) : input.kind;
    const resolvedInjectionMode = author === 'system' && current ? (current.injectionMode ?? input.injectionMode) : input.injectionMode;
    const mergedKeywords = sanitizeKeywords([...(author === 'system' && current?.keywords ? current.keywords : []), ...(input.keywords ?? [])]);
    const resolvedKeywords = mergedKeywords.length ? mergedKeywords : undefined;
    const resolvedPromotedId = author === 'system' && current ? current.promotedWorldEntryId : undefined;

    if (current?.state === input.state && current.behavior === input.behavior && current.stage === input.stage
      && Boolean(current.persistent) === Boolean(resolvedPersistent) && current.kind === resolvedKind) continue;
    const conditionsMet = conditions.every(condition => checks.some(c => c.condition === condition));
    const humanConflict = author === 'system' && (!!rule && (input.state !== rule.goal || !conditionsMet) || current?.author === 'user');
    const persistentAbandonReview = author === 'system' && current?.persistent === true && input.stage === 'abandoned';
    // Self-lore discovered by AI ALWAYS enters pending; persistent goal abandon also requires explicit confirmation.
    const requiresConfirmation = author === 'system' && (arc.review || humanConflict || resolvedKind === 'lore' || persistentAbandonReview);
    const eventReason = humanConflict
      ? '与人工设定同议题冲突，需人工确认'
      : persistentAbandonReview
        ? (reason || '持续目标不可自动放弃，需人工确认')
        : author === 'system' && resolvedKind === 'lore'
          ? (reason || 'AI 识别的角色自设，确认后写入记忆书')
          : reason;

    const event: ArcEvent = { id: newId(), key: identity, topic: input.topic, title: input.title, state: input.state,
      behavior: input.behavior, stage: input.stage, author, status: requiresConfirmation ? 'pending' : 'applied',
      sources, previousId: current?.id, atMessageId: anchor?.messageId, sequence,
      createdAt: new Date().toISOString(), reason: eventReason,
      ruleFingerprint: rule ? JSON.stringify(rule) : undefined,
      ...(resolvedPersistent !== undefined ? { persistent: resolvedPersistent } : {}),
      ...(resolvedKind !== undefined ? { kind: resolvedKind } : {}),
      ...(resolvedInjectionMode !== undefined ? { injectionMode: resolvedInjectionMode } : {}),
      ...(resolvedKeywords ? { keywords: resolvedKeywords } : {}),
      ...(input.claimLevel !== undefined ? { claimLevel: input.claimLevel } : {}),
      ...(resolvedPromotedId ? { promotedWorldEntryId: resolvedPromotedId } : {}),
      ...(!requiresConfirmation ? { decidedAt: new Date().toISOString() } : {}) };
    arc.events = orderedArcEvents([...arc.events, event]);
    if (event.status === 'applied') reconnectSuccessor(arc.events, event);
  }
  validateArc(arc);
  return arc;
}

// Only redirect an existing shared dependency. An independent later decision stays independent.
function reconnectSuccessor(events: ArcEvent[], inserted: ArcEvent) {
  if (!inserted.previousId) return;
  const following = events.slice(events.indexOf(inserted) + 1).find(event =>
    event.topic === inserted.topic && (event.status === 'applied' || event.status === 'pending'));
  if (following?.previousId === inserted.previousId) following.previousId = inserted.id;
}

export async function saveArcSettings(repository: Repository, expected: Session, patch: Partial<Pick<ArcState, 'enabled' | 'review' | 'every' | 'maxCalls' | 'profileId'>>) {
  const deviceId = await repository.deviceId();
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision) throw Error('会话已变化，请刷新后保存');
    const arc = { ...structuredClone(session.arc ?? emptyArc()), ...patch };
    if (patch.enabled === true) arc.analysisDeviceId = deviceId;
    if (patch.enabled === true && !session.arc?.enabled || patch.maxCalls !== undefined && patch.maxCalls > arc.calls) {
      arc.lastError = undefined;
    }
    if (arc.enabled && !session.arc?.enabled) {
      // Starting/restarting is incremental. History is analyzed only by an explicit range request.
      const rows = readConversationEvidence(records, { characterId: session.characterId, sessionId: session.id });
      arc.processed = rows.map(r => ({ messageId: r.reference.messageId, candidateId: r.reference.candidateId, contentVersion: r.reference.contentVersion }));
    }
    validateArc(arc);
    return [{ ...session, arc }];
  }, { idleSessions: [expected.id] });
}

export async function saveArcRule(repository: Repository, expected: Session, rule: ArcRule) {
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision) throw Error('成长配置已变化，请刷新');
    const arc = structuredClone(session.arc ?? emptyArc());
    arc.rules = [...arc.rules.filter(r => r.id !== rule.id), structuredClone(rule)];
    validateArc(arc);
    return [{ ...session, arc }];
  }, { idleSessions: [expected.id] });
}

export async function manualArcEvent(repository: Repository, expected: Session, input: ArcCandidate, reason: string) {
  if (!reason.trim()) throw Error('人工修改需要说明原因');
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision) throw Error('成长状态已变化，请刷新');
    return completionUpdates(records,{ ...session, arc: addArcCandidates(records, session, [input], 'user', reason) });
  }, { idleSessions: [expected.id] });
}

export async function decideArcEvent(repository: Repository, expected: Session, id: string, action: 'approve' | 'reject' | 'revoke', reason: string) {
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision) throw Error('成长节点已变化，请刷新');
    const arc = structuredClone(session.arc ?? emptyArc());
    arc.events = orderedArcEvents(arc.events);
    const event = arc.events.find(e => e.id === id);
    if (!event || action === 'revoke' && event.status !== 'applied' || action !== 'revoke' && event.status !== 'pending') throw Error('节点已处理，请刷新');
    if (action === 'approve') {
      const trial = { ...session, arc: { ...arc, events: arc.events.map(e => e.id === id ? { ...e, status: 'applied' as const } : e) } };
      const projection = arcProjection(records, trial);
      if (!projection.valid.has(id)) throw Error('证据或前置节点已变化，不能确认');
      const current = arcProjection(records, { ...session, arc }, event.sequence, event.id).states.find(e => e.topic === event.topic);
      if (current?.id !== event.previousId) throw Error('当前状态已改变，请重新提议');
    }
    event.status = action === 'approve' ? 'applied' : action === 'reject' ? 'rejected' : 'revoked';
    if (action === 'approve') reconnectSuccessor(arc.events, event);
    event.decidedAt = new Date().toISOString();
    event.reason = reason.trim() || (action === 'approve' ? '用户确认' : action === 'reject' ? '用户拒绝' : '用户撤销');
    return completionUpdates(records,{ ...session, arc });
  }, { idleSessions: [expected.id] });
}

export async function queueArcHistory(repository: Repository, expected: Session, sourceIds: string[]) {
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision || !session.arc?.enabled) throw Error('请先启用成长并刷新会话');
    const rows = readConversationEvidence(records, { characterId: session.characterId, sessionId: session.id });
    const selected = rows.filter(row => sourceIds.includes(row.reference.messageId));
    if (!sourceIds.length || selected.length !== new Set(sourceIds).size) throw Error('补提范围包含不可用的原文');
    const remaining = selected.map(row => ({ messageId: row.reference.messageId, candidateId: row.reference.candidateId, contentVersion: row.reference.contentVersion }));
    const arc = { ...session.arc, lastError: undefined, history: { id: newId(), remaining, total: remaining.length, done: 0, paused: false } };
    validateArc(arc);
    return [{ ...session, arc }];
  }, { idleSessions: [expected.id] });
}

export async function pauseArcHistory(repository: Repository, expected: Session, paused: boolean) {
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision || !session.arc?.history) throw Error('补提任务已变化，请刷新');
    return [{ ...session, arc: { ...session.arc, lastError: undefined, history: { ...session.arc.history, paused } } }];
  }, { idleSessions: [expected.id] });
}

export async function setArcPersistent(repository: Repository, expected: Session, eventId: string, persistent: boolean, reason = '') {
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision) throw Error('成长节点已变化，请刷新');
    const arc = structuredClone(session.arc ?? emptyArc());
    arc.events = orderedArcEvents(arc.events);
    const target = arc.events.find(e => e.id === eventId);
    if (!target) throw Error('成长节点不存在，请刷新');
    const now = new Date().toISOString();

    if (target.status === 'pending' && target.stage === 'completed' && persistent) {
      let base = target.previousId
        ? arc.events.find(e => e.id === target.previousId && e.topic === target.topic && e.status === 'applied' && e.stage !== 'completed' && e.stage !== 'abandoned')
        : undefined;
      if (!base) {
        const states = arcProjection(records, { ...session, arc }).states;
        const candidate = states.find(e => e.topic === target.topic && e.status === 'applied' && e.stage !== 'completed' && e.stage !== 'abandoned');
        if (candidate) base = arc.events.find(e => e.id === candidate.id);
      }
      if (base) {
        target.status = 'rejected';
        target.decidedAt = now;
        target.reason = reason.trim() || '转为长期持续目标';
        base.stage = 'established';
        base.persistent = true;
        base.injectionMode = base.injectionMode ?? (base.kind === 'lore' ? 'recall' : 'always');
        base.decidedAt = now;
        base.reason = reason.trim() || '转为长期持续目标';
      } else {
        const trial = {
          ...session,
          arc: {
            ...arc,
            events: arc.events.map(e => e.id === target.id
              ? { ...e, status: 'applied' as const, stage: 'established' as const, persistent: true }
              : e),
          },
        };
        if (!arcProjection(records, trial).valid.has(target.id)) {
          throw Error('证据或前置节点已变化，不能转为持续目标');
        }
        target.status = 'applied';
        target.stage = 'established';
        target.persistent = true;
        target.injectionMode = target.injectionMode ?? (target.kind === 'lore' ? 'recall' : 'always');
        target.decidedAt = now;
        target.reason = reason.trim() || '转为长期持续目标';
        reconnectSuccessor(arc.events, target);
      }
    } else if (target.status === 'applied' && target.stage !== 'completed' && target.stage !== 'abandoned') {
      target.persistent = persistent;
      if (persistent) {
        target.stage = 'established';
        target.injectionMode = target.injectionMode ?? (target.kind === 'lore' ? 'recall' : 'always');
      }
      if (reason.trim()) target.reason = reason.trim();
      target.decidedAt = now;
    } else {
      throw Error('当前节点状态不支持切换持续锁定');
    }

    validateArc(arc);
    return completionUpdates(records, { ...session, arc });
  }, { idleSessions: [expected.id] });
}

export async function updateArcEventMeta(
  repository: Repository,
  expected: Session,
  eventId: string,
  patch: { injectionMode?: ArcInjectionMode; keywords?: string[] },
) {
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision) throw Error('成长节点已变化，请刷新');
    const arc = structuredClone(session.arc ?? emptyArc());
    arc.events = orderedArcEvents(arc.events);
    const event = arc.events.find(e => e.id === eventId);
    if (!event) throw Error('成长节点不存在，请刷新');
    // Preserve event.author without forcing it to 'user' (R1).
    if (patch.injectionMode !== undefined) event.injectionMode = patch.injectionMode;
    if (patch.keywords !== undefined) {
      const cleaned = sanitizeKeywords(patch.keywords);
      event.keywords = cleaned.length ? cleaned : undefined;
    }
    validateArc(arc);
    return completionUpdates(records, { ...session, arc });
  }, { idleSessions: [expected.id] });
}

export async function skipStuckArcBatch(repository: Repository, expected: Session) {
  const sourceKey = (r: { messageId: string; candidateId: string; contentVersion: string }) =>
    JSON.stringify([r.messageId, r.candidateId, r.contentVersion]);
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision) throw Error('会话已变化，请刷新后重试');
    const arc = structuredClone(session.arc ?? emptyArc());
    const all = readConversationEvidence(records, { characterId: session.characterId, sessionId: session.id });
    const processedMap = new Map(arc.processed.map(p => [sourceKey(p), p]));

    if (arc.history && !arc.history.paused && arc.history.remaining.length > 0) {
      const batch = arc.history.remaining.slice(0, 20);
      const batchKeys = new Set(batch.map(sourceKey));
      for (const item of batch) processedMap.set(sourceKey(item), item);
      arc.history.remaining = arc.history.remaining.filter(item => !batchKeys.has(sourceKey(item)));
      arc.history.done += batch.length;
      if (!arc.history.remaining.length) arc.history.paused = true;
    } else {
      const pending = all.filter(row => !processedMap.has(sourceKey(row.reference)));
      const batch = pending.slice(0, Math.max(20, arc.every * 2));
      for (const row of batch) {
        const item = { messageId: row.reference.messageId, candidateId: row.reference.candidateId, contentVersion: row.reference.contentVersion };
        processedMap.set(sourceKey(item), item);
      }
    }

    arc.processed = [...processedMap.values()];
    arc.lastError = undefined;
    validateArc(arc);
    return [{ ...session, arc }];
  }, { idleSessions: [expected.id] });
}

export async function promoteArcEventToCharacterWorldBook(
  repository: Repository,
  expected: Session,
  eventId: string,
): Promise<{ bookId: string; entryId: string }> {
  let result = { bookId: '', entryId: '' };
  await repository.command(records => {
    const session = currentArcSession(records, expected.id);
    if (session.revision !== expected.revision) throw Error('成长状态已变化，请刷新');
    const arc = structuredClone(session.arc ?? emptyArc());
    arc.events = orderedArcEvents(arc.events);
    const event = arc.events.find(e => e.id === eventId && e.status === 'applied');
    if (!event) throw Error('仅已生效的设定或状态可晋升为角色世界书');
    const actor = records.find((r): r is import('../../core/models').Character => r.kind === 'character' && r.id === session.characterId && !r.deletedAt);
    if (!actor) throw Error('关联人物不存在');

    const now = new Date().toISOString();
    const bookId = memoryExportIdentity('book', 'character-canon', actor.id);
    let book = records.find((r): r is WorldBook =>
      r.kind === 'worldBook' && !r.deletedAt && r.binding === 'character' && r.targetId === actor.id && Boolean((r.sourceData as any)?.characterCanonBook),
    ) ?? records.find((r): r is WorldBook => r.kind === 'worldBook' && r.id === bookId);

    const updates: RecordEntity[] = [];
    if (!book || book.deletedAt) {
      const identityBase = book?.deletedAt
        ? { id: book.id, revision: book.revision, parentRevision: book.parentRevision, deletedAt: null, updatedAt: now }
        : { ...stamp('worldBook'), id: bookId, updatedAt: now, deletedAt: null };
      book = {
        ...identityBase,
        kind: 'worldBook',
        title: `角色已确立设定 · ${actor.name}`,
        enabled: true,
        binding: 'character',
        targetId: actor.id,
        sourceData: { characterCanonBook: { version: 1, characterId: actor.id } },
      };
      updates.push(book);
    } else if (!book.enabled) {
      book = { ...book, enabled: true, updatedAt: now };
      updates.push(book);
    }

    const derivedEntryId = memoryExportIdentity('entry', book.id, 'promoted-arc', event.topic);
    const existing = (event.promotedWorldEntryId
      ? records.find((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.id === event.promotedWorldEntryId && r.bookId === book!.id)
      : undefined)
      ?? records.find((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === book!.id && r.id === derivedEntryId);
    const priorDeleted = !existing
      ? records.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === derivedEntryId && !!r.deletedAt)
      : undefined;
    const entryBase = existing
      ? { id: existing.id, revision: existing.revision, parentRevision: existing.parentRevision, deletedAt: null, updatedAt: now }
      : priorDeleted
        ? { id: priorDeleted.id, revision: priorDeleted.revision, parentRevision: priorDeleted.parentRevision, deletedAt: null, updatedAt: now }
        : { ...stamp('worldEntry'), id: derivedEntryId, updatedAt: now, deletedAt: null };

    const keywords = event.keywords?.length ? [...event.keywords] : sanitizeKeywords([event.topic, event.title]);
    const quotes = event.sources.map(s => s.quote.trim()).filter(Boolean);
    const contentLines = [event.state];
    if (event.behavior.trim()) contentLines.push(`后续表现：${event.behavior.trim()}`);
    if (quotes.length) contentLines.push(`原话依据：${quotes.map(q => `「${q}」`).join(' / ')}`);

    const entry: WorldEntry = {
      ...entryBase,
      kind: 'worldEntry',
      bookId: book.id,
      title: `${event.kind === 'lore' ? '【自设】' : '【设定】'}${event.title}`,
      content: contentLines.join('\n'),
      category: 'setting',
      enabled: true,
      mode: effectiveArcInjectionMode(event) === 'always' ? 'always' : 'keyword',
      keywords,
      retrievalKeywords: keywords,
      sourceData: {
        promotedArcCanon: { version: 1, sessionId: session.id, eventId: event.id, topic: event.topic },
      },
    };
    updates.push(entry);

    event.promotedWorldEntryId = entry.id;
    validateArc(arc);
    const synced = completionUpdates(records, { ...session, arc });
    if (!actor.worldBookIds?.includes(book.id)) {
      updates.push({ ...actor, worldBookIds: [...new Set([...(actor.worldBookIds ?? []), book.id])], updatedAt: now });
    }
    result = { bookId: book.id, entryId: entry.id };
    return [...synced, ...updates];
  }, { idleSessions: [expected.id] });
  return result;
}
