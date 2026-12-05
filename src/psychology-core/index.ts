export {
  CORE_VERSION,
  type CompiledPrompt,
  type ConditionAtom,
  type CoreConfig,
  type CoreMode,
  type CoreProposal,
  type CoreState,
  type CoreUpdate,
  type CoreValue,
  type DecayConfig,
  type FieldGroup,
  type FieldSpec,
  type FlagSpec,
  type MaxDeltaSpec,
  type StaticProfile,
  type StepReport,
  type StepResult,
  type StressRule,
  type UpdatePolicy,
} from './types';

export {
  BUILT_IN_TEMPLATES,
  createCoreConfig,
  createInitialState,
  defaultCoreFields,
  defaultStaticProfile,
  defaultStressRules,
  importCoreConfigJson,
  normalizeCoreConfig,
  normalizeCoreState,
  type CoreTemplate,
} from './presets';

export {
  applyCalibration,
  bandIndex,
  evaluateStressRules,
  extractStateBlock,
  normalizeMaxDelta,
  resolveProposal,
  selectActiveStressRules,
  stepTurn,
  stripStateBlock,
} from './engine';

export {
  buildCalibrationPrompt,
  compilePrompt,
} from './prompt';
