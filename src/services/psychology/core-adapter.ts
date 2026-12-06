import type { Character, Message, Persona, RecordEntity, Session } from '../../core/models';
import type { Repository } from '../../data/repository';
import {
  applyCalibration,
  buildCalibrationPrompt,
  compilePrompt,
  createInitialState,
  evaluateStressRules,
  extractStateBlock,
  normalizeCoreConfig,
  normalizeCoreState,
  resolveProposal,
  stepTurn,
  type CompiledPrompt,
  type CoreConfig,
  type CoreState,
  type CoreTemplate,
  type CoreUpdate,
  type StepResult,
} from '../../psychology-core';
import { sessionMessages } from '../continuity';
import { modelFor } from '../model-profiles';
import { generate } from '../provider';

export const USER_CORE_TEMPLATES_KEY = 'userCoreTemplates';

/** Resolve the bound user persona's name (session binding > character binding > null if unbound or deleted). */
export function resolveBoundPersonaName(session: Session, records: readonly RecordEntity[]): string | null {
  const actor = records.find((r): r is Character => r.kind === 'character' && r.id === session.characterId && !r.deletedAt);
  const personaId = session.personaId === undefined ? actor?.personaId : session.personaId;
  if (!personaId) return null;
  const persona = records.find((r): r is Persona => r.kind === 'persona' && r.id === personaId && !r.deletedAt);
  return persona?.name?.trim() ? persona.name.trim() : null;
}

/** Fault-tolerant read of session character-state config & state. Never throws on legacy/partial records. */
export function readSessionCore(
  session: Session,
  recordsOrName?: readonly RecordEntity[] | string,
): { config: CoreConfig; state: CoreState; hasLegacyPsychology: boolean; boundPersonaName: string | null } {
  let characterName = '角色';
  let boundPersonaName: string | null = null;
  let isDirectorCard = false;
  if (typeof recordsOrName === 'string' && recordsOrName.trim()) {
    characterName = recordsOrName.trim();
  } else if (Array.isArray(recordsOrName)) {
    const actor = recordsOrName.find((r): r is Character => r.kind === 'character' && r.id === session.characterId && !r.deletedAt);
    if (actor?.name?.trim()) characterName = actor.name.trim();
    isDirectorCard = actor?.cardRole === 'director';
    boundPersonaName = resolveBoundPersonaName(session, recordsOrName);
  }
  const config = normalizeCoreConfig(session.characterStateConfig, characterName);
  if (Array.isArray(recordsOrName) && config.targetNameMode !== 'custom') {
    config.targetName = boundPersonaName ?? (isDirectorCard ? '另一主角' : 'User');
  }
  const state = normalizeCoreState(session.characterState, config);
  const hasLegacyPsychology = Boolean(session.psychology?.enabled);
  return { config, state, hasLegacyPsychology, boundPersonaName };
}

/** Resolve pre-turn character state for regenerating `target`, never leaking latest-floor mutations. */
export function resolvePreTurnCoreState(
  session: Session,
  records: readonly RecordEntity[],
  target: Message | undefined,
  config: CoreConfig,
): CoreState {
  if (target?.characterStateSnapshot?.before) {
    return normalizeCoreState(target.characterStateSnapshot.before, config);
  }
  const siblingBefore = target?.replyCandidates?.find(c => !!c.characterStateSnapshot?.before)?.characterStateSnapshot?.before;
  if (siblingBefore) {
    return normalizeCoreState(siblingBefore, config);
  }
  if (target) {
    const msgs = sessionMessages(records.filter((r): r is Message => r.kind === 'message' && !r.contextExcluded), session.id);
    const idx = msgs.findIndex(m => m.id === target.id);
    const priorSlice = idx >= 0 ? msgs.slice(0, idx) : msgs;
    const earlierSnap = [...priorSlice].reverse().find(m => !!m.characterStateSnapshot?.after);
    if (earlierSnap?.characterStateSnapshot?.after) {
      return normalizeCoreState(earlierSnap.characterStateSnapshot.after, config);
    }
  }
  return normalizeCoreState(session.characterState, config);
}

/** Compile prompt fragment for the new psychology-core engine (safe no-op when disabled). */
export function compileSessionCorePrompt(
  session: Session,
  records: readonly RecordEntity[],
  options: { generationType?: string; target?: Message } = {},
): CompiledPrompt {
  const { config, state: currentState } = readSessionCore(session, records);
  const effectiveState = options.generationType === 'regenerate' && options.target
    ? resolvePreTurnCoreState(session, records, options.target, config)
    : currentState;
  return compilePrompt(effectiveState, config);
}

/** Compute next character state for a reply turn, rolling back to pre-turn baseline on regenerate. */
export function applyCoreTurnForReply(
  session: Session,
  records: readonly RecordEntity[],
  replyText: string,
  options: { target?: Message; mode?: string; incomplete?: boolean; deltaText?: string } = {},
): { nextState: CoreState; snapshot: NonNullable<Message['characterStateSnapshot']>; result: StepResult } | null {
  const { config, state: currentState } = readSessionCore(session, records);
  if (!config.enabled || options.incomplete) return null;

  // Continue mode: only evaluate the newly appended segment (deltaText).
  // If the continuation emits no new <CharacterState>, keep the prior snapshot untouched (no double turn/decay).
  if (options.mode === 'continue') {
    const newSegment = options.deltaText ?? '';
    const newUpdate = extractStateBlock(newSegment);
    if (!newUpdate) return null;
    const result = stepTurn(currentState, config, newUpdate);
    const preservedBefore = options.target?.characterStateSnapshot?.before
      ? normalizeCoreState(options.target.characterStateSnapshot.before, config)
      : currentState;
    return {
      nextState: result.state,
      snapshot: { before: preservedBefore, after: result.state, report: result.report },
      result,
    };
  }

  const baseState = options.mode === 'regenerate' && options.target
    ? resolvePreTurnCoreState(session, records, options.target, config)
    : currentState;

  const result = stepTurn(baseState, config, replyText);
  return {
    nextState: result.state,
    snapshot: { before: baseState, after: result.state, report: result.report },
    result,
  };
}

/** Roll back session.characterState when deleting one or more messages that carry characterStateSnapshot. */
export function rollbackCoreStateOnDeleteMany(
  records: readonly RecordEntity[],
  sessionId: string,
  deletedMessageIds: readonly string[],
): Session | null {
  const session = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
  if (!session?.characterStateConfig?.enabled || !session.characterState) return null;
  const deletedSet = new Set(deletedMessageIds);
  if (!deletedSet.size) return null;
  const msgs = sessionMessages(records.filter((r): r is Message => r.kind === 'message'), sessionId);
  const deletedWithSnap = msgs.filter(m => deletedSet.has(m.id) && !!m.characterStateSnapshot);
  if (!deletedWithSnap.length) return null;

  const { config } = readSessionCore(session, records);
  const remaining = msgs.filter(m => !deletedSet.has(m.id));
  const lastWithSnap = [...remaining].reverse().find(m => !!m.characterStateSnapshot);
  const rolledBack = lastWithSnap?.characterStateSnapshot?.after
    ? normalizeCoreState(lastWithSnap.characterStateSnapshot.after, config)
    : normalizeCoreState(deletedWithSnap[0].characterStateSnapshot!.before, config);
  return { ...session, characterState: rolledBack };
}

/** Roll back session.characterState when deleting a single message that carries a characterStateSnapshot. */
export function rollbackCoreStateOnDelete(
  records: readonly RecordEntity[],
  sessionId: string,
  deletedMessageId: string,
): Session | null {
  return rollbackCoreStateOnDeleteMany(records, sessionId, [deletedMessageId]);
}

/** Purely compute the updated Session record with normalized CoreConfig + CoreState applied. */
export function applySessionCoreToRecord(
  records: readonly RecordEntity[],
  live: Session,
  config: CoreConfig,
  state?: CoreState,
  options: { disableLegacyPsychology?: boolean; actorName?: string } = {},
): Session {
  const actor = records.find((r): r is Character => r.kind === 'character' && r.id === live.characterId && !r.deletedAt);
  const cleanConfig = normalizeCoreConfig(config, options.actorName ?? actor?.name ?? config.characterName);
  if (cleanConfig.targetNameMode !== 'custom') {
    cleanConfig.targetName = resolveBoundPersonaName(live, records) ?? (actor?.cardRole === 'director' ? '另一主角' : 'User');
  }
  const nextState = state
    ? normalizeCoreState(state, cleanConfig)
    : live.characterState
      ? normalizeCoreState(live.characterState, cleanConfig)
      : createInitialState(cleanConfig);
  const evalRules = evaluateStressRules(nextState.values, cleanConfig.rules, nextState.activeRules, {
    flags: nextState.flags,
    intimacyActive: nextState.intimacyActive,
  });
  const syncedState: CoreState = { ...nextState, activeRules: evalRules.activeRules };
  return {
    ...live,
    characterStateConfig: cleanConfig,
    characterState: syncedState,
    ...(options.disableLegacyPsychology && live.psychology?.enabled
      ? { psychology: { ...live.psychology, enabled: false } }
      : {}),
  };
}

/** Save config + state atomically (optionally disabling legacy V1 psychology to avoid double injection). */
export async function saveSessionCore(
  repository: Repository,
  sessionId: string,
  config: CoreConfig,
  state?: CoreState,
  options: { disableLegacyPsychology?: boolean } = {},
): Promise<Session> {
  let savedSession: Session | undefined;
  await repository.command(records => {
    const live = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
    if (!live) throw Error('会话已不存在');
    const nextSession = applySessionCoreToRecord(records, live, config, state, options);
    savedSession = nextSession;
    return [nextSession];
  });
  return savedSession!;
}

/** One-shot AI calibration for legacy sessions: bypasses maxDelta and initializes tags + emotion + hysteresis. */
export async function calibrateSessionCoreWithAI(
  repository: Repository,
  session: Session,
  config: CoreConfig,
  signal?: AbortSignal,
): Promise<{ session: Session; state: CoreState }> {
  const records = await repository.list();
  const live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id && !r.deletedAt);
  if (!live) throw Error('会话已不存在');
  const msgs = sessionMessages(records.filter((r): r is Message => r.kind === 'message' && !r.contextExcluded), live.id).slice(-24);
  if (!msgs.length) throw Error('当前会话尚无可供校准的对话记录');

  const transcript = msgs.map((m, idx) => `第${idx + 1}条 [${m.speakerName ?? m.role}]: ${m.text.slice(0, 600)}`).join('\n');
  const prompt = buildCalibrationPrompt(config, transcript);
  const { config: modelCfg, key } = await modelFor(repository, live, 'summary');
  const timeoutSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(90000)]) : AbortSignal.timeout(90000);
  const raw = await generate({ ...modelCfg, stream: false }, key, prompt.system, [{ role: 'user', text: prompt.user }], timeoutSignal);
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  let parsed: CoreUpdate;
  try {
    parsed = JSON.parse(cleaned) as CoreUpdate;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('invalid');
  } catch {
    throw Error('AI 校准返回格式无效，请重试或选择使用模板默认值');
  }
  const baseState = createInitialState(config);
  const calibrated = applyCalibration(baseState, config, parsed);
  const saved = await saveSessionCore(repository, live.id, { ...config, enabled: true }, calibrated, { disableLegacyPsychology: true });
  return { session: saved, state: calibrated };
}

export async function resolveSessionCoreProposal(
  repository: Repository,
  sessionId: string,
  proposalId: string,
  accept: boolean,
): Promise<Session> {
  let savedSession: Session | undefined;
  await repository.command(records => {
    const live = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
    if (!live) throw Error('会话已不存在');
    const { config, state } = readSessionCore(live, records);
    const nextState = resolveProposal(state, proposalId, accept);
    const evalRules = evaluateStressRules(nextState.values, config.rules, nextState.activeRules, {
      flags: nextState.flags,
      intimacyActive: nextState.intimacyActive,
    });
    savedSession = { ...live, characterState: { ...nextState, activeRules: evalRules.activeRules } };
    return [savedSession];
  });
  return savedSession!;
}

export async function setSessionIntimacyActive(
  repository: Repository,
  sessionId: string,
  active: boolean | 'dismiss',
): Promise<Session> {
  let savedSession: Session | undefined;
  await repository.command(records => {
    const live = records.find((r): r is Session => r.kind === 'session' && r.id === sessionId && !r.deletedAt);
    if (!live) throw Error('会话已不存在');
    const { config, state } = readSessionCore(live, records);
    const nextState: CoreState = active === 'dismiss'
      ? { ...state, intimacySuggested: false, intimacyCloseSuggested: false }
      : {
          ...state,
          intimacyActive: active,
          intimacyLowStreak: 0,
          intimacySuggested: false,
          intimacyCloseSuggested: false,
          values: active ? state.values : { ...state.values, arousal: 0 },
        };
    const evalRules = evaluateStressRules(nextState.values, config.rules, nextState.activeRules, {
      flags: nextState.flags,
      intimacyActive: nextState.intimacyActive,
    });
    savedSession = { ...live, characterState: { ...nextState, activeRules: evalRules.activeRules } };
    return [savedSession];
  });
  return savedSession!;
}

export async function loadUserCoreTemplates(repository: Repository): Promise<CoreTemplate[]> {
  const saved = await repository.setting<CoreTemplate[]>(USER_CORE_TEMPLATES_KEY);
  return Array.isArray(saved) ? saved.filter(t => !!t && typeof t.id === 'string' && typeof t.name === 'string') : [];
}

export async function saveUserCoreTemplate(repository: Repository, template: CoreTemplate): Promise<CoreTemplate[]> {
  const existing = await loadUserCoreTemplates(repository);
  const next = [...existing.filter(t => t.id !== template.id), { ...template, builtIn: false }];
  await repository.setSetting(USER_CORE_TEMPLATES_KEY, next);
  return next;
}

export async function deleteUserCoreTemplate(repository: Repository, id: string): Promise<CoreTemplate[]> {
  const existing = await loadUserCoreTemplates(repository);
  const next = existing.filter(t => t.id !== id);
  await repository.setSetting(USER_CORE_TEMPLATES_KEY, next);
  return next;
}
