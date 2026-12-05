export interface PreferenceTag {
  id: string;
  label: string;
  instruction: string;
  builtin?: boolean;
}

export interface PromptConflictItem {
  id: string;
  severity: 'high' | 'medium' | 'low';
  summary: string;
  where: string;
  suggestion: string;
}

export interface PromptAdjustmentProposal {
  id: string;
  title: string;
  detail: string;
  accepted: boolean;
}

export interface SessionTemporaryPreset {
  version: 1;
  enabled: boolean;
  selectedPreferenceIds: string[];
  customNote: string;
  conflicts: PromptConflictItem[];
  adjustments: PromptAdjustmentProposal[];
  reconciledPrompt: string;
  sourcePresetName: string;
  modelLabel: string;
  updatedAt: string;
}

export const DEFAULT_BASE_PRESET_GUIDELINE =
  '保持角色人设一致与剧情连贯，自然承接上一轮对话；尊重世界书既定事实，不编造与核心设定冲突的内容。';

export const DEFAULT_PREFERENCE_TAGS: readonly PreferenceTag[] = [
  {
    id: 'pref-tight-pace',
    label: '节奏紧凑',
    instruction: '加快剧情推进，减少重复铺垫、空洞抒情与原地打转。',
    builtin: true,
  },
  {
    id: 'pref-no-godmod',
    label: '不替我行动',
    instruction: '严禁代替用户角色做出动作、心理决定或替用户说台词，将主动权留给用户。',
    builtin: true,
  },
  {
    id: 'pref-restrained',
    label: '克制写实',
    instruction: '保持克制自然的叙事文风，避免过度华丽辞藻堆砌和末尾强行总结升华。',
    builtin: true,
  },
  {
    id: 'pref-subtext',
    label: '重心理与潜台词',
    instruction: '优先通过动作细节、神态、停顿和潜台词传递情绪，而非直白说教。',
    builtin: true,
  },
  {
    id: 'pref-concise',
    label: '回复简洁',
    instruction: '将每轮回复控制在约 250~450 字，段落短小清爽，便于手机阅读。',
    builtin: true,
  },
  {
    id: 'pref-atmosphere',
    label: '增强环境氛围',
    instruction: '适当穿插光影、声音、温度与空间感细节，提升场景沉浸感。',
    builtin: true,
  },
];
