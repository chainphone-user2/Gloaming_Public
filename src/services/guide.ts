import { newId } from '../core/id';
import {
  BUILTIN_GUIDE_TEMPLATES,
  normalizeGuideState,
  PACING_INSTRUCTIONS,
  PACING_LABELS,
  type GuideTag,
  type GuideTemplate,
  type SessionGuideState,
} from '../core/guide';
import { MODULAR_BLOCK_IDS } from '../core/modular-preset';
import type { SessionTemporaryPreset } from '../core/prompt-reconcile';
import type { Repository } from '../data/repository';
import type { ChatTurn } from './provider';
import { buildTemporaryPresetInjection } from './prompt-reconcile';
import { callAssistantModel } from './assistant-provider';

export const USER_GUIDE_TAGS_KEY = 'userGuideTags';

export function getRegisteredGuideTemplates(): readonly GuideTemplate[] {
  return BUILTIN_GUIDE_TEMPLATES;
}

export async function loadCustomGuideTags(repository: Repository): Promise<GuideTag[]> {
  const saved = await repository.setting<GuideTag[]>(USER_GUIDE_TAGS_KEY);
  if (!Array.isArray(saved)) return [];
  return saved
    .filter(
      item =>
        item &&
        typeof item.id === 'string' &&
        typeof item.label === 'string' &&
        typeof item.instruction === 'string',
    )
    .map(item => ({
      id: item.id,
      label: item.label.trim(),
      instruction: item.instruction.trim(),
      ...(typeof item.templateId === 'string' && item.templateId ? { templateId: item.templateId } : {}),
    }))
    .filter(item => item.label && item.instruction);
}

const guideTagsWriteQueue = new WeakMap<Repository, Promise<unknown>>();

function enqueueGuideTagWrite<T>(repository: Repository, work: () => Promise<T>): Promise<T> {
  const prev = guideTagsWriteQueue.get(repository) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(work);
  guideTagsWriteQueue.set(repository, next);
  return next;
}

function sanitizeGuideTags(tags: readonly GuideTag[]): GuideTag[] {
  return tags
    .map(item => ({
      id: item.id || newId(),
      label: item.label.trim().slice(0, 32),
      instruction: item.instruction.trim().slice(0, 600),
      ...(item.templateId ? { templateId: item.templateId } : {}),
    }))
    .filter(item => item.label && item.instruction);
}

export async function saveCustomGuideTags(
  repository: Repository,
  tags: readonly GuideTag[],
): Promise<GuideTag[]> {
  return enqueueGuideTagWrite(repository, async () => {
    const cleaned = sanitizeGuideTags(tags);
    await repository.setSetting(USER_GUIDE_TAGS_KEY, cleaned);
    return cleaned;
  });
}

export async function updateCustomGuideTags(
  repository: Repository,
  updater: (current: GuideTag[]) => readonly GuideTag[],
): Promise<GuideTag[]> {
  return enqueueGuideTagWrite(repository, async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const state = await repository.settingState<GuideTag[]>(USER_GUIDE_TAGS_KEY);
      const current = Array.isArray(state.value)
        ? state.value
            .filter(
              item =>
                item &&
                typeof item.id === 'string' &&
                typeof item.label === 'string' &&
                typeof item.instruction === 'string',
            )
            .map(item => ({
              id: item.id,
              label: item.label.trim(),
              instruction: item.instruction.trim(),
              ...(typeof item.templateId === 'string' && item.templateId ? { templateId: item.templateId } : {}),
            }))
            .filter(item => item.label && item.instruction)
        : [];
      const cleaned = sanitizeGuideTags(updater(current));
      try {
        await repository.settingsBatch(
          { [USER_GUIDE_TAGS_KEY]: cleaned },
          {},
          [{ key: USER_GUIDE_TAGS_KEY, revision: state.revision }],
        );
        return cleaned;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (attempt < 3 && /其他窗口|冲突|revision/i.test(msg)) {
          continue;
        }
        throw err;
      }
    }
    return loadCustomGuideTags(repository);
  });
}

export interface GuidePipelineInput {
  turns: ChatTurn[];
  generationType: string;
  sceneStateText?: string;
  psychologyTailText?: string;
  guideState?: SessionGuideState;
  customTags: readonly GuideTag[];
  temporaryPreset?: SessionTemporaryPreset;
}

export interface GuidePipelineOutput {
  turns: ChatTurn[];
  report: string[];
}

function stripSceneHeaderCueForContinuation(text: string): string {
  return text
    .replace(/首行输出\s*\[日期\s*·\s*时间\s*·\s*地点\][^\n]*/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Unified Guide injection pipeline:
 * 1. Places persistent `sceneState` at @Depth 2 (right before the latest user message) to preserve prefix cache.
 * 2. On `continue`, suppresses scene-header repetition on Depth 0 blocks and adds a seamless continuation cue.
 * 3. Appends the dynamic Tail Control Block (@Depth 0): pacing, active custom tags, nextInstruction, and temporaryPreset.
 */
function findDynamicInsertionIndex(turns: readonly ChatTurn[]): number {
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i].role === 'user' && turns[i].origin !== 'preset') return i;
  }
  let idx = turns.length;
  while (idx > 0 && turns[idx - 1].origin === 'preset') {
    idx--;
  }
  return idx;
}

export function applyGuidePipeline(input: GuidePipelineInput): GuidePipelineOutput {
  const report: string[] = [];
  let turns = input.turns.map(t => ({ ...t }));
  const isContinue = input.generationType === 'continue';
  const hasPsychTail = Boolean(input.psychologyTailText?.trim());

  // 1. Suppress duplicate scene-header prompt on continuation & harmonize base04 when psychology state block is active
  if (isContinue || hasPsychTail) {
    let suppressed = false;
    const hasSceneHeaderRule = (text: string) =>
      /Output Format\s*\[Scene Header|首行输出[^\n]*场记头|首行输出\s*\[日期\s*·\s*时间\s*·\s*地点\]/.test(text);
    turns = turns
      .map(turn => {
        if (turn.role !== 'system') return turn;
        const blockId = turn.presetBlock ?? '';
        const isBase04Block =
          blockId.includes(MODULAR_BLOCK_IDS.base04Output) || blockId.includes('nw_base_04_output');
        let text = turn.text;
        if (isContinue) {
          if (isBase04Block && hasSceneHeaderRule(text)) {
            suppressed = true;
            text =
              '# Output Format [Seamless Continuation]\n当前为无缝续写模式：紧接上一条助手回复的最后一个字直接往下写，严禁重复前文、严禁再次输出 [日期 · 时间 · 地点] 场记头或任何多余标签。';
          } else if (blockId.includes(MODULAR_BLOCK_IDS.depth0Cue) || hasSceneHeaderRule(text)) {
            suppressed = true;
            text = stripSceneHeaderCueForContinuation(text);
          }
        }
        if (hasPsychTail && isBase04Block && text.trim()) {
          text += '\n（系统例外：本会话已启用人物心理状态引擎，回复最末尾必须仍按下方合同独立输出 <CharacterState>...</CharacterState> 标签，不与正文混写。）';
        }
        return { ...turn, text };
      })
      .filter(turn => turn.text.trim().length > 0);
    if (suppressed) {
      report.push('续写保护：已自动屏蔽场记头重复输出指令');
    }
  }

  // 2. Inject persistent sceneState at @Depth 2 (right before the latest real user turn)
  if (input.sceneStateText?.trim()) {
    const sceneTurn: ChatTurn = {
      role: 'system',
      text:
        '【当前场景连续性状态（物理事实校验，仅以已记录状态为准；后续动作可更新，勿重复演已完成动作）】\n' +
        input.sceneStateText.trim(),
    };
    const insertIdx = findDynamicInsertionIndex(turns);
    turns.splice(insertIdx, 0, sceneTurn);
    report.push('场景状态：已注入至 @Depth 2（最新输入前）');
  }

  // 3. Build Tail Control Block (@Depth 0)
  const guide = normalizeGuideState(input.guideState);
  const tailSections: string[] = [];

  if (isContinue) {
    tailSections.push(
      '【续写衔接】严禁重起新段落头部或重复输出 [日期 · 时间 · 地点]，直接从上一条助手消息断点无缝接续。',
    );
  }

  if (guide.pacing !== 'normal') {
    tailSections.push(PACING_INSTRUCTIONS[guide.pacing]);
    report.push(`Guide 节奏：${PACING_LABELS[guide.pacing]}`);
  }

  const activeTags = input.customTags.filter(tag => guide.activeTagIds.includes(tag.id));
  if (activeTags.length > 0) {
    tailSections.push(
      '【已启用导演便签】\n' +
        activeTags.map((tag, idx) => `${idx + 1}. ${tag.label}：${tag.instruction}`).join('\n'),
    );
    report.push(`Guide 自定义便签：已启用 ${activeTags.length} 条（${activeTags.map(t => t.label).join('、')}）`);
  }

  const nextDir = guide.nextInstruction.trim();
  if (nextDir) {
    tailSections.push(
      '【本轮导演指引（当与常规风格偏好冲突时以本条为准；不覆盖人物核心事实与世界书）】\n' + nextDir,
    );
    report.push('Guide 下一条指引：已生效');
  }

  const tempPresetText = buildTemporaryPresetInjection(input.temporaryPreset);
  if (tempPresetText) {
    tailSections.push(tempPresetText);
    report.push('临时调和预设：已生效（不修改原预设与世界书）');
  }

  const psychTail = input.psychologyTailText?.trim();
  if (psychTail) {
    tailSections.push(psychTail);
    report.push('人物动态心理状态：已并入 @Depth 0 尾部控制块（保护前缀缓存）');
  }

  if (tailSections.length > 0) {
    turns.push({
      role: 'system',
      text: tailSections.join('\n\n'),
    });
  }

  return { turns, report };
}

/**
 * Uses the writing assistant model to turn a casual user complaint/wish into a clean GuideTag draft.
 */
export async function draftGuideTagWithAssistant(
  repository: Repository,
  casualText: string,
  signal?: AbortSignal,
): Promise<{ label: string; instruction: string; modelLabel: string }> {
  const clean = casualText.trim();
  if (!clean) throw Error('请先输入你想让 AI 怎么调整的大白话要求。');
  const system =
    '你是一个角色扮演（RP）导演提示词精炼助手。请把用户的口语化要求整理成一张简短、直接、无废话的导演便签。\n' +
    '严格只输出 JSON：{"label":"4~10字短标题","instruction":"30~120字清晰正向的执行指令"}';
  const res = await callAssistantModel({
    repository,
    purpose: 'analysis',
    system,
    turns: [{ role: 'user', text: `用户要求：${clean}` }],
    signal,
  });
  const raw = res.text.trim();
  const match = raw.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]) as { label?: unknown; instruction?: unknown };
      const label = typeof parsed.label === 'string' && parsed.label.trim() ? parsed.label.trim().slice(0, 32) : clean.slice(0, 12);
      const instruction =
        typeof parsed.instruction === 'string' && parsed.instruction.trim()
          ? parsed.instruction.trim().slice(0, 600)
          : clean;
      return { label, instruction, modelLabel: res.modelLabel };
    } catch {
      // Fallback below
    }
  }
  return {
    label: clean.slice(0, 12),
    instruction: raw.slice(0, 600) || clean,
    modelLabel: res.modelLabel,
  };
}
