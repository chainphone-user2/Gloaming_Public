import {assertGroupConfig, NARRATOR_CHARACTER_ID, type GroupActivationStrategy, type GroupConfig} from '../core/group';

export interface GroupSchedulingCharacter {id: string; name: string; deletedAt?: string | null}
export interface GroupSchedulingMessage {
  role: 'user' | 'assistant' | 'system';
  speakerCharacterId?: string;
  contextExcluded?: boolean;
  incomplete?: boolean;
}
export interface GroupTurnPlanInput {
  config: GroupConfig;
  characters: readonly GroupSchedulingCharacter[];
  /** Chronological history; IDs must have been resolved before scheduling. */
  history?: readonly GroupSchedulingMessage[];
  strategy?: GroupActivationStrategy;
  trigger?: 'user' | 'continue';
  userText?: string;
  /** Explicit selections use IDs, not labels. Empty selection intentionally schedules nobody. */
  requestedMemberIds?: readonly string[];
  selectedMemberIds?: readonly string[];
  random?: () => number;
}

/** Match full labels, never choose the first of several cards with the same name. */
export function resolveGroupMentions(text: string, characters: readonly GroupSchedulingCharacter[], explicitOnly = true) {
  const found: {id: string; name: string; index: number; end: number}[] = [];
  for (const actor of characters) {
    const name = actor.name.trim();
    if (!name || actor.deletedAt) continue;
    const needle = (explicitOnly ? '@' : '') + name;
    let start = 0;
    while (start < text.length) {
      const index = text.toLocaleLowerCase().indexOf(needle.toLocaleLowerCase(), start);
      if (index < 0) break;
      const end = index + needle.length;
      const asciiWord = (s: string) => /[a-z0-9_]/i.test(s);
      if ((!explicitOnly && asciiWord(name[0]) && index > 0 && asciiWord(text[index - 1])) ||
          (asciiWord(name.at(-1)!) && end < text.length && asciiWord(text[end]))) {
        start = end;
        continue;
      }
      found.push({id: actor.id, name, index, end});
      start = end;
    }
  }
  // Prefer the longest name at one position (e.g. @甲乙 over @甲), preserving genuine same-name ambiguity.
  found.sort((a, b) => a.index - b.index || b.end - a.end);
  const matches = found.filter((entry, index) => !found.slice(0, index).some(other => other.index <= entry.index && other.end > entry.end));
  const ambiguousNames = [...new Set(matches.filter(entry => matches.some(other => other.index === entry.index && other.end === entry.end && other.id !== entry.id)).map(entry => entry.name))];
  return {
    characterIds: [...new Set(matches.filter(entry => !ambiguousNames.includes(entry.name)).map(entry => entry.id))],
    ambiguousNames
  };
}

/** A finite queue planner only: no requests, writes, retries, timers or automatic next round. */
export function planGroupTurnQueue(input: GroupTurnPlanInput): string[] {
  const {config, characters, random = Math.random, trigger = 'user'} = input;
  assertGroupConfig(config);
  const strategy = input.strategy ?? config.activationStrategy;
  if (!['manual', 'round_robin', 'natural', 'pooled'].includes(strategy)) throw Error('不支持的群聊发言策略');
  if (!['user', 'continue'].includes(trigger)) throw Error('不支持的群聊触发方式');
  const actors = new Map<string, GroupSchedulingCharacter>();
  for (const actor of characters) {
    if (actors.has(actor.id)) throw Error('角色身份重复，无法规划群聊');
    actors.set(actor.id, actor);
  }
  for (const member of config.members) {
    const actor = actors.get(member.characterId);
    if (!actor || actor.deletedAt) throw Error('群成员角色缺失或已删除，请先处理成员配置');
  }
  const enabled = config.members.filter(m => m.present !== false && !m.muted);
  const select = (requested: readonly string[]) => {
    for (const id of requested) if (!enabled.some(member => member.characterId === id)) {
      throw Error('点名或选中的角色不在场、已禁言或不是群成员');
    }
    return [...new Set(requested)];
  };
  const roll = () => {
    const value = random();
    if (!Number.isFinite(value) || value < 0 || value >= 1) throw Error('群聊随机源必须返回 [0,1) 内的数值');
    return value;
  };
  const pick = (ids: readonly string[]) => ids.length ? [ids[Math.floor(roll() * ids.length)]] : [];
  if (input.requestedMemberIds !== undefined) return select(input.requestedMemberIds);
  if (strategy === 'round_robin') {
    const ids = input.selectedMemberIds === undefined ? enabled.map(m => m.characterId) : select(input.selectedMemberIds);
    const selected = new Set(ids);
    return enabled.filter(m => selected.has(m.characterId)).map(m => m.characterId);
  }
  const availableActors = config.members.map(m => actors.get(m.characterId)!);
  if (strategy === 'manual') {
    const mentions = resolveGroupMentions(input.userText ?? '', availableActors);
    if (mentions.ambiguousNames.length) throw Error('点名对应多个同名角色，请使用成员按钮选择稳定身份');
    if (mentions.characterIds.length) return select(mentions.characterIds);
    return trigger === 'continue' || config.manualFallback === 'random_one' ? pick(enabled.map(m => m.characterId)) : [];
  }
  const history = (input.history ?? []).filter(m => !m.contextExcluded && !m.incomplete && m.role !== 'system' && m.speakerCharacterId !== NARRATOR_CHARACTER_ID);
  const last = history.at(-1);
  const banned = trigger !== 'user' && !config.allowSelfResponses && last?.role === 'assistant' ? last.speakerCharacterId : undefined;
  const eligible = enabled.filter(m => m.characterId !== banned);
  if (!eligible.length) return [];
  if (strategy === 'pooled') {
    const spoken = new Set<string>();
    if (trigger !== 'user') for (const message of [...history].reverse()) {
      if (message.role === 'user') break;
      if (message.speakerCharacterId) spoken.add(message.speakerCharacterId);
    }
    const unspoken = eligible.filter(m => !spoken.has(m.characterId));
    return pick((unspoken.length ? unspoken : eligible).map(m => m.characterId));
  }
  const mentions = resolveGroupMentions(input.userText ?? '', eligible.map(m => actors.get(m.characterId)!), false);
  if (mentions.ambiguousNames.length) throw Error('提及对应多个同名角色，请使用成员按钮选择稳定身份');
  const queued = new Set(mentions.characterIds);
  const shuffled = [...eligible];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(roll() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  for (const member of shuffled) {
    if (!queued.has(member.characterId) && roll() < (member.talkativeness ?? 0.5)) queued.add(member.characterId);
  }
  if (queued.size) return [...queued];
  const chatty = eligible.filter(m => (m.talkativeness ?? 0.5) > 0);
  return pick((chatty.length ? chatty : eligible).map(m => m.characterId));
}
