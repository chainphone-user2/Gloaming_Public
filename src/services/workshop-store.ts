import { newId } from '../core/id';
import {
  WORKSHOP_ASSET_META,
  validateWorkshopAsset,
  validateWorkshopCharacterBundle,
  validateWorkshopStylePack,
  type WorkshopAssetKind,
  type WorkshopStylePackDraft,
} from '../core/workshop';
import type { Repository } from '../data/repository';

export const WORKSHOP_SCRATCHPAD_KEY = 'workshopScratchpad';
export const WORKSHOP_LIBRARY_KEY = 'workshopLibrary';
export const WORKSHOP_CHAR_DRAFT_KEY = 'workshopCharacterDraft';

export interface WorkshopScratchpad {
  version: 1;
  content: string;
  updatedAt: string;
}

export interface WorkshopNoteItem {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkshopNotebook {
  version: 2;
  activeNoteId: string;
  notes: WorkshopNoteItem[];
}

export interface WorkshopCharacterDraftState {
  version: 1;
  content: string;
  finalized: boolean;
  updatedAt: string;
}

export interface WorkshopLibraryItem {
  id: string;
  kind: WorkshopAssetKind;
  name: string;
  description?: string;
  summary: string;
  payloadJson: string;
  createdAt: string;
  updatedAt: string;
}

const VALID_KINDS = new Set<WorkshopAssetKind>(['character', 'worldbook', 'psychology', 'preset']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function inferNoteTitle(content: string, index: number): string {
  const firstLine = content
    .split(/\r?\n/)
    .map(l => l.trim())
    .find(Boolean);
  if (firstLine) {
    return firstLine.length > 24 ? `${firstLine.slice(0, 24)}…` : firstLine;
  }
  return `标签 ${index}`;
}

function normalizeNotebook(raw: unknown): WorkshopNotebook {
  if (isRecord(raw) && raw.version === 2 && Array.isArray(raw.notes)) {
    const notes: WorkshopNoteItem[] = [];
    for (const entry of raw.notes) {
      if (!isRecord(entry)) continue;
      const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : newId();
      const content = typeof entry.content === 'string' ? entry.content : '';
      const rawTitle = typeof entry.title === 'string' ? entry.title : undefined;
      const createdAt = typeof entry.createdAt === 'string' ? entry.createdAt : '';
      const updatedAt = typeof entry.updatedAt === 'string' ? entry.updatedAt : createdAt;
      notes.push({
        id,
        title: rawTitle !== undefined ? rawTitle : inferNoteTitle(content, notes.length + 1),
        content,
        createdAt,
        updatedAt,
      });
    }
    if (notes.length > 0) {
      const rawActive = typeof raw.activeNoteId === 'string' ? raw.activeNoteId : '';
      const activeNoteId = notes.some(n => n.id === rawActive) ? rawActive : notes[0].id;
      return { version: 2, activeNoteId, notes };
    }
  }
  // Lossless migration from v1 single scratchpad or raw string
  if (typeof raw === 'string') {
    const note: WorkshopNoteItem = {
      id: 'default-note',
      title: inferNoteTitle(raw, 1),
      content: raw,
      createdAt: '',
      updatedAt: '',
    };
    return { version: 2, activeNoteId: note.id, notes: [note] };
  }
  if (isRecord(raw) && typeof raw.content === 'string') {
    const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : '';
    const note: WorkshopNoteItem = {
      id: 'default-note',
      title: inferNoteTitle(raw.content, 1),
      content: raw.content,
      createdAt: updatedAt,
      updatedAt,
    };
    return { version: 2, activeNoteId: note.id, notes: [note] };
  }
  const blank: WorkshopNoteItem = {
    id: 'default-note',
    title: '标签 1',
    content: '',
    createdAt: '',
    updatedAt: '',
  };
  return { version: 2, activeNoteId: blank.id, notes: [blank] };
}

function activeNoteFromNotebook(nb: WorkshopNotebook): WorkshopNoteItem {
  return nb.notes.find(n => n.id === nb.activeNoteId) ?? nb.notes[0];
}

function normalizeCharacterDraft(raw: unknown): WorkshopCharacterDraftState | null {
  if (!isRecord(raw) || typeof raw.content !== 'string') return null;
  return {
    version: 1,
    content: raw.content,
    finalized: Boolean(raw.finalized),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };
}

function normalizeLibraryItems(raw: unknown): WorkshopLibraryItem[] {
  if (!Array.isArray(raw)) return [];
  const items: WorkshopLibraryItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : '';
    const kind = typeof entry.kind === 'string' && VALID_KINDS.has(entry.kind as WorkshopAssetKind)
      ? (entry.kind as WorkshopAssetKind)
      : null;
    const name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : '';
    const payloadJson = typeof entry.payloadJson === 'string' ? entry.payloadJson : '';
    if (!id || !kind || !name || !payloadJson.trim()) continue;
    items.push({
      id,
      kind,
      name,
      ...(typeof entry.description === 'string' && entry.description.trim()
        ? { description: entry.description.trim() }
        : {}),
      summary: typeof entry.summary === 'string' && entry.summary.trim() ? entry.summary.trim() : name,
      payloadJson,
      createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : '',
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
    });
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));
}

async function commitSettingWithCasRetry<T>(
  repository: Repository,
  key: string,
  computeNext: (currentValue: unknown) => T,
): Promise<T> {
  let attempts = 0;
  while (true) {
    const state = await repository.settingState<unknown>(key);
    const next = computeNext(state.value);
    try {
      await repository.settingsBatch({ [key]: next }, {}, [{ key, revision: state.revision }]);
      return next;
    } catch (err) {
      attempts++;
      const msg = err instanceof Error ? err.message : String(err);
      if (attempts < 3 && /其他窗口|冲突|revision/i.test(msg)) {
        continue;
      }
      throw err;
    }
  }
}

const scratchpadWriteQueue = new WeakMap<Repository, Promise<void>>();
const charDraftWriteQueue = new WeakMap<Repository, Promise<void>>();

function enqueueRepoWrite<T>(
  map: WeakMap<Repository, Promise<void>>,
  repository: Repository,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = map.get(repository) ?? Promise.resolve();
  const task = prev.catch(() => {}).then(fn);
  const tail = task.then(() => undefined, () => undefined);
  map.set(repository, tail);
  void tail.finally(() => {
    if (map.get(repository) === tail) {
      map.delete(repository);
    }
  });
  return task;
}

export async function loadWorkshopNotebook(repository: Repository): Promise<WorkshopNotebook> {
  const raw = await repository.setting<unknown>(WORKSHOP_SCRATCHPAD_KEY);
  return normalizeNotebook(raw);
}

export function saveWorkshopNotebookNote(
  repository: Repository,
  noteId: string,
  patch: { title?: string; content: string },
): Promise<WorkshopNotebook> {
  return enqueueRepoWrite(scratchpadWriteQueue, repository, () =>
    commitSettingWithCasRetry(repository, WORKSHOP_SCRATCHPAD_KEY, currentRaw => {
      const nb = normalizeNotebook(currentRaw);
      const now = new Date().toISOString();
      const idx = nb.notes.findIndex(n => n.id === noteId);
      if (idx < 0) {
        const created: WorkshopNoteItem = {
          id: noteId || newId(),
          title: patch.title !== undefined ? patch.title : inferNoteTitle(patch.content, nb.notes.length + 1),
          content: patch.content,
          createdAt: now,
          updatedAt: now,
        };
        return {
          version: 2 as const,
          activeNoteId: created.id,
          notes: [created, ...nb.notes],
        };
      }
      const existing = nb.notes[idx];
      const nextTitle = patch.title !== undefined
        ? patch.title
        : existing.title;
      const updated: WorkshopNoteItem = {
        ...existing,
        title: nextTitle,
        content: patch.content,
        createdAt: existing.createdAt || now,
        updatedAt: now,
      };
      const nextNotes = nb.notes.map((n, i) => (i === idx ? updated : n));
      return {
        version: 2 as const,
        activeNoteId: updated.id,
        notes: nextNotes,
      };
    }),
  );
}

export function createWorkshopNotebookNote(
  repository: Repository,
  initial: { title?: string; content?: string } = {},
): Promise<{ notebook: WorkshopNotebook; created: WorkshopNoteItem }> {
  return enqueueRepoWrite(scratchpadWriteQueue, repository, async () => {
    let created: WorkshopNoteItem | undefined;
    const notebook = await commitSettingWithCasRetry(repository, WORKSHOP_SCRATCHPAD_KEY, currentRaw => {
      const nb = normalizeNotebook(currentRaw);
      const now = new Date().toISOString();
      const content = initial.content ?? '';
      const nextItem: WorkshopNoteItem = {
        id: newId(),
        title: initial.title?.trim() || `标签 ${nb.notes.length + 1}`,
        content,
        createdAt: now,
        updatedAt: now,
      };
      created = nextItem;
      return {
        version: 2 as const,
        activeNoteId: nextItem.id,
        notes: [nextItem, ...nb.notes],
      };
    });
    return { notebook, created: created! };
  });
}

export function selectWorkshopNotebookNote(
  repository: Repository,
  noteId: string,
): Promise<WorkshopNotebook> {
  return enqueueRepoWrite(scratchpadWriteQueue, repository, () =>
    commitSettingWithCasRetry(repository, WORKSHOP_SCRATCHPAD_KEY, currentRaw => {
      const nb = normalizeNotebook(currentRaw);
      if (!nb.notes.some(n => n.id === noteId)) return nb;
      return { ...nb, activeNoteId: noteId };
    }),
  );
}

export function deleteWorkshopNotebookNote(
  repository: Repository,
  noteId: string,
): Promise<WorkshopNotebook> {
  return enqueueRepoWrite(scratchpadWriteQueue, repository, () =>
    commitSettingWithCasRetry(repository, WORKSHOP_SCRATCHPAD_KEY, currentRaw => {
      const nb = normalizeNotebook(currentRaw);
      const remaining = nb.notes.filter(n => n.id !== noteId);
      if (remaining.length === 0) {
        const now = new Date().toISOString();
        const blank: WorkshopNoteItem = {
          id: newId(),
          title: '标签 1',
          content: '',
          createdAt: now,
          updatedAt: now,
        };
        return { version: 2 as const, activeNoteId: blank.id, notes: [blank] };
      }
      const nextActive = remaining.some(n => n.id === nb.activeNoteId) ? nb.activeNoteId : remaining[0].id;
      return { version: 2 as const, activeNoteId: nextActive, notes: remaining };
    }),
  );
}

export async function loadWorkshopScratchpad(repository: Repository): Promise<WorkshopScratchpad> {
  const nb = await loadWorkshopNotebook(repository);
  const active = activeNoteFromNotebook(nb);
  return {
    version: 1,
    content: active.content,
    updatedAt: active.updatedAt,
  };
}

export function saveWorkshopScratchpad(
  repository: Repository,
  content: string,
): Promise<WorkshopScratchpad> {
  return enqueueRepoWrite(scratchpadWriteQueue, repository, async () => {
    const nb = await commitSettingWithCasRetry(repository, WORKSHOP_SCRATCHPAD_KEY, currentRaw => {
      const current = normalizeNotebook(currentRaw);
      const now = new Date().toISOString();
      const activeId = current.activeNoteId;
      const idx = current.notes.findIndex(n => n.id === activeId);
      const targetIdx = idx >= 0 ? idx : 0;
      const existing = current.notes[targetIdx];
      const updated: WorkshopNoteItem = {
        ...existing,
        title: existing.title && !/^标签 \d+$/.test(existing.title)
          ? existing.title
          : inferNoteTitle(content, targetIdx + 1),
        content,
        createdAt: existing.createdAt || now,
        updatedAt: now,
      };
      return {
        version: 2 as const,
        activeNoteId: updated.id,
        notes: current.notes.map((n, i) => (i === targetIdx ? updated : n)),
      };
    });
    const active = activeNoteFromNotebook(nb);
    return {
      version: 1 as const,
      content: active.content,
      updatedAt: active.updatedAt,
    };
  });
}

export async function loadWorkshopCharacterDraft(
  repository: Repository,
): Promise<WorkshopCharacterDraftState | null> {
  const raw = await repository.setting<unknown>(WORKSHOP_CHAR_DRAFT_KEY);
  return normalizeCharacterDraft(raw);
}

export function saveWorkshopCharacterDraft(
  repository: Repository,
  input: { content: string; finalized: boolean },
): Promise<WorkshopCharacterDraftState> {
  return enqueueRepoWrite(charDraftWriteQueue, repository, () =>
    commitSettingWithCasRetry(repository, WORKSHOP_CHAR_DRAFT_KEY, () => ({
      version: 1 as const,
      content: input.content,
      finalized: input.finalized,
      updatedAt: new Date().toISOString(),
    })),
  );
}

export function clearWorkshopCharacterDraft(repository: Repository): Promise<void> {
  return enqueueRepoWrite(charDraftWriteQueue, repository, async () => {
    await commitSettingWithCasRetry(repository, WORKSHOP_CHAR_DRAFT_KEY, () => null);
  });
}

function inferLibraryAssetName(
  kind: WorkshopAssetKind,
  rawJson: string,
  fallback?: string,
  explicitDescription?: string,
): {
  name: string;
  description?: string;
  summary: string;
  prettyJson: string;
} {
  const validation =
    kind === 'character'
      ? validateWorkshopCharacterBundle(rawJson)
      : validateWorkshopAsset(kind, rawJson);
  if (!validation.ok || !validation.normalized) {
    throw Error(validation.errors[0] || validation.summary || '资料校验未通过，无法存入工坊资料。');
  }

  let parsed: Record<string, unknown> = {};
  try {
    const obj = JSON.parse(rawJson);
    if (isRecord(obj)) parsed = obj;
  } catch {
    throw Error('JSON 语法无效，无法存入工坊资料。');
  }

  let inferredName = fallback?.trim() || '';
  const hasExplicitDesc = explicitDescription !== undefined;
  const normalizedExplicitDesc = hasExplicitDesc ? explicitDescription.trim() || undefined : undefined;
  let inferredDesc: string | undefined;

  if (kind === 'character') {
    const bundle = validation.normalized as import('../core/workshop').WorkshopCharacterBundleDraft;
    inferredName = inferredName || bundle.character.name;
    inferredDesc = hasExplicitDesc
      ? normalizedExplicitDesc
      : bundle.character.description.trim().slice(0, 140) || undefined;
    return {
      name: inferredName,
      description: inferredDesc,
      summary: validation.summary,
      prettyJson: JSON.stringify(parsed, null, 2),
    };
  }
  if (kind === 'worldbook') {
    const wb = validation.normalized as import('../core/workshop').WorkshopWorldBookDraft;
    inferredName = inferredName || wb.title;
    return {
      name: inferredName,
      description: normalizedExplicitDesc,
      summary: validation.summary,
      prettyJson: JSON.stringify(parsed, null, 2),
    };
  }
  if (kind === 'psychology') {
    const charId = typeof parsed.characterId === 'string' ? parsed.characterId.trim() : '';
    inferredName = inferredName || (charId && charId !== 'custom_character' ? `${charId} · 心理矩阵` : '工坊心理矩阵');
    return {
      name: inferredName,
      description: normalizedExplicitDesc,
      summary: validation.summary,
      prettyJson: JSON.stringify(parsed, null, 2),
    };
  }
  // preset -> base-less WorkshopStylePackDraft (normalize to clean base-less JSON with synced name & description)
  const pack = validation.normalized as WorkshopStylePackDraft;
  inferredName = inferredName || pack.name;
  inferredDesc = hasExplicitDesc ? normalizedExplicitDesc : pack.description;
  const cleanPackJson = JSON.stringify(
    {
      name: inferredName,
      ...(inferredDesc ? { description: inferredDesc } : {}),
      customBlocks: pack.blocks,
    },
    null,
    2,
  );
  return {
    name: inferredName,
    description: inferredDesc,
    summary: validation.summary,
    prettyJson: cleanPackJson,
  };
}

export async function loadWorkshopLibrary(repository: Repository): Promise<WorkshopLibraryItem[]> {
  const raw = await repository.setting<unknown>(WORKSHOP_LIBRARY_KEY);
  return normalizeLibraryItems(raw);
}

export interface WorkshopLibraryDuplicateMatch {
  item: WorkshopLibraryItem;
  reason: 'same_name' | 'same_content';
  resolvedName: string;
}

export async function findWorkshopLibraryDuplicate(
  repository: Repository,
  input: {
    kind: WorkshopAssetKind;
    payloadJson: string;
    name?: string;
    description?: string;
    excludeId?: string;
  },
): Promise<WorkshopLibraryDuplicateMatch | null> {
  const existing = await loadWorkshopLibrary(repository);
  const resolved = inferLibraryAssetName(input.kind, input.payloadJson, input.name, input.description);
  const targetName = (input.name?.trim() || resolved.name).trim();
  const normalizedTargetName = targetName.toLowerCase();
  const normalizedPayload = resolved.prettyJson.trim();

  for (const item of existing) {
    if (item.kind !== input.kind) continue;
    if (input.excludeId && item.id === input.excludeId) continue;
    if (item.payloadJson.trim() === normalizedPayload) {
      return { item, reason: 'same_content', resolvedName: targetName };
    }
    if (item.name.trim().toLowerCase() === normalizedTargetName) {
      return { item, reason: 'same_name', resolvedName: targetName };
    }
  }
  return null;
}

export interface WorkshopLibraryBatchEntry {
  id?: string;
  kind: WorkshopAssetKind;
  payloadJson: string;
  name?: string;
  description?: string;
  overwriteByName?: boolean;
}

/** Purely validate and compute the next workshopLibrary state for a batch of items. */
export function prepareWorkshopLibraryBatch(
  currentRaw: unknown,
  entries: readonly WorkshopLibraryBatchEntry[],
  now = new Date().toISOString(),
): { nextLibrary: WorkshopLibraryItem[]; savedItems: WorkshopLibraryItem[] } {
  let working = normalizeLibraryItems(currentRaw);
  const savedItems: WorkshopLibraryItem[] = [];

  for (const input of entries) {
    const resolved = inferLibraryAssetName(input.kind, input.payloadJson, input.name, input.description);
    const targetName = input.name?.trim() || resolved.name;
    const match = input.id
      ? working.find(item => item.id === input.id)
      : input.overwriteByName
        ? working.find(
            item =>
              item.kind === input.kind &&
              (item.name.trim().toLowerCase() === targetName.toLowerCase() ||
                item.payloadJson.trim() === resolved.prettyJson.trim()),
          )
        : undefined;
    const finalDesc =
      input.description !== undefined ? input.description.trim() || undefined : resolved.description;
    const item: WorkshopLibraryItem = {
      id: match?.id ?? newId(),
      kind: input.kind,
      name: targetName,
      ...(finalDesc ? { description: finalDesc } : {}),
      summary: resolved.summary,
      payloadJson: resolved.prettyJson,
      createdAt: match?.createdAt || now,
      updatedAt: now,
    };
    savedItems.push(item);
    working = [item, ...working.filter(x => x.id !== item.id)];
  }

  return { nextLibrary: working, savedItems };
}

export async function saveWorkshopLibraryBatch(
  repository: Repository,
  entries: readonly WorkshopLibraryBatchEntry[],
): Promise<WorkshopLibraryItem[]> {
  if (entries.length === 0) return [];
  // Validate all entries up front before touching IndexedDB.
  prepareWorkshopLibraryBatch([], entries);
  let savedItems: WorkshopLibraryItem[] = [];
  await commitSettingWithCasRetry(repository, WORKSHOP_LIBRARY_KEY, currentRaw => {
    const planned = prepareWorkshopLibraryBatch(currentRaw, entries);
    savedItems = planned.savedItems;
    return planned.nextLibrary;
  });
  return savedItems;
}

export async function saveWorkshopLibraryItem(
  repository: Repository,
  input: WorkshopLibraryBatchEntry,
): Promise<WorkshopLibraryItem> {
  const saved = await saveWorkshopLibraryBatch(repository, [input]);
  if (!saved[0]) throw Error('工坊资料写入失败，请重试。');
  return saved[0];
}

export async function updateWorkshopLibraryItem(
  repository: Repository,
  id: string,
  patch: { name?: string; description?: string; payloadJson: string },
): Promise<WorkshopLibraryItem> {
  const current = await loadWorkshopLibrary(repository);
  const existing = current.find(item => item.id === id);
  if (!existing) throw Error('待编辑的工坊资料不存在或已被删除。');
  return saveWorkshopLibraryItem(repository, {
    id: existing.id,
    kind: existing.kind,
    payloadJson: patch.payloadJson,
    name: patch.name?.trim() || existing.name,
    description: patch.description,
  });
}

export async function deleteWorkshopLibraryItem(
  repository: Repository,
  id: string,
): Promise<void> {
  await commitSettingWithCasRetry(repository, WORKSHOP_LIBRARY_KEY, currentRaw => {
    const existing = normalizeLibraryItems(currentRaw);
    return existing.filter(item => item.id !== id);
  });
}

export async function listWorkshopStylePacks(
  repository: Repository,
): Promise<Array<{ item: WorkshopLibraryItem; pack: WorkshopStylePackDraft }>> {
  const items = await loadWorkshopLibrary(repository);
  const packs: Array<{ item: WorkshopLibraryItem; pack: WorkshopStylePackDraft }> = [];
  for (const item of items) {
    if (item.kind !== 'preset') continue;
    const res = validateWorkshopStylePack(item.payloadJson);
    if (res.ok && res.normalized) {
      packs.push({
        item,
        pack: {
          ...res.normalized,
          name: item.name || res.normalized.name,
          description: item.description !== undefined ? item.description : res.normalized.description,
        },
      });
    }
  }
  return packs;
}

export function buildWorkshopExportFilename(item: Pick<WorkshopLibraryItem, 'name' | 'kind'>): string {
  const safeName = (item.name || WORKSHOP_ASSET_META[item.kind].label).replace(/[<>:"/\\|?*]/g, '_').trim();
  return `${safeName}_${WORKSHOP_ASSET_META[item.kind].label}.json`;
}
