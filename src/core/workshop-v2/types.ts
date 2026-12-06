// ==========================================
// SPEC v2.0 全题材通用 AI RP 引擎 · 离线编译契约
// ==========================================

export type ContentRating = 'SFW_DAILY' | 'ROMANCE' | 'ACTION_DARK' | 'MATURE_INTIMATE';

/** 工坊编译强度：清洗（全层脱敏） / 标准（常驻洁净、动态覆层保留原味） / 原味（保留原风味，仅保留结构与未成年底线） */
export type WorkshopCompileIntensity = 'cleaned' | 'standard' | 'raw';

/** 叙事卡模式：1v1 角色扮演（roleplay） / 第三方导演卡（director，AI 同时演绎男女主与全员剧情） */
export type WorkshopNarrativeMode = 'roleplay' | 'director';

/** 适用于全题材的通用叙事强度路由标签 */
export type ExampleRouteTag = 'baseline' | 'escalated' | 'climax';

export interface ArchetypeProfile {
  genre: string;
  rating: ContentRating;
  enableIntimacyModule: boolean;
  enableDarkOrCrisisArc: boolean;
  supportsAgeProgression?: boolean;
  primaryOverlayTypes: string[];
}

export interface DynamicExample {
  id: string;
  tag: ExampleRouteTag;
  context: string;
  user: string;
  char: string;
}

export interface LoreFact {
  id: string;
  title: string;
  group: string;
  priority: number;
  keywords: string[];
  semanticSummary: string;
  content: string;
}

export interface CharacterBundle {
  characterId: string;
  name: string;
  englishName?: string;
  tags: string[];
  profile: string;
  initialScene: {
    time: string;
    location: string;
    environment: string;
    charState: string;
    userState: string;
    keyObjects: string[];
  };
  firstMessage: string;
  dynamicExamples: DynamicExample[];
  loreFacts: LoreFact[];
}

export type ConditionOp = '==' | '<' | '<=' | '>' | '>=';

export interface RuleCondition {
  kind: 'field' | 'flag' | 'intimacyActive';
  field?: string;
  flag?: string;
  op: ConditionOp;
  value: number | boolean;
}

export interface NumericFieldDef {
  key: string;
  label: string;
  min: number;
  max: number;
  initial: number;
  maxDelta: { up: number; down: number };
  decay?: { toward: number; rate: number };
  policy: 'auto';
  note: string;
}

export interface FlagDef {
  key: string;
  label: string;
  initial: boolean;
  policy: 'auto' | 'review';
  triggerHint: string;
}

export interface StressRule {
  id: string;
  name: string;
  group?: string;
  priority: number;
  styleOverlayId?: string | null;
  enterAll: RuleCondition[];
  exitAny: RuleCondition[];
  directive: string;
}

export interface IntimacyFieldSpec {
  initial: number;
  min: number;
  max: number;
  maxDelta: { up: number; down: number };
}

export interface PsychFSM {
  schemaVersion: '3.1';
  characterId: string;
  archetype: ArchetypeProfile;
  mode: 'immersive';
  maxActiveDirectives: number;
  staticProfile: {
    coreDrive: string;
    psychologicalAnchor: string;
    hardLimits: string;
    interactionStyle: string;
  };
  numericFields: NumericFieldDef[];
  intimacyFields?: {
    arousal: IntimacyFieldSpec;
    acceptance: IntimacyFieldSpec;
    stamina: IntimacyFieldSpec;
  } | null;
  flags: FlagDef[];
  bondTagProgression: {
    initialTag: string;
    cooldownTurns: number;
    tiers: Array<{ stage: number; tag: string; note?: string; unlockHint?: string }>;
  };
  stressRules: StressRule[];
}

export interface StyleOverlay {
  triggerCondition: string;
  content: string;
}

export interface StylePack {
  stylePackId: string;
  stylePackName: string;
  baseStyle: {
    soulAndPriority: string;
    craftAndSpectrum: string;
    pacingRules: string;
  };
  conditionalOverlays: Record<string, StyleOverlay>;
  depth0Cue: string;
}

export type ExpansionDepth = 'faithful' | 'enriched';

export interface SeedExpanderInput {
  rawSeedText: string;
  expansionDepth: ExpansionDepth;
  compileIntensity?: WorkshopCompileIntensity;
  narrativeMode?: WorkshopNarrativeMode;
  optionalHints?: {
    genre?: string;
    rating?: ContentRating;
    styleReference?: string;
  };
}

export interface SeedExpanderOutput {
  detectedGenre: string;
  richCharacterDoc: string;
  refinedFirstMessage: string;
  addedElementsSummary: string[];
}

export type ValidationErrorCode =
  | 'TAINT_LEAK'
  | 'BAD_KEYWORD'
  | 'MISSING_EXAMPLE_TAG'
  | 'REF_NOT_FOUND'
  | 'HYSTERESIS_VIOLATION'
  | 'MODULE_MISMATCH'
  | 'MISSING_GATE'
  | 'TRUNCATION_LOCK_MISSING'
  | 'MALFORMED_STRUCTURE';

export interface ValidationError {
  module: 'bundle' | 'fsm' | 'style';
  path: string;
  code: ValidationErrorCode;
  message: string;
}

export type WorkshopInputStage = 'c0' | 'c1';

export interface WorkshopRouteDecision {
  stage: WorkshopInputStage;
  reason: string;
  rawCharacterData: string;
  rawFirstMes: string;
  sourceKind: 'seed' | 'full_text' | 'st_card';
  characterNameHint: string;
}

export interface BlueprintArchetypeSummary {
  genre?: string;
  rating?: ContentRating;
  enableIntimacyModule?: boolean;
  enableDarkOrCrisisArc?: boolean;
  supportsAgeProgression?: boolean;
  primaryOverlayTypes: string[];
}

export interface CompiledWorkshopV2Package {
  blueprint: string;
  archetypeSummary: BlueprintArchetypeSummary;
  bundle: CharacterBundle;
  fsm: PsychFSM;
  style: StylePack;
  errors: ValidationError[];
  repairAttempts: {
    bundle: number;
    fsm: number;
    style: number;
  };
  sourceRoute: WorkshopInputStage;
  compileIntensity?: WorkshopCompileIntensity;
  narrativeMode?: WorkshopNarrativeMode;
}
