import {newId} from '../core/id';
import {
  DEFAULT_BASE_PRESET_GUIDELINE,
  DEFAULT_PREFERENCE_TAGS,
  type PreferenceTag,
  type PromptAdjustmentProposal,
  type PromptConflictItem,
  type SessionTemporaryPreset,
} from '../core/prompt-reconcile';
import type {Repository} from '../data/repository';
import type {PromptPreset} from './preset';
import {
  callAssistantModel,
  extractJsonFromModelText,
  type AssistantGenerateFn,
} from './assistant-provider';

export const USER_PREFERENCE_TAGS_KEY = 'userPreferenceTags';

export async function loadPreferenceTags(repository: Repository): Promise<PreferenceTag[]> {
  const saved = await repository.setting<PreferenceTag[]>(USER_PREFERENCE_TAGS_KEY);
  if (!Array.isArray(saved) || !saved.length) {
    return DEFAULT_PREFERENCE_TAGS.map(item => ({...item}));
  }
  return saved
    .filter(item => item && typeof item.id === 'string' && typeof item.label === 'string' && typeof item.instruction === 'string')
    .map(item => ({
      id: item.id,
      label: item.label.trim(),
      instruction: item.instruction.trim(),
      ...(item.builtin ? {builtin: true} : {}),
    }))
    .filter(item => item.label && item.instruction);
}

export async function savePreferenceTags(repository: Repository, tags: PreferenceTag[]): Promise<PreferenceTag[]> {
  const cleaned = tags
    .map(item => ({
      id: item.id || newId(),
      label: item.label.trim().slice(0, 32),
      instruction: item.instruction.trim().slice(0, 400),
      ...(item.builtin ? {builtin: true} : {}),
    }))
    .filter(item => item.label && item.instruction);
  await repository.setSetting(USER_PREFERENCE_TAGS_KEY, cleaned);
  return cleaned;
}

export function extractUserPresetSummary(preset: PromptPreset): string {
  const parts = preset.blocks
    .filter(block => block.enabled && !block.unsupported && !block.marker && block.content.trim())
    .map(block => `【${block.name || '未命名段落'}】\n${block.content.trim()}`);
  return parts.join('\n\n').slice(0, 5000);
}

export function assembleAdjustmentsText(adjustments: readonly PromptAdjustmentProposal[]): string {
  return adjustments
    .filter(item => item.accepted && item.detail.trim())
    .map((item, idx) => `${idx + 1}. ${item.title ? `${item.title}：` : ''}${item.detail.trim()}`)
    .join('\n');
}

export function buildTemporaryPresetInjection(temp?: SessionTemporaryPreset): string {
  if (!temp?.enabled) return '';
  const body = (temp.reconciledPrompt.trim() || assembleAdjustmentsText(temp.adjustments)).trim();
  if (!body) return '';
  return (
    '本局临时调和预设（已由用户确认；当风格指令与通用预设存在冲突时以本节为准；绝不覆盖人物卡核心事实、世界书资料与本轮用户明确要求）：\n' +
    body
  );
}

export interface ReconcilePromptInput {
  repository: Repository;
  preset: PromptPreset;
  selectedPreferences: readonly PreferenceTag[];
  customNote: string;
  previewPrompt: string;
  characterName: string;
  sessionTitle: string;
  signal?: AbortSignal;
  generateFn?: AssistantGenerateFn;
}

export interface ReconcilePromptOutput {
  conflicts: PromptConflictItem[];
  adjustments: PromptAdjustmentProposal[];
  reconciledPrompt: string;
  modelLabel: string;
  rawText: string;
}

function normalizeSeverity(value: unknown): 'high' | 'medium' | 'low' {
  if (value === 'high' || value === 'medium' || value === 'low') return value;
  return 'medium';
}

export function parseReconcileResponse(rawText: string): {
  conflicts: PromptConflictItem[];
  adjustments: PromptAdjustmentProposal[];
  reconciledPrompt: string;
} {
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = extractJsonFromModelText(rawText) as Record<string, unknown> | null;
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    const rawConflicts = Array.isArray(parsed.conflicts) ? parsed.conflicts : [];
    const conflicts: PromptConflictItem[] = rawConflicts
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map(item => ({
        id: newId(),
        severity: normalizeSeverity(item.severity),
        summary: String(item.summary ?? item.issue ?? '').trim(),
        where: String(item.where ?? item.source ?? '预设与偏好').trim(),
        suggestion: String(item.suggestion ?? item.fix ?? '').trim(),
      }))
      .filter(item => item.summary);

    const rawAdjustments = Array.isArray(parsed.adjustments) ? parsed.adjustments : [];
    const adjustments: PromptAdjustmentProposal[] = rawAdjustments
      .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
      .map(item => ({
        id: newId(),
        title: String(item.title ?? item.label ?? '调和建议').trim(),
        detail: String(item.detail ?? item.instruction ?? item.content ?? '').trim(),
        accepted: true,
      }))
      .filter(item => item.detail);

    const explicitPrompt = typeof parsed.reconciledPrompt === 'string' ? parsed.reconciledPrompt.trim() : '';
    const reconciledPrompt = explicitPrompt || assembleAdjustmentsText(adjustments);
    if (conflicts.length || adjustments.length || reconciledPrompt) {
      return {conflicts, adjustments, reconciledPrompt};
    }
  }

  const fallback = rawText.trim().slice(0, 2000);
  return {
    conflicts: [
      {
        id: newId(),
        severity: 'low',
        summary: '助手未返回标准结构化列表，已将建议正文整理为单条调和方案供你审阅。',
        where: '整体分析',
        suggestion: '可直接使用下方预览，或手动微调后启用。',
      },
    ],
    adjustments: fallback
      ? [{id: newId(), title: '助手调和建议', detail: fallback, accepted: true}]
      : [],
    reconciledPrompt: fallback,
  };
}

export async function analyzeAndReconcilePrompt(
  input: ReconcilePromptInput
): Promise<ReconcilePromptOutput> {
  const prefText = input.selectedPreferences.length
    ? input.selectedPreferences.map((p, i) => `${i + 1}. ${p.label}：${p.instruction}`).join('\n')
    : '（未勾选固定偏好标签）';
  const noteText = input.customNote.trim() || '（无额外意见）';
  const userPresetBody = extractUserPresetSummary(input.preset) || '（当前预设暂无自定义正文段落）';
  const previewExcerpt = input.previewPrompt.trim().slice(0, 6000);

  const system = [
    '你是叙事工作台的「Prompt 诊断与调和助手」。',
    '你的任务：分析默认基底、用户当前预设、用户勾选的个人偏好与预生成 Prompt 之间是否存在风格打架、重复冗长、约束冲突或导致模型发挥受限的问题，并产出一份精炼、可直接作为本局临时覆盖/补充指导的调和方案。',
    '严格约束：',
    '1. 绝不建议删除或篡改人物卡核心事实、世界书内容或对话历史。',
    '2. 冲突说明用通俗大白话，方便普通用户一眼看懂。',
    '3. 每条 adjustment 必须是独立可执行、简短清晰的中文指令，便于用户逐条勾选。',
    '4. 必须严格输出一个合法 JSON 对象，不要输出 JSON 之外的多余解释，格式如下：',
    '{',
    '  "conflicts": [{"severity": "high|medium|low", "where": "冲突来源", "summary": "大白话问题描述", "suggestion": "调和思路"}],',
    '  "adjustments": [{"title": "简短标题", "detail": "具体的临时指导指令"}],',
    '  "reconciledPrompt": "合并整理后的完整临时预设正文（简洁清晰，不重复）"',
    '}',
  ].join('\n');

  const userMessage = [
    `当前角色：${input.characterName}｜会话：${input.sessionTitle}`,
    '',
    '【1. 默认固定基底】',
    DEFAULT_BASE_PRESET_GUIDELINE,
    '',
    `【2. 用户当前预设（${input.preset.name}）】`,
    userPresetBody,
    '',
    '【3. 本局勾选的个人偏好】',
    prefText,
    '',
    '【4. 用户补充意见】',
    noteText,
    '',
    '【5. 当前预生成 Prompt（只读参考节选）】',
    previewExcerpt || '（暂无预生成内容）',
  ].join('\n');

  const result = await callAssistantModel({
    repository: input.repository,
    purpose: 'analysis',
    system,
    turns: [{role: 'user', text: userMessage}],
    signal: input.signal,
    generateFn: input.generateFn,
  });

  const parsed = parseReconcileResponse(result.text);
  return {
    ...parsed,
    modelLabel: result.modelLabel,
    rawText: result.text,
  };
}
