import type { Message, RecordEntity, Session } from '../../core/models';
import { hasValidCandidate, logicalIdentity } from '../state-identity';
import { evidenceMessages, stateTranscript, validateStateBase } from '../state-evidence';
import { memoryGraph, messageSources, readableMemory } from './frame';
import { frozenMemory } from './freeze';
import { recoveryRequired } from './policy';

export interface EvidenceScope {
  characterId: string;
  sessionId: string;
}

export interface EvidenceReference extends EvidenceScope {
  messageId: string;
  candidateId: string;
  contentVersion: string;
  storySequence: number;
}

function scopedSession(records: RecordEntity[], scope: EvidenceScope): Session {
  const actor = records.find(row => row.kind === 'character' && row.id === scope.characterId && !row.deletedAt);
  const session = records.find((row): row is Session => row.kind === 'session'
    && row.id === scope.sessionId && row.characterId === scope.characterId && !row.deletedAt);
  if (!actor || !session || !session.conversationType) throw Error('会话证据不可读取');
  if (session.isGroup) throw Error('群聊证据尚未接入独立发言人权限');
  return session;
}

function assertBaseReady(records: RecordEntity[], session: Session, onGraph?: () => void) {
  validateStateBase(session);
  if (session.stateBase?.state === 'needs-recovery' || session.candidateRecovery) {
    throw Error('固定底本待恢复');
  }
  if (session.conversationType !== 'theatre') return;
  onGraph?.();
  const graph = memoryGraph(records, session.id);
  const reader = graph.sessions.find(row => row.id === session.id);
  if (!reader || recoveryRequired(graph, reader)) throw Error('固定底本待恢复');
}

function eligible(message: Message) {
  return !message.deletedAt && !message.contextExcluded && !message.incomplete
    && !message.replyDependencyInvalidated && hasValidCandidate(message);
}

function project(records: RecordEntity[], session: Session) {
  const transcript = stateTranscript(records, session.id);
  const frozen = new Set(evidenceMessages(session).map(message => message.id));
  const positions = new Map(messageSources(records.filter(row => row.kind === 'message'
    && row.sessionId === session.id)).map(source => [source.id, source.storySequence]));
  return transcript.flatMap((message, index) => {
    if (!eligible(message)) return [];
    const reference: EvidenceReference = {
      characterId: session.characterId,
      sessionId: session.id,
      messageId: message.id,
      ...logicalIdentity(message),
      storySequence: message.storySequence ?? positions.get(message.id) ?? index + 1,
    };
    return [{ reference, role: message.role, text: message.text, frozen: frozen.has(message.id) }];
  });
}

/** Only local messages and evidence embedded in the authorized reader's fixed base. */
export function readConversationEvidence(records: RecordEntity[], scope: EvidenceScope, checker?: EvidenceChecker) {
  if (checker && checker.records !== records) throw Error('证据检查器不属于当前读帧');
  const session = checker ? checker.assertReady(scope) : scopedSession(records, scope);
  if (!checker) assertBaseReady(records, session);
  return project(records, session);
}

/** With an explicit local anchor, compute a cutoff snapshot. Otherwise read the saved branch base. */
export function readEvidenceBase(records: RecordEntity[], scope: EvidenceScope, atMessageId?: string) {
  const session = scopedSession(records, scope);
  assertBaseReady(records, session);
  const evidence = project(records, session);
  if (atMessageId !== undefined) {
    const cutoff = evidence.findIndex(row => !row.frozen && row.reference.messageId === atMessageId);
    if (cutoff < 0) throw Error('底本截止消息不可用');
    const snapshot = frozenMemory(records, session, atMessageId);
    const anchor = evidence[cutoff].reference;
    if (snapshot.base) Object.assign(snapshot.base, { candidateId: anchor.candidateId, contentVersion: anchor.contentVersion });
    if (snapshot.state !== 'ready') throw Error('固定底本待恢复');
    return { base: structuredClone(snapshot.base), memories: snapshot.memories, evidence: evidence.slice(0, cutoff + 1) };
  }
  if (session.conversationType !== 'theatre') throw Error('请选择底本截止消息');
  const snapshot = session.memorySnapshot!;
  const inherited = new Set(snapshot.memories.map(memory => memory.id));
  const memories = readableMemory(records, session.id).filter(memory => inherited.has(memory.id));
  const parent = snapshot.base;
  // Visible transcript branches persist copied messages with their original IDs in sourceData.
  // Only return a copied prefix when the recorded anchor can be identified unambiguously.
  let prefix = evidence.filter(row => row.frozen);
  const embeddedAnchor = session.stateBase?.source;
  const embeddedBase = embeddedAnchor?.sessionId === parent?.sessionId
    && prefix.some(row => row.reference.messageId === embeddedAnchor?.atMessageId
      && (!parent?.contentVersion || row.reference.contentVersion === parent.contentVersion));
  if (parent?.atMessageId && !embeddedBase) {
    const messages = stateTranscript(records, session.id);
    const anchor = records.find((row): row is Message => row.kind === 'message' && row.id === parent.atMessageId);
    const origin = (anchor?.sourceData as { memoryOriginId?: string } | undefined)?.memoryOriginId ?? parent.atMessageId;
    const copied = new Set(messages.filter(message => typeof (message.sourceData as { memoryOriginId?: string } | undefined)?.memoryOriginId === 'string').map(message => message.id));
    const copiedAnchors = messages.filter(message => !prefix.some(row => row.reference.messageId === message.id)
      && (message.sourceData as { memoryOriginId?: string } | undefined)?.memoryOriginId === origin
      && (!parent.contentVersion || logicalIdentity(message).contentVersion === parent.contentVersion));
    const index = copiedAnchors.length === 1
      ? evidence.findIndex(row => row.reference.messageId === copiedAnchors[0].id) : -1;
    if (index < 0) throw Error('固定底本原文截止点不可核对');
    prefix = evidence.slice(0, index + 1).filter(row => row.frozen || copied.has(row.reference.messageId));
  }
  if (parent?.atMessageId && !prefix.length) throw Error('固定底本原文截止点不可核对');
  return { base: structuredClone(parent), memories: structuredClone(memories), evidence: prefix };
}

export type EvidenceChange = 'unchanged' | 'edited' | 'deleted' | 'candidate-changed' | 'unavailable';

/** One immutable read frame only. Create a fresh checker after any record change. */
export function evidenceChecker(records: RecordEntity[]) {
  const actors = new Set(records.filter(r => r.kind === 'character' && !r.deletedAt).map(r => r.id));
  const sessions = new Map<string, Session>();
  const messages = new Map<string, Map<string, Message>>();
  for (const r of records) {
    if (r.kind === 'session' && !r.deletedAt) {
      const key = JSON.stringify([r.characterId, r.id]);
      if (!sessions.has(key)) sessions.set(key, r);
    }
    if (r.kind === 'message') {
      const rows = messages.get(r.sessionId) ?? new Map<string, Message>();
      if (!rows.has(r.id)) rows.set(r.id, r);
      messages.set(r.sessionId, rows);
    }
  }
  const readiness = new Map<Session, Error | undefined>();
  const frozen = new Map<Session, Map<string, Message>>();
  const stats = { checks: 0, baseChecks: 0, graphBuilds: 0 };
  const scoped = (scope: EvidenceScope) => {
    const session = sessions.get(JSON.stringify([scope.characterId, scope.sessionId]));
    if (!actors.has(scope.characterId) || !session?.conversationType) throw Error('会话证据不可读取');
    if (session.isGroup) throw Error('群聊证据尚未接入独立发言人权限');
    return session;
  };
  const ready = (session: Session) => {
    if (!readiness.has(session)) {
      stats.baseChecks++;
      try {
        assertBaseReady(records, session, () => stats.graphBuilds++);
        readiness.set(session, undefined);
      } catch (e) {
        readiness.set(session, e instanceof Error ? e : Error(String(e)));
      }
    }
    const failure = readiness.get(session);
    if (failure) throw failure;
    return session;
  };
  const assertReady = (scope: EvidenceScope) => ready(scoped(scope));
  const check = (scope: EvidenceScope, expected: EvidenceReference): EvidenceChange => {
    stats.checks++;
    if (scope.characterId !== expected.characterId || scope.sessionId !== expected.sessionId) return 'unavailable';
    const session = scoped(scope);
    let embedded = frozen.get(session);
    if (!embedded) {
      embedded = new Map();
      for (const m of session.stateBase?.evidence ?? []) if (!embedded.has(m.id)) embedded.set(m.id, m);
      frozen.set(session, embedded);
    }
    const current = messages.get(session.id)?.get(expected.messageId) ?? embedded.get(expected.messageId);
    if (!current || current.deletedAt) return 'deleted';
    try {
      ready(session);
    } catch {
      return 'unavailable';
    }
    if (!eligible(current)) return 'unavailable';
    const actual = logicalIdentity(current);
    if (actual.candidateId !== expected.candidateId) return 'candidate-changed';
    return actual.contentVersion === expected.contentVersion ? 'unchanged' : 'edited';
  };
  return Object.assign(check, { stats, records, assertReady });
}

export type EvidenceChecker = ReturnType<typeof evidenceChecker>;

/** Compare source identity only. Summary records and storage revisions do not participate. */
export function checkEvidenceChange(
  records: RecordEntity[], scope: EvidenceScope, expected: EvidenceReference,
): EvidenceChange {
  if (scope.characterId !== expected.characterId || scope.sessionId !== expected.sessionId) return 'unavailable';
  const session = scopedSession(records, scope);
  const live = records.find((row): row is Message => row.kind === 'message'
    && row.id === expected.messageId && row.sessionId === session.id);
  const current = live ?? session.stateBase?.evidence.find(row => row.id === expected.messageId);
  if (!current || current.deletedAt) return 'deleted';
  try {
    assertBaseReady(records, session);
  } catch {
    return 'unavailable';
  }
  if (!eligible(current)) return 'unavailable';
  const actual = logicalIdentity(current);
  if (actual.candidateId !== expected.candidateId) return 'candidate-changed';
  return actual.contentVersion === expected.contentVersion ? 'unchanged' : 'edited';
}
