import { assertGroupConfig, createDefaultGroupConfig, type GroupConfig, type GroupMemberConfig } from '../core/group';
import { stamp, type Character, type Message, type RecordEntity, type Session, type Summary, type WorldEntry } from '../core/models';
import type { Repository } from '../data/repository';
import { sessionMessages, sourceRefOf } from './continuity';
import {
  attachHistoryBook,
  isArcCanonEntry,
  isFloorSummaryEntry,
  isRetrievedSummaryEntry,
  memoryTextFingerprint,
  stampHistoryGenerated,
  upsertRetrievedSummaryEntry,
} from './history-book';
import { exportOrigin } from './memory/book-provenance';
import { loadModelForCharacter } from './model-profiles';
import { resolvePresetFromLibrary, type PresetLibrary, type PromptPreset } from './preset';
import type { ChatTurn } from './provider';
import { activeSummaries } from './summary-valid';
import type { Workspace } from './workspace';

export interface ResolvedGroupMember {
  config: GroupMemberConfig;
  character?: Character;
  characterId: string;
  displayName: string;
  present: boolean;
  muted: boolean;
  isMissing: boolean;
  brief: string;
}

export interface CreateGroupSessionInput {
  title: string;
  background?: string;
  memberIds: string[];
  worldBookIds?: string[];
  personaId?: string | null;
  allowCharacterMentions?: boolean;
  maxAutoRelayHops?: number;
}

export function isGroupSession(session?: Session | null): session is Session & { isGroup: true; groupConfig: GroupConfig } {
  return Boolean(session?.isGroup && session.groupConfig && Array.isArray(session.groupConfig.members) && session.groupConfig.members.length > 0);
}

export function deriveMemberBrief(member: Pick<GroupMemberConfig, 'notes'>, character?: Character): string {
  const custom = member.notes?.trim();
  if (custom) return custom.replace(/\s+/g, ' ').slice(0, 120);
  if (!character) return '暂缺角色资料';
  const raw = (character.personality?.trim() || character.description?.trim() || '')
    .replace(/^#+\s*/gm, '')
    .replace(/\*\*|__/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return character.cardRole === 'bard' ? '旁白与场景叙事者' : '暂无公开简介';
  return raw.length > 90 ? raw.slice(0, 88).trimEnd() + '…' : raw;
}

export function getGroupMembers(session: Session, characters: readonly Character[]): ResolvedGroupMember[] {
  const config = session.groupConfig;
  if (!config?.members?.length) return [];
  const byId = new Map(characters.filter(c => !c.deletedAt).map(c => [c.id, c]));
  return config.members.map(member => {
    const character = byId.get(member.characterId);
    return {
      config: member,
      character,
      characterId: member.characterId,
      displayName: character?.name ?? '已删除角色',
      present: member.present !== false,
      muted: Boolean(member.muted),
      isMissing: !character,
      brief: deriveMemberBrief(member, character),
    };
  });
}

export function getPresentGroupMembers(session: Session, characters: readonly Character[]): ResolvedGroupMember[] {
  return getGroupMembers(session, characters).filter(m => m.present && !m.isMissing && Boolean(m.character));
}

export function getRoundRobinGroupMembers(session: Session, characters: readonly Character[]): ResolvedGroupMember[] {
  return getPresentGroupMembers(session, characters).filter(m => !m.muted);
}

export function findGroupMemberConfig(session: Session, characterId: string): GroupMemberConfig | undefined {
  return session.groupConfig?.members.find(m => m.characterId === characterId);
}

export function findMessageSpeaker(
  message: Pick<Message, 'role' | 'speakerCharacterId' | 'speakerName'>,
  session: Session | undefined,
  characters: readonly Character[],
): Character | undefined {
  if (message.role !== 'assistant') return undefined;
  if (message.speakerCharacterId) {
    const exact = characters.find(c => !c.deletedAt && c.id === message.speakerCharacterId);
    if (exact) return exact;
  }
  if (message.speakerName) {
    const memberIds = new Set(session?.groupConfig?.members.map(m => m.characterId) ?? []);
    const byGroupName = characters.find(c => !c.deletedAt && memberIds.has(c.id) && c.name === message.speakerName);
    if (byGroupName) return byGroupName;
    const byAnyName = characters.find(c => !c.deletedAt && c.name === message.speakerName);
    if (byAnyName) return byAnyName;
  }
  if (!session?.isGroup && session?.characterId) {
    return characters.find(c => !c.deletedAt && c.id === session.characterId);
  }
  return undefined;
}

export async function createGroupSession(workspace: Workspace, input: CreateGroupSessionInput): Promise<Session> {
  const all = await workspace.repository.list();
  const validChars = new Map(
    all.filter((r): r is Character => r.kind === 'character' && !r.deletedAt).map(c => [c.id, c]),
  );
  const memberIds = [...new Set(input.memberIds.map(id => id.trim()).filter(id => validChars.has(id)))];
  if (memberIds.length < 2) {
    throw Error('群聊至少需要选择 2 位有效人物卡。');
  }
  const groupConfig = createDefaultGroupConfig(memberIds, {
    allowCharacterMentions: input.allowCharacterMentions,
    maxAutoRelayHops: input.maxAutoRelayHops,
  });
  const defaultTitle = memberIds
    .slice(0, 3)
    .map(id => validChars.get(id)!.name)
    .join('、') + (memberIds.length > 3 ? ` 等${memberIds.length}人` : '的群聊');
  const title = input.title.trim() || defaultTitle;
  const baseSession: Session = {
    ...stamp('session'),
    kind: 'session',
    characterId: memberIds[0],
    title,
    background: input.background?.trim() ?? '',
    conversationType: 'theatre',
    branchState: 'active',
    memoryReadMode: 'snapshot',
    memorySnapshot: { version: 2, state: 'ready', capturedAt: Date.now(), memories: [] },
    autoMemory: false,
    isGroup: true,
    groupConfig,
    worldBookIds: input.worldBookIds ? [...new Set(input.worldBookIds)] : [],
    ...(input.personaId !== undefined ? { personaId: input.personaId } : {}),
  };
  const attached = attachHistoryBook(baseSession, title);
  await workspace.repository.putMany([attached.book, attached.session]);
  const fresh = await workspace.repository.list();
  return fresh.find((r): r is Session => r.kind === 'session' && r.id === attached.session.id)!;
}

export interface ForkSessionToGroupInput {
  sourceSessionId: string;
  title?: string;
  background?: string;
  memberIds: string[];
  worldBookIds?: string[];
  allowCharacterMentions?: boolean;
  maxAutoRelayHops?: number;
}

export interface ForkableSessionPreview {
  sourceCharacter?: Character;
  messageCount: number;
  summaryCount: number;
}

function collectPureForkSources(records: readonly RecordEntity[], sourceSession: Session) {
  const orderedMsgs = sessionMessages(
    records.filter((r): r is Message => r.kind === 'message'),
    sourceSession.id,
  ).filter(m => m.role === 'user' || m.role === 'assistant');

  const sourceSummaries = activeSummaries(
    records.filter((r): r is Summary => r.kind === 'summary' && r.sessionId === sourceSession.id),
    orderedMsgs,
  ).sort((a, b) => a.from - b.from || a.to - b.to);

  const coveredSummaryIds = new Set(sourceSummaries.map(s => s.id));
  const extraFloorEntries = sourceSession.historyBookId
    ? records
        .filter((r): r is WorldEntry => {
          if (r.kind !== 'worldEntry' || r.deletedAt || r.bookId !== sourceSession.historyBookId) return false;
          if (!isFloorSummaryEntry(r)) return false;
          if (isArcCanonEntry(r) || r.arcCompletionId || isRetrievedSummaryEntry(r) || exportOrigin(r)) return false;
          if (r.summaryIds?.some(id => coveredSummaryIds.has(id))) return false;
          return Boolean(r.content.trim());
        })
        .sort((a, b) => (a.historyRange?.from ?? 0) - (b.historyRange?.from ?? 0))
    : [];

  return { orderedMsgs, sourceSummaries, extraFloorEntries };
}

export function inspectForkableSessionSummary(
  records: readonly RecordEntity[],
  sourceSession: Session,
): ForkableSessionPreview {
  const sourceCharacter = records.find(
    (r): r is Character => r.kind === 'character' && !r.deletedAt && r.id === sourceSession.characterId,
  );
  const { orderedMsgs, sourceSummaries, extraFloorEntries } = collectPureForkSources(records, sourceSession);
  return {
    sourceCharacter,
    messageCount: orderedMsgs.length,
    summaryCount: sourceSummaries.length + extraFloorEntries.length,
  };
}

/**
 * Fork an existing single-character session into a brand-new lightweight theatre group chat.
 * Preserves the original session untouched and carries over ONLY:
 * 1) Pure conversation messages (assistant replies attributed to the original character; single-chat psychology/state/arc stripped)
 * 2) Pure conversation summaries into the new group's isolated summary worldBook (arc canon, native single-char memory exports, and manual self-settings excluded)
 */
export async function forkSessionToGroup(
  workspace: Workspace,
  input: ForkSessionToGroupInput,
): Promise<{ session: Session; copiedMessages: number; copiedSummaries: number }> {
  const all = await workspace.repository.list();
  const sourceSession = all.find(
    (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === input.sourceSessionId,
  );
  if (!sourceSession) throw Error('原会话已不存在，无法转为群聊。');
  if (sourceSession.isGroup) throw Error('当前会话已经是群聊。');

  const validChars = new Map(
    all.filter((r): r is Character => r.kind === 'character' && !r.deletedAt).map(c => [c.id, c]),
  );
  const sourceChar = validChars.get(sourceSession.characterId);
  if (!sourceChar) throw Error('原会话人物卡已不存在，无法转为群聊。');

  const requestedIds = input.memberIds.map(id => id.trim()).filter(id => validChars.has(id));
  const memberIds = [...new Set([sourceChar.id, ...requestedIds])];
  if (memberIds.length < 2) {
    throw Error('转为群聊至少需要再选择 1 位其他人物卡（共 2 位及以上）。');
  }

  const groupConfig = createDefaultGroupConfig(memberIds, {
    allowCharacterMentions: input.allowCharacterMentions,
    maxAutoRelayHops: input.maxAutoRelayHops,
  });
  const title = input.title?.trim() || `${sourceSession.title} · 群聊`;
  const background = input.background !== undefined ? input.background.trim() : (sourceSession.background ?? '');

  // Only keep explicitly selected public worldBooks (never leak the source session's history/memory book)
  const cleanPublicBooks = [...new Set((input.worldBookIds ?? []).filter(id => id && id !== sourceSession.historyBookId))];

  const baseSession: Session = {
    ...stamp('session'),
    kind: 'session',
    characterId: sourceChar.id,
    title,
    background,
    conversationType: 'theatre',
    branchState: 'active',
    memoryReadMode: 'snapshot',
    memorySnapshot: { version: 2, state: 'ready', capturedAt: Date.now(), memories: [] },
    autoMemory: false,
    autoSummary: sourceSession.autoSummary ?? true,
    summaryEvery: sourceSession.summaryEvery ?? 20,
    summaryKeepRecent: sourceSession.summaryKeepRecent,
    summaryLength: sourceSession.summaryLength,
    overviewLength: sourceSession.overviewLength,
    isGroup: true,
    groupConfig,
    worldBookIds: cleanPublicBooks,
    ...(sourceSession.personaId !== undefined ? { personaId: sourceSession.personaId } : {}),
    ...(sourceSession.userName ? { userName: sourceSession.userName } : {}),
    ...(sourceSession.userDescription ? { userDescription: sourceSession.userDescription } : {}),
    ...(sourceSession.userAvatar ? { userAvatar: sourceSession.userAvatar } : {}),
  };
  const attached = attachHistoryBook(baseSession, title);
  const newSession = attached.session;
  const newBook = attached.book;

  const { orderedMsgs, sourceSummaries, extraFloorEntries } = collectPureForkSources(all, sourceSession);
  const oldToClonedMsg = new Map<string, Message>();
  const clonedMessages: Message[] = [];
  let prevTs = 0;
  let fallbackTs = Date.now() - orderedMsgs.length;
  for (const msg of orderedMsgs) {
    const parsedTs = Date.parse(msg.createdAt ?? msg.updatedAt);
    const rawTs = Number.isFinite(parsedTs) ? parsedTs : ++fallbackTs;
    const monoTs = rawTs > prevTs ? rawTs : prevTs + 1;
    prevTs = monoTs;
    const createdAt = new Date(monoTs).toISOString();
    const cloned: Message = {
      ...stamp('message'),
      kind: 'message',
      sessionId: newSession.id,
      role: msg.role,
      text: msg.text,
      createdAt,
      ...(msg.incomplete ? { incomplete: true } : {}),
      ...(msg.contextExcluded ? { contextExcluded: true } : {}),
      ...(msg.role === 'assistant'
        ? {
            speakerCharacterId: msg.speakerCharacterId && validChars.has(msg.speakerCharacterId)
              ? msg.speakerCharacterId
              : sourceChar.id,
            speakerName: msg.speakerName?.trim() || sourceChar.name,
          }
        : msg.speakerName?.trim()
          ? { speakerName: msg.speakerName.trim() }
          : {}),
    };
    oldToClonedMsg.set(msg.id, cloned);
    clonedMessages.push(cloned);
  }

  const clonedSummaries: Summary[] = [];
  const clonedSummaryEntries: WorldEntry[] = [];

  for (const srcSummary of sourceSummaries) {
    const remappedMsgs = srcSummary.sources
      .map(ref => oldToClonedMsg.get(ref.id))
      .filter((m): m is Message => Boolean(m));
    if (!remappedMsgs.length) continue;
    const remappedSources = remappedMsgs.map(sourceRefOf);
    const clonedSummary: Summary = {
      ...stamp('summary'),
      kind: 'summary',
      sessionId: newSession.id,
      text: srcSummary.text,
      sources: remappedSources,
      from: srcSummary.from,
      to: srcSummary.to,
      model: srcSummary.model,
      ...(srcSummary.summaryRole ? { summaryRole: srcSummary.summaryRole } : {}),
      ...(srcSummary.memoryIndex ? { memoryIndex: srcSummary.memoryIndex } : {}),
      historyStored: true,
    };
    clonedSummaries.push(clonedSummary);

    const index = srcSummary.memoryIndex ?? { title: '阶段总结', keywords: [], dictionary: [] };
    const entry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: newBook.id,
      title: `第${clonedSummary.from}—${clonedSummary.to}楼 · ${index.title}`,
      content: clonedSummary.text,
      category: 'memory',
      enabled: false,
      mode: 'always',
      keywords: index.keywords,
      retrievalKeywords: index.keywords,
      memoryDictionary: index.dictionary,
      summaryIds: [clonedSummary.id],
      historyRange: { from: clonedSummary.from, to: clonedSummary.to },
      historySourceChecks: remappedMsgs.map(m => ({
        id: m.id,
        fingerprint: memoryTextFingerprint(m.text),
      })),
      historySessionId: newSession.id,
    };
    clonedSummaryEntries.push(stampHistoryGenerated(entry));
  }

  for (const srcEntry of extraFloorEntries) {
    const oldCheckIds = srcEntry.historySourceChecks?.map(s => s.id) ?? srcEntry.historySources?.map(s => s.id) ?? [];
    const remappedMsgs = oldCheckIds
      .map(id => oldToClonedMsg.get(id))
      .filter((m): m is Message => Boolean(m));
    const entry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: newBook.id,
      title: srcEntry.title,
      content: srcEntry.content,
      category: 'memory',
      enabled: false,
      mode: 'always',
      keywords: srcEntry.keywords ?? [],
      retrievalKeywords: srcEntry.retrievalKeywords ?? srcEntry.keywords ?? [],
      memoryDictionary: srcEntry.memoryDictionary,
      historyRange: srcEntry.historyRange,
      ...(remappedMsgs.length
        ? {
            historySourceChecks: remappedMsgs.map(m => ({
              id: m.id,
              fingerprint: memoryTextFingerprint(m.text),
            })),
          }
        : {}),
      historySessionId: newSession.id,
    };
    clonedSummaryEntries.push(stampHistoryGenerated(entry));
  }

  if (clonedSummaryEntries.length > 0) {
    const initialInjected = clonedSummaryEntries.slice(-3);
    const synthesized = initialInjected.map(e => `[${e.title}]\n${e.content}`).join('\n\n');
    const selectedIds = initialInjected.flatMap(e => e.summaryIds ?? []);
    clonedSummaryEntries.push(upsertRetrievedSummaryEntry([], newBook.id, newSession.id, synthesized, selectedIds));
  }

  await workspace.repository.putMany([
    newBook,
    newSession,
    ...clonedMessages,
    ...clonedSummaries,
    ...clonedSummaryEntries,
  ]);
  const fresh = await workspace.repository.list();
  const saved = fresh.find((r): r is Session => r.kind === 'session' && r.id === newSession.id)!;
  return {
    session: saved,
    copiedMessages: clonedMessages.length,
    copiedSummaries: clonedSummaries.length + extraFloorEntries.length,
  };
}

export function updateGroupConfig(session: Session, nextConfig: GroupConfig): Session {
  assertGroupConfig(nextConfig);
  const anchorCharacterId = nextConfig.members.some(m => m.characterId === session.characterId)
    ? session.characterId
    : nextConfig.members[0].characterId;
  return {
    ...session,
    isGroup: true,
    characterId: anchorCharacterId,
    groupConfig: nextConfig,
    autoMemory: false,
    psychology: undefined,
    arc: undefined,
    characterState: undefined,
    characterStateConfig: undefined,
    auxiliary: undefined,
  };
}

export async function resolveGroupMemberModel(
  repository: Repository,
  speaker: Character,
  memberConfig?: GroupMemberConfig,
) {
  const overrideId = memberConfig?.overrideModelProfileId?.trim() || '';
  if (overrideId) {
    const overrideSel = await loadModelForCharacter(repository, { modelProfileId: overrideId });
    if (overrideSel.fallbackReason === 'missing_profile') {
      const charSel = await loadModelForCharacter(repository, speaker);
      return {
        ...charSel,
        source: (charSel.isCharacterBound ? 'character' : 'global') as 'group_override' | 'character' | 'global',
        overrideFallbackMissing: true,
        overrideMissingId: overrideId,
      };
    }
    return {
      ...overrideSel,
      source: 'group_override' as const,
      overrideFallbackMissing: false,
    };
  }
  const charSel = await loadModelForCharacter(repository, speaker);
  return {
    ...charSel,
    source: (charSel.isCharacterBound ? 'character' : 'global') as 'group_override' | 'character' | 'global',
    overrideFallbackMissing: false,
  };
}

export function resolveGroupMemberPreset(
  library: PresetLibrary,
  speaker: Character,
  memberConfig?: GroupMemberConfig,
): {
  preset: PromptPreset;
  presetId: string;
  isCharacterBound: boolean;
  fallbackMissing: boolean;
  source: 'group_override' | 'character' | 'global';
  overrideFallbackMissing: boolean;
} {
  const overrideId = memberConfig?.overridePresetId?.trim() || '';
  if (overrideId) {
    const matched = library.items.find(item => item.id === overrideId);
    if (matched) {
      return {
        preset: matched.preset,
        presetId: matched.id,
        isCharacterBound: false,
        fallbackMissing: false,
        source: 'group_override',
        overrideFallbackMissing: false,
      };
    }
    const fallback = resolvePresetFromLibrary(library, speaker);
    return {
      ...fallback,
      source: fallback.isCharacterBound ? 'character' : 'global',
      overrideFallbackMissing: true,
    };
  }
  const base = resolvePresetFromLibrary(library, speaker);
  return {
    ...base,
    source: base.isCharacterBound ? 'character' : 'global',
    overrideFallbackMissing: false,
  };
}

/**
 * Scope a group session to a single active speaker for worldBook isolation and psychology disabling.
 * Ensures effectiveWorldEntries loads: group public worldBooks + speaker's character-bound worldBooks only.
 */
export function scopeSessionForGroupSpeaker(session: Session, speaker: Character): Session {
  if (!session.isGroup) return session;
  return {
    ...session,
    characterId: speaker.id,
    psychology: undefined,
    arc: undefined,
    characterState: undefined,
    characterStateConfig: undefined,
    auxiliary: undefined,
    autoMemory: false,
  };
}

/**
 * Project shared group chat history into the active speaker's perspective:
 * - Speaker's own past messages remain `assistant` with clean own-voice (no redundant [self] prefix).
 * - Other characters' past messages become `user` attributed with `[OtherName] `.
 * - User messages remain `user` attributed with `[userName] `.
 */
export function projectGroupTurnsForSpeaker(
  turns: readonly ChatTurn[],
  speaker: Character,
  userName: string,
  characters?: readonly Character[],
): ChatTurn[] {
  const byId = characters ? new Map(characters.filter(c => !c.deletedAt).map(c => [c.id, c])) : undefined;
  return turns.map(turn => {
    if (turn.role === 'system') return { ...turn };
    if (turn.role === 'user') {
      return {
        ...turn,
        speakerName: turn.speakerName?.trim() || userName,
      };
    }
    const isSelf = turn.speakerCharacterId
      ? turn.speakerCharacterId === speaker.id
      : turn.speakerName === speaker.name;
    if (isSelf) {
      return {
        ...turn,
        role: 'assistant',
        speakerName: undefined,
      };
    }
    const otherName =
      turn.speakerName?.trim() ||
      (turn.speakerCharacterId ? byId?.get(turn.speakerCharacterId)?.name : undefined) ||
      '其他角色';
    return {
      ...turn,
      role: 'user',
      speakerName: otherName,
    };
  });
}

export interface GroupContextFragments {
  rosterBlock: string;
  turnCueBlock: string;
  groupMacros: Record<string, string>;
  presentCount: number;
  unmutedCount: number;
  otherUnmutedNames: string[];
}

export function buildGroupContextFragments(
  session: Session,
  speaker: Character,
  characters: readonly Character[],
  userName: string,
): GroupContextFragments {
  const presentMembers = getPresentGroupMembers(session, characters);
  const unmutedMembers = presentMembers.filter(m => !m.muted);
  const otherPresent = presentMembers.filter(m => m.characterId !== speaker.id);
  const otherUnmutedNames = unmutedMembers
    .filter(m => m.characterId !== speaker.id)
    .map(m => m.displayName);

  const groupNames = presentMembers.map(m => m.displayName).join('、') || speaker.name;
  const unmutedNames = unmutedMembers.map(m => m.displayName).join('、') || speaker.name;
  const notCharNames = [userName, ...otherPresent.map(m => m.displayName)].filter(Boolean).join('、');

  const otherBriefLines = otherPresent.map(m => {
    const roleTag = m.character?.cardRole === 'bard' ? '（旁白/叙事）' : '';
    const muteTag = m.muted ? '（暂未主动发言）' : '';
    return `- ${m.displayName}${roleTag}${muteTag}：${m.brief}`;
  });

  const rosterLines = [
    `【当前群聊在场成员（共 ${presentMembers.length} 位角色 + 用户「${userName}」）】`,
    `你当前扮演：${speaker.name}${speaker.cardRole === 'bard' ? '（旁白/叙事角色）' : ''}`,
    ...(otherBriefLines.length
      ? ['其他在场成员简短简介（仅公开印象，非你本人设定）：', ...otherBriefLines]
      : ['当前暂无其他在场角色。']),
  ];

  const allowRelay = Boolean(session.groupConfig?.allowCharacterMentions) && otherUnmutedNames.length > 0;
  const turnCueLines = [
    `【群聊发言规则】现在轮到「${speaker.name}」发言。请只以「${speaker.name}」的视角与口吻接续剧情，不要替用户「${userName}」或其他在场角色代写台词、动作或心理；输出正文时不要在开头自加 [${speaker.name}] 标签。`,
  ];
  if (allowRelay) {
    turnCueLines.push(
      `【可选接棒点名】若当前剧情自然需要某位在场角色（${otherUnmutedNames.join('、')}）立刻接话，可在回复最末尾另起一行附加 [[@角色名]]（例如 [[@${otherUnmutedNames[0]}]]），系统将自动隐藏该标记并交棒给对方；若不需要他人立刻接话或应交还用户回应，请勿附加。`,
    );
  }

  return {
    rosterBlock: rosterLines.join('\n'),
    turnCueBlock: turnCueLines.join('\n'),
    groupMacros: {
      group: groupNames,
      groupnotmuted: unmutedNames,
      charifnotgroup: '',
      notchar: notCharNames || userName,
    },
    presentCount: presentMembers.length,
    unmutedCount: unmutedMembers.length,
    otherUnmutedNames,
  };
}

const MENTION_BOUNDARY_RE = /^($|[\s,，。！？!?:：;；、()（）[\]【】"“”'‘’~—…·@＠])/;
const HIDDEN_RELAY_TAG_RE = /\[\[\s*[@＠]([^\]\r\n]{1,60}?)\s*\]\]/g;

export function stripHiddenRelayTags(text: string): string {
  return text
    .replace(/[ \t]*\[\[\s*[@＠][^\]\r\n]{1,60}?\s*\]\][ \t]*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}

function matchMentionAtPosition(
  text: string,
  atIndex: number,
  sortedCandidates: readonly ResolvedGroupMember[],
): { member: ResolvedGroupMember; endIndex: number } | null {
  const afterAt = text.slice(atIndex + 1);
  for (const candidate of sortedCandidates) {
    const name = candidate.displayName;
    if (!name) continue;
    if (afterAt.startsWith(name)) {
      const rest = afterAt.slice(name.length);
      const endsWithAsciiWord = /[A-Za-z0-9_]$/.test(name);
      if (!endsWithAsciiWord || MENTION_BOUNDARY_RE.test(rest)) {
        return { member: candidate, endIndex: atIndex + 1 + name.length };
      }
    }
  }
  return null;
}

/**
 * Extract @CharacterName mentions from a user message in order of appearance.
 * Matches present members (including muted ones since user explicitly called them), longest-name-first, deduplicated.
 */
export function extractUserMentions(
  text: string,
  session: Session,
  characters: readonly Character[],
): ResolvedGroupMember[] {
  if (!isGroupSession(session) || !text) return [];
  const present = getPresentGroupMembers(session, characters);
  if (!present.length) return [];
  const sorted = [...present].sort((a, b) => b.displayName.length - a.displayName.length);
  const result: ResolvedGroupMember[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch !== '@' && ch !== '＠') continue;
    // Avoid matching inside email addresses like foo@bar.com
    if (i > 0 && /[A-Za-z0-9._-]/.test(text[i - 1])) continue;
    const matched = matchMentionAtPosition(text, i, sorted);
    if (matched) {
      if (!seen.has(matched.member.characterId)) {
        seen.add(matched.member.characterId);
        result.push(matched.member);
      }
      i = matched.endIndex - 1;
    }
  }
  return result;
}

export interface CharacterRelayParseResult {
  nextMember?: ResolvedGroupMember;
  cleanedText: string;
  matchedTag?: string;
}

/**
 * Parse a character's reply for an optional handoff mention ([[@Name]] preferred, or explicit @Name).
 * Guardrails: never matches currentSpeakerId, only targets present & unmuted members.
 */
export function parseCharacterRelayMention(
  text: string,
  currentSpeakerId: string,
  session: Session,
  characters: readonly Character[],
): CharacterRelayParseResult {
  const cleanedText = stripHiddenRelayTags(text);
  if (!isGroupSession(session) || !session.groupConfig.allowCharacterMentions) {
    return { cleanedText };
  }
  const eligible = getRoundRobinGroupMembers(session, characters).filter(
    m => m.characterId !== currentSpeakerId,
  );
  if (!eligible.length) return { cleanedText };

  // 1. Prefer hidden protocol [[@Name]] (take the last valid tag in the message)
  let matchedHidden: ResolvedGroupMember | undefined;
  let matchedTag: string | undefined;
  const hiddenMatches = [...text.matchAll(HIDDEN_RELAY_TAG_RE)];
  for (const m of hiddenMatches) {
    const targetName = (m[1] ?? '').trim();
    if (!targetName) continue;
    const hit = eligible.find(c => c.displayName === targetName);
    if (hit) {
      matchedHidden = hit;
      matchedTag = m[0];
    }
  }
  if (matchedHidden) {
    return { nextMember: matchedHidden, cleanedText, matchedTag };
  }

  // 2. Fallback to explicit @Name in the message (take the last mentioned eligible member)
  const sorted = [...eligible].sort((a, b) => b.displayName.length - a.displayName.length);
  let lastExplicit: ResolvedGroupMember | undefined;
  let lastTag: string | undefined;
  for (let i = 0; i < cleanedText.length; i++) {
    const ch = cleanedText[i];
    if (ch !== '@' && ch !== '＠') continue;
    if (i > 0 && /[A-Za-z0-9._-]/.test(cleanedText[i - 1])) continue;
    const matched = matchMentionAtPosition(cleanedText, i, sorted);
    if (matched) {
      lastExplicit = matched.member;
      lastTag = cleanedText.slice(i, matched.endIndex);
      i = matched.endIndex - 1;
    }
  }
  return {
    nextMember: lastExplicit,
    cleanedText,
    matchedTag: lastTag,
  };
}

export interface ActiveMentionQuery {
  start: number;
  end: number;
  query: string;
}

/**
 * Detect whether the user is typing `@...` right before `cursorPos` in the chat composer.
 */
export function findActiveMentionQuery(draft: string, cursorPos: number): ActiveMentionQuery | null {
  const pos = Math.max(0, Math.min(cursorPos, draft.length));
  const before = draft.slice(0, pos);
  const match = before.match(/(?:^|[^A-Za-z0-9._-])([@＠]([^\s@＠]{0,24}))$/);
  if (!match) return null;
  const token = match[1];
  const query = match[2] ?? '';
  const start = pos - token.length;
  return { start, end: pos, query };
}

export function getGroupCharactersFromRecords(records: readonly RecordEntity[]): Character[] {
  return records.filter((r): r is Character => r.kind === 'character' && !r.deletedAt);
}
