import { newId } from '../core/id';
import {
  stamp,
  duplicateName,
  type Character,
  type RecordEntity,
  type Session,
  type WorldBook,
  type WorldEntry,
} from '../core/models';
import { isDataImageUri, storeDataUrlAsBlob } from './blob-store';
import { embeddedWorld } from './card-world';
import { bookOrigin, exportOrigin } from './memory/book-provenance';
import { buildModularPreset } from '../core/modular-preset';
import {
  buildCharacterPolishSystemPrompt,
  buildCharacterPolishUserPrompt,
  buildFinalizedCharacterPrompt,
  buildFinalizedPsychologyPrompt,
  buildFinalizedStylePackPrompt,
  buildFinalizedWorldBookPrompt,
  buildWorkshopSystemPrompt,
  extractNameHintFromDraft,
  extractWorkshopDraftFromReply,
  isWorkshopStylePackDraft,
  overlayStylePackOntoPreset,
  validateWorkshopAsset,
  type WorkshopAssetKind,
  type WorkshopCharacterBundleDraft,
  type WorkshopStylePackDraft,
  type WorkshopValidationResult,
  type WorkshopWorldBookDraft,
} from '../core/workshop';
import type { Repository } from '../data/repository';
import { createInitialState, normalizeCoreConfig, type CoreConfig } from '../psychology-core';
import { callAssistantModel, type AssistantGenerateFn } from './assistant-provider';
import { loadLibraryEditor, saveLibrary, type PresetLibrary, type PromptPreset } from './preset';
import { validatePreset } from './st-preset';
import type { ChatTurn } from './provider';
import { applySessionCoreToRecord, saveSessionCore } from './psychology/core-adapter';
import type { CardDraft } from './character-card';
import {
  bridgeBundleToCharacterDraft,
  bridgeFsmToPsychologyJson,
  bridgeLoreFactsToWorldBook,
  bridgeStylePackToWorkshopStylePack,
} from '../core/workshop-v2/bridge';
import type { CompiledWorkshopV2Package } from '../core/workshop-v2/types';
import {
  WORKSHOP_LIBRARY_KEY,
  prepareWorkshopLibraryBatch,
  saveWorkshopLibraryBatch,
  type WorkshopLibraryBatchEntry,
  type WorkshopLibraryItem,
} from './workshop-store';
import type { Workspace } from './workspace';

export interface SendWorkshopTurnInput {
  repository: Repository;
  kind: WorkshopAssetKind;
  history: ChatTurn[];
  userInput: string;
  currentDraftJson?: string;
  referenceCharacter?: Character;
  characterNameHint?: string;
  signal?: AbortSignal;
  onText?: (text: string) => void;
  generateFn?: AssistantGenerateFn;
}

export interface SendWorkshopTurnOutput {
  replyText: string;
  modelLabel: string;
  extractedDraftJson?: string;
  validation?: WorkshopValidationResult;
}

export async function sendWorkshopTurn(input: SendWorkshopTurnInput): Promise<SendWorkshopTurnOutput> {
  const prompt = input.userInput.trim();
  if (!prompt) throw Error('请输入设计要求或修改意见。');
  const system = buildWorkshopSystemPrompt(input.kind, {
    referenceCharacter: input.referenceCharacter,
    currentDraftJson: input.currentDraftJson,
  });
  const turns: ChatTurn[] = [...input.history, { role: 'user', text: prompt }];
  const res = await callAssistantModel({
    repository: input.repository,
    purpose: 'chat',
    system,
    turns,
    historyToTrim: input.history,
    signal: input.signal,
    onText: input.onText,
    generateFn: input.generateFn,
  });
  const extracted = extractWorkshopDraftFromReply(input.kind, res.text, {
    characterName: input.characterNameHint || input.referenceCharacter?.name,
  });
  return {
    replyText: res.text,
    modelLabel: res.modelLabel,
    ...(extracted.found
      ? {
          extractedDraftJson: extracted.prettyJson,
          validation: extracted.validation,
        }
      : {}),
  };
}

export interface PolishCharacterDraftInput {
  repository: Repository;
  rawInput: string;
  signal?: AbortSignal;
  onText?: (text: string) => void;
  generateFn?: AssistantGenerateFn;
}

export async function polishWorkshopCharacterDraft(
  input: PolishCharacterDraftInput,
): Promise<{ polishedText: string; modelLabel: string }> {
  const raw = input.rawInput.trim();
  if (!raw) throw Error('请先填写人物资料后再提交润色。');
  const res = await callAssistantModel({
    repository: input.repository,
    purpose: 'chat',
    system: buildCharacterPolishSystemPrompt(),
    turns: [{ role: 'user', text: buildCharacterPolishUserPrompt(raw) }],
    signal: input.signal,
    onText: input.onText,
    generateFn: input.generateFn,
  });
  return {
    polishedText: res.text.trim(),
    modelLabel: res.modelLabel,
  };
}

export const FINALIZED_PIPELINE_ORDER: readonly WorkshopAssetKind[] = [
  'character',
  'worldbook',
  'psychology',
  'preset',
];

export interface FinalizedStepOutcome {
  kind: WorkshopAssetKind;
  ok: boolean;
  output?: SendWorkshopTurnOutput;
  error?: string;
}

export interface GenerateFromFinalizedInput {
  repository: Repository;
  finalDraft: string;
  kinds?: readonly WorkshopAssetKind[];
  characterNameHint?: string;
  signal?: AbortSignal;
  onStepStart?: (kind: WorkshopAssetKind, index: number, total: number) => void;
  onStepText?: (kind: WorkshopAssetKind, partial: string) => void;
  onStepDone?: (outcome: FinalizedStepOutcome, index: number, total: number) => void;
  generateFn?: AssistantGenerateFn;
}

function buildFinalizedPromptForKind(kind: WorkshopAssetKind, finalDraft: string, characterName?: string): string {
  switch (kind) {
    case 'character':
      return buildFinalizedCharacterPrompt(finalDraft, characterName);
    case 'worldbook':
      return buildFinalizedWorldBookPrompt(finalDraft, characterName);
    case 'psychology':
      return buildFinalizedPsychologyPrompt(finalDraft, characterName);
    case 'preset':
      return buildFinalizedStylePackPrompt(finalDraft, characterName);
  }
}

export async function generateFromFinalizedCharacterDraft(
  input: GenerateFromFinalizedInput,
): Promise<{
  outcomes: FinalizedStepOutcome[];
  aborted: boolean;
  modelLabel: string;
  resolvedCharacterName: string;
}> {
  const finalDraft = input.finalDraft.trim();
  if (!finalDraft) throw Error('请先填写或定稿人物资料后再提交。');
  const steps = input.kinds?.length ? [...input.kinds] : [...FINALIZED_PIPELINE_ORDER];
  let resolvedName = input.characterNameHint?.trim() || extractNameHintFromDraft(finalDraft);
  const outcomes: FinalizedStepOutcome[] = [];
  let lastModelLabel = '';

  for (let i = 0; i < steps.length; i++) {
    if (input.signal?.aborted) {
      return { outcomes, aborted: true, modelLabel: lastModelLabel, resolvedCharacterName: resolvedName };
    }
    const stepKind = steps[i];
    input.onStepStart?.(stepKind, i, steps.length);
    try {
      const output = await sendWorkshopTurn({
        repository: input.repository,
        kind: stepKind,
        history: [],
        userInput: buildFinalizedPromptForKind(stepKind, finalDraft, resolvedName || undefined),
        characterNameHint: resolvedName || undefined,
        signal: input.signal,
        onText: partial => input.onStepText?.(stepKind, partial),
        generateFn: input.generateFn,
      });
      lastModelLabel = output.modelLabel || lastModelLabel;
      const ok = Boolean(output.extractedDraftJson && output.validation?.ok);
      if (stepKind === 'character' && ok && output.validation?.normalized) {
        const bundle = output.validation.normalized as import('../core/workshop').WorkshopCharacterBundleDraft;
        const confirmedName = bundle.character?.name?.trim();
        if (confirmedName) resolvedName = confirmedName;
      }
      const outcome: FinalizedStepOutcome = {
        kind: stepKind,
        ok,
        output,
        ...(!output.extractedDraftJson
          ? { error: '助手未返回可解析的 JSON 代码块，可点击单独重试。' }
          : !output.validation?.ok
            ? { error: output.validation?.errors[0] || output.validation?.summary || '生成的 JSON 校验未通过。' }
            : {}),
      };
      outcomes.push(outcome);
      input.onStepDone?.(outcome, i, steps.length);
    } catch (err) {
      if (input.signal?.aborted) {
        return { outcomes, aborted: true, modelLabel: lastModelLabel, resolvedCharacterName: resolvedName };
      }
      const outcome: FinalizedStepOutcome = {
        kind: stepKind,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      outcomes.push(outcome);
      input.onStepDone?.(outcome, i, steps.length);
    }
  }

  return {
    outcomes,
    aborted: Boolean(input.signal?.aborted),
    modelLabel: lastModelLabel,
    resolvedCharacterName: resolvedName,
  };
}

export async function importWorkshopCharacter(
  workspace: Workspace,
  draft: CardDraft,
): Promise<Character> {
  return workspace.createCharacter(draft);
}

function buildWorldBookEntries(
  bookId: string,
  items: WorkshopWorldBookDraft['entries'],
  sessionId?: string,
): WorldEntry[] {
  return items.map(item => ({
    ...stamp('worldEntry'),
    kind: 'worldEntry',
    bookId,
    ...(sessionId ? { sessionId } : {}),
    title: item.title,
    content: item.content,
    category: item.category,
    enabled: item.enabled,
    mode: item.mode,
    keywords: [...item.keywords],
    ...(item.secondaryKeywords?.length
      ? { secondaryKeywords: [...item.secondaryKeywords], selectiveLogic: item.selectiveLogic ?? 0 }
      : {}),
    ...(item.scanDepth !== undefined ? { scanDepth: item.scanDepth } : {}),
    ...(item.group ? { group: item.group } : {}),
    placement: item.placement,
    ...(item.depth !== undefined ? { depth: item.depth, depthRole: item.depthRole ?? 'system' } : {}),
    priority: item.priority,
  }));
}

function findWritableCharacterWorldBook(records: readonly RecordEntity[], actor: Character): WorldBook | undefined {
  const writableById = new Map(
    records
      .filter(
        (r): r is WorldBook =>
          r.kind === 'worldBook' &&
          !r.deletedAt &&
          !r.historyForSessionId &&
          r.binding !== 'session' &&
          !bookOrigin(r),
      )
      .map(b => [b.id, b]),
  );
  for (const id of actor.worldBookIds ?? []) {
    const found = writableById.get(id);
    if (found) return found;
  }
  return [...writableById.values()].find(b => b.binding === 'character' && b.targetId === actor.id);
}

export interface WorkspaceImportDuplicate {
  id: string;
  name: string;
  detail: string;
}

export async function findWorkspaceImportDuplicate(
  repository: Repository,
  kind: WorkshopAssetKind,
  payload: unknown,
  options?: { bindCharacterId?: string; targetSessionId?: string },
): Promise<WorkspaceImportDuplicate | null> {
  if (kind === 'character') {
    const bundle = payload as WorkshopCharacterBundleDraft;
    const targetName = bundle.character?.name?.trim().toLowerCase();
    if (!targetName) return null;
    const records = await repository.list();
    const match = records.find(
      (r): r is Character => r.kind === 'character' && !r.deletedAt && r.name.trim().toLowerCase() === targetName,
    );
    return match ? { id: match.id, name: match.name, detail: '工作区已存在同名人物卡' } : null;
  }
  if (kind === 'worldbook') {
    if (options?.bindCharacterId) return null; // bound character worldbook merges cleanly by design
    const draft = payload as WorkshopWorldBookDraft;
    const targetTitle = (draft.title || '剧场工坊世界书').trim().toLowerCase();
    const records = await repository.list();
    const match = records.find(
      (r): r is WorldBook =>
        r.kind === 'worldBook' &&
        !r.deletedAt &&
        !r.historyForSessionId &&
        r.title.trim().toLowerCase() === targetTitle,
    );
    return match ? { id: match.id, name: match.title, detail: '世界书库已存在同名世界书' } : null;
  }
  if (kind === 'psychology') {
    if (!options?.targetSessionId) return null;
    const records = await repository.list();
    const session = records.find(
      (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === options.targetSessionId,
    );
    if (session?.characterStateConfig) {
      return { id: session.id, name: session.title, detail: '目标会话已配置心理矩阵' };
    }
    return null;
  }
  const pack = payload as WorkshopStylePackDraft | PromptPreset;
  const targetName = pack.name?.trim().toLowerCase();
  const { library } = await loadLibraryEditor(repository);
  const activeItem = library.items.find(i => i.id === library.activeId) ?? library.items[0];
  if (activeItem && Array.isArray(pack.blocks) && pack.blocks.length > 0) {
    const packBlockNames = new Set(
      pack.blocks.map(b => b.name.trim().toLowerCase()).filter(Boolean),
    );
    const overlapCount = activeItem.preset.blocks.filter(
      b => !b.systemPrompt && !b.marker && packBlockNames.has(b.name.trim().toLowerCase()),
    ).length;
    if (overlapCount > 0) {
      return {
        id: activeItem.id,
        name: activeItem.preset.name,
        detail: `当前预设「${activeItem.preset.name}」已存在 ${overlapCount} 个同名风格段落`,
      };
    }
  }
  if (!targetName) return null;
  const match = library.items.find(i => i.preset.name.trim().toLowerCase() === targetName);
  return match ? { id: match.id, name: match.preset.name, detail: '预设库已存在同名预设' } : null;
}

export async function importWorkshopWorldBook(
  repository: Repository,
  draft: WorkshopWorldBookDraft,
  bindCharacterId?: string,
  options?: { overwriteBookId?: string },
): Promise<{
  book: WorldBook;
  entries: WorldEntry[];
  merged: boolean;
  addedCount: number;
  updatedCount: number;
}> {
  let targetBookId = '';
  let merged = false;
  let addedCount = 0;
  let updatedCount = 0;

  await repository.command(records => {
    const writes: RecordEntity[] = [];
    const mergeIntoBook = (existingBook: WorldBook, actor?: Character) => {
      merged = true;
      targetBookId = existingBook.id;
      const scopedSessionId = existingBook.binding === 'session' ? existingBook.targetId : undefined;
      const existingEntries = records.filter(
        (r): r is WorldEntry =>
          r.kind === 'worldEntry' &&
          !r.deletedAt &&
          r.bookId === existingBook.id &&
          !r.arcCompletionId &&
          !exportOrigin(r),
      );
      const byTitle = new Map<string, WorldEntry>();
      for (const e of existingEntries) {
        const key = e.title.trim();
        if (key && !byTitle.has(key)) byTitle.set(key, e);
      }
      const updatedById = new Map<string, WorldEntry>();
      const toAdd: WorkshopWorldBookDraft['entries'] = [];
      for (const item of draft.entries) {
        const key = item.title.trim();
        const match = key ? byTitle.get(key) : undefined;
        if (match) {
          const nextEntry: WorldEntry = {
            ...match,
            sessionId: scopedSessionId,
            importWarning: undefined,
            ...(match.sourceData !== undefined ? { simpleRulesConfirmed: true } : {}),
            title: item.title,
            content: item.content,
            category: item.category,
            enabled: item.enabled,
            mode: item.mode,
            keywords: [...item.keywords],
            secondaryKeywords: item.secondaryKeywords?.length ? [...item.secondaryKeywords] : undefined,
            selectiveLogic: item.secondaryKeywords?.length ? (item.selectiveLogic ?? 0) : undefined,
            scanDepth: item.scanDepth,
            group: item.group,
            placement: item.placement,
            depth: item.depth,
            depthRole: item.depth !== undefined ? (item.depthRole ?? 'system') : undefined,
            priority: item.priority,
          };
          byTitle.set(key, nextEntry);
          updatedById.set(match.id, nextEntry);
        } else {
          toAdd.push(item);
          addedCount++;
        }
      }
      updatedCount = updatedById.size;
      writes.push(...updatedById.values(), ...buildWorldBookEntries(existingBook.id, toAdd, scopedSessionId));
      if (actor && existingBook.binding === 'manual' && !(actor.worldBookIds ?? []).includes(existingBook.id)) {
        writes.push({
          ...actor,
          worldBookIds: [...new Set([...(actor.worldBookIds ?? []), existingBook.id])],
        });
      }
      return writes;
    };

    if (options?.overwriteBookId) {
      const existingBook = records.find(
        (r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && r.id === options.overwriteBookId,
      );
      if (existingBook) {
        const actor = bindCharacterId
          ? records.find((r): r is Character => r.kind === 'character' && r.id === bindCharacterId && !r.deletedAt)
          : undefined;
        return mergeIntoBook(existingBook, actor);
      }
    }

    if (bindCharacterId) {
      const actor = records.find(
        (r): r is Character => r.kind === 'character' && r.id === bindCharacterId && !r.deletedAt,
      );
      if (!actor) throw Error('待绑定的目标人物卡已不存在。');

      const existingBook = findWritableCharacterWorldBook(records, actor);
      if (existingBook) {
        return mergeIntoBook(existingBook, actor);
      }

      const book: WorldBook = {
        ...stamp('worldBook'),
        kind: 'worldBook',
        title: draft.title.trim() || `${actor.name} · 事实设定集`,
        enabled: true,
        binding: 'manual',
      };
      const entries = buildWorldBookEntries(book.id, draft.entries);
      targetBookId = book.id;
      addedCount = entries.length;
      writes.push(book, ...entries, {
        ...actor,
        worldBookIds: [...new Set([...(actor.worldBookIds ?? []), book.id])],
      });
      return writes;
    }

    const book: WorldBook = {
      ...stamp('worldBook'),
      kind: 'worldBook',
      title: draft.title.trim() || '剧场工坊世界书',
      enabled: true,
      binding: 'manual',
    };
    const entries = buildWorldBookEntries(book.id, draft.entries);
    targetBookId = book.id;
    addedCount = entries.length;
    writes.push(book, ...entries);
    return writes;
  });

  const committed = await repository.list();
  const book = committed.find((r): r is WorldBook => r.kind === 'worldBook' && r.id === targetBookId);
  const entries = committed.filter(
    (r): r is WorldEntry => r.kind === 'worldEntry' && r.bookId === targetBookId && !r.deletedAt,
  );
  if (!book) throw Error('世界书写入未生效，请刷新后重试。');
  return { book, entries, merged, addedCount, updatedCount };
}

export async function importWorkshopPsychology(
  repository: Repository,
  sessionId: string,
  coreConfig: CoreConfig,
) {
  return saveSessionCore(repository, sessionId, coreConfig, undefined, {
    disableLegacyPsychology: true,
  });
}

export async function importWorkshopPreset(
  repository: Repository,
  input: WorkshopStylePackDraft | PromptPreset,
  activate = true,
  options?: { overwritePresetId?: string },
): Promise<string> {
  const preset: PromptPreset = isWorkshopStylePackDraft(input)
    ? overlayStylePackOntoPreset(buildModularPreset({}, input.name), input).preset
    : structuredClone(input);
  const { library, snapshot } = await loadLibraryEditor(repository);
  const existing = options?.overwritePresetId
    ? library.items.find(i => i.id === options.overwritePresetId)
    : undefined;
  const id = existing?.id ?? newId();
  const nextItems = existing
    ? library.items.map(i => (i.id === id ? { ...i, preset } : i))
    : [...library.items, { id, preset }];
  const nextLibrary = {
    activeId: activate ? id : library.activeId,
    items: nextItems,
  };
  await saveLibrary(repository, nextLibrary, snapshot);
  return id;
}

export function planBoundPresetForCharacter(
  library: PresetLibrary,
  characterName: string,
  pack: WorkshopStylePackDraft,
  options?: {
    basePreset?: PromptPreset;
    presetName?: string;
    overwritePresetId?: string;
  },
): {
  nextLibrary: PresetLibrary;
  presetResult: { presetId: string; presetName: string; addedCount: number };
} {
  const activeItem = library.items.find(i => i.id === library.activeId) ?? library.items[0];
  const base = options?.basePreset
    ? structuredClone(options.basePreset)
    : activeItem
      ? structuredClone(activeItem.preset)
      : buildModularPreset({}, `${characterName} · 专属预设`);
  const desiredName = (options?.presetName || `${characterName} · 专属预设`).trim();
  if (!desiredName) throw Error('请填写预设名称。');
  const { preset: overlaid, addedCount } = overlayStylePackOntoPreset({ ...base, name: desiredName }, pack);
  const finalPreset: PromptPreset = { ...overlaid, name: desiredName };
  validatePreset(finalPreset);

  const targetExisting = options?.overwritePresetId
    ? library.items.find(i => i.id === options.overwritePresetId)
    : undefined;
  const presetId = targetExisting?.id ?? newId();
  const nextItems = targetExisting
    ? library.items.map(i => (i.id === presetId ? { ...i, preset: finalPreset } : i))
    : [...library.items, { id: presetId, preset: finalPreset }];

  const nextActiveId = nextItems.some(i => i.id === library.activeId) ? library.activeId : presetId;
  return {
    nextLibrary: {
      activeId: nextActiveId,
      items: nextItems,
    },
    presetResult: { presetId, presetName: finalPreset.name, addedCount },
  };
}

export async function createBoundPresetForCharacter(
  repository: Repository,
  characterName: string,
  pack: WorkshopStylePackDraft,
  options?: {
    basePreset?: PromptPreset;
    presetName?: string;
    overwritePresetId?: string;
  },
): Promise<{ presetId: string; presetName: string; addedCount: number }> {
  const { library, snapshot } = await loadLibraryEditor(repository);
  const { nextLibrary, presetResult } = planBoundPresetForCharacter(library, characterName, pack, options);
  await saveLibrary(repository, nextLibrary, snapshot);
  return presetResult;
}

export async function applyStylePackToActivePreset(
  repository: Repository,
  pack: WorkshopStylePackDraft,
  options?: { replaceExistingBlocks?: boolean },
): Promise<{ presetId: string; presetName: string; addedCount: number }> {
  const { library, snapshot } = await loadLibraryEditor(repository);
  const activeItem = library.items.find(i => i.id === library.activeId) ?? library.items[0];
  if (!activeItem) throw Error('当前没有可叠加的预设，请先打开预设编辑器创建或选择基底预设。');
  let basePreset = activeItem.preset;
  if (options?.replaceExistingBlocks) {
    const incomingNames = new Set(
      pack.blocks.map(b => b.name.trim().toLowerCase()).filter(Boolean),
    );
    basePreset = {
      ...basePreset,
      blocks: basePreset.blocks.filter(
        b => b.systemPrompt || b.marker || !incomingNames.has(b.name.trim().toLowerCase()),
      ),
    };
  }
  const { preset: merged, addedCount } = overlayStylePackOntoPreset(basePreset, pack);
  const nextLibrary = {
    ...library,
    items: library.items.map(i => (i.id === activeItem.id ? { ...i, preset: merged } : i)),
  };
  await saveLibrary(repository, nextLibrary, snapshot);
  return { presetId: activeItem.id, presetName: merged.name, addedCount };
}

export function planWorkshopCharacterBundleRecords(
  records: RecordEntity[],
  bundle: WorkshopCharacterBundleDraft,
  avatar: string | undefined,
  options?: { overwriteCharacterId?: string },
): {
  character: Character;
  otherWrites: RecordEntity[];
  savedBookId?: string;
} {
  if (!bundle.character.name.trim()) throw Error('请填写人物名称。');
  const existingTarget = options?.overwriteCharacterId
    ? records.find(
        (r): r is Character =>
          r.kind === 'character' && !r.deletedAt && r.id === options.overwriteCharacterId,
      )
    : undefined;

  let savedBookId: string | undefined;

  if (existingTarget) {
    const otherWrites: RecordEntity[] = [];
    const nextWorldBookIds = [...(existingTarget.worldBookIds ?? [])];

    if (bundle.worldBook?.entries.length) {
      const existingBook = findWritableCharacterWorldBook(records, existingTarget);
      if (existingBook) {
        savedBookId = existingBook.id;
        const existingEntries = records.filter(
          (r): r is WorldEntry =>
            r.kind === 'worldEntry' && !r.deletedAt && r.bookId === existingBook.id && !r.arcCompletionId && !exportOrigin(r),
        );
        const byTitle = new Map(existingEntries.map(e => [e.title.trim(), e]));
        const toAdd: WorkshopWorldBookDraft['entries'] = [];
        for (const item of bundle.worldBook.entries) {
          const match = byTitle.get(item.title.trim());
          if (match) {
            otherWrites.push({
              ...match,
              title: item.title,
              content: item.content,
              category: item.category,
              enabled: item.enabled,
              mode: item.mode,
              keywords: [...item.keywords],
              placement: item.placement,
              depth: item.depth,
              depthRole: item.depth !== undefined ? (item.depthRole ?? 'system') : undefined,
              priority: item.priority,
            });
          } else {
            toAdd.push(item);
          }
        }
        otherWrites.push(...buildWorldBookEntries(existingBook.id, toAdd));
        if (!nextWorldBookIds.includes(existingBook.id)) nextWorldBookIds.push(existingBook.id);
      } else {
        const book: WorldBook = {
          ...stamp('worldBook'),
          kind: 'worldBook',
          title: bundle.worldBook.title.trim() || `${existingTarget.name} · 事实设定集`,
          enabled: true,
          binding: 'manual',
        };
        otherWrites.push(book, ...buildWorldBookEntries(book.id, bundle.worldBook.entries));
        nextWorldBookIds.push(book.id);
        savedBookId = book.id;
      }
    }

    const updated: Character = {
      ...existingTarget,
      ...bundle.character,
      id: existingTarget.id,
      revision: existingTarget.revision,
      name: bundle.character.name.trim(),
      avatar: avatar ?? existingTarget.avatar,
      worldBookIds: [...new Set(nextWorldBookIds)],
      presetId: bundle.character.presetId !== undefined ? bundle.character.presetId : existingTarget.presetId,
      modelProfileId:
        bundle.character.modelProfileId !== undefined
          ? bundle.character.modelProfileId
          : existingTarget.modelProfileId,
      defaultCoreConfig:
        bundle.character.defaultCoreConfig !== undefined
          ? bundle.character.defaultCoreConfig
          : existingTarget.defaultCoreConfig,
    };
    return { character: updated, otherWrites, savedBookId };
  }

  const existingNames = records
    .filter((r): r is Character => r.kind === 'character' && !r.deletedAt)
    .map(r => r.name);
  const characterBase: Character = {
    ...bundle.character,
    avatar,
    ...stamp('character'),
    kind: 'character',
    name: duplicateName(bundle.character.name.trim(), existingNames),
  };
  const embedded = embeddedWorld(characterBase, records);
  const otherWrites: RecordEntity[] = [...embedded.records];
  const extraBookIds: string[] = [];

  if (bundle.worldBook?.entries.length) {
    const book: WorldBook = {
      ...stamp('worldBook'),
      kind: 'worldBook',
      title: bundle.worldBook.title.trim() || `${characterBase.name} · 事实设定集`,
      enabled: true,
      binding: 'manual',
    };
    const entries = buildWorldBookEntries(book.id, bundle.worldBook.entries);
    otherWrites.push(book, ...entries);
    extraBookIds.push(book.id);
    savedBookId = book.id;
  }

  const character: Character = {
    ...characterBase,
    worldBookIds: [...new Set([...embedded.worldBookIds, ...extraBookIds])],
    importNotes: [...new Set([...(bundle.character.importNotes ?? []), ...embedded.notes])],
  };
  return { character, otherWrites, savedBookId };
}

export function planWorkshopMainSessionRecord(
  records: RecordEntity[],
  character: Character,
  title: string,
  background: string,
  options?: { defaultCoreConfig?: CoreConfig },
): {
  character: Character;
  mainSession: Session;
  createdSession?: Session;
} {
  if (!title.trim()) throw Error('请填写会话名称');
  const existingMain = character.mainSessionId
    ? records.find(
        (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === character.mainSessionId,
      )
    : undefined;
  if (existingMain) {
    return { character, mainSession: existingMain };
  }
  const epoch = character.mainSessionId ? (character.mainlineEpoch ?? 0) + 1 : 0;
  const rawCore = character.cardRole !== 'bard' ? (options?.defaultCoreConfig ?? character.defaultCoreConfig) : undefined;
  const inheritedCore = rawCore ? normalizeCoreConfig(rawCore, character.name) : undefined;
  const createdSession: Session = {
    ...stamp('session'),
    kind: 'session',
    characterId: character.id,
    title: title.trim(),
    background,
    conversationType: 'main',
    branchState: 'active',
    autoSummary: true,
    summaryEvery: 20,
    autoMemory: false,
    mainlineEpoch: epoch,
    ...(inheritedCore ? { characterStateConfig: inheritedCore, characterState: createInitialState(inheritedCore) } : {}),
  };
  const updatedCharacter: Character = {
    ...character,
    mainSessionId: createdSession.id,
    mainlineEpoch: epoch,
    memoryPolicyVersion: 2,
  };
  return {
    character: updatedCharacter,
    mainSession: createdSession,
    createdSession,
  };
}

export async function importWorkshopCharacterBundle(
  _workspace: Workspace,
  repository: Repository,
  bundle: WorkshopCharacterBundleDraft,
  options?: { overwriteCharacterId?: string },
): Promise<{ character: Character; worldBook?: { book: WorldBook; entries: WorldEntry[] } }> {
  if (!bundle.character.name.trim()) throw Error('请填写人物名称。');
  const avatar = isDataImageUri(bundle.character.avatar)
    ? await storeDataUrlAsBlob(repository, bundle.character.avatar)
    : bundle.character.avatar;

  let savedCharId = '';
  let savedBookId: string | undefined;

  await repository.command(records => {
    const planned = planWorkshopCharacterBundleRecords(records, bundle, avatar, options);
    savedCharId = planned.character.id;
    savedBookId = planned.savedBookId;
    return [planned.character, ...planned.otherWrites];
  });

  const committed = await repository.list();
  const character = committed.find((r): r is Character => r.kind === 'character' && r.id === savedCharId);
  if (!character) throw Error('人物卡联合导入未生效，请刷新后重试。');
  if (!savedBookId) return { character };
  const book = committed.find((r): r is WorldBook => r.kind === 'worldBook' && r.id === savedBookId);
  const entries = committed.filter((r): r is WorldEntry => r.kind === 'worldEntry' && r.bookId === savedBookId && !r.deletedAt);
  if (!book) throw Error('绑定事实世界书导入未生效，请刷新后重试。');
  return { character, worldBook: { book, entries } };
}

export interface ImportedWorkshopV2Result {
  character: Character;
  worldBook?: { book: WorldBook; entries: WorldEntry[] };
  mainSession?: Session;
  styleOverlayResult?: { presetId: string; presetName: string; addedCount: number };
  psychologyAppliedToSessionId?: string;
  libraryItems: WorkshopLibraryItem[];
}

export function buildBridgedDraftsFromPackage(pkg: CompiledWorkshopV2Package) {
  const charBundle = bridgeBundleToCharacterDraft(pkg.bundle);
  const worldBook = bridgeLoreFactsToWorldBook(pkg.bundle);
  const psychologyJson = bridgeFsmToPsychologyJson(pkg.fsm, pkg.bundle.name);
  const stylePack = bridgeStylePackToWorkshopStylePack(pkg.style);
  return {
    charBundle,
    worldBook,
    psychologyJson,
    stylePack,
  };
}

function buildWorkshopV2LibraryEntries(
  pkg: CompiledWorkshopV2Package,
  bridged: ReturnType<typeof buildBridgedDraftsFromPackage>,
  overwriteByName: boolean,
): WorkshopLibraryBatchEntry[] {
  const entries: WorkshopLibraryBatchEntry[] = [
    {
      kind: 'character',
      name: `${pkg.bundle.name} · 标准包`,
      overwriteByName,
      payloadJson: JSON.stringify(
        {
          character: bridged.charBundle.character,
          ...(bridged.charBundle.worldBook ? { worldbook: bridged.charBundle.worldBook } : {}),
          specV2Bundle: pkg.bundle,
        },
        null,
        2,
      ),
    },
  ];
  if (bridged.worldBook) {
    entries.push({
      kind: 'worldbook',
      name: bridged.worldBook.title,
      overwriteByName,
      payloadJson: JSON.stringify(bridged.worldBook, null, 2),
    });
  }
  entries.push(
    {
      kind: 'psychology',
      name: `${pkg.bundle.name} · 心理矩阵`,
      overwriteByName,
      payloadJson: JSON.stringify(bridged.psychologyJson, null, 2),
    },
    {
      kind: 'preset',
      name: bridged.stylePack.name,
      overwriteByName,
      payloadJson: JSON.stringify(
        {
          ...bridged.stylePack,
          specV2StylePack: pkg.style,
        },
        null,
        2,
      ),
    },
  );
  return entries;
}

/** 将标准向导编译产物无损转换为 4 类资产并原子存入工坊资料库 */
export async function saveCompiledWorkshopV2ToLibrary(
  repository: Repository,
  pkg: CompiledWorkshopV2Package,
  options?: { overwriteByName?: boolean },
): Promise<WorkshopLibraryItem[]> {
  const bridged = buildBridgedDraftsFromPackage(pkg);
  const overwriteByName = options?.overwriteByName ?? false;
  return saveWorkshopLibraryBatch(repository, buildWorkshopV2LibraryEntries(pkg, bridged, overwriteByName));
}

/** 一键原子打包入库：在同一事务中创建/更新角色卡 + 绑定纯事实世界书 + 专属独立预设 + 默认心理矩阵 + 主线对话 + 写入工坊资料库 */
export async function importCompiledWorkshopV2Package(
  _workspace: Workspace,
  repository: Repository,
  pkg: CompiledWorkshopV2Package,
  options: {
    targetSessionId?: string;
    createMainSession?: boolean;
    overlayPreset?: boolean;
    saveToLibrary?: boolean;
    overwriteCharacterId?: string;
    overwriteLibrary?: boolean;
  } = {},
): Promise<ImportedWorkshopV2Result> {
  if (pkg.errors.length > 0) {
    throw Error(`尚有 ${pkg.errors.length} 项门禁校验未通过，请先修复后再打包入库。`);
  }
  const bridged = buildBridgedDraftsFromPackage(pkg);
  if (!bridged.charBundle.character.name.trim()) {
    throw Error('请填写人物名称。');
  }

  // Parse default psychology core config up front so it binds directly to the Character Card
  const psychChecked = validateWorkshopAsset('psychology', bridged.psychologyJson, {
    characterName: bridged.charBundle.character.name,
  });
  const defaultCoreConfig =
    psychChecked.ok && psychChecked.normalized
      ? (psychChecked.normalized as { coreConfig: CoreConfig }).coreConfig
      : undefined;

  const avatar = isDataImageUri(bridged.charBundle.character.avatar)
    ? await storeDataUrlAsBlob(repository, bridged.charBundle.character.avatar)
    : bridged.charBundle.character.avatar;

  const shouldOverlayPreset = options.overlayPreset !== false;
  const shouldSaveLibrary = options.saveToLibrary !== false;
  const overwriteLibrary = options.overwriteLibrary ?? Boolean(options.overwriteCharacterId);

  const libraryEntries = shouldSaveLibrary
    ? buildWorkshopV2LibraryEntries(pkg, bridged, overwriteLibrary)
    : [];
  if (shouldSaveLibrary) {
    // Validate all library assets before opening the atomic transaction.
    prepareWorkshopLibraryBatch([], libraryEntries);
  }

  const presetEditor = shouldOverlayPreset ? await loadLibraryEditor(repository) : undefined;
  const libraryState = shouldSaveLibrary
    ? await repository.settingState<unknown>(WORKSHOP_LIBRARY_KEY)
    : undefined;

  const guards: { key: string; revision: string | undefined; message?: string }[] = [];
  if (presetEditor) {
    for (const guard of presetEditor.snapshot.guards) {
      guards.push({
        ...guard,
        message: '预设库已在其他窗口更新，本次打包入库已取消，请重试。',
      });
    }
  }
  if (libraryState) {
    guards.push({
      key: WORKSHOP_LIBRARY_KEY,
      revision: libraryState.revision,
      message: '工坊资料库已在其他窗口更新，本次打包入库已取消，请重试。',
    });
  }

  let savedCharId = '';
  let savedBookId: string | undefined;
  let mainSessionId: string | undefined;
  let styleOverlayResult: { presetId: string; presetName: string; addedCount: number } | undefined;
  let psychologyAppliedToSessionId: string | undefined;
  let libraryItems: WorkshopLibraryItem[] = [];
  let nextPresetLibrary: PresetLibrary | undefined;
  let nextWorkshopLibrary: WorkshopLibraryItem[] | undefined;

  await repository.command(
    records => {
      const plannedBundle = planWorkshopCharacterBundleRecords(
        records,
        {
          ...bridged.charBundle,
          character: {
            ...bridged.charBundle.character,
            cardRole: 'standard',
            ...(defaultCoreConfig ? { defaultCoreConfig } : {}),
          },
        },
        avatar,
        { overwriteCharacterId: options.overwriteCharacterId },
      );

      let charRecord = plannedBundle.character;
      savedCharId = charRecord.id;
      savedBookId = plannedBundle.savedBookId;
      const writes: RecordEntity[] = [...plannedBundle.otherWrites];

      if (presetEditor) {
        const plannedPreset = planBoundPresetForCharacter(
          presetEditor.library,
          charRecord.name,
          bridged.stylePack,
          {
            presetName: `${charRecord.name} · 专属预设`,
            overwritePresetId: charRecord.presetId ?? undefined,
          },
        );
        nextPresetLibrary = plannedPreset.nextLibrary;
        styleOverlayResult = plannedPreset.presetResult;
        charRecord = {
          ...charRecord,
          presetId: plannedPreset.presetResult.presetId,
        };
      }

      if (!options.targetSessionId && options.createMainSession !== false) {
        const plannedMain = planWorkshopMainSessionRecord(
          records,
          charRecord,
          `${charRecord.name} · 主线`,
          charRecord.scenario || '',
          { defaultCoreConfig },
        );
        charRecord = plannedMain.character;
        mainSessionId = plannedMain.mainSession.id;
        if (defaultCoreConfig) {
          const appliedSession = applySessionCoreToRecord(
            [...records, charRecord],
            plannedMain.mainSession,
            defaultCoreConfig,
            undefined,
            { disableLegacyPsychology: true, actorName: charRecord.name },
          );
          writes.push(appliedSession);
          psychologyAppliedToSessionId = appliedSession.id;
        } else if (plannedMain.createdSession) {
          writes.push(plannedMain.createdSession);
        }
      } else if (options.targetSessionId && defaultCoreConfig) {
        const liveTarget = records.find(
          (r): r is Session => r.kind === 'session' && !r.deletedAt && r.id === options.targetSessionId,
        );
        if (!liveTarget) {
          throw Error('目标会话已不存在，本次打包入库已回滚。');
        }
        const appliedTarget = applySessionCoreToRecord(
          records,
          liveTarget,
          defaultCoreConfig,
          undefined,
          { disableLegacyPsychology: true, actorName: charRecord.name },
        );
        writes.push(appliedTarget);
        psychologyAppliedToSessionId = appliedTarget.id;
      }

      if (shouldSaveLibrary && libraryState) {
        const plannedLib = prepareWorkshopLibraryBatch(libraryState.value, libraryEntries);
        nextWorkshopLibrary = plannedLib.nextLibrary;
        libraryItems = plannedLib.savedItems;
      }

      return [charRecord, ...writes];
    },
    {
      guards,
      writes: () => ({
        ...(nextPresetLibrary ? { presetLibrary: nextPresetLibrary } : {}),
        ...(nextWorkshopLibrary ? { [WORKSHOP_LIBRARY_KEY]: nextWorkshopLibrary } : {}),
      }),
    },
  );

  const committed = await repository.list();
  const character = committed.find((r): r is Character => r.kind === 'character' && r.id === savedCharId);
  if (!character) throw Error('标准包打包入库未生效，请刷新后重试。');

  const book = savedBookId
    ? committed.find((r): r is WorldBook => r.kind === 'worldBook' && r.id === savedBookId)
    : undefined;
  const entries = savedBookId
    ? committed.filter((r): r is WorldEntry => r.kind === 'worldEntry' && r.bookId === savedBookId && !r.deletedAt)
    : [];
  const mainSession = mainSessionId
    ? committed.find((r): r is Session => r.kind === 'session' && r.id === mainSessionId && !r.deletedAt)
    : undefined;

  return {
    character,
    ...(book ? { worldBook: { book, entries } } : {}),
    ...(mainSession ? { mainSession } : {}),
    styleOverlayResult,
    psychologyAppliedToSessionId,
    libraryItems,
  };
}
