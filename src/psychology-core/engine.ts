import type {
  ConditionAtom,
  CoreConfig,
  CoreProposal,
  CoreState,
  CoreUpdate,
  CoreValue,
  FieldSpec,
  MaxDeltaSpec,
  StepReport,
  StepResult,
  StressRule,
} from './types';

const STATE_BLOCK_GLOBAL_RE = /<CharacterState>([\s\S]*?)<\/CharacterState>/gi;

/** Recognized flag keys that dynamically gate adult intimacy across aging / time-travel / soul-transmigration arcs. */
export const ADULT_STAGE_GATE_FLAG_KEYS = new Set(['adult_stage_active', 'adultStageActive']);

export function resolveAdultStageGate(
  config: CoreConfig,
  flags?: Record<string, boolean>,
): { hasGate: boolean; isAdult: boolean; flagKey?: string; label?: string } {
  const gateFlag = (config.flags ?? []).find(f => ADULT_STAGE_GATE_FLAG_KEYS.has(f.key));
  if (!gateFlag) return { hasGate: false, isAdult: true };
  const active = Boolean(flags && gateFlag.key in flags ? flags[gateFlag.key] : gateFlag.default);
  return {
    hasGate: true,
    isAdult: active,
    flagKey: gateFlag.key,
    label: gateFlag.label,
  };
}

/** Normalize symmetric or asymmetric maxDelta spec into { up, down } bounds. */
export function normalizeMaxDelta(spec?: MaxDeltaSpec): { up: number; down: number } | null {
  if (spec === undefined || spec === null) return null;
  if (typeof spec === 'number') {
    if (!Number.isFinite(spec) || spec < 0) return null;
    return { up: spec, down: spec };
  }
  const up = Number.isFinite(spec.up) && spec.up >= 0 ? spec.up : 0;
  const down = Number.isFinite(spec.down) && spec.down >= 0 ? spec.down : 0;
  return { up, down };
}

/** Extract the LAST valid JSON payload inside <CharacterState>...</CharacterState>, tolerating optional ```json fences. */
export function extractStateBlock(replyText: string): CoreUpdate | null {
  const matches = [...replyText.matchAll(STATE_BLOCK_GLOBAL_RE)];
  for (let i = matches.length - 1; i >= 0; i--) {
    const raw = matches[i][1].trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as CoreUpdate;
    } catch {
      // try earlier block if the last one is malformed
    }
  }
  return null;
}

/** Remove ALL <CharacterState>...</CharacterState> blocks from narrative display text. */
export function stripStateBlock(replyText: string): string {
  return replyText.replace(STATE_BLOCK_GLOBAL_RE, '').replace(/\n{3,}/g, '\n\n').trimEnd();
}

export function bandIndex(value: number, bands: number[] = [25, 50, 75]): number {
  let idx = 0;
  for (const cut of bands) {
    if (value >= cut) idx++;
  }
  return idx;
}

function evaluateConditionAtom(
  atom: ConditionAtom,
  values: Record<string, CoreValue>,
  flags: Record<string, boolean>,
  intimacyActive: boolean,
): boolean {
  const op = atom.op ?? '==';
  if (atom.kind === 'intimacyActive') {
    const target = typeof atom.value === 'boolean' ? atom.value : true;
    return op === '!=' ? intimacyActive !== target : intimacyActive === target;
  }
  if (atom.kind === 'flag') {
    if (!atom.flag) return false;
    const actual = Boolean(flags[atom.flag]);
    const target = typeof atom.value === 'boolean' ? atom.value : true;
    return op === '!=' ? actual !== target : actual === target;
  }
  if (!atom.field) return false;
  const raw = values[atom.field];
  if (typeof raw === 'number' && Number.isFinite(raw) && typeof atom.value === 'number' && Number.isFinite(atom.value)) {
    switch (op) {
      case '<': return raw < atom.value;
      case '<=': return raw <= atom.value;
      case '>': return raw > atom.value;
      case '>=': return raw >= atom.value;
      case '!=': return raw !== atom.value;
      case '==':
      default: return raw === atom.value;
    }
  }
  if (op === '!=') return raw !== atom.value;
  if (op === '==') return raw === atom.value;
  return false;
}

/** Hysteresis stress rule evaluation: supports both legacy single-field rules and V3.1 compound enterAll/exitAny rules. */
export function evaluateStressRules(
  values: Record<string, CoreValue>,
  rules: StressRule[],
  prevActive: readonly string[],
  context: { flags?: Record<string, boolean>; intimacyActive?: boolean } = {},
): { activeRules: string[]; entered: string[]; exited: string[] } {
  const prevSet = new Set(prevActive);
  const nextActive: string[] = [];
  const entered: string[] = [];
  const exited: string[] = [];
  const flags = context.flags ?? {};
  const intimacyActive = Boolean(context.intimacyActive);

  for (const rule of rules) {
    if (!rule.enabled) {
      if (prevSet.has(rule.id)) exited.push(rule.id);
      continue;
    }
    const wasActive = prevSet.has(rule.id);
    if (Array.isArray(rule.enterAll) && rule.enterAll.length > 0) {
      const enterMet = rule.enterAll.every(atom => evaluateConditionAtom(atom, values, flags, intimacyActive));
      if (wasActive) {
        const hasExplicitExit = Array.isArray(rule.exitAny) && rule.exitAny.length > 0;
        const shouldExit = hasExplicitExit
          ? rule.exitAny!.some(atom => evaluateConditionAtom(atom, values, flags, intimacyActive))
          : !enterMet;
        if (shouldExit) exited.push(rule.id);
        else nextActive.push(rule.id);
      } else if (enterMet) {
        nextActive.push(rule.id);
        entered.push(rule.id);
      }
      continue;
    }

    const raw = values[rule.field];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      if (wasActive) nextActive.push(rule.id);
      continue;
    }
    if (rule.direction === 'below') {
      if (wasActive) {
        if (raw >= rule.exit) exited.push(rule.id);
        else nextActive.push(rule.id);
      } else if (raw < rule.enter) {
        nextActive.push(rule.id);
        entered.push(rule.id);
      }
    } else {
      if (wasActive) {
        if (raw <= rule.exit) exited.push(rule.id);
        else nextActive.push(rule.id);
      } else if (raw > rule.enter) {
        nextActive.push(rule.id);
        entered.push(rule.id);
      }
    }
  }
  return { activeRules: nextActive, entered, exited };
}

/**
 * Filter active stress rules by mutual-exclusion `group` (highest `priority` wins)
 * and cap total injected directives at `maxActiveDirectives` (default 4).
 */
export function selectActiveStressRules(
  rules: readonly StressRule[],
  activeRuleIds: readonly string[],
  maxActiveDirectives = 4,
): { selected: StressRule[]; suppressedBy: Record<string, string> } {
  const activeSet = new Set(activeRuleIds);
  const active = rules
    .map((rule, index) => ({ rule, index, priority: Number.isFinite(rule.priority) ? (rule.priority as number) : 0 }))
    .filter(item => item.rule.enabled && activeSet.has(item.rule.id) && item.rule.instruction.trim().length > 0);

  const groupBest = new Map<string, typeof active[number]>();
  const suppressedBy: Record<string, string> = {};
  const ungrouped: typeof active = [];

  for (const item of active) {
    const group = item.rule.group?.trim();
    if (!group) {
      ungrouped.push(item);
      continue;
    }
    const current = groupBest.get(group);
    if (!current || item.priority > current.priority) {
      if (current) suppressedBy[current.rule.id] = item.rule.id;
      groupBest.set(group, item);
    } else {
      suppressedBy[item.rule.id] = current.rule.id;
    }
  }

  const winners = [...ungrouped, ...groupBest.values()]
    .sort((a, b) => (b.priority - a.priority) || (a.index - b.index));
  const limit = Number.isInteger(maxActiveDirectives) && maxActiveDirectives >= 1 ? maxActiveDirectives : 4;
  return {
    selected: winners.slice(0, limit).map(item => item.rule),
    suppressedBy,
  };
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function makeProposalId(field: string, turn: number, kind: 'value' | 'tag' | 'flag'): string {
  return `prop:${turn}:${kind}:${field}`;
}

function activeFieldsFor(config: CoreConfig, intimacyActive: boolean): FieldSpec[] {
  return config.fields.filter(f => f.group !== 'intimacy' || intimacyActive);
}

/**
 * Pure state transition for one assistant turn.
 * Accepts either the raw assistant reply string (parses <CharacterState>) or a pre-parsed CoreUpdate object.
 */
export function stepTurn(
  prevState: CoreState,
  config: CoreConfig,
  replyOrUpdate: string | CoreUpdate | null,
): StepResult {
  const nextTurn = prevState.turn + 1;
  const initFlags: Record<string, boolean> = {};
  for (const flag of config.flags ?? []) {
    initFlags[flag.key] = Boolean(prevState.flags?.[flag.key] ?? flag.default);
  }
  if (prevState.flags) {
    for (const [k, v] of Object.entries(prevState.flags)) {
      if (!(k in initFlags)) initFlags[k] = Boolean(v);
    }
  }
  const state: CoreState = {
    version: prevState.version,
    turn: nextTurn,
    values: { ...prevState.values },
    tags: { ...prevState.tags },
    flags: initFlags,
    activeRules: [...prevState.activeRules],
    tagChangedAt: { ...prevState.tagChangedAt },
    intimacyActive: prevState.intimacyActive,
    intimacyLowStreak: prevState.intimacyLowStreak,
    intimacySuggested: prevState.intimacySuggested,
    intimacyCloseSuggested: prevState.intimacyCloseSuggested,
    pending: prevState.pending.map(p => ({ ...p })),
  };
  const report: StepReport = {
    applied: [],
    clamped: [],
    decayed: [],
    rejected: [],
    proposed: [],
    deferred: [],
    rulesEntered: [],
    rulesExited: [],
    intimacy: 'none',
  };

  const update = typeof replyOrUpdate === 'string' ? extractStateBlock(replyOrUpdate) : replyOrUpdate;
  if (!config.enabled) {
    // Subtext expires after 1 turn automatically because we do not carry prevState.subtext forward.
    return { state, report };
  }

  const activeFields = activeFieldsFor(config, prevState.intimacyActive);
  const crossedBandKeys = new Set<string>();
  const touchedNumericKeys = new Set<string>();
  const reason = typeof update?.reason === 'string' && update.reason.trim() ? update.reason.trim().slice(0, 240) : '剧情推进';

  if (update) {
    for (const field of activeFields) {
      const incoming = update[field.key];
      if (incoming === undefined || incoming === null) continue;

      if (field.policy === 'frozen') {
        report.rejected.push(`${field.label}：已冻结，禁止模型修改`);
        continue;
      }

      if (field.transient) {
        if (typeof incoming === 'string' && incoming.trim()) {
          state.subtext = { text: incoming.trim().slice(0, 300), turn: nextTurn };
          report.applied.push(`${field.label}（仅保鲜1轮）`);
        }
        continue;
      }

      if (field.kind === 'number') {
        const num = typeof incoming === 'number' ? incoming : Number(incoming);
        if (!Number.isFinite(num)) {
          report.rejected.push(`${field.label}：数值无效`);
          continue;
        }
        const min = field.min ?? 0;
        const max = field.max ?? 100;
        const prevRaw = prevState.values[field.key];
        const prevNum = typeof prevRaw === 'number' ? prevRaw : Number(field.default);
        let target = clamp(Math.round(num), min, max);
        const rawDelta = target - prevNum;
        const bounds = normalizeMaxDelta(field.maxDelta);
        let wasClamped = false;
        let clampNote = '';
        if (bounds) {
          if (rawDelta > bounds.up) {
            target = clamp(prevNum + bounds.up, min, max);
            wasClamped = true;
            clampNote = bounds.up === bounds.down ? `±${bounds.up}` : `+${bounds.up}/-${bounds.down}`;
          } else if (rawDelta < -bounds.down) {
            target = clamp(prevNum - bounds.down, min, max);
            wasClamped = true;
            clampNote = bounds.up === bounds.down ? `±${bounds.down}` : `+${bounds.up}/-${bounds.down}`;
          }
        }
        touchedNumericKeys.add(field.key);
        if (target === prevNum) continue;

        if (field.policy === 'review' && config.mode !== 'immersive') {
          const proposal: CoreProposal = {
            id: makeProposalId(field.key, nextTurn, 'value'),
            kind: 'value',
            field: field.key,
            from: prevNum,
            to: target,
            reason,
            turn: nextTurn,
          };
          state.pending = [...state.pending.filter(p => !(p.kind === 'value' && p.field === field.key)), proposal];
          report.proposed.push(`${field.label}：${prevNum} → ${target}（待确认）`);
        } else {
          state.values[field.key] = target;
          if (wasClamped) {
            report.clamped.push(`${field.label}：${prevNum} → ${target}（已按单轮上限 ${clampNote} 限幅）`);
          } else {
            report.applied.push(`${field.label}：${prevNum} → ${target}`);
          }
          const bands = field.tag?.bands ?? [25, 50, 75];
          if (bandIndex(prevNum, bands) !== bandIndex(target, bands)) {
            crossedBandKeys.add(field.key);
          }
        }
      } else {
        if (typeof incoming !== 'string') {
          report.rejected.push(`${field.label}：文本格式无效`);
          continue;
        }
        const nextText = incoming.trim().slice(0, 300);
        if (!nextText || nextText === prevState.values[field.key]) continue;
        if (field.policy === 'review' && config.mode !== 'immersive') {
          const proposal: CoreProposal = {
            id: makeProposalId(field.key, nextTurn, 'value'),
            kind: 'value',
            field: field.key,
            from: prevState.values[field.key],
            to: nextText,
            reason,
            turn: nextTurn,
          };
          state.pending = [...state.pending.filter(p => !(p.kind === 'value' && p.field === field.key)), proposal];
          report.proposed.push(`${field.label}：提议改为「${nextText}」（待确认）`);
        } else {
          state.values[field.key] = nextText;
          report.applied.push(`${field.label}：${nextText}`);
        }
      }
    }

    // V3.1 Flags updates (from update.flagUpdates)
    const rawFlagUpdates = update.flagUpdates && typeof update.flagUpdates === 'object' && !Array.isArray(update.flagUpdates)
      ? update.flagUpdates
      : null;
    if (rawFlagUpdates && config.flags?.length) {
      for (const flag of config.flags) {
        if (!(flag.key in rawFlagUpdates)) continue;
        const incoming = rawFlagUpdates[flag.key];
        if (typeof incoming !== 'boolean') {
          report.rejected.push(`${flag.label}：标记值必须为布尔值`);
          continue;
        }
        const prevFlag = Boolean(state.flags![flag.key] ?? flag.default);
        if (incoming === prevFlag) continue;
        if (flag.policy === 'frozen') {
          report.rejected.push(`${flag.label}：已冻结，禁止模型修改`);
          continue;
        }
        if (flag.policy === 'review' && config.mode !== 'immersive') {
          const proposal: CoreProposal = {
            id: makeProposalId(flag.key, nextTurn, 'flag'),
            kind: 'flag',
            field: flag.key,
            from: prevFlag,
            to: incoming,
            reason,
            turn: nextTurn,
          };
          state.pending = [...state.pending.filter(p => !(p.kind === 'flag' && p.field === flag.key)), proposal];
          report.proposed.push(`标记「${flag.label}」：${prevFlag ? '开' : '关'} → ${incoming ? '开' : '关'}（待确认）`);
        } else {
          state.flags![flag.key] = incoming;
          report.applied.push(`标记「${flag.label}」：${incoming ? '已激活' : '已关闭'}`);
        }
      }
    }
  }

  // V3.1 Natural decay for untouched numeric fields with decay config
  for (const field of activeFields) {
    if (field.kind !== 'number' || !field.decay || field.policy === 'frozen') continue;
    if (touchedNumericKeys.has(field.key)) continue;
    const rate = Number.isFinite(field.decay.rate) && field.decay.rate > 0 ? field.decay.rate : 0;
    if (!rate) continue;
    const min = field.min ?? 0;
    const max = field.max ?? 100;
    const toward = clamp(field.decay.toward, min, max);
    const prevRaw = state.values[field.key];
    const prevNum = typeof prevRaw === 'number' ? prevRaw : Number(field.default);
    if (prevNum === toward) continue;
    const step = Math.min(rate, Math.abs(toward - prevNum));
    const nextNum = clamp(prevNum + Math.sign(toward - prevNum) * step, min, max);
    if (nextNum !== prevNum) {
      state.values[field.key] = nextNum;
      report.decayed!.push(`${field.label}：${prevNum} → ${nextNum}（自然回落向 ${toward}）`);
      const bands = field.tag?.bands ?? [25, 50, 75];
      if (bandIndex(prevNum, bands) !== bandIndex(nextNum, bands)) {
        crossedBandKeys.add(field.key);
      }
    }
  }

  // Intimacy wake-up (boolean signal from model) & auto-sleep (consecutive low arousal, even if model omits <CharacterState>).
  // Runs BEFORE evaluateStressRules so intimacyActive-dependent rules activate/exit on the same turn!
  const hasIntimacyFields = config.fields.some(f => f.group === 'intimacy');
  const adultGate = resolveAdultStageGate(config, state.flags);
  if (hasIntimacyFields) {
    if (adultGate.hasGate && !adultGate.isAdult) {
      // Bidirectional lock: if currently in a non-adult timeline/body phase, prevent activation and immediately sleep if previously active.
      if (state.intimacyActive) {
        state.intimacyActive = false;
        state.intimacyLowStreak = 0;
        state.intimacySuggested = false;
        state.intimacyCloseSuggested = false;
        const arousalField = config.fields.find(f => f.key === 'arousal');
        if (arousalField) state.values.arousal = arousalField.default;
        report.intimacy = 'slept';
        report.applied.push(`当前处于非成年阶段（${adultGate.label ?? adultGate.flagKey}=false），亲密扩展已自动休眠`);
      } else if (update?.intimacyHint === true) {
        state.intimacySuggested = false;
        report.rejected.push(`当前处于非成年阶段（${adultGate.label ?? adultGate.flagKey}=false），暂不激活亲密扩展，保持剧情内克制推进`);
      }
    } else if (!state.intimacyActive) {
      if (update?.intimacyHint === true) {
        if (config.mode === 'immersive') {
          state.intimacyActive = true;
          state.intimacyLowStreak = 0;
          state.intimacySuggested = false;
          state.intimacyCloseSuggested = false;
          report.intimacy = 'activated';
        } else {
          state.intimacySuggested = true;
          report.intimacy = 'suggested';
        }
      }
    } else {
      const arousalVal = state.values.arousal;
      const arousalNum = typeof arousalVal === 'number' ? arousalVal : 0;
      if (arousalNum < config.intimacySleepThreshold) {
        state.intimacyLowStreak = prevState.intimacyLowStreak + 1;
      } else {
        state.intimacyLowStreak = 0;
        state.intimacyCloseSuggested = false;
      }
      if (state.intimacyLowStreak >= config.intimacySleepTurns) {
        if (config.mode === 'immersive') {
          state.intimacyActive = false;
          state.intimacyLowStreak = 0;
          state.intimacyCloseSuggested = false;
          report.intimacy = 'slept';
        } else {
          state.intimacyCloseSuggested = true;
          report.intimacy = 'close-suggested';
        }
      }
    }
  }

  // Evaluate hysteresis stress rules after numeric updates, decay, flag updates, and intimacyActive transitions.
  const ruleEval = evaluateStressRules(state.values, config.rules, prevState.activeRules, {
    flags: state.flags,
    intimacyActive: state.intimacyActive,
  });
  state.activeRules = ruleEval.activeRules;
  report.rulesEntered = ruleEval.entered;
  report.rulesExited = ruleEval.exited;
  const selection = selectActiveStressRules(config.rules, state.activeRules, config.maxActiveDirectives ?? 4);
  if (Object.keys(selection.suppressedBy).length > 0) {
    report.suppressedRules = selection.suppressedBy;
  }

  if (update) {
    // Cross-dimension OR trigger for qualitative tag changes (e.g. bond_tag).
    const crossDimTriggered = crossedBandKeys.has('trust')
      || crossedBandKeys.has('guardedness')
      || crossedBandKeys.has('sanity')
      || ruleEval.entered.length > 0;

    for (const field of activeFields) {
      if (!field.tag) continue;
      const tagKey = `${field.key}_tag`;
      const incomingTag = update[tagKey];
      if (typeof incomingTag !== 'string' || !incomingTag.trim()) continue;
      const cleanTag = incomingTag.trim().slice(0, 60);
      const prevTag = prevState.tags[field.key] ?? field.tag.default;
      if (cleanTag === prevTag) continue;

      const missingRequiredFlags = (field.tag.requiredFlags ?? []).filter(flagKey => !state.flags?.[flagKey]);
      if (missingRequiredFlags.length > 0) {
        report.deferred.push(`${field.label}性质标签「${cleanTag}」：尚未满足前置标记（${missingRequiredFlags.join('、')}），维持「${prevTag}」`);
        continue;
      }

      const unlocked = crossedBandKeys.has(field.key) || crossDimTriggered;
      if (!unlocked) {
        report.deferred.push(`${field.label}性质标签「${cleanTag}」：未跨档且无信任/理智剧变，维持「${prevTag}」`);
        continue;
      }

      if (config.mode === 'immersive') {
        const minCooldown = Math.max(5, Number.isFinite(config.tagCooldownTurns) ? config.tagCooldownTurns : 5);
        const lastChanged = prevState.tagChangedAt[field.key];
        const elapsed = lastChanged === undefined ? Infinity : nextTurn - lastChanged;
        if (elapsed < minCooldown) {
          report.deferred.push(`${field.label}性质标签冷却中（还需 ${minCooldown - elapsed} 轮），维持「${prevTag}」`);
        } else {
          state.tags[field.key] = cleanTag;
          state.tagChangedAt[field.key] = nextTurn;
          report.applied.push(`${field.label}性质标签：「${prevTag}」→「${cleanTag}」`);
        }
      } else {
        const proposal: CoreProposal = {
          id: makeProposalId(field.key, nextTurn, 'tag'),
          kind: 'tag',
          field: field.key,
          from: prevTag,
          to: cleanTag,
          reason,
          turn: nextTurn,
        };
        state.pending = [...state.pending.filter(p => !(p.kind === 'tag' && p.field === field.key)), proposal];
        report.proposed.push(`${field.label}性质标签：「${prevTag}」→「${cleanTag}」（待确认）`);
      }
    }
  }

  return { state, report };
}

/** Approve or reject a pending proposal. */
export function resolveProposal(state: CoreState, proposalId: string, accept: boolean): CoreState {
  const target = state.pending.find(p => p.id === proposalId);
  if (!target) return state;
  const next: CoreState = {
    ...state,
    values: { ...state.values },
    tags: { ...state.tags },
    flags: { ...(state.flags ?? {}) },
    tagChangedAt: { ...state.tagChangedAt },
    pending: state.pending.filter(p => p.id !== proposalId),
  };
  if (accept) {
    if (target.kind === 'tag' && typeof target.to === 'string') {
      next.tags[target.field] = target.to;
      next.tagChangedAt[target.field] = state.turn;
    } else if (target.kind === 'flag' && typeof target.to === 'boolean') {
      next.flags![target.field] = target.to;
    } else if (typeof target.to === 'number' || typeof target.to === 'string') {
      next.values[target.field] = target.to;
    }
  }
  return next;
}

/**
 * Apply one-shot AI calibration for legacy sessions.
 * Deliberately bypasses maxDelta and initializes values, qualitative tags, emotion, flags, and active stress rules together.
 */
export function applyCalibration(
  prevState: CoreState,
  config: CoreConfig,
  calibrated: CoreUpdate,
): CoreState {
  const initFlags: Record<string, boolean> = { ...(prevState.flags ?? {}) };
  for (const flag of config.flags ?? []) {
    if (!(flag.key in initFlags)) initFlags[flag.key] = flag.default;
  }
  const next: CoreState = {
    ...prevState,
    values: { ...prevState.values },
    tags: { ...prevState.tags },
    flags: initFlags,
    tagChangedAt: { ...prevState.tagChangedAt },
    pending: [],
    intimacySuggested: false,
    intimacyCloseSuggested: false,
    intimacyLowStreak: 0,
  };

  for (const field of config.fields) {
    if (field.transient) continue;
    const incoming = calibrated[field.key];
    if (field.kind === 'number' && incoming !== undefined && incoming !== null) {
      const num = typeof incoming === 'number' ? incoming : Number(incoming);
      if (Number.isFinite(num)) {
        next.values[field.key] = clamp(Math.round(num), field.min ?? 0, field.max ?? 100);
      }
    } else if (field.kind === 'text' && typeof incoming === 'string' && incoming.trim()) {
      next.values[field.key] = incoming.trim().slice(0, 300);
    }
    if (field.tag) {
      const incomingTag = calibrated[`${field.key}_tag`];
      if (typeof incomingTag === 'string' && incomingTag.trim()) {
        next.tags[field.key] = incomingTag.trim().slice(0, 60);
        delete next.tagChangedAt[field.key];
      }
    }
  }

  if (calibrated.flagUpdates && typeof calibrated.flagUpdates === 'object' && !Array.isArray(calibrated.flagUpdates)) {
    for (const flag of config.flags ?? []) {
      const incoming = calibrated.flagUpdates[flag.key];
      if (typeof incoming === 'boolean') next.flags![flag.key] = incoming;
    }
  }

  const calibratedAdultGate = resolveAdultStageGate(config, next.flags);
  if (calibratedAdultGate.hasGate && !calibratedAdultGate.isAdult) {
    next.intimacyActive = false;
  }

  const ruleEval = evaluateStressRules(next.values, config.rules, [], {
    flags: next.flags,
    intimacyActive: next.intimacyActive,
  });
  next.activeRules = ruleEval.activeRules;
  return next;
}
