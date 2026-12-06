import {
  CORE_VERSION,
  type ConditionAtom,
  type CoreConfig,
  type CoreMode,
  type CoreState,
  type CoreValue,
  type DecayConfig,
  type FieldSpec,
  type FlagSpec,
  type MaxDeltaSpec,
  type StaticProfile,
  type StressRule,
} from './types';

function normalizeConditionAtom(raw: unknown): ConditionAtom | null {
  if (!raw || typeof raw !== 'object') return null;
  const a = raw as Partial<ConditionAtom>;
  const kind = a.kind === 'flag' || a.kind === 'intimacyActive' ? a.kind : a.kind === 'field' ? 'field' : null;
  if (!kind) return null;
  const validOps = new Set(['<', '<=', '>', '>=', '==', '!=']);
  const op = typeof a.op === 'string' && validOps.has(a.op) ? a.op as ConditionAtom['op'] : '==';
  if (kind === 'field') {
    if (typeof a.field !== 'string' || !a.field.trim()) return null;
    if (typeof a.value !== 'number' && typeof a.value !== 'boolean') return null;
    return { kind, field: a.field.trim(), op, value: a.value };
  }
  if (kind === 'flag') {
    if (typeof a.flag !== 'string' || !a.flag.trim()) return null;
    return { kind, flag: a.flag.trim(), op: op === '!=' ? '!=' : '==', value: typeof a.value === 'boolean' ? a.value : true };
  }
  return { kind, op: op === '!=' ? '!=' : '==', value: typeof a.value === 'boolean' ? a.value : true };
}

function normalizeMaxDeltaSpec(raw: unknown): MaxDeltaSpec {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
  if (raw && typeof raw === 'object') {
    const o = raw as { up?: unknown; down?: unknown };
    const up = typeof o.up === 'number' && Number.isFinite(o.up) && o.up >= 0 ? o.up : 10;
    const down = typeof o.down === 'number' && Number.isFinite(o.down) && o.down >= 0 ? o.down : 10;
    return { up, down };
  }
  return 10;
}

function normalizeDecayConfig(raw: unknown): DecayConfig | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as { toward?: unknown; rate?: unknown };
  if (typeof d.toward !== 'number' || !Number.isFinite(d.toward)) return undefined;
  if (typeof d.rate !== 'number' || !Number.isFinite(d.rate) || d.rate <= 0) return undefined;
  return { toward: d.toward, rate: d.rate };
}

export interface CoreTemplate {
  id: string;
  name: string;
  description: string;
  builtIn?: boolean;
  mode: CoreMode;
  fields: FieldSpec[];
  flags?: FlagSpec[];
  rules: StressRule[];
  maxActiveDirectives?: number;
  profile: StaticProfile;
}

export function defaultCoreFields(): FieldSpec[] {
  return [
    {
      key: 'emotion',
      label: '情绪与体征',
      kind: 'text',
      group: 'core',
      default: '平静(2/10) | 呼吸平稳、神态自然',
      description: '格式：[主导情绪(强度/10)] | [直观体征]，每轮覆盖更新',
      policy: 'auto',
    },
    {
      key: 'sanity',
      label: '理智与防线',
      kind: 'number',
      group: 'core',
      min: 0,
      max: 100,
      maxDelta: 15,
      default: 75,
      description: '心理承压极限与理性自控力（0=完全失控崩溃，100=绝对冷静）',
      policy: 'auto',
    },
    {
      key: 'bond',
      label: '情感羁绊',
      kind: 'number',
      group: 'core',
      min: 0,
      max: 100,
      maxDelta: 5,
      default: 20,
      description: '情感纠葛浓度与在意程度（0=陌路无感，100=刻骨铭心；爱恨方向由性质标签表达）',
      policy: 'auto',
      tag: { default: '初识观望', bands: [25, 50, 75] },
    },
    {
      key: 'trust',
      label: '信任度',
      kind: 'number',
      group: 'core',
      min: 0,
      max: 100,
      maxDelta: 5,
      default: 35,
      description: '单向刻度：相信对方人品与底线的程度（0=完全不信，100=完全托付）',
      policy: 'auto',
    },
    {
      key: 'guardedness',
      label: '戒备心',
      kind: 'number',
      group: 'core',
      min: 0,
      max: 100,
      maxDelta: 8,
      default: 55,
      description: '单向刻度：防范对方动机、隐瞒与自我保护倾向（0=毫无防备，100=高度设防）',
      policy: 'auto',
    },
    {
      key: 'subtext',
      label: '本轮潜台词',
      kind: 'text',
      group: 'core',
      default: '',
      description: '一句话瞬时内心戏或隐藏意图；仅保鲜 1 轮，剧情推进后需刷新',
      policy: 'auto',
      transient: true,
    },
    {
      key: 'arousal',
      label: '生理唤起',
      kind: 'number',
      group: 'intimacy',
      min: 0,
      max: 100,
      maxDelta: 18,
      default: 0,
      description: '当前生理唤起程度（0=完全平静，100=极度唤起；不等于心理同意）',
      policy: 'auto',
    },
    {
      key: 'acceptance',
      label: '心理接纳度',
      kind: 'number',
      group: 'intimacy',
      min: 0,
      max: 100,
      maxDelta: 5,
      default: 20,
      description: '单向明确：0=极度排斥抗拒，50=动摇犹豫，100=主动迎合沉溺',
      policy: 'auto',
    },
    {
      key: 'stamina',
      label: '体力耐受',
      kind: 'number',
      group: 'intimacy',
      min: 0,
      max: 100,
      maxDelta: 15,
      default: 100,
      description: '身体精力与持续耐受能力（0=彻底力竭，100=精力充沛）',
      policy: 'auto',
    },
  ];
}

export function defaultStressRules(): StressRule[] {
  return [
    {
      id: 'low-sanity',
      label: '理智防线击穿',
      field: 'sanity',
      direction: 'below',
      enter: 40,
      exit: 50,
      instruction: '角色理智防线已被击穿：压抑共情、道德感滑坡，言行转向偏执、控制或防御性攻击，不再维持表面温和。',
      enabled: true,
    },
    {
      id: 'high-guard',
      label: '高度戒备防御',
      field: 'guardedness',
      direction: 'above',
      enter: 80,
      exit: 70,
      instruction: '角色处于高度戒备状态：拒绝交底，对善意保持怀疑，习惯性试探与转移话题。',
      enabled: true,
    },
  ];
}

export function defaultStaticProfile(): StaticProfile {
  return {
    coreWound: '',
    coreFear: '',
    hardLimits: '',
    preferences: '',
  };
}

export function createCoreConfig(
  characterName = '角色',
  mode: CoreMode = 'normal',
  overrides: Partial<CoreConfig> = {},
): CoreConfig {
  return {
    version: CORE_VERSION,
    enabled: false,
    mode,
    characterName: characterName.trim() || '角色',
    targetName: 'User',
    targetNameMode: 'auto',
    fields: defaultCoreFields(),
    rules: defaultStressRules(),
    profile: defaultStaticProfile(),
    tagCooldownTurns: 5,
    intimacySleepTurns: 3,
    intimacySleepThreshold: 15,
    ...overrides,
  };
}

export function createInitialState(config: CoreConfig): CoreState {
  const values: Record<string, CoreValue> = {};
  const tags: Record<string, string> = {};
  const flags: Record<string, boolean> = {};
  for (const field of config.fields) {
    if (field.transient) continue;
    values[field.key] = field.default;
    if (field.tag) tags[field.key] = field.tag.default;
  }
  for (const flag of config.flags ?? []) {
    flags[flag.key] = Boolean(flag.default);
  }
  return {
    version: CORE_VERSION,
    turn: 0,
    values,
    tags,
    flags,
    activeRules: [],
    tagChangedAt: {},
    intimacyActive: false,
    intimacyLowStreak: 0,
    intimacySuggested: false,
    intimacyCloseSuggested: false,
    pending: [],
  };
}

export const BUILT_IN_TEMPLATES: CoreTemplate[] = [
  {
    id: 'builtin:standard-6-3',
    name: '默认模板',
    description: '6 项常驻动态 + 3 项按需亲密扩展，适合绝大多数剧情与关系演进。',
    builtIn: true,
    mode: 'normal',
    fields: defaultCoreFields(),
    rules: defaultStressRules(),
    profile: defaultStaticProfile(),
  },
  {
    id: 'builtin:slow-burn',
    name: '慢热克制博弈',
    description: '初始高戒备、低信任，单轮步长更严（信任/羁绊 ±3），适合宿敌或长线慢热。',
    builtIn: true,
    mode: 'normal',
    fields: defaultCoreFields().map(f => {
      if (f.key === 'trust') return { ...f, default: 15, maxDelta: 3 };
      if (f.key === 'guardedness') return { ...f, default: 80, maxDelta: 5 };
      if (f.key === 'bond') return { ...f, default: 10, maxDelta: 3, tag: { default: '疏离防备', bands: [25, 50, 75] } };
      return f;
    }),
    rules: defaultStressRules(),
    profile: defaultStaticProfile(),
  },
  {
    id: 'builtin:dark-pressure',
    name: '高压偏执线',
    description: '较低初始理智与更高应激阈值（理智 < 45 触发），突出极端心理张力。',
    builtIn: true,
    mode: 'immersive',
    fields: defaultCoreFields().map(f => {
      if (f.key === 'sanity') return { ...f, default: 58, maxDelta: 15 };
      if (f.key === 'bond') return { ...f, default: 45, maxDelta: 6, tag: { default: '隐秘执着', bands: [25, 50, 75] } };
      return f;
    }),
    rules: defaultStressRules().map(r => (r.id === 'low-sanity' ? { ...r, enter: 45, exit: 55 } : r)),
    profile: defaultStaticProfile(),
  },
];

/** Fault-tolerant normalizer for legacy/partial saved configs. Never throws on missing fields. */
export function normalizeCoreConfig(raw: unknown, characterName = '角色'): CoreConfig {
  const base = createCoreConfig(characterName);
  if (!raw || typeof raw !== 'object') return base;
  const data = raw as Partial<CoreConfig>;
  const mode: CoreMode = data.mode === 'immersive' || data.mode === 'normal' || data.mode === 'custom'
    ? data.mode
    : base.mode;
  const fields: FieldSpec[] = Array.isArray(data.fields) && data.fields.length > 0
    ? data.fields
        .filter((f): f is FieldSpec => !!f && typeof f.key === 'string' && !!f.key.trim() && typeof f.label === 'string')
        .map(f => {
          const decay = f.kind === 'number' ? normalizeDecayConfig(f.decay) : undefined;
          const requiredFlags = Array.isArray(f.tag?.requiredFlags)
            ? [...new Set(f.tag!.requiredFlags.filter((k): k is string => typeof k === 'string' && !!k.trim()).map(k => k.trim()))]
            : [];
          return {
            key: f.key.trim(),
            label: f.label.trim() || f.key.trim(),
            kind: f.kind === 'number' ? 'number' : 'text',
            group: f.group === 'intimacy' || f.group === 'custom' ? f.group : 'core',
            ...(f.kind === 'number' ? {
              min: Number.isFinite(f.min) ? f.min : 0,
              max: Number.isFinite(f.max) ? f.max : 100,
              maxDelta: normalizeMaxDeltaSpec(f.maxDelta),
              ...(decay ? { decay } : {}),
            } : {}),
            default: f.kind === 'number'
              ? (Number.isFinite(Number(f.default)) ? Number(f.default) : 50)
              : String(f.default ?? ''),
            description: typeof f.description === 'string' ? f.description : '',
            policy: f.policy === 'review' || f.policy === 'frozen' ? f.policy : 'auto',
            ...(f.transient ? { transient: true } : {}),
            ...(f.tag && typeof f.tag.default === 'string'
              ? {
                  tag: {
                    default: f.tag.default,
                    bands: Array.isArray(f.tag.bands) && f.tag.bands.length
                      ? f.tag.bands.filter(n => Number.isFinite(n)).sort((a, b) => a - b)
                      : [25, 50, 75],
                    ...(requiredFlags.length ? { requiredFlags } : {}),
                  },
                }
              : {}),
          };
        })
    : base.fields;

  const flags: FlagSpec[] = Array.isArray(data.flags)
    ? data.flags
        .filter((f): f is FlagSpec => !!f && typeof f.key === 'string' && !!f.key.trim())
        .map(f => ({
          key: f.key.trim(),
          label: typeof f.label === 'string' && f.label.trim() ? f.label.trim() : f.key.trim(),
          default: Boolean(f.default),
          policy: f.policy === 'auto' || f.policy === 'frozen' ? f.policy : 'review',
          ...(typeof f.triggerHint === 'string' && f.triggerHint.trim() ? { triggerHint: f.triggerHint.trim() } : {}),
        }))
    : [];

  const rules: StressRule[] = Array.isArray(data.rules)
    ? data.rules
        .filter((r): r is StressRule => !!r && typeof r.id === 'string' && (typeof r.field === 'string' || (Array.isArray(r.enterAll) && r.enterAll.length > 0)))
        .map(r => {
          const enterAll = Array.isArray(r.enterAll)
            ? r.enterAll.map(normalizeConditionAtom).filter((x): x is ConditionAtom => !!x)
            : [];
          const exitAny = Array.isArray(r.exitAny)
            ? r.exitAny.map(normalizeConditionAtom).filter((x): x is ConditionAtom => !!x)
            : [];
          return {
            id: r.id,
            label: typeof r.label === 'string' ? r.label : r.id,
            field: typeof r.field === 'string' ? r.field : (enterAll[0]?.field ?? ''),
            direction: r.direction === 'above' ? 'above' : 'below',
            enter: Number.isFinite(r.enter) ? r.enter : 40,
            exit: Number.isFinite(r.exit) ? r.exit : 50,
            instruction: typeof r.instruction === 'string' ? r.instruction : '',
            enabled: r.enabled !== false,
            ...(enterAll.length ? { enterAll } : {}),
            ...(exitAny.length ? { exitAny } : {}),
            ...(typeof r.group === 'string' && r.group.trim() ? { group: r.group.trim() } : {}),
            ...(typeof r.priority === 'number' && Number.isFinite(r.priority) ? { priority: r.priority } : {}),
            ...(typeof r.styleOverlayId === 'string' && r.styleOverlayId.trim() ? { styleOverlayId: r.styleOverlayId.trim() } : {}),
          };
        })
    : base.rules;

  const p = (data.profile && typeof data.profile === 'object' ? data.profile : {}) as Partial<StaticProfile>;
  const rawCooldown = Number.isInteger(data.tagCooldownTurns) ? (data.tagCooldownTurns as number) : 5;
  const tagCooldownTurns = mode === 'immersive' ? Math.max(5, rawCooldown) : Math.max(1, rawCooldown);
  const rawTargetName = typeof data.targetName === 'string' && data.targetName.trim() ? data.targetName.trim() : base.targetName;
  const targetNameMode: 'auto' | 'custom' = data.targetNameMode === 'auto' || data.targetNameMode === 'custom'
    ? data.targetNameMode
    : (rawTargetName === 'User' ? 'auto' : 'custom');
  const dedupedFields: FieldSpec[] = [];
  const seenFieldIdx = new Map<string, number>();
  for (const f of fields) {
    const idx = seenFieldIdx.get(f.key);
    if (idx !== undefined) dedupedFields[idx] = f;
    else {
      seenFieldIdx.set(f.key, dedupedFields.length);
      dedupedFields.push(f);
    }
  }
  return {
    version: CORE_VERSION,
    enabled: Boolean(data.enabled),
    mode,
    characterName: typeof data.characterName === 'string' && data.characterName.trim() ? data.characterName.trim() : base.characterName,
    targetName: rawTargetName,
    targetNameMode,
    fields: dedupedFields,
    ...(flags.length ? { flags } : {}),
    rules,
    ...(Number.isInteger(data.maxActiveDirectives) && (data.maxActiveDirectives as number) >= 1
      ? { maxActiveDirectives: data.maxActiveDirectives }
      : {}),
    profile: {
      coreWound: typeof p.coreWound === 'string' ? p.coreWound : '',
      coreFear: typeof p.coreFear === 'string' ? p.coreFear : '',
      hardLimits: typeof p.hardLimits === 'string' ? p.hardLimits : '',
      preferences: typeof p.preferences === 'string' ? p.preferences : '',
    },
    tagCooldownTurns,
    intimacySleepTurns: Number.isInteger(data.intimacySleepTurns) && (data.intimacySleepTurns as number) >= 1 ? data.intimacySleepTurns! : 3,
    intimacySleepThreshold: Number.isFinite(data.intimacySleepThreshold) ? data.intimacySleepThreshold! : 15,
  };
}

/**
 * Import either a native `CoreConfig` JSON or a V3.1 character-card schema JSON
 * (`schemaVersion: "3.1"`, `staticProfile`, `numericFields`, `intimacyFields`, `flags`, `bondTagProgression`, `stressRules`).
 */
export function importCoreConfigJson(raw: unknown, fallbackCharacterName = '角色'): CoreConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Error('属性配置 JSON 必须为对象');
  }
  const obj = raw as Record<string, unknown>;
  const isExternalV31 = 'staticProfile' in obj || 'numericFields' in obj || 'stressRules' in obj || 'intimacyFields' in obj;
  if (!isExternalV31) {
    return normalizeCoreConfig({ ...obj, enabled: obj.enabled !== false }, fallbackCharacterName);
  }

  const defaults = defaultCoreFields();
  const emotionDefault = defaults.find(f => f.key === 'emotion')!;
  const subtextDefault = defaults.find(f => f.key === 'subtext')!;
  const defaultIntimacyByKey = new Map(defaults.filter(f => f.group === 'intimacy').map(f => [f.key, f]));
  const bondProg = obj.bondTagProgression && typeof obj.bondTagProgression === 'object'
    ? obj.bondTagProgression as { initialTag?: unknown; cooldownTurns?: unknown }
    : undefined;

  const fields: FieldSpec[] = [];
  const fieldIndexByKey = new Map<string, number>();
  const upsertField = (spec: FieldSpec) => {
    const existingIdx = fieldIndexByKey.get(spec.key);
    if (existingIdx !== undefined) {
      fields[existingIdx] = spec;
    } else {
      fieldIndexByKey.set(spec.key, fields.length);
      fields.push(spec);
    }
  };

  const reservedTextKeys = new Set(['emotion', 'subtext']);
  const rawIntimacy = obj.intimacyFields && typeof obj.intimacyFields === 'object' && !Array.isArray(obj.intimacyFields)
    ? obj.intimacyFields as Record<string, unknown>
    : null;
  const intimacyKeySet = new Set(
    rawIntimacy
      ? Object.entries(rawIntimacy)
          .filter(([, v]) => !!v && typeof v === 'object' && !Array.isArray(v))
          .map(([k]) => k.trim())
          .filter(Boolean)
      : [...defaultIntimacyByKey.keys()],
  );

  upsertField(structuredClone(emotionDefault));
  const rawNumeric = Array.isArray(obj.numericFields) ? obj.numericFields : [];
  for (const item of rawNumeric) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Record<string, unknown>;
    const key = typeof f.key === 'string' ? f.key.trim() : '';
    if (!key || reservedTextKeys.has(key) || intimacyKeySet.has(key)) continue;
    const isBond = key === 'bond';
    const baseSpec = defaults.find(d => d.key === key);
    upsertField({
      key,
      label: typeof f.label === 'string' && f.label.trim() ? f.label.trim() : (baseSpec?.label ?? key),
      kind: 'number',
      group: baseSpec?.group === 'core' ? 'core' : 'custom',
      min: typeof f.min === 'number' && Number.isFinite(f.min) ? f.min : 0,
      max: typeof f.max === 'number' && Number.isFinite(f.max) ? f.max : 100,
      maxDelta: normalizeMaxDeltaSpec(f.maxDelta),
      ...(normalizeDecayConfig(f.decay) ? { decay: normalizeDecayConfig(f.decay) } : {}),
      default: typeof f.initial === 'number' && Number.isFinite(f.initial)
        ? f.initial
        : (typeof f.default === 'number' && Number.isFinite(f.default) ? f.default : 50),
      description: typeof f.note === 'string' ? f.note : (typeof f.description === 'string' ? f.description : ''),
      policy: f.policy === 'review' || f.policy === 'frozen' ? f.policy : 'auto',
      ...(isBond
        ? {
            tag: {
              default: typeof bondProg?.initialTag === 'string' && bondProg.initialTag.trim()
                ? bondProg.initialTag.trim()
                : '初识观望',
              bands: [25, 50, 75],
            },
          }
        : {}),
    });
  }
  upsertField(structuredClone(subtextDefault));

  if (rawIntimacy) {
    for (const [rawKey, rawItem] of Object.entries(rawIntimacy)) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
      const item = rawItem as Record<string, unknown>;
      const key = rawKey.trim();
      if (!key || reservedTextKeys.has(key)) continue;
      const baseInt = defaultIntimacyByKey.get(key);
      upsertField({
        key,
        label: typeof item.label === 'string' && item.label.trim() ? item.label.trim() : (baseInt?.label ?? key),
        kind: 'number',
        group: 'intimacy',
        min: typeof item.min === 'number' && Number.isFinite(item.min) ? item.min : (baseInt?.min ?? 0),
        max: typeof item.max === 'number' && Number.isFinite(item.max) ? item.max : (baseInt?.max ?? 100),
        maxDelta: normalizeMaxDeltaSpec(item.maxDelta ?? baseInt?.maxDelta),
        ...(normalizeDecayConfig(item.decay) ? { decay: normalizeDecayConfig(item.decay) } : {}),
        default: typeof item.initial === 'number' && Number.isFinite(item.initial)
          ? item.initial
          : (typeof item.default === 'number' && Number.isFinite(item.default) ? item.default : (baseInt?.default ?? 0)),
        description: typeof item.note === 'string' ? item.note : (typeof item.description === 'string' ? item.description : (baseInt?.description ?? '')),
        policy: item.policy === 'review' || item.policy === 'frozen' ? item.policy : 'auto',
      });
    }
  } else {
    for (const f of defaults.filter(item => item.group === 'intimacy')) {
      upsertField(structuredClone(f));
    }
  }

  const rawFlags = Array.isArray(obj.flags) ? obj.flags : [];
  const flags: FlagSpec[] = rawFlags
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).key === 'string')
    .map(f => ({
      key: String(f.key).trim(),
      label: typeof f.label === 'string' && f.label.trim() ? f.label.trim() : String(f.key).trim(),
      default: Boolean(f.initial ?? f.default),
      policy: f.policy === 'auto' || f.policy === 'frozen' ? f.policy : 'review',
      ...(typeof f.triggerHint === 'string' && f.triggerHint.trim() ? { triggerHint: f.triggerHint.trim() } : {}),
    }));

  const rawRules = Array.isArray(obj.stressRules) ? obj.stressRules : (Array.isArray(obj.rules) ? obj.rules : []);
  const rules: StressRule[] = rawRules
    .filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).id === 'string')
    .map(r => {
      const enterAll = Array.isArray(r.enterAll)
        ? r.enterAll.map(normalizeConditionAtom).filter((x): x is ConditionAtom => !!x)
        : [];
      const exitAny = Array.isArray(r.exitAny)
        ? r.exitAny.map(normalizeConditionAtom).filter((x): x is ConditionAtom => !!x)
        : [];
      const firstFieldAtom = enterAll.find(a => a.kind === 'field' && a.field);
      const firstExitAtom = exitAny.find(a => a.kind === 'field' && a.field === firstFieldAtom?.field);
      return {
        id: String(r.id).trim(),
        label: typeof r.name === 'string' && r.name.trim()
          ? r.name.trim()
          : (typeof r.label === 'string' && r.label.trim() ? r.label.trim() : String(r.id)),
        field: typeof r.field === 'string' && r.field.trim() ? r.field.trim() : (firstFieldAtom?.field ?? 'sanity'),
        direction: r.direction === 'above' || firstFieldAtom?.op === '>' || firstFieldAtom?.op === '>=' ? 'above' : 'below',
        enter: typeof r.enter === 'number' && Number.isFinite(r.enter)
          ? r.enter
          : (typeof firstFieldAtom?.value === 'number' ? firstFieldAtom.value : 40),
        exit: typeof r.exit === 'number' && Number.isFinite(r.exit)
          ? r.exit
          : (typeof firstExitAtom?.value === 'number' ? firstExitAtom.value : 50),
        instruction: typeof r.directive === 'string' ? r.directive : (typeof r.instruction === 'string' ? r.instruction : ''),
        enabled: r.enabled !== false,
        ...(enterAll.length ? { enterAll } : {}),
        ...(exitAny.length ? { exitAny } : {}),
        ...(typeof r.group === 'string' && r.group.trim() ? { group: r.group.trim() } : {}),
        ...(typeof r.priority === 'number' && Number.isFinite(r.priority) ? { priority: r.priority } : {}),
        ...(typeof r.styleOverlayId === 'string' && r.styleOverlayId.trim() ? { styleOverlayId: r.styleOverlayId.trim() } : {}),
      };
    });

  const sp = obj.staticProfile && typeof obj.staticProfile === 'object'
    ? obj.staticProfile as Partial<StaticProfile>
    : (obj.profile && typeof obj.profile === 'object' ? obj.profile as Partial<StaticProfile> : {});

  return normalizeCoreConfig({
    enabled: obj.enabled !== false,
    mode: obj.mode === 'immersive' || obj.mode === 'normal' || obj.mode === 'custom' ? obj.mode : 'immersive',
    characterName: typeof obj.characterName === 'string' && obj.characterName.trim() ? obj.characterName.trim() : fallbackCharacterName,
    fields,
    flags,
    rules,
    maxActiveDirectives: typeof obj.maxActiveDirectives === 'number' ? obj.maxActiveDirectives : 4,
    profile: sp,
    tagCooldownTurns: typeof bondProg?.cooldownTurns === 'number' ? bondProg.cooldownTurns : 5,
  }, fallbackCharacterName);
}

/** Fault-tolerant normalizer for legacy/partial saved states. Never throws. */
export function normalizeCoreState(raw: unknown, config: CoreConfig): CoreState {
  const fresh = createInitialState(config);
  if (!raw || typeof raw !== 'object') return fresh;
  const data = raw as Partial<CoreState>;
  const values: Record<string, CoreValue> = { ...fresh.values };
  const tags: Record<string, string> = { ...fresh.tags };
  const flags: Record<string, boolean> = { ...(fresh.flags ?? {}) };
  if (data.values && typeof data.values === 'object') {
    for (const field of config.fields) {
      if (field.transient) continue;
      const incoming = (data.values as Record<string, unknown>)[field.key];
      if (field.kind === 'number' && typeof incoming === 'number' && Number.isFinite(incoming)) {
        const min = field.min ?? 0;
        const max = field.max ?? 100;
        values[field.key] = Math.max(min, Math.min(max, incoming));
      } else if (field.kind === 'text' && typeof incoming === 'string') {
        values[field.key] = incoming;
      }
    }
  }
  if (data.tags && typeof data.tags === 'object') {
    for (const field of config.fields) {
      if (!field.tag) continue;
      const t = (data.tags as Record<string, unknown>)[field.key];
      if (typeof t === 'string' && t.trim()) tags[field.key] = t.trim();
    }
  }
  if (data.flags && typeof data.flags === 'object') {
    for (const flag of config.flags ?? []) {
      const fVal = (data.flags as Record<string, unknown>)[flag.key];
      if (typeof fVal === 'boolean') flags[flag.key] = fVal;
    }
    for (const [k, v] of Object.entries(data.flags)) {
      if (!(k in flags) && typeof v === 'boolean') flags[k] = v;
    }
  }
  const validRuleIds = new Set(config.rules.map(r => r.id));
  const activeRules = Array.isArray(data.activeRules)
    ? [...new Set(data.activeRules.filter((id): id is string => typeof id === 'string' && validRuleIds.has(id)))]
    : [];
  const tagChangedAt: Record<string, number> = {};
  if (data.tagChangedAt && typeof data.tagChangedAt === 'object') {
    for (const [k, v] of Object.entries(data.tagChangedAt)) {
      if (typeof v === 'number' && Number.isFinite(v)) tagChangedAt[k] = v;
    }
  }
  const subtext = data.subtext && typeof data.subtext === 'object'
    && typeof data.subtext.text === 'string' && Number.isInteger(data.subtext.turn)
    ? { text: data.subtext.text, turn: data.subtext.turn }
    : undefined;
  const pending = Array.isArray(data.pending)
    ? data.pending.filter(p =>
        !!p && typeof p.id === 'string' && (p.kind === 'value' || p.kind === 'tag' || p.kind === 'flag')
        && typeof p.field === 'string' && (typeof p.to === 'number' || typeof p.to === 'string' || typeof p.to === 'boolean'),
      )
    : [];
  return {
    version: CORE_VERSION,
    turn: Number.isInteger(data.turn) && (data.turn as number) >= 0 ? data.turn! : 0,
    values,
    tags,
    flags,
    activeRules,
    tagChangedAt,
    intimacyActive: Boolean(data.intimacyActive),
    intimacyLowStreak: Number.isInteger(data.intimacyLowStreak) && (data.intimacyLowStreak as number) >= 0 ? data.intimacyLowStreak! : 0,
    intimacySuggested: Boolean(data.intimacySuggested),
    intimacyCloseSuggested: Boolean(data.intimacyCloseSuggested),
    ...(subtext ? { subtext } : {}),
    pending,
  };
}
