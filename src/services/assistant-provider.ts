import {
  generate,
  type ChatTurn,
  type ModelConfig,
} from './provider';
import { fitTokenBudget } from './token-budget';
import type { Repository } from '../data/repository';
import { loadGlobalRoleProfiles, profiles, type ModelProfile } from './model-profiles';

export type AssistantPurpose = 'chat' | 'analysis';

export type AssistantGenerateFn = (
  config: ModelConfig,
  key: string,
  system: string,
  turns: ChatTurn[],
  signal: AbortSignal,
  onText?: (text: string) => void,
) => Promise<string>;

export interface AssistantModelCallOptions {
  repository: Repository;
  purpose?: AssistantPurpose;
  system: string;
  turns: ChatTurn[];
  historyToTrim?: ChatTurn[];
  temperature?: number;
  signal?: AbortSignal;
  onText?: (text: string) => void;
  generateFn?: AssistantGenerateFn;
}

export interface AssistantModelCallResult {
  text: string;
  source: 'role' | 'legacy' | 'global' | 'none';
  modelLabel: string;
  budgetNotes: string[];
}

export async function resolveAssistantModel(
  repository: Repository,
  purpose: AssistantPurpose = 'chat',
): Promise<{
  profile?: ModelProfile;
  config?: ModelConfig;
  key?: string;
  source: 'role' | 'legacy' | 'global' | 'none';
}> {
  const allProfiles = await profiles(repository);
  const globalRoles = await loadGlobalRoleProfiles(repository);
  const tryProfile = async (
    id: string | undefined,
    source: 'role' | 'legacy',
  ) => {
    if (!id) return undefined;
    const found = allProfiles.find(item => item.id === id);
    if (!found) return undefined;
    const key = (await repository.setting<string>('profile:' + found.id, true)) ?? '';
    return { profile: found, config: found.config, key, source };
  };

  if (globalRoles.assistantProfileId) {
    const resolved = await tryProfile(globalRoles.assistantProfileId, 'role');
    if (resolved) return resolved;
  }

  // Fallback to legacy V3 writingModelConfig if user has not re-assigned assistantProfileId yet.
  const legacyWriting = await repository.setting<{ profileId?: string; analysisProfileId?: string }>('writingModelConfig');
  const legacyId = purpose === 'analysis'
    ? legacyWriting?.analysisProfileId ?? legacyWriting?.profileId
    : legacyWriting?.profileId;
  if (legacyId) {
    const resolved = await tryProfile(legacyId, 'legacy');
    if (resolved) return resolved;
  }

  const activeId = await repository.setting<string>('activeModelProfile');
  const activeProfile = allProfiles.find(item => item.id === activeId);
  const fallbackConfig = activeProfile?.config ?? (await repository.setting<ModelConfig>('modelConfig'));
  const fallbackKey = activeProfile
    ? await repository.setting<string>('profile:' + activeProfile.id, true)
    : await repository.setting<string>('modelKey', true);
  if (fallbackConfig) {
    return { profile: activeProfile, config: fallbackConfig, key: fallbackKey ?? '', source: 'global' };
  }
  return { source: 'none' };
}

/**
 * Resolves the assistant model (`assistantProfileId` -> legacy fallback -> global active model),
 * trims history to its token budget, and invokes the shared provider without touching Chat session state.
 */
export async function callAssistantModel(
  options: AssistantModelCallOptions,
): Promise<AssistantModelCallResult> {
  const purpose = options.purpose ?? 'chat';
  const resolved = await resolveAssistantModel(options.repository, purpose);
  if (!resolved.config || resolved.source === 'none' || !resolved.config.model?.trim()) {
    throw Error('尚未配置助手模型，请先在「模型 → API → 模型分配」或全局模型中完成配置。');
  }
  if (!options.generateFn && !resolved.key?.trim()) {
    throw Error('所选助手模型缺少本机 API Key，请先在「模型管理」中填写并保存。');
  }

  const baseConfig: ModelConfig = options.onText
    ? resolved.config
    : { ...resolved.config, stream: false };
  const effectiveConfig: ModelConfig = typeof options.temperature === 'number'
    ? { ...baseConfig, temperature: options.temperature }
    : baseConfig;
  const trimmed = fitTokenBudget(
    { system: options.system, turns: options.turns },
    options.historyToTrim ?? [],
    effectiveConfig,
  );
  const controller = options.signal ? undefined : new AbortController();
  const signal = options.signal ?? controller!.signal;
  const invoke = options.generateFn ?? generate;
  const text = await invoke(
    effectiveConfig,
    resolved.key ?? '',
    trimmed.context.system,
    trimmed.context.turns,
    signal,
    options.onText,
  );

  const labelBase = resolved.profile?.name || effectiveConfig.model || '未命名模型';
  return {
    text,
    source: resolved.source,
    modelLabel: labelBase,
    budgetNotes: trimmed.report,
  };
}

/** Scans balanced JSON object/array candidates outside string literals and returns the first valid parse. */
function parseFirstBalancedJson<T>(source: string): { ok: true; value: T } | { ok: false } {
  for (let start = 0; start < source.length; start++) {
    const ch = source[start];
    if (ch !== '{' && ch !== '[') continue;
    const openChar = ch;
    const closeChar = ch === '{' ? '}' : ']';
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i++) {
      const c = source[i];
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (c === '\\') {
          escaped = true;
        } else if (c === '"') {
          inString = false;
        }
        continue;
      }
      if (c === '"') {
        inString = true;
        continue;
      }
      if (c === openChar) {
        depth++;
      } else if (c === closeChar) {
        depth--;
        if (depth === 0) {
          try {
            return { ok: true, value: JSON.parse(source.slice(start, i + 1)) as T };
          } catch {
            break; // Try later '{' or '[' candidates
          }
        }
      }
    }
  }
  return { ok: false };
}

/**
 * Extracts and parses structured JSON from model responses wrapped in markdown fences or prose.
 */
export function extractJsonFromModelText<T = unknown>(rawText: string): T {
  const trimmed = String(rawText ?? '').trim();
  if (!trimmed) {
    throw Error('模型未返回有效内容，无法解析结构化结果。');
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;

  try {
    return JSON.parse(candidate) as T;
  } catch {
    const fromCandidate = parseFirstBalancedJson<T>(candidate);
    if (fromCandidate.ok) return fromCandidate.value;
    if (candidate !== trimmed) {
      const fromFull = parseFirstBalancedJson<T>(trimmed);
      if (fromFull.ok) return fromFull.value;
    }
  }
  throw Error('AI 返回内容未能解析为合法 JSON 结构，请重试。');
}
