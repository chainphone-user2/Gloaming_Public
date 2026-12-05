import { stamp, type Character, type Message, type RecordEntity, type Session, type SpecialMemorySnapshot, type WorldBook, type WorldEntry } from '../core/models';
import type { Repository } from '../data/repository';
import { memoryExportIdentity } from './memory/export';
import { sanitizeKeywords } from './arc/state';
import { logicalIdentity, candidateVariant, validateLogicalIdentity } from './state-identity';

export interface MarkSpecialMemoryOptions {
  injectMode?: 'recall' | 'always';
  excerpt?: string;
  keywords?: string[];
}

/** Freeze who said which candidate; current card/persona names must not rewrite old quotations. */
export function markSpecialMemory(message: Message, displayName?: string, options?: MarkSpecialMemoryOptions): Message {
  const trimmedExcerpt = typeof options?.excerpt === 'string' && options.excerpt.trim() ? options.excerpt.trim().slice(0, 20000) : undefined;
  const existingSnapshot = message.specialMemorySnapshot;
  const keywords = options?.keywords !== undefined ? sanitizeKeywords(options.keywords) : message.retrievalKeywords;
  return {
    ...message,
    specialMemory: true,
    memoryText: message.text,
    ...(keywords?.length ? { retrievalKeywords: keywords } : options?.keywords !== undefined ? { retrievalKeywords: undefined } : {}),
    specialMemorySnapshot: {
      version: 1,
      text: message.text,
      role: message.role,
      speakerName: message.speakerName || displayName || undefined,
      sourceSpeakerName: message.speakerName,
      ...logicalIdentity(message),
      variant: candidateVariant(message),
      sourceRevision: message.revision,
      capturedAt: new Date().toISOString(),
      ...(options?.injectMode ? { injectMode: options.injectMode } : {}),
      ...(trimmedExcerpt ? { excerpt: trimmedExcerpt } : {}),
      ...(existingSnapshot?.promotedWorldEntryId ? { promotedWorldEntryId: existingSnapshot.promotedWorldEntryId } : {}),
    },
  };
}

export function memorySpeaker(message: Message, records: RecordEntity[]) {
  if (message.speakerName) return message.speakerName;
  const s = records.find(r => r.kind === 'session' && r.id === message.sessionId);
  if (s?.kind !== 'session') return undefined;
  if (message.role === 'user') {
    const persona = records.find(r => r.kind === 'persona' && r.id === s.personaId);
    return s.userName || (persona?.kind === 'persona' ? persona.name : undefined) || 'User';
  }
  if (message.role === 'system') return '系统';
  const actor = records.find(r => r.kind === 'character' && r.id === s.characterId);
  return actor?.kind === 'character' ? actor.name : undefined;
}

export function specialMemoryView(message: Message) {
  const s = message.specialMemorySnapshot;
  if (s) {
    const excerpt = typeof s.excerpt === 'string' && s.excerpt.trim() ? s.excerpt.trim() : undefined;
    return {
      text: excerpt ?? s.text,
      fullText: s.text,
      excerpt,
      injectMode: (s.injectMode ?? 'always') as 'recall' | 'always',
      promotedWorldEntryId: s.promotedWorldEntryId,
      label: (s.speakerName || '未命名发言者') + ' · ' + s.role,
      candidateId: s.candidateId,
      contentVersion: s.contentVersion,
      verified: true,
    };
  }
  return {
    text: typeof message.memoryText === 'string' ? message.memoryText : '',
    fullText: typeof message.memoryText === 'string' ? message.memoryText : '',
    excerpt: undefined,
    injectMode: 'always' as 'recall' | 'always',
    promotedWorldEntryId: undefined,
    label: typeof message.memoryText === 'string' ? '发言者与候选未知（旧资料）' : '原始引用缺失（旧资料，不能补造原话）',
    verified: false,
  };
}

export function validateSpecialMemory(message: Message) {
  const s = message.specialMemorySnapshot;
  if (!s) return;
  if (s.version !== 1 || typeof s.text !== 'string' || s.text.length > 2000000 || !['user', 'assistant', 'system'].includes(s.role)
    || !Number.isSafeInteger(s.variant) || s.variant < 0 || typeof s.sourceRevision !== 'string' || typeof s.capturedAt !== 'string'
    || !Number.isFinite(Date.parse(s.capturedAt)) || [s.speakerName, s.sourceSpeakerName].some(n => n !== undefined && (typeof n !== 'string' || n.length > 4096))
    || (s.injectMode !== undefined && !['recall', 'always'].includes(s.injectMode))
    || (s.excerpt !== undefined && (typeof s.excerpt !== 'string' || s.excerpt.length > 20000))
    || (s.promotedWorldEntryId !== undefined && (typeof s.promotedWorldEntryId !== 'string' || !s.promotedWorldEntryId || s.promotedWorldEntryId.length > 512))
    || message.memoryText !== s.text) throw Error('特别原文记忆快照无效');
  validateLogicalIdentity(s);
  if (!s.candidateId || !s.contentVersion) throw Error('特别原文记忆身份缺失');
  const expected = logicalIdentity({ ...message, role: s.role, text: s.text, speakerName: s.sourceSpeakerName, replyIdentity: { version: 1, candidateId: s.candidateId, variant: s.variant } });
  if (expected.contentVersion !== s.contentVersion) throw Error('特别原文记忆正文版本不匹配');
}

export async function updateSpecialMemoryMeta(
  repository: Repository,
  sessionId: string,
  messageId: string,
  patch: { injectMode?: 'recall' | 'always'; excerpt?: string; keywords?: string[] },
) {
  await repository.command(records => {
    const session = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
    if (!session) throw Error('会话已不存在');
    const msg = records.find((r): r is Message => r.kind === 'message' && r.id === messageId && r.sessionId === sessionId && !r.deletedAt);
    if (!msg || !msg.specialMemory) throw Error('特别记忆不存在');
    const now = new Date().toISOString();
    const cleanedKw = patch.keywords !== undefined ? sanitizeKeywords(patch.keywords) : msg.retrievalKeywords;
    let snap: SpecialMemorySnapshot;
    if (msg.specialMemorySnapshot) {
      snap = {
        ...msg.specialMemorySnapshot,
        ...(patch.injectMode !== undefined ? { injectMode: patch.injectMode } : {}),
        ...(patch.excerpt !== undefined
          ? (patch.excerpt.trim() ? { excerpt: patch.excerpt.trim().slice(0, 20000) } : { excerpt: undefined })
          : {}),
      };
    } else {
      if (typeof msg.memoryText !== 'string') throw Error('原始引用缺失，不能补造原话');
      const frozenText = msg.memoryText;
      snap = {
        version: 1,
        text: frozenText,
        role: msg.role,
        speakerName: msg.speakerName,
        sourceSpeakerName: msg.speakerName,
        ...logicalIdentity({ ...msg, text: frozenText }),
        variant: candidateVariant(msg),
        sourceRevision: msg.revision,
        capturedAt: now,
        ...(patch.injectMode !== undefined ? { injectMode: patch.injectMode } : {}),
        ...(patch.excerpt?.trim() ? { excerpt: patch.excerpt.trim().slice(0, 20000) } : {}),
      };
    }
    const updatedMsg: Message = {
      ...msg,
      memoryText: snap.text,
      specialMemorySnapshot: snap,
      retrievalKeywords: cleanedKw?.length ? cleanedKw : undefined,
      updatedAt: now,
    };
    validateSpecialMemory(updatedMsg);
    return [updatedMsg];
  }, { idleSessions: [sessionId] });
}

export async function promoteSpecialMemoryToCharacterWorldBook(
  repository: Repository,
  sessionId: string,
  messageId: string,
): Promise<{ bookId: string; entryId: string }> {
  let result = { bookId: '', entryId: '' };
  await repository.command(records => {
    const session = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
    if (!session) throw Error('会话已不存在');
    const msg = records.find((r): r is Message => r.kind === 'message' && r.id === messageId && r.sessionId === sessionId && !r.deletedAt);
    if (!msg || !msg.specialMemory) throw Error('特别记忆不存在');
    const actor = records.find((r): r is Character => r.kind === 'character' && r.id === session.characterId && !r.deletedAt);
    if (!actor) throw Error('关联人物不存在');

    const view = specialMemoryView(msg);
    if (!view.text.trim()) throw Error('特别记忆正文为空，无法晋升');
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

    const derivedEntryId = memoryExportIdentity('entry', book.id, 'promoted-special', msg.id);
    const existing = (view.promotedWorldEntryId
      ? records.find((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.id === view.promotedWorldEntryId && r.bookId === book!.id)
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

    const keywords = msg.retrievalKeywords?.length ? [...msg.retrievalKeywords] : [];
    const entry: WorldEntry = {
      ...entryBase,
      kind: 'worldEntry',
      bookId: book.id,
      title: `【特别原话】${view.text.replace(/\s+/g, ' ').slice(0, 28)}`,
      content: view.text,
      category: 'setting',
      enabled: true,
      mode: view.injectMode === 'always' || !keywords.length ? 'always' : 'keyword',
      keywords,
      retrievalKeywords: keywords,
      sourceData: { promotedSpecialMemory: { version: 1, sessionId: session.id, messageId: msg.id } },
    };
    updates.push(entry);

    if (msg.specialMemorySnapshot) {
      updates.push({
        ...msg,
        specialMemorySnapshot: { ...msg.specialMemorySnapshot, promotedWorldEntryId: entry.id },
        updatedAt: now,
      });
    }
    if (!actor.worldBookIds?.includes(book.id)) {
      updates.push({ ...actor, worldBookIds: [...new Set([...(actor.worldBookIds ?? []), book.id])], updatedAt: now });
    }
    result = { bookId: book.id, entryId: entry.id };
    return updates;
  }, { idleSessions: [sessionId] });
  return result;
}
