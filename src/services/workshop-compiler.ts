import {
  WORKSHOP_V2_TEMPERATURES,
  buildPromptC0Expander,
  buildPromptC1Architect,
  buildPromptC2Bundle,
  buildPromptC3Fsm,
  buildPromptC4Style,
  buildPromptC5Repair,
} from '../core/workshop-v2/prompts';
import { parseBlueprintArchetypeSummary } from '../core/workshop-v2/router';
import type {
  CharacterBundle,
  CompiledWorkshopV2Package,
  PsychFSM,
  SeedExpanderInput,
  SeedExpanderOutput,
  StylePack,
  ValidationError,
  WorkshopCompileIntensity,
  WorkshopInputStage,
  WorkshopNarrativeMode,
} from '../core/workshop-v2/types';
import { validateCompiledAssets } from '../core/workshop-v2/validator';
import type { Repository } from '../data/repository';
import {
  callAssistantModel,
  extractJsonFromModelText,
  resolveAssistantModel,
  type AssistantGenerateFn,
} from './assistant-provider';

export type WorkshopCompileModule = 'bundle' | 'fsm' | 'style';
export type WorkshopModuleStatus = 'idle' | 'compiling' | 'validating' | 'repairing' | 'passed' | 'failed';

export interface WorkshopCompileProgress {
  phase: 'c1' | 'compile' | 'validate' | 'repair' | 'done';
  module?: WorkshopCompileModule;
  status?: WorkshopModuleStatus;
  repairAttempt?: number;
  message: string;
}

function parseStrictJsonObject<T>(text: string, label: string): T {
  const parsed = extractJsonFromModelText(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw Error(`${label} 未返回有效的 JSON 对象。`);
  }
  return parsed as T;
}

/**
 * Stage 0 (C0)：独立种子扩写端点（Temperature 0.80）。
 * 扩写结果必须停在前端供用户审阅与微调，不得跳过 Stage 1 直接入库。
 */
export async function expandWorkshopSeed(options: {
  repository: Repository;
  input: SeedExpanderInput;
  signal?: AbortSignal;
  onText?: (partial: string) => void;
  generateFn?: AssistantGenerateFn;
}): Promise<{ output: SeedExpanderOutput; modelLabel: string }> {
  const rawSeed = options.input.rawSeedText.trim();
  if (!rawSeed) {
    throw Error('请先输入简短角色设定或灵感草稿后再扩写。');
  }
  const { system, user } = buildPromptC0Expander({
    ...options.input,
    rawSeedText: rawSeed,
  });
  const res = await callAssistantModel({
    repository: options.repository,
    purpose: 'chat',
    system,
    turns: [{ role: 'user', text: user }],
    temperature: WORKSHOP_V2_TEMPERATURES.c0,
    signal: options.signal,
    onText: options.onText,
    generateFn: options.generateFn,
  });

  const parsed = parseStrictJsonObject<Partial<SeedExpanderOutput>>(res.text, 'Stage 0 种子扩写');
  const richCharacterDoc = typeof parsed.richCharacterDoc === 'string' ? parsed.richCharacterDoc.trim() : '';
  const refinedFirstMessage = typeof parsed.refinedFirstMessage === 'string' ? parsed.refinedFirstMessage.trim() : '';
  if (!richCharacterDoc) {
    throw Error('Stage 0 扩写结果缺少 richCharacterDoc（完整人设），请重试。');
  }
  if (!refinedFirstMessage) {
    throw Error('Stage 0 扩写结果缺少 refinedFirstMessage（开场白），请重试。');
  }
  const addedElementsSummary = Array.isArray(parsed.addedElementsSummary)
    ? parsed.addedElementsSummary.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map(x => x.trim())
    : [];

  return {
    modelLabel: res.modelLabel,
    output: {
      detectedGenre: typeof parsed.detectedGenre === 'string' && parsed.detectedGenre.trim()
        ? parsed.detectedGenre.trim()
        : (options.input.optionalHints?.genre?.trim() || '通用叙事'),
      richCharacterDoc,
      refinedFirstMessage,
      addedElementsSummary,
    },
  };
}

/**
 * Stage 1 (C1)：题材画像、三层解耦与全分类脱敏蓝图（Temperature 0.40）。
 */
export async function runWorkshopBlueprintStage(options: {
  repository: Repository;
  rawCharacterData: string;
  compileIntensity?: WorkshopCompileIntensity;
  narrativeMode?: WorkshopNarrativeMode;
  signal?: AbortSignal;
  onText?: (partial: string) => void;
  generateFn?: AssistantGenerateFn;
}): Promise<{ blueprint: string; modelLabel: string }> {
  const raw = options.rawCharacterData.trim();
  if (!raw) {
    throw Error('缺少待编译的角色资料，请先填写或导入设定。');
  }
  const { system, user } = buildPromptC1Architect(
    raw,
    options.compileIntensity ?? 'cleaned',
    options.narrativeMode ?? 'roleplay',
  );
  const res = await callAssistantModel({
    repository: options.repository,
    purpose: 'analysis',
    system,
    turns: [{ role: 'user', text: user }],
    temperature: WORKSHOP_V2_TEMPERATURES.c1,
    signal: options.signal,
    onText: options.onText,
    generateFn: options.generateFn,
  });
  const blueprint = res.text.trim();
  if (!blueprint) {
    throw Error('Stage 1 蓝图编译返回为空，请重试。');
  }
  return { blueprint, modelLabel: res.modelLabel };
}

/**
 * Stage 3 (C5)：单模块门禁报错定向修复（Temperature 0.20）。
 */
export async function repairSingleWorkshopModule(options: {
  repository: Repository;
  module: WorkshopCompileModule;
  errors: ValidationError[];
  brokenJson: unknown;
  signal?: AbortSignal;
  generateFn?: AssistantGenerateFn;
}): Promise<unknown> {
  const { system, user } = buildPromptC5Repair(options.module, options.errors, options.brokenJson);
  const res = await callAssistantModel({
    repository: options.repository,
    purpose: 'analysis',
    system,
    turns: [{ role: 'user', text: user }],
    temperature: WORKSHOP_V2_TEMPERATURES.c5,
    signal: options.signal,
    generateFn: options.generateFn,
  });
  return parseStrictJsonObject(res.text, `Stage 3 定向修复 (${options.module})`);
}

/**
 * Stage 2 (C2/C3/C4 并发) + 本地确定性门禁 + Stage 3 (C5 自动修复，单模块最多重试 2 次)。
 */
export async function compileWorkshopModules(options: {
  repository: Repository;
  blueprint: string;
  rawFirstMes?: string;
  sourceRoute?: WorkshopInputStage;
  compileIntensity?: WorkshopCompileIntensity;
  narrativeMode?: WorkshopNarrativeMode;
  maxRepairAttempts?: number;
  signal?: AbortSignal;
  onProgress?: (event: WorkshopCompileProgress) => void;
  generateFn?: AssistantGenerateFn;
}): Promise<CompiledWorkshopV2Package> {
  const blueprint = options.blueprint.trim();
  if (!blueprint) {
    throw Error('缺少重构蓝图，无法并发编译三件套。');
  }
  const intensity: WorkshopCompileIntensity = options.compileIntensity ?? 'cleaned';
  const narrativeMode: WorkshopNarrativeMode = options.narrativeMode ?? 'roleplay';
  const maxRetries = options.maxRepairAttempts ?? 2;
  const emit = (ev: WorkshopCompileProgress) => options.onProgress?.(ev);

  emit({ phase: 'compile', module: 'bundle', status: 'compiling', message: '正在并发编译：核心实体 + 动态示例 + 纯事实知识库…' });
  emit({ phase: 'compile', module: 'fsm', status: 'compiling', message: '正在并发编译：Schema 3.1 通用心理状态机…' });
  emit({ phase: 'compile', module: 'style', status: 'compiling', message: '正在并发编译：双层叙事风格包…' });

  const c2Prompt = buildPromptC2Bundle(blueprint, options.rawFirstMes, intensity, narrativeMode);
  const c3Prompt = buildPromptC3Fsm(blueprint, intensity, narrativeMode);
  const c4Prompt = buildPromptC4Style(blueprint, intensity, narrativeMode);

  // Pre-warm model profile resolution before Promise.all so legacy modelConfig -> modelProfiles migration never races under CAS.
  await resolveAssistantModel(options.repository, 'chat');

  const [bundleRes, fsmRes, styleRes] = await Promise.all([
    callAssistantModel({
      repository: options.repository,
      purpose: 'chat',
      system: c2Prompt.system,
      turns: [{ role: 'user', text: c2Prompt.user }],
      temperature: WORKSHOP_V2_TEMPERATURES.c2,
      signal: options.signal,
      generateFn: options.generateFn,
    }),
    callAssistantModel({
      repository: options.repository,
      purpose: 'analysis',
      system: c3Prompt.system,
      turns: [{ role: 'user', text: c3Prompt.user }],
      temperature: WORKSHOP_V2_TEMPERATURES.c3,
      signal: options.signal,
      generateFn: options.generateFn,
    }),
    callAssistantModel({
      repository: options.repository,
      purpose: 'chat',
      system: c4Prompt.system,
      turns: [{ role: 'user', text: c4Prompt.user }],
      temperature: WORKSHOP_V2_TEMPERATURES.c4,
      signal: options.signal,
      generateFn: options.generateFn,
    }),
  ]);

  let bundle = parseStrictJsonObject<CharacterBundle>(bundleRes.text, 'C2 CharacterBundle');
  let fsm = parseStrictJsonObject<PsychFSM>(fsmRes.text, 'C3 PsychFSM');
  let style = parseStrictJsonObject<StylePack>(styleRes.text, 'C4 StylePack');

  const repairAttempts = { bundle: 0, fsm: 0, style: 0 };

  emit({
    phase: 'validate',
    message: intensity === 'raw'
      ? '正在执行本地结构与门禁校验（原味模式）…'
      : intensity === 'standard'
        ? '正在执行本地结构与常驻层隔离校验（标准模式）…'
        : '正在执行本地确定性代码门禁与五类红线扫描…',
  });
  let errors = validateCompiledAssets(bundle, fsm, style, intensity);

  const updateStatusesFromErrors = (currentErrors: ValidationError[], isFinal: boolean) => {
    for (const mod of ['bundle', 'fsm', 'style'] as const) {
      const modErrors = currentErrors.filter(e => e.module === mod);
      if (modErrors.length === 0) {
        emit({ phase: 'validate', module: mod, status: 'passed', message: `${mod} 已通过门禁校验` });
      } else if (isFinal) {
        emit({ phase: 'validate', module: mod, status: 'failed', message: `${mod} 仍有 ${modErrors.length} 项待修问题` });
      }
    }
  };

  while (errors.length > 0) {
    options.signal?.throwIfAborted();
    const modulesToRepair = (['bundle', 'fsm', 'style'] as const).filter(
      mod => errors.some(e => e.module === mod) && repairAttempts[mod] < maxRetries,
    );
    if (modulesToRepair.length === 0) {
      break;
    }

    await Promise.all(
      modulesToRepair.map(async mod => {
        repairAttempts[mod] += 1;
        const modErrors = errors.filter(e => e.module === mod);
        emit({
          phase: 'repair',
          module: mod,
          status: 'repairing',
          repairAttempt: repairAttempts[mod],
          message: `正在触发 C5 定向修复 ${mod}（第 ${repairAttempts[mod]}/${maxRetries} 次）…`,
        });
        const broken = mod === 'bundle' ? bundle : mod === 'fsm' ? fsm : style;
        const fixed = await repairSingleWorkshopModule({
          repository: options.repository,
          module: mod,
          errors: modErrors,
          brokenJson: broken,
          signal: options.signal,
          generateFn: options.generateFn,
        });
        if (mod === 'bundle') bundle = fixed as CharacterBundle;
        else if (mod === 'fsm') fsm = fixed as PsychFSM;
        else style = fixed as StylePack;
      }),
    );

    emit({ phase: 'validate', message: '正在复检修复后的资产…' });
    errors = validateCompiledAssets(bundle, fsm, style, intensity);
  }

  updateStatusesFromErrors(errors, true);
  emit({
    phase: 'done',
    message: errors.length === 0
      ? '全部三件套已通过确定性门禁校验！'
      : `编译完成，仍有 ${errors.length} 项门禁问题需人工或单模块重修。`,
  });

  return {
    blueprint,
    archetypeSummary: parseBlueprintArchetypeSummary(blueprint),
    bundle,
    fsm,
    style,
    errors,
    repairAttempts,
    sourceRoute: options.sourceRoute ?? 'c1',
    compileIntensity: intensity,
    narrativeMode,
  };
}

/**
 * 阶段二完整直通入口：经由 C1 蓝图重构 -> 并发编译 C2/C3/C4 -> 本地门禁 + C5 自动修复。
 */
export async function compileWorkshopV2FromDraft(options: {
  repository: Repository;
  rawCharacterData: string;
  rawFirstMes?: string;
  sourceRoute?: WorkshopInputStage;
  compileIntensity?: WorkshopCompileIntensity;
  narrativeMode?: WorkshopNarrativeMode;
  maxRepairAttempts?: number;
  signal?: AbortSignal;
  onBlueprint?: (blueprint: string) => void;
  onProgress?: (event: WorkshopCompileProgress) => void;
  generateFn?: AssistantGenerateFn;
}): Promise<CompiledWorkshopV2Package> {
  const intensity: WorkshopCompileIntensity = options.compileIntensity ?? 'cleaned';
  const narrativeMode: WorkshopNarrativeMode = options.narrativeMode ?? 'roleplay';
  options.onProgress?.({
    phase: 'c1',
    message: intensity === 'raw'
      ? '正在执行 Stage 1：题材画像与原味结构蓝图…'
      : intensity === 'standard'
        ? '正在执行 Stage 1：题材画像与标准分层蓝图…'
        : '正在执行 Stage 1：题材画像、解耦与合规脱敏蓝图…',
  });
  const c1 = await runWorkshopBlueprintStage({
    repository: options.repository,
    rawCharacterData: options.rawCharacterData,
    compileIntensity: intensity,
    narrativeMode,
    signal: options.signal,
    generateFn: options.generateFn,
  });
  options.onBlueprint?.(c1.blueprint);
  return compileWorkshopModules({
    repository: options.repository,
    blueprint: c1.blueprint,
    rawFirstMes: options.rawFirstMes,
    sourceRoute: options.sourceRoute,
    compileIntensity: intensity,
    narrativeMode,
    maxRepairAttempts: options.maxRepairAttempts,
    signal: options.signal,
    onProgress: options.onProgress,
    generateFn: options.generateFn,
  });
}
