/**
 * psychology-core: host-independent character state engine.
 * Pure TypeScript. No React, storage, network or host record types.
 * Input and output are plain JSON values so the package can be copied to other programs.
 */
export const CORE_VERSION = 1 as const;

export type CoreMode = 'immersive' | 'normal' | 'custom';
export type FieldGroup = 'core' | 'intimacy' | 'custom';
export type UpdatePolicy = 'auto' | 'review' | 'frozen';
export type CoreValue = number | string;
export type MaxDeltaSpec = number | { up: number; down: number };

export interface DecayConfig {
  /** Baseline value the transient dimension drifts back toward when untouched. */
  toward: number;
  /** Maximum step per turn toward `toward`. */
  rate: number;
}

export interface FlagSpec {
  key: string;
  label: string;
  default: boolean;
  policy: UpdatePolicy;
  /** Short hint telling the model what explicit factual event warrants setting this flag. */
  triggerHint?: string;
}

export interface ConditionAtom {
  kind: 'field' | 'flag' | 'intimacyActive';
  field?: string;
  flag?: string;
  op?: '<' | '<=' | '>' | '>=' | '==' | '!=';
  value?: number | boolean;
}

export interface FieldSpec {
  /** Stable key used in the model update block, e.g. "sanity". */
  key: string;
  /** Human label shown to users and models, e.g. "理智与防线". */
  label: string;
  kind: 'number' | 'text';
  group: FieldGroup;
  min?: number;
  max?: number;
  /** Largest per-turn change accepted for numbers. Supports symmetric number or asymmetric { up, down }. */
  maxDelta?: MaxDeltaSpec;
  /** Optional natural decay toward a baseline when the model leaves the field unchanged in a turn. */
  decay?: DecayConfig;
  default: CoreValue;
  description: string;
  policy: UpdatePolicy;
  /** Transient one-turn text (subtext). Never kept in the resident state section. */
  transient?: boolean;
  /** Numeric field with a locked qualitative tag (e.g. bond + "深爱依赖"). */
  tag?: { default: string; bands: number[]; requiredFlags?: string[] };
}

/** Threshold rule with hysteresis: enters on one side, exits only after recovering past a second bound. */
export interface StressRule {
  id: string;
  label: string;
  field: string;
  direction: 'below' | 'above';
  /** below: active when value < enter; exits when value >= exit. above: active when value > enter; exits when value <= exit. */
  enter: number;
  exit: number;
  instruction: string;
  enabled: boolean;
  /** Optional V3.1 compound entry conditions (AND logic). When non-empty, supersedes legacy single-field enter. */
  enterAll?: ConditionAtom[];
  /** Optional V3.1 compound exit conditions (OR logic). When empty alongside enterAll, exits when enterAll is false. */
  exitAny?: ConditionAtom[];
  /** Optional mutual exclusion group: only the highest-priority active rule in the same group is injected. */
  group?: string;
  /** Higher priority wins within a mutual-exclusion group and in Top-N directive truncation (default 0). */
  priority?: number;
  /** Optional conditional style overlay ID automatically mounted when this stress rule is active. */
  styleOverlayId?: string | null;
}

export interface StaticProfile {
  coreWound: string;
  coreFear: string;
  hardLimits: string;
  preferences: string;
}

export interface CoreConfig {
  version: typeof CORE_VERSION;
  enabled: boolean;
  mode: CoreMode;
  characterName: string;
  /** Main interaction target for relationship fields, e.g. "User". */
  targetName: string;
  /** 'auto' follows bound user persona (falling back to 'User'); 'custom' preserves manual targetName even if set to 'User'. */
  targetNameMode?: 'auto' | 'custom';
  fields: FieldSpec[];
  flags?: FlagSpec[];
  rules: StressRule[];
  /** Maximum number of active stress rule directives injected per turn (default 4). */
  maxActiveDirectives?: number;
  profile: StaticProfile;
  tagCooldownTurns: number;
  intimacySleepTurns: number;
  intimacySleepThreshold: number;
}

export interface CoreProposal {
  id: string;
  kind: 'value' | 'tag' | 'flag';
  field: string;
  from: CoreValue | boolean | undefined;
  to: CoreValue | boolean;
  reason: string;
  turn: number;
}

export interface CoreState {
  version: typeof CORE_VERSION;
  turn: number;
  values: Record<string, CoreValue>;
  tags: Record<string, string>;
  /** Boolean plot/psychological flags (defaults to {} for legacy states). */
  flags?: Record<string, boolean>;
  /** Rule ids currently active (hysteresis memory). */
  activeRules: string[];
  /** Turn in which a field's tag last changed. */
  tagChangedAt: Record<string, number>;
  intimacyActive: boolean;
  /** Consecutive low-arousal turns while intimacy is active. */
  intimacyLowStreak: number;
  /** Normal/custom mode hints for the host UI. */
  intimacySuggested: boolean;
  intimacyCloseSuggested: boolean;
  /** Produced by the latest turn only; expires after one turn. */
  subtext?: { text: string; turn: number };
  pending: CoreProposal[];
}

/** The JSON object a model emits inside <CharacterState>…</CharacterState>. */
export type CoreUpdate = Record<string, unknown> & {
  reason?: unknown;
  intimacyHint?: unknown;
  flagUpdates?: Record<string, unknown>;
};

export interface StepReport {
  applied: string[];
  clamped: string[];
  decayed?: string[];
  rejected: string[];
  proposed: string[];
  deferred: string[];
  rulesEntered: string[];
  rulesExited: string[];
  suppressedRules?: Record<string, string>;
  intimacy: 'activated' | 'suggested' | 'slept' | 'close-suggested' | 'none';
}

export interface StepResult { state: CoreState; report: StepReport }

export interface CompiledPrompt {
  /** Backwards-compatible union of staticSystem + dynamicTail. */
  system: string;
  /** Slot 1 (cache-stable top system): ONLY static psychological profile. */
  staticSystem: string;
  /** Slot 2 (@Depth 1, before latest user turn): previous-turn subtext note; empty when expired. */
  subtextNote: string;
  /** Slot 3 (@Depth 0 tail control block): active rules, current values/flags, and <CharacterState> contract. */
  dynamicTail: string;
  /** Active rules suppressed by a higher-priority rule in the same mutual-exclusion group (loserId -> winnerId). */
  suppressedRules: Record<string, string>;
  /** Conditional style overlay IDs requested by currently active stress rules. */
  activeOverlayIds?: string[];
  /** Human readable diagnostics for prompt previews. */
  report: string[];
}
