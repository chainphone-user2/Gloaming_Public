import type { GuideTag, SessionGuideState } from '../core/guide';
import type { Message, Session } from '../core/models';
import type { PreferenceTag, SessionTemporaryPreset } from '../core/prompt-reconcile';
import type { CoreConfig, CoreState, CoreTemplate } from '../psychology-core';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const isString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

const isNonEmptyString = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

export function validateUserGuideTags(raw: unknown): GuideTag[] {
  if (!Array.isArray(raw) || raw.length > 500) {
    throw Error('自定义导演便签库格式无效');
  }
  const seen = new Set<string>();
  const out: GuideTag[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) throw Error('自定义导演便签条目无效');
    if (!isNonEmptyString(item.id, 512) || seen.has(item.id)) {
      throw Error('自定义导演便签身份无效或重复');
    }
    if (!isNonEmptyString(item.label, 64) || !isNonEmptyString(item.instruction, 2000)) {
      throw Error('自定义导演便签标题或指令无效');
    }
    if (item.templateId !== undefined && !isString(item.templateId, 512)) {
      throw Error('自定义导演便签模板引用无效');
    }
    seen.add(item.id);
    out.push({
      id: item.id,
      label: item.label.trim(),
      instruction: item.instruction.trim(),
      ...(typeof item.templateId === 'string' && item.templateId ? { templateId: item.templateId } : {}),
    });
  }
  return out;
}

export function validateUserPreferenceTags(raw: unknown): PreferenceTag[] {
  if (!Array.isArray(raw) || raw.length > 500) {
    throw Error('自定义风格偏好标签库格式无效');
  }
  const seen = new Set<string>();
  const out: PreferenceTag[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) throw Error('自定义风格偏好标签条目无效');
    if (!isNonEmptyString(item.id, 512) || seen.has(item.id)) {
      throw Error('自定义风格偏好标签身份无效或重复');
    }
    if (!isNonEmptyString(item.label, 64) || !isNonEmptyString(item.instruction, 2000)) {
      throw Error('自定义风格偏好标签内容无效');
    }
    if (item.builtin !== undefined && typeof item.builtin !== 'boolean') {
      throw Error('自定义风格偏好标签标记无效');
    }
    seen.add(item.id);
    out.push({
      id: item.id,
      label: item.label.trim(),
      instruction: item.instruction.trim(),
      ...(item.builtin ? { builtin: true } : {}),
    });
  }
  return out;
}

export function validateSessionGuideFields(session: Session): void {
  if (session.openingGuide !== undefined) {
    if (!isString(session.openingGuide, 50000)) {
      throw Error('开场指引格式或长度无效');
    }
  }
  if (session.guideState !== undefined) {
    const g = session.guideState as unknown;
    if (!isPlainObject(g)) throw Error('导演纸条状态格式无效');
    if (
      g.version !== 1 ||
      (g.pacing !== 'slow' && g.pacing !== 'normal' && g.pacing !== 'transition') ||
      !Array.isArray(g.activeTagIds) ||
      g.activeTagIds.length > 256 ||
      g.activeTagIds.some(id => !isNonEmptyString(id, 512)) ||
      !isString(g.nextInstruction, 20000)
    ) {
      throw Error('导演纸条字段无效');
    }
  }
  if (session.temporaryPreset !== undefined) {
    const tp = session.temporaryPreset as unknown;
    if (!isPlainObject(tp)) throw Error('临时调和预设格式无效');
    if (
      tp.version !== 1 ||
      typeof tp.enabled !== 'boolean' ||
      !Array.isArray(tp.selectedPreferenceIds) ||
      tp.selectedPreferenceIds.length > 256 ||
      tp.selectedPreferenceIds.some(id => !isNonEmptyString(id, 512)) ||
      !isString(tp.customNote, 20000) ||
      !Array.isArray(tp.conflicts) ||
      tp.conflicts.length > 128 ||
      !Array.isArray(tp.adjustments) ||
      tp.adjustments.length > 128 ||
      !isString(tp.reconciledPrompt, 50000) ||
      !isString(tp.sourcePresetName, 512) ||
      !isString(tp.modelLabel, 512) ||
      !isString(tp.updatedAt, 100)
    ) {
      throw Error('临时调和预设字段无效');
    }
    for (const c of tp.conflicts) {
      if (
        !isPlainObject(c) ||
        !isNonEmptyString(c.id, 512) ||
        (c.severity !== 'high' && c.severity !== 'medium' && c.severity !== 'low') ||
        !isString(c.summary, 6000) ||
        !isString(c.where, 512) ||
        !isString(c.suggestion, 6000)
      ) {
        throw Error('临时调和预设冲突项格式无效');
      }
    }
    for (const a of tp.adjustments) {
      if (
        !isPlainObject(a) ||
        !isNonEmptyString(a.id, 512) ||
        !isString(a.title, 512) ||
        !isString(a.detail, 12000) ||
        typeof a.accepted !== 'boolean'
      ) {
        throw Error('临时调和预设建议项格式无效');
      }
    }
  }
}

export function validateCoreConfigShape(raw: unknown): CoreConfig {
  if (!isPlainObject(raw)) throw Error('角色心境配置格式无效');
  const serialized = JSON.stringify(raw);
  if (serialized.length > 2_000_000) throw Error('角色心境配置超出容量上限');
  if (
    raw.version !== 1 ||
    typeof raw.enabled !== 'boolean' ||
    (raw.mode !== 'immersive' && raw.mode !== 'normal' && raw.mode !== 'custom') ||
    !isString(raw.characterName, 256) ||
    !isString(raw.targetName, 256) ||
    (raw.targetNameMode !== undefined && raw.targetNameMode !== 'auto' && raw.targetNameMode !== 'custom') ||
    !Array.isArray(raw.fields) ||
    raw.fields.length > 128 ||
    !Array.isArray(raw.rules) ||
    raw.rules.length > 256 ||
    (raw.flags !== undefined && (!Array.isArray(raw.flags) || raw.flags.length > 128)) ||
    !isPlainObject(raw.profile) ||
    !isString(raw.profile.coreWound, 20000) ||
    !isString(raw.profile.coreFear, 20000) ||
    !isString(raw.profile.hardLimits, 20000) ||
    !isString(raw.profile.preferences, 20000) ||
    !Number.isInteger(raw.tagCooldownTurns) ||
    (raw.tagCooldownTurns as number) < 0 ||
    !Number.isInteger(raw.intimacySleepTurns) ||
    (raw.intimacySleepTurns as number) < 0 ||
    typeof raw.intimacySleepThreshold !== 'number' ||
    !Number.isFinite(raw.intimacySleepThreshold) ||
    (raw.maxActiveDirectives !== undefined &&
      (!Number.isInteger(raw.maxActiveDirectives) ||
        (raw.maxActiveDirectives as number) < 1 ||
        (raw.maxActiveDirectives as number) > 64))
  ) {
    throw Error('角色心境配置字段无效');
  }
  for (const field of raw.fields) {
    if (
      !isPlainObject(field) ||
      !isNonEmptyString(field.key, 128) ||
      !isString(field.label, 256) ||
      (field.kind !== 'number' && field.kind !== 'text') ||
      (field.group !== 'core' && field.group !== 'intimacy' && field.group !== 'custom') ||
      (field.policy !== 'auto' && field.policy !== 'review' && field.policy !== 'frozen') ||
      !isString(field.description, 4000) ||
      (typeof field.default !== 'number' && typeof field.default !== 'string') ||
      (typeof field.default === 'number' && !Number.isFinite(field.default))
    ) {
      throw Error('角色心境维度定义无效');
    }
  }
  if (raw.flags) {
    for (const flag of raw.flags) {
      if (
        !isPlainObject(flag) ||
        !isNonEmptyString(flag.key, 128) ||
        !isString(flag.label, 256) ||
        typeof flag.default !== 'boolean' ||
        (flag.policy !== 'auto' && flag.policy !== 'review' && flag.policy !== 'frozen')
      ) {
        throw Error('角色心境开关定义无效');
      }
    }
  }
  for (const rule of raw.rules) {
    if (
      !isPlainObject(rule) ||
      !isNonEmptyString(rule.id, 256) ||
      !isString(rule.label, 256) ||
      !isString(rule.field, 128) ||
      (rule.direction !== 'below' && rule.direction !== 'above') ||
      typeof rule.enter !== 'number' ||
      !Number.isFinite(rule.enter) ||
      typeof rule.exit !== 'number' ||
      !Number.isFinite(rule.exit) ||
      !isString(rule.instruction, 8000) ||
      typeof rule.enabled !== 'boolean'
    ) {
      throw Error('角色心境规则定义无效');
    }
  }
  return structuredClone(raw) as unknown as CoreConfig;
}

export function validateCoreStateShape(raw: unknown): CoreState {
  if (!isPlainObject(raw)) throw Error('角色心境状态格式无效');
  const serialized = JSON.stringify(raw);
  if (serialized.length > 2_000_000) throw Error('角色心境状态超出容量上限');
  if (
    raw.version !== 1 ||
    !Number.isSafeInteger(raw.turn) ||
    (raw.turn as number) < 0 ||
    !isPlainObject(raw.values) ||
    !isPlainObject(raw.tags) ||
    (raw.flags !== undefined && !isPlainObject(raw.flags)) ||
    !Array.isArray(raw.activeRules) ||
    raw.activeRules.length > 256 ||
    raw.activeRules.some(id => !isString(id, 256)) ||
    !isPlainObject(raw.tagChangedAt) ||
    typeof raw.intimacyActive !== 'boolean' ||
    !Number.isSafeInteger(raw.intimacyLowStreak) ||
    (raw.intimacyLowStreak as number) < 0 ||
    typeof raw.intimacySuggested !== 'boolean' ||
    typeof raw.intimacyCloseSuggested !== 'boolean' ||
    !Array.isArray(raw.pending) ||
    raw.pending.length > 128
  ) {
    throw Error('角色心境状态字段无效');
  }
  const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
  const checkSafeKeys = (obj: Record<string, unknown>, label: string) => {
    for (const k of Object.keys(obj)) {
      if (unsafeKeys.has(k) || k.length > 128) throw Error(`${label}键名无效`);
    }
  };
  checkSafeKeys(raw.values, '角色心境数值');
  checkSafeKeys(raw.tags, '角色心境标签');
  checkSafeKeys(raw.tagChangedAt, '角色心境冷却');
  if (raw.flags) checkSafeKeys(raw.flags, '角色心境开关');
  for (const val of Object.values(raw.values)) {
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) throw Error('角色心境数值无效');
    } else if (!isString(val, 20000)) {
      throw Error('角色心境文本值无效');
    }
  }
  for (const tag of Object.values(raw.tags)) {
    if (!isString(tag, 512)) throw Error('角色心境状态标签无效');
  }
  if (raw.flags) {
    for (const flag of Object.values(raw.flags)) {
      if (typeof flag !== 'boolean') throw Error('角色心境开关值无效');
    }
  }
  for (const turn of Object.values(raw.tagChangedAt)) {
    if (!Number.isSafeInteger(turn) || (turn as number) < 0) throw Error('角色心境标签冷却记录无效');
  }
  if (raw.subtext !== undefined) {
    if (
      !isPlainObject(raw.subtext) ||
      !isString(raw.subtext.text, 20000) ||
      !Number.isSafeInteger(raw.subtext.turn) ||
      (raw.subtext.turn as number) < 0
    ) {
      throw Error('角色心境潜台词格式无效');
    }
  }
  for (const p of raw.pending) {
    if (
      !isPlainObject(p) ||
      !isNonEmptyString(p.id, 256) ||
      (p.kind !== 'value' && p.kind !== 'tag' && p.kind !== 'flag') ||
      !isNonEmptyString(p.field, 128) ||
      !isString(p.reason, 4000) ||
      !Number.isSafeInteger(p.turn) ||
      (p.turn as number) < 0
    ) {
      throw Error('角色心境待审提议格式无效');
    }
  }
  return structuredClone(raw) as unknown as CoreState;
}

function validateCoreTemplateParts(raw: Record<string, unknown>, label: string): void {
  if (
    (raw.mode !== 'immersive' && raw.mode !== 'normal' && raw.mode !== 'custom') ||
    !Array.isArray(raw.fields) ||
    raw.fields.length > 128 ||
    !Array.isArray(raw.rules) ||
    raw.rules.length > 256 ||
    (raw.flags !== undefined && (!Array.isArray(raw.flags) || raw.flags.length > 128)) ||
    !isPlainObject(raw.profile) ||
    !isString(raw.profile.coreWound, 20000) ||
    !isString(raw.profile.coreFear, 20000) ||
    !isString(raw.profile.hardLimits, 20000) ||
    !isString(raw.profile.preferences, 20000) ||
    (raw.maxActiveDirectives !== undefined &&
      (!Number.isInteger(raw.maxActiveDirectives) ||
        (raw.maxActiveDirectives as number) < 1 ||
        (raw.maxActiveDirectives as number) > 64))
  ) {
    throw Error(`${label}字段无效`);
  }
  for (const field of raw.fields) {
    if (
      !isPlainObject(field) ||
      !isNonEmptyString(field.key, 128) ||
      !isString(field.label, 256) ||
      (field.kind !== 'number' && field.kind !== 'text') ||
      (field.group !== 'core' && field.group !== 'intimacy' && field.group !== 'custom') ||
      (field.policy !== 'auto' && field.policy !== 'review' && field.policy !== 'frozen') ||
      !isString(field.description, 4000) ||
      (typeof field.default !== 'number' && typeof field.default !== 'string') ||
      (typeof field.default === 'number' && !Number.isFinite(field.default))
    ) {
      throw Error(`${label}维度定义无效`);
    }
  }
  if (raw.flags) {
    for (const flag of raw.flags) {
      if (
        !isPlainObject(flag) ||
        !isNonEmptyString(flag.key, 128) ||
        !isString(flag.label, 256) ||
        typeof flag.default !== 'boolean' ||
        (flag.policy !== 'auto' && flag.policy !== 'review' && flag.policy !== 'frozen')
      ) {
        throw Error(`${label}开关定义无效`);
      }
    }
  }
  for (const rule of raw.rules) {
    if (
      !isPlainObject(rule) ||
      !isNonEmptyString(rule.id, 256) ||
      !isString(rule.label, 256) ||
      !isString(rule.field, 128) ||
      (rule.direction !== 'below' && rule.direction !== 'above') ||
      typeof rule.enter !== 'number' ||
      !Number.isFinite(rule.enter) ||
      typeof rule.exit !== 'number' ||
      !Number.isFinite(rule.exit) ||
      !isString(rule.instruction, 8000) ||
      typeof rule.enabled !== 'boolean'
    ) {
      throw Error(`${label}规则定义无效`);
    }
  }
}

export function validateUserCoreTemplates(raw: unknown): CoreTemplate[] {
  if (!Array.isArray(raw) || raw.length > 200) {
    throw Error('自定义角色心境模板库格式无效');
  }
  const seen = new Set<string>();
  const out: CoreTemplate[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) throw Error('自定义角色心境模板条目无效');
    if (JSON.stringify(item).length > 2_000_000) throw Error('自定义角色心境模板超出容量上限');
    if (!isNonEmptyString(item.id, 512) || seen.has(item.id)) {
      throw Error('自定义角色心境模板身份无效或重复');
    }
    if (!isNonEmptyString(item.name, 200) || !isString(item.description, 2000)) {
      throw Error('自定义角色心境模板名称或说明无效');
    }
    if (item.builtIn !== undefined && typeof item.builtIn !== 'boolean') {
      throw Error('自定义角色心境模板标记无效');
    }
    validateCoreTemplateParts(item, '自定义角色心境模板');
    seen.add(item.id);
    out.push({
      id: item.id,
      name: item.name.trim(),
      description: item.description,
      builtIn: false,
      mode: item.mode as CoreTemplate['mode'],
      fields: structuredClone(item.fields) as CoreTemplate['fields'],
      ...(item.flags !== undefined ? { flags: structuredClone(item.flags) as CoreTemplate['flags'] } : {}),
      rules: structuredClone(item.rules) as CoreTemplate['rules'],
      ...(item.maxActiveDirectives !== undefined ? { maxActiveDirectives: item.maxActiveDirectives as number } : {}),
      profile: structuredClone(item.profile) as CoreTemplate['profile'],
    });
  }
  return out;
}

export function validateSessionCharacterState(session: Session): void {
  if (session.characterStateConfig !== undefined) {
    validateCoreConfigShape(session.characterStateConfig);
  }
  if (session.characterState !== undefined) {
    validateCoreStateShape(session.characterState);
  }
}

export function validateMessageCharacterStateSnapshot(message: Message): void {
  const check = (snap: unknown) => {
    if (snap === undefined) return;
    if (!isPlainObject(snap)) throw Error('消息心境快照格式无效');
    validateCoreStateShape(snap.before);
    validateCoreStateShape(snap.after);
  };
  check(message.characterStateSnapshot);
  for (const candidate of message.replyCandidates ?? []) {
    check(candidate.characterStateSnapshot);
  }
}

export function hasSessionGuideData(session: Session): boolean {
  if (typeof session.openingGuide === 'string' && session.openingGuide.trim().length > 0) return true;
  const g: SessionGuideState | undefined = session.guideState;
  if (g && (g.pacing !== 'normal' || g.activeTagIds.length > 0 || g.nextInstruction.trim().length > 0)) {
    return true;
  }
  const tp: SessionTemporaryPreset | undefined = session.temporaryPreset;
  if (
    tp &&
    (tp.enabled ||
      tp.reconciledPrompt.trim().length > 0 ||
      tp.customNote.trim().length > 0 ||
      tp.selectedPreferenceIds.length > 0 ||
      tp.adjustments.length > 0 ||
      tp.conflicts.length > 0)
  ) {
    return true;
  }
  return false;
}

export function hasSessionArcData(session: Session): boolean {
  if (session.arc) {
    const a = session.arc;
    if (
      a.enabled ||
      a.rules.length > 0 ||
      a.events.length > 0 ||
      a.processed.length > 0 ||
      Boolean(a.history) ||
      Boolean(a.profileId)
    ) {
      return true;
    }
  }
  if (session.characterStateConfig || session.characterState) return true;
  if (session.psychology?.enabled || (session.psychology?.initialEntryIds?.length ?? 0) > 0) return true;
  return false;
}
