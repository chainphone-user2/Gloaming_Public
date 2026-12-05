/** Stable IDs own membership and permissions. Display names never grant access. */
export const NARRATOR_CHARACTER_ID = 'narrator';
export type GroupActivationStrategy = 'manual' | 'round_robin' | 'natural' | 'pooled';
export type GroupGenerationMode = 'swap' | 'append' | 'append_all';

export interface GroupMemberConfig {
  characterId: string;
  /** Membership, presence and mute are independent. Defaults: present and unmuted. */
  present?: boolean;
  muted?: boolean;
  talkativeness?: number;
  /** Inclusive storySequence boundary; summaries/retrieval must enforce it too. */
  knownFromSequence: number;
  inheritPersonalCanon?: boolean;
  notes?: string;
  /** Optional per-group temporary model profile override (never mutates the character card). */
  overrideModelProfileId?: string | null;
  /** Optional per-group temporary preset override (never mutates the character card). */
  overridePresetId?: string | null;
}

export interface GroupConfig {
  version: 1;
  members: GroupMemberConfig[];
  activationStrategy: GroupActivationStrategy;
  generationMode: GroupGenerationMode;
  allowSelfResponses?: boolean;
  manualFallback?: 'save_only' | 'random_one';
  joinPrefix?: string;
  joinSuffix?: string;
  /** Optional: allow a speaking character to hand off via [[@Name]] / @Name within maxAutoRelayHops. Defaults to false. */
  allowCharacterMentions?: boolean;
  /** Hard cap for consecutive character-to-character auto-relay hops (1..4, default 2). */
  maxAutoRelayHops?: number;
}

const strategies: readonly string[] = ['manual', 'round_robin', 'natural', 'pooled'];
const modes: readonly string[] = ['swap', 'append', 'append_all'];
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function optionalBoolean(value: unknown) { return value === undefined || typeof value === 'boolean'; }
function optionalNullableString(value: unknown) { return value === undefined || value === null || typeof value === 'string'; }

/** Validate untrusted imported data without silently repairing identities or permissions. */
export function assertGroupConfig(value: unknown): asserts value is GroupConfig {
  if (!object(value) || value.version !== 1 || !Array.isArray(value.members) || !value.members.length ||
      !strategies.includes(String(value.activationStrategy)) || !modes.includes(String(value.generationMode)) ||
      !optionalBoolean(value.allowSelfResponses) ||
      !optionalBoolean(value.allowCharacterMentions) ||
      (value.maxAutoRelayHops !== undefined && (!Number.isSafeInteger(value.maxAutoRelayHops) || Number(value.maxAutoRelayHops) < 1 || Number(value.maxAutoRelayHops) > 4)) ||
      (value.manualFallback !== undefined && !['save_only', 'random_one'].includes(String(value.manualFallback))) ||
      ['joinPrefix', 'joinSuffix'].some(key => value[key] !== undefined && typeof value[key] !== 'string')) {
    throw Error('群聊配置无效或版本不受支持');
  }
  const ids = new Set<string>();
  for (const member of value.members) {
    if (!object(member) || typeof member.characterId !== 'string' || !member.characterId.trim() ||
        member.characterId !== member.characterId.trim() || member.characterId === NARRATOR_CHARACTER_ID ||
        ids.has(member.characterId) || !Number.isSafeInteger(member.knownFromSequence) || Number(member.knownFromSequence) < 1 ||
        !optionalBoolean(member.present) || !optionalBoolean(member.muted) || !optionalBoolean(member.inheritPersonalCanon) ||
        (member.notes !== undefined && typeof member.notes !== 'string') ||
        !optionalNullableString(member.overrideModelProfileId) ||
        !optionalNullableString(member.overridePresetId) ||
        (member.talkativeness !== undefined && (typeof member.talkativeness !== 'number' ||
          !Number.isFinite(member.talkativeness) || member.talkativeness < 0 || member.talkativeness > 1))) {
      throw Error('群成员身份、知情起点或发言设置无效');
    }
    ids.add(member.characterId);
  }
}

export function groupMemberIds(config: GroupConfig): string[] {
  assertGroupConfig(config);
  return config.members.map(member => member.characterId);
}

export function createDefaultGroupConfig(
  memberIds: readonly string[],
  options?: { allowCharacterMentions?: boolean; maxAutoRelayHops?: number },
): GroupConfig {
  const uniqueIds = [...new Set(memberIds.map(id => id.trim()).filter(Boolean))];
  if (uniqueIds.length < 2) {
    throw Error('群聊至少需要选择 2 位人物卡');
  }
  const rawHops = options?.maxAutoRelayHops ?? 2;
  const maxAutoRelayHops = Math.min(4, Math.max(1, Math.round(rawHops)));
  const config: GroupConfig = {
    version: 1,
    members: uniqueIds.map(characterId => ({
      characterId,
      present: true,
      muted: false,
      knownFromSequence: 1,
      notes: '',
      overrideModelProfileId: null,
      overridePresetId: null,
    })),
    activationStrategy: 'manual',
    generationMode: 'swap',
    allowSelfResponses: false,
    manualFallback: 'save_only',
    allowCharacterMentions: Boolean(options?.allowCharacterMentions),
    maxAutoRelayHops,
  };
  assertGroupConfig(config);
  return config;
}
