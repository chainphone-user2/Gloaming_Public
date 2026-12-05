export type GuidePacing = 'slow' | 'normal' | 'transition';

export interface GuideTag {
  id: string;
  label: string;
  instruction: string;
  templateId?: string;
}

/**
 * Reserved template extension interface for future built-in Guide templates.
 * Intentionally empty by default per product decision (users add custom tags freely).
 */
export interface GuideTemplate {
  id: string;
  label: string;
  category?: string;
  instruction: string;
}

export const BUILTIN_GUIDE_TEMPLATES: readonly GuideTemplate[] = [];

export interface SessionGuideState {
  version: 1;
  pacing: GuidePacing;
  activeTagIds: string[];
  nextInstruction: string;
}

export const DEFAULT_SESSION_GUIDE_STATE: SessionGuideState = {
  version: 1,
  pacing: 'normal',
  activeTagIds: [],
  nextInstruction: '',
};

export const PACING_LABELS: Record<GuidePacing, string> = {
  slow: '微距慢放',
  normal: '常规',
  transition: '自然转场↺',
};

export const PACING_INSTRUCTIONS: Record<Exclude<GuidePacing, 'normal'>, string> = {
  slow: '【节奏指令 · 微距慢放】本轮大幅放慢时间流速，聚焦当下瞬间：细写动作过程、肢体距离、视线落点、环境感官与潜台词拉扯；严禁快进时间或跳过当前互动细节。',
  transition: '【节奏指令 · 自然转场】本轮允许自然推进时间或切换至下一个合理场景，顺畅收束当前段落并在新时间/地点展开后续互动（若开启场记头，请同步更新为新时间与地点）。',
};

export function normalizeGuideState(raw?: Partial<SessionGuideState> | null): SessionGuideState {
  if (!raw || typeof raw !== 'object') {
    return {
      version: 1,
      pacing: 'normal',
      activeTagIds: [],
      nextInstruction: '',
    };
  }
  const pacing: GuidePacing =
    raw.pacing === 'slow' || raw.pacing === 'transition' ? raw.pacing : 'normal';
  const activeTagIds = Array.isArray(raw.activeTagIds)
    ? [...new Set(raw.activeTagIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
    : [];
  const nextInstruction = typeof raw.nextInstruction === 'string' ? raw.nextInstruction : '';
  return {
    version: 1,
    pacing,
    activeTagIds,
    nextInstruction,
  };
}

export function hasActiveGuide(
  guideState?: SessionGuideState | null,
  temporaryPresetEnabled?: boolean,
  validTagIds?: ReadonlySet<string>,
): boolean {
  if (temporaryPresetEnabled) return true;
  if (!guideState) return false;
  const activeTagCount = validTagIds
    ? guideState.activeTagIds.filter(id => validTagIds.has(id)).length
    : guideState.activeTagIds.length;
  return (
    guideState.pacing !== 'normal' ||
    activeTagCount > 0 ||
    guideState.nextInstruction.trim().length > 0
  );
}

/**
 * Extracts a concise single-line summary (e.g. time + location) from sceneState text
 * for the Guide panel shortcut card.
 */
export function summarizeSceneState(sceneText?: string | null): string {
  const raw = (sceneText ?? '').trim();
  if (!raw) return '尚未记录场景状态';
  const lines = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean);
  const timeLine = lines.find(l => /^时间[：:\-]/.test(l))?.replace(/^时间[：:\-]\s*/, '').trim();
  const locLine = lines.find(l => /^地点[：:\-]/.test(l))?.replace(/^地点[：:\-]\s*/, '').trim();
  if (timeLine || locLine) {
    return [timeLine, locLine].filter(Boolean).join(' · ').slice(0, 48);
  }
  return lines[0].slice(0, 48);
}

export function buildOpeningGuideTemplate(charName: string, userName: string): string {
  const c = charName.trim() || '角色';
  const u = userName.trim() || '你';
  return `开场场景 -  时间 / 地点 / 环境气氛\n人物状态 -\n${c} ：   \n${u} ：\n对话主题 / 起因 - `;
}

export function buildOpeningGenerationUserTurn(guideText: string): string {
  const clean = guideText.trim();
  return [
    '【系统开场导演指令（非角色口头台词）】',
    '请结合人物设定、本局初始前提、世界书与当前心理/状态参数，为本局自然生成第一幕开场：写出具体环境氛围、双方站位动作与自然开场对话，不要跳出戏外解释规则。',
    ...(clean ? ['用户提供的开场指引如下：\n' + clean] : []),
  ].join('\n\n');
}
