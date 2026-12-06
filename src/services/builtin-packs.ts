import { newId } from '../core/id';
import { buildBareBardBasePreset, buildModularPreset } from '../core/modular-preset';
import {
  stamp,
  type Character,
  type Persona,
  type RecordEntity,
  type Session,
  type WorldBook,
  type WorldEntry,
} from '../core/models';
import { validateWorkshopAsset } from '../core/workshop';
import type { Repository } from '../data/repository';
import type { CoreConfig, CoreTemplate } from '../psychology-core';
import { loadLibraryEditor, type PresetLibrary } from './preset';
import { applySessionCoreToRecord, USER_CORE_TEMPLATES_KEY } from './psychology/core-adapter';
import {
  planBoundPresetForCharacter,
  planWorkshopCharacterBundleRecords,
  planWorkshopMainSessionRecord,
} from './workshop';
import {
  prepareWorkshopLibraryBatch,
  WORKSHOP_LIBRARY_KEY,
  type WorkshopLibraryItem,
} from './workshop-store';
import {
  buildBuiltinWorkshopLibraryEntries,
  BUILTIN_CHARACTER_PACKS,
  BUILTIN_PERSONAS,
  MATHILDE_PERSONA,
  type BuiltinCharacterPackDefinition,
  type BuiltinPackId,
  type BuiltinPersonaDefinition,
  type BuiltinPersonaId,
} from './builtin-packs-data';

export {
  buildBuiltinWorkshopLibraryEntries,
  BUILTIN_CHARACTER_PACKS,
  BUILTIN_PERSONAS,
  MATHILDE_PERSONA,
  type BuiltinCharacterPackDefinition,
  type BuiltinPackId,
  type BuiltinPersonaDefinition,
  type BuiltinPersonaId,
};

export const BUILTIN_PACKS_SEEDED_KEY = 'builtinCharacterPacksSeeded';

const BUILTIN_WORKSHOP_LIBRARY_KEY = 'builtin:workshop_library' as const;
const BUILTIN_WORKSHOP_LIBRARY_VERSION = 1;

export type BuiltinSeedKey = BuiltinPackId | BuiltinPersonaId | typeof BUILTIN_WORKSHOP_LIBRARY_KEY;

export interface BuiltinPackSeedStamp {
  version: number;
  seededAt: string;
}

export type BuiltinPackSeedMap = Partial<Record<BuiltinSeedKey, BuiltinPackSeedStamp>>;

export interface BuiltinPackInstallResult {
  installed: string[];
  installedPersonas: string[];
  installedLibraryCount: number;
  updatedBindings: string[];
  skipped: string[];
  presetLibraryChanged: boolean;
  concurrentlySeeded?: boolean;
}

export interface BuiltinPackRestoreResult {
  restored: string[];
  restoredPersonas: string[];
  restoredLibraryCount: number;
  updatedBindings: string[];
  skipped: string[];
  presetLibraryChanged: boolean;
}

const VALID_SEED_KEYS = new Set<string>([
  'builtin:julien_sorel',
  'builtin:tolkien_bard',
  'builtin:mathilde_de_la_mole',
  BUILTIN_WORKSHOP_LIBRARY_KEY,
]);

function asSeedMap(value: unknown): BuiltinPackSeedMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: BuiltinPackSeedMap = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (
      VALID_SEED_KEYS.has(key) &&
      entry &&
      typeof entry === 'object' &&
      typeof (entry as { version?: unknown }).version === 'number'
    ) {
      out[key as BuiltinSeedKey] = {
        version: (entry as { version: number }).version,
        seededAt:
          typeof (entry as { seededAt?: unknown }).seededAt === 'string'
            ? (entry as { seededAt: string }).seededAt
            : new Date().toISOString(),
      };
    }
  }
  return out;
}

function asCoreTemplates(value: unknown): CoreTemplate[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is CoreTemplate =>
      Boolean(item && typeof item === 'object' && typeof (item as CoreTemplate).id === 'string' && typeof (item as CoreTemplate).name === 'string'),
  );
}

function asWorkshopLibraryItems(value: unknown): WorkshopLibraryItem[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is WorkshopLibraryItem =>
      Boolean(item && typeof item === 'object' && typeof (item as WorkshopLibraryItem).kind === 'string' && typeof (item as WorkshopLibraryItem).name === 'string'),
  );
}

function findMatchingActiveCharacter(
  records: RecordEntity[],
  pack: BuiltinCharacterPackDefinition,
): Character | undefined {
  return records.find((r): r is Character => {
    if (r.kind !== 'character' || r.deletedAt) return false;
    const sourcePackId = (r.sourceData as { builtinPackId?: unknown } | undefined)?.builtinPackId;
    if (sourcePackId === pack.id) return true;
    return r.name.trim() === pack.name.trim();
  });
}

function findMatchingActivePersona(
  records: RecordEntity[],
  personaDef: BuiltinPersonaDefinition,
): Persona | undefined {
  return records.find(
    (r): r is Persona =>
      r.kind === 'persona' && !r.deletedAt && r.name.trim() === personaDef.name.trim(),
  );
}

function hasActivePersona(records: RecordEntity[], personaId: string | null | undefined): boolean {
  if (!personaId) return false;
  return records.some(r => r.kind === 'persona' && !r.deletedAt && r.id === personaId);
}

function hasAnyActiveWorldBook(records: RecordEntity[], bookIds: string[] | undefined): boolean {
  if (!bookIds?.length) return false;
  const idSet = new Set(bookIds);
  return records.some(r => r.kind === 'worldBook' && !r.deletedAt && idSet.has(r.id));
}

function findReusableOrphanWorldBook(
  records: RecordEntity[],
  title: string,
): WorldBook | undefined {
  const normalizedTitle = title.trim();
  if (!normalizedTitle) return undefined;
  const boundBookIds = new Set<string>();
  for (const r of records) {
    if (r.kind === 'character' && !r.deletedAt) {
      for (const id of r.worldBookIds ?? []) boundBookIds.add(id);
    }
  }
  return records.find(
    (r): r is WorldBook =>
      r.kind === 'worldBook' &&
      !r.deletedAt &&
      r.title.trim() === normalizedTitle &&
      !boundBookIds.has(r.id),
  );
}

function resolvePackCoreConfig(pack: BuiltinCharacterPackDefinition): CoreConfig | undefined {
  if (!pack.psychologyV31) return undefined;
  const checked = validateWorkshopAsset('psychology', pack.psychologyV31, {
    characterName: pack.name,
  });
  if (!checked.ok || !checked.normalized) {
    throw Error(`内置人物卡「${pack.name}」心理矩阵校验失败：${checked.errors.join('；')}`);
  }
  return (checked.normalized as { coreConfig: CoreConfig }).coreConfig;
}

function ensurePackCoreTemplate(
  templates: CoreTemplate[],
  pack: BuiltinCharacterPackDefinition,
  coreConfig: CoreConfig | undefined,
): { templates: CoreTemplate[]; templateId?: string; changed: boolean } {
  if (!coreConfig || !pack.coreTemplateName) {
    return { templates, changed: false };
  }
  const existing = templates.find(t => t.name.trim() === pack.coreTemplateName!.trim());
  if (existing) {
    return { templates, templateId: existing.id, changed: false };
  }
  const created: CoreTemplate = {
    id: newId(),
    name: pack.coreTemplateName,
    description: pack.coreTemplateDescription ?? `${pack.name} 心理状态矩阵模板`,
    builtIn: false,
    mode: coreConfig.mode,
    fields: structuredClone(coreConfig.fields),
    ...(coreConfig.flags ? { flags: structuredClone(coreConfig.flags) } : {}),
    rules: structuredClone(coreConfig.rules),
    ...(coreConfig.maxActiveDirectives !== undefined
      ? { maxActiveDirectives: coreConfig.maxActiveDirectives }
      : {}),
    profile: structuredClone(coreConfig.profile),
  };
  return {
    templates: [...templates, created],
    templateId: created.id,
    changed: true,
  };
}

function ensureBookEntriesOnExistingBook(
  records: RecordEntity[],
  book: WorldBook,
  entriesDraft: NonNullable<BuiltinCharacterPackDefinition['worldBook']>['entries'],
): RecordEntity[] {
  const writes: RecordEntity[] = [];
  const existingEntries = records.filter(
    (r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === book.id,
  );
  const existingByTitle = new Map(existingEntries.map(e => [e.title.trim(), e]));
  for (const item of entriesDraft) {
    if (!existingByTitle.has(item.title.trim())) {
      const entry: WorldEntry = {
        ...stamp('worldEntry'),
        kind: 'worldEntry',
        bookId: book.id,
        title: item.title,
        content: item.content,
        category: item.category,
        enabled: item.enabled,
        mode: item.mode,
        keywords: [...item.keywords],
        ...(item.secondaryKeywords?.length ? { secondaryKeywords: [...item.secondaryKeywords] } : {}),
        ...(item.selectiveLogic !== undefined ? { selectiveLogic: item.selectiveLogic } : {}),
        ...(item.scanDepth !== undefined ? { scanDepth: item.scanDepth } : {}),
        ...(item.group ? { group: item.group } : {}),
        placement: item.placement,
        ...(item.depth !== undefined ? { depth: item.depth, depthRole: item.depthRole ?? 'system' } : {}),
        priority: item.priority,
      };
      writes.push(entry);
    }
  }
  if (!book.enabled) {
    writes.push({ ...book, enabled: true });
  }
  return writes;
}

function planSingleBuiltinPackInstall(
  records: RecordEntity[],
  library: PresetLibrary,
  coreTemplates: CoreTemplate[],
  pack: BuiltinCharacterPackDefinition,
  defaultPersona?: Persona,
  analysisDeviceId?: string,
): {
  writes: RecordEntity[];
  nextLibrary: PresetLibrary;
  presetLibraryChanged: boolean;
  nextCoreTemplates: CoreTemplate[];
  coreTemplatesChanged: boolean;
} {
  const defaultCoreConfig = resolvePackCoreConfig(pack);
  const ensuredTemplate = ensurePackCoreTemplate(coreTemplates, pack, defaultCoreConfig);
  const reusableBook = pack.worldBook
    ? findReusableOrphanWorldBook(records, pack.worldBook.title)
    : undefined;

  const plannedBundle = planWorkshopCharacterBundleRecords(
    records,
    {
      character: {
        ...structuredClone(pack.character),
        cardRole: pack.cardRole,
        ...(defaultPersona ? { personaId: defaultPersona.id } : {}),
        ...(defaultCoreConfig ? { defaultCoreConfig } : {}),
        ...(ensuredTemplate.templateId ? { defaultCoreTemplateId: ensuredTemplate.templateId } : {}),
      },
      ...(pack.worldBook && !reusableBook ? { worldBook: structuredClone(pack.worldBook) } : {}),
    },
    undefined,
  );

  let charRecord = plannedBundle.character;
  const writes: RecordEntity[] = [...plannedBundle.otherWrites];

  if (reusableBook && pack.worldBook) {
    writes.push(...ensureBookEntriesOnExistingBook(records, reusableBook, pack.worldBook.entries));
    charRecord = {
      ...charRecord,
      worldBookIds: [...new Set([...(charRecord.worldBookIds ?? []), reusableBook.id])],
    };
  }

  const existingSameNamePreset = library.items.find(
    item => item.preset.name.trim() === pack.presetName.trim(),
  );
  let nextLibrary = library;
  let presetLibraryChanged = false;
  let resolvedPresetId = existingSameNamePreset?.id;
  if (!resolvedPresetId) {
    const basePreset =
      pack.presetBase === 'bare-bard'
        ? buildBareBardBasePreset(pack.presetName)
        : buildModularPreset({}, pack.presetName);
    const plannedPreset = planBoundPresetForCharacter(library, charRecord.name, pack.stylePack, {
      basePreset,
      presetName: pack.presetName,
    });
    nextLibrary = plannedPreset.nextLibrary;
    presetLibraryChanged = true;
    resolvedPresetId = plannedPreset.presetResult.presetId;
  }

  charRecord = {
    ...charRecord,
    cardRole: pack.cardRole,
    presetId: resolvedPresetId,
    ...(defaultPersona ? { personaId: defaultPersona.id } : {}),
    ...(ensuredTemplate.templateId ? { defaultCoreTemplateId: ensuredTemplate.templateId } : {}),
  };

  const plannedMain = planWorkshopMainSessionRecord(
    [...records, charRecord, ...writes],
    charRecord,
    pack.mainSessionTitle,
    charRecord.scenario || '',
    { defaultCoreConfig, analysisDeviceId },
  );
  charRecord = plannedMain.character;

  let mainSession: Session = plannedMain.mainSession;
  if (defaultPersona) {
    mainSession = {
      ...mainSession,
      personaId: defaultPersona.id,
      userName: defaultPersona.name,
      userDescription: defaultPersona.description,
      ...(defaultPersona.avatar ? { userAvatar: defaultPersona.avatar } : {}),
    };
  }

  if (defaultCoreConfig) {
    const appliedSession = applySessionCoreToRecord(
      [...records, charRecord, ...writes],
      mainSession,
      defaultCoreConfig,
      undefined,
      { disableLegacyPsychology: true, actorName: charRecord.name },
    );
    writes.push(appliedSession);
  } else if (plannedMain.createdSession) {
    writes.push(mainSession);
  }

  return {
    writes: [charRecord, ...writes],
    nextLibrary,
    presetLibraryChanged,
    nextCoreTemplates: ensuredTemplate.templates,
    coreTemplatesChanged: ensuredTemplate.changed,
  };
}

function planExistingPackBindingBackfill(
  records: RecordEntity[],
  existingChar: Character,
  library: PresetLibrary,
  coreTemplates: CoreTemplate[],
  pack: BuiltinCharacterPackDefinition,
  defaultPersona?: Persona,
): {
  writes: RecordEntity[];
  nextLibrary: PresetLibrary;
  presetLibraryChanged: boolean;
  nextCoreTemplates: CoreTemplate[];
  coreTemplatesChanged: boolean;
  changed: boolean;
} {
  let nextChar: Character = existingChar;
  let charDirty = false;
  let nextLibrary = library;
  let presetLibraryChanged = false;
  let nextCoreTemplates = coreTemplates;
  let coreTemplatesChanged = false;
  const writes: RecordEntity[] = [];

  // 1. Bind default persona to character if unset or pointing to deleted persona
  if (defaultPersona && !hasActivePersona(records, nextChar.personaId)) {
    nextChar = { ...nextChar, personaId: defaultPersona.id };
    charDirty = true;
  }

  // 2. Ensure bound worldbook exists if character currently has no active bound worldbook
  if (pack.worldBook && !hasAnyActiveWorldBook(records, nextChar.worldBookIds)) {
    const reusable = findReusableOrphanWorldBook(records, pack.worldBook.title);
    if (reusable) {
      writes.push(...ensureBookEntriesOnExistingBook(records, reusable, pack.worldBook.entries));
      nextChar = {
        ...nextChar,
        worldBookIds: [...new Set([...(nextChar.worldBookIds ?? []), reusable.id])],
      };
      charDirty = true;
    } else {
      const book: WorldBook = {
        ...stamp('worldBook'),
        kind: 'worldBook',
        title: pack.worldBook.title,
        enabled: true,
        binding: 'manual',
      };
      writes.push(book, ...ensureBookEntriesOnExistingBook(records, book, pack.worldBook.entries));
      nextChar = {
        ...nextChar,
        worldBookIds: [...new Set([...(nextChar.worldBookIds ?? []), book.id])],
      };
      charDirty = true;
    }
  }

  // 3. Ensure bound style preset exists if character has no valid presetId
  if (!nextChar.presetId || !nextLibrary.items.some(i => i.id === nextChar.presetId)) {
    const existingSameNamePreset = nextLibrary.items.find(
      item => item.preset.name.trim() === pack.presetName.trim(),
    );
    if (existingSameNamePreset) {
      nextChar = { ...nextChar, presetId: existingSameNamePreset.id };
    } else {
      const basePreset =
        pack.presetBase === 'bare-bard'
          ? buildBareBardBasePreset(pack.presetName)
          : buildModularPreset({}, pack.presetName);
      const plannedPreset = planBoundPresetForCharacter(nextLibrary, nextChar.name, pack.stylePack, {
        basePreset,
        presetName: pack.presetName,
      });
      nextLibrary = plannedPreset.nextLibrary;
      presetLibraryChanged = true;
      nextChar = { ...nextChar, presetId: plannedPreset.presetResult.presetId };
    }
    charDirty = true;
  }

  // 4. Ensure psychology defaultCoreConfig & userCoreTemplate binding
  const defaultCoreConfig = resolvePackCoreConfig(pack);
  if (defaultCoreConfig) {
    const ensuredTpl = ensurePackCoreTemplate(nextCoreTemplates, pack, defaultCoreConfig);
    nextCoreTemplates = ensuredTpl.templates;
    if (ensuredTpl.changed) coreTemplatesChanged = true;
    if (!nextChar.defaultCoreConfig) {
      nextChar = { ...nextChar, defaultCoreConfig };
      charDirty = true;
    }
    if (
      ensuredTpl.templateId &&
      (!nextChar.defaultCoreTemplateId ||
        !nextCoreTemplates.some(t => t.id === nextChar.defaultCoreTemplateId))
    ) {
      nextChar = { ...nextChar, defaultCoreTemplateId: ensuredTpl.templateId };
      charDirty = true;
    }
  }

  // 5. Backfill bindings on active main session (persona & core config targetName)
  const mainSession = nextChar.mainSessionId
    ? records.find(
        (r): r is Session =>
          r.kind === 'session' && !r.deletedAt && r.id === nextChar.mainSessionId,
      )
    : undefined;
  if (mainSession) {
    let nextSession: Session = mainSession;
    let sessionDirty = false;
    const charHasCustomPersona =
      hasActivePersona(records, nextChar.personaId) &&
      (!defaultPersona || nextChar.personaId !== defaultPersona.id);
    if (defaultPersona && !charHasCustomPersona && !hasActivePersona(records, nextSession.personaId)) {
      nextSession = {
        ...nextSession,
        personaId: defaultPersona.id,
        userName: defaultPersona.name,
        userDescription: defaultPersona.description,
        ...(defaultPersona.avatar ? { userAvatar: defaultPersona.avatar } : {}),
      };
      sessionDirty = true;
    }
    const latestRecords = [...records.filter(r => r.id !== nextChar.id), nextChar, ...writes];
    if (defaultCoreConfig && !nextSession.characterStateConfig?.enabled) {
      nextSession = applySessionCoreToRecord(
        latestRecords,
        nextSession,
        defaultCoreConfig,
        undefined,
        { disableLegacyPsychology: true, actorName: nextChar.name },
      );
      sessionDirty = true;
    } else if (
      sessionDirty &&
      defaultPersona &&
      nextSession.characterStateConfig?.enabled &&
      nextSession.characterStateConfig.targetNameMode !== 'custom' &&
      nextSession.characterStateConfig.targetName !== defaultPersona.name
    ) {
      nextSession = {
        ...nextSession,
        characterStateConfig: {
          ...nextSession.characterStateConfig,
          targetName: defaultPersona.name,
        },
      };
    }
    if (sessionDirty) {
      writes.push(nextSession);
    }
  }

  if (charDirty) {
    writes.unshift(nextChar);
  }

  return {
    writes,
    nextLibrary,
    presetLibraryChanged,
    nextCoreTemplates,
    coreTemplatesChanged,
    changed: writes.length > 0 || presetLibraryChanged || coreTemplatesChanged,
  };
}

function hasPendingBootWork(seeded: BuiltinPackSeedMap): boolean {
  if (BUILTIN_PERSONAS.some(p => !seeded[p.id] || (seeded[p.id]?.version ?? 0) < p.version)) {
    return true;
  }
  if (BUILTIN_CHARACTER_PACKS.some(p => !seeded[p.id] || (seeded[p.id]?.version ?? 0) < p.version)) {
    return true;
  }
  const libStamp = seeded[BUILTIN_WORKSHOP_LIBRARY_KEY];
  if (!libStamp || libStamp.version < BUILTIN_WORKSHOP_LIBRARY_VERSION) {
    return true;
  }
  return false;
}

async function syncBuiltinAssetsAtomically(
  repository: Repository,
  mode: 'boot' | 'restore',
): Promise<BuiltinPackInstallResult> {
  const [seedState, presetEditor, workshopLibraryState, coreTemplatesState, deviceId] = await Promise.all([
    repository.settingState<unknown>(BUILTIN_PACKS_SEEDED_KEY),
    loadLibraryEditor(repository),
    repository.settingState<unknown>(WORKSHOP_LIBRARY_KEY),
    repository.settingState<unknown>(USER_CORE_TEMPLATES_KEY),
    repository.deviceId(),
  ]);

  const initialSeedMap = asSeedMap(seedState.value);
  if (mode === 'boot' && !hasPendingBootWork(initialSeedMap)) {
    return {
      installed: [],
      installedPersonas: [],
      installedLibraryCount: 0,
      updatedBindings: [],
      skipped: [],
      presetLibraryChanged: false,
    };
  }

  const installed: string[] = [];
  const installedPersonas: string[] = [];
  const updatedBindings: string[] = [];
  const skipped: string[] = [];
  let installedLibraryCount = 0;

  let workingLibrary: PresetLibrary = presetEditor.library;
  let presetLibraryChanged = false;
  let workingCoreTemplates: CoreTemplate[] = asCoreTemplates(coreTemplatesState.value);
  let coreTemplatesChanged = false;
  let nextWorkshopLibrary: WorkshopLibraryItem[] | undefined;
  let nextSeedMap: BuiltinPackSeedMap = { ...initialSeedMap };
  const nowIso = new Date().toISOString();

  await repository.command(
    records => {
      const workingRecords: RecordEntity[] = [...records];
      const allWrites: RecordEntity[] = [];

      const recordUpsert = (entity: RecordEntity) => {
        const idx = workingRecords.findIndex(r => r.id === entity.id);
        if (idx >= 0) workingRecords[idx] = entity;
        else workingRecords.push(entity);
        const wIdx = allWrites.findIndex(r => r.id === entity.id);
        if (wIdx >= 0) allWrites[wIdx] = entity;
        else allWrites.push(entity);
      };

      // 1. Seed / restore built-in user personas first so characters & sessions can bind them
      const resolvedPersonas = new Map<BuiltinPersonaId, Persona>();
      for (const personaDef of BUILTIN_PERSONAS) {
        const existingPersona = findMatchingActivePersona(workingRecords, personaDef);
        const alreadySeeded = Boolean(initialSeedMap[personaDef.id]);
        nextSeedMap[personaDef.id] = { version: personaDef.version, seededAt: nowIso };

        if (existingPersona) {
          resolvedPersonas.set(personaDef.id, existingPersona);
          continue;
        }
        if (mode === 'boot' && alreadySeeded) {
          // User explicitly deleted this built-in persona; respect deletion on boot.
          continue;
        }

        const createdPersona: Persona = {
          ...stamp('persona'),
          kind: 'persona',
          name: personaDef.name,
          description: personaDef.description,
        };
        recordUpsert(createdPersona);
        resolvedPersonas.set(personaDef.id, createdPersona);
        installedPersonas.push(personaDef.name);
      }

      // 2. Seed / upgrade / restore built-in character packs
      for (const pack of BUILTIN_CHARACTER_PACKS) {
        const existingChar = findMatchingActiveCharacter(workingRecords, pack);
        const prevStamp = initialSeedMap[pack.id];
        const defaultPersona = pack.defaultPersonaId
          ? resolvedPersonas.get(pack.defaultPersonaId)
          : undefined;
        nextSeedMap[pack.id] = { version: pack.version, seededAt: nowIso };

        if (!existingChar) {
          if (mode === 'boot' && prevStamp) {
            // Character was already seeded previously and deleted by the user -> do NOT resurrect on boot.
            continue;
          }
          const planned = planSingleBuiltinPackInstall(
            workingRecords,
            workingLibrary,
            workingCoreTemplates,
            pack,
            defaultPersona,
            deviceId,
          );
          workingLibrary = planned.nextLibrary;
          if (planned.presetLibraryChanged) presetLibraryChanged = true;
          workingCoreTemplates = planned.nextCoreTemplates;
          if (planned.coreTemplatesChanged) coreTemplatesChanged = true;
          for (const entity of planned.writes) recordUpsert(entity);
          installed.push(pack.name);
          continue;
        }

        // Active character already exists
        skipped.push(pack.name);
        const shouldBackfill =
          mode === 'restore' || !prevStamp || prevStamp.version < pack.version;
        if (shouldBackfill) {
          const backfill = planExistingPackBindingBackfill(
            workingRecords,
            existingChar,
            workingLibrary,
            workingCoreTemplates,
            pack,
            defaultPersona,
          );
          workingLibrary = backfill.nextLibrary;
          if (backfill.presetLibraryChanged) presetLibraryChanged = true;
          workingCoreTemplates = backfill.nextCoreTemplates;
          if (backfill.coreTemplatesChanged) coreTemplatesChanged = true;
          for (const entity of backfill.writes) recordUpsert(entity);
          if (backfill.changed) updatedBindings.push(pack.name);
        }
      }

      // 3. Seed / restore copies in the Workshop Library (never overwriting existing items with same kind+name)
      const libStamp = initialSeedMap[BUILTIN_WORKSHOP_LIBRARY_KEY];
      const shouldSyncLibrary =
        mode === 'restore' || !libStamp || libStamp.version < BUILTIN_WORKSHOP_LIBRARY_VERSION;
      if (shouldSyncLibrary) {
        const existingLibItems = asWorkshopLibraryItems(workshopLibraryState.value);
        const existingKeys = new Set(
          existingLibItems.map(item => `${item.kind}::${item.name.trim().toLowerCase()}`),
        );
        const missingEntries = buildBuiltinWorkshopLibraryEntries().filter(entry => {
          const key = `${entry.kind}::${(entry.name ?? '').trim().toLowerCase()}`;
          return !existingKeys.has(key);
        });
        if (missingEntries.length > 0) {
          const plannedLib = prepareWorkshopLibraryBatch(
            workshopLibraryState.value,
            missingEntries,
            nowIso,
          );
          nextWorkshopLibrary = plannedLib.nextLibrary;
          installedLibraryCount = plannedLib.savedItems.length;
        }
        nextSeedMap[BUILTIN_WORKSHOP_LIBRARY_KEY] = {
          version: BUILTIN_WORKSHOP_LIBRARY_VERSION,
          seededAt: nowIso,
        };
      }

      return allWrites;
    },
    {
      guards: [
        {
          key: BUILTIN_PACKS_SEEDED_KEY,
          revision: seedState.revision,
          message: '内置人物卡初始化状态已在其他窗口更新，请重试。',
        },
        ...presetEditor.snapshot.guards.map(guard => ({
          ...guard,
          message: '预设库已在其他窗口更新，内置人物卡写入已取消，请重试。',
        })),
        {
          key: WORKSHOP_LIBRARY_KEY,
          revision: workshopLibraryState.revision,
          message: '工坊资料库已在其他窗口更新，内置资料写入已取消，请重试。',
        },
        {
          key: USER_CORE_TEMPLATES_KEY,
          revision: coreTemplatesState.revision,
          message: '心境模板库已在其他窗口更新，内置资料写入已取消，请重试。',
        },
      ],
      writes: () => ({
        [BUILTIN_PACKS_SEEDED_KEY]: nextSeedMap,
        ...(presetLibraryChanged ? { presetLibrary: workingLibrary } : {}),
        ...(coreTemplatesChanged ? { [USER_CORE_TEMPLATES_KEY]: workingCoreTemplates } : {}),
        ...(nextWorkshopLibrary ? { [WORKSHOP_LIBRARY_KEY]: nextWorkshopLibrary } : {}),
      }),
    },
  );

  return {
    installed,
    installedPersonas,
    installedLibraryCount,
    updatedBindings,
    skipped,
    presetLibraryChanged,
  };
}

/**
 * Seeds built-in character packs, personas, bindings, and workshop library copies once per version.
 * If the user later deletes or edits a built-in character/persona/library item, reboot seeding respects that choice.
 */
export async function ensureBuiltinCharacterPacksSeeded(
  repository: Repository,
): Promise<BuiltinPackInstallResult> {
  const seedState = await repository.settingState<unknown>(BUILTIN_PACKS_SEEDED_KEY);
  const seeded = asSeedMap(seedState.value);
  if (!hasPendingBootWork(seeded)) {
    return {
      installed: [],
      installedPersonas: [],
      installedLibraryCount: 0,
      updatedBindings: [],
      skipped: [],
      presetLibraryChanged: false,
    };
  }

  try {
    return await syncBuiltinAssetsAtomically(repository, 'boot');
  } catch (error) {
    // If another tab completed seeding concurrently, treat as already seeded without surfacing a boot error.
    const latest = asSeedMap((await repository.settingState<unknown>(BUILTIN_PACKS_SEEDED_KEY)).value);
    if (!hasPendingBootWork(latest)) {
      return {
        installed: [],
        installedPersonas: [],
        installedLibraryCount: 0,
        updatedBindings: [],
        skipped: [],
        presetLibraryChanged: false,
        concurrentlySeeded: true,
      };
    }
    throw error;
  }
}

/**
 * Manually restores any missing built-in character packs, personas, bindings, and workshop library copies
 * without duplicating or overwriting existing user assets.
 */
export async function restoreBuiltinCharacterPacks(
  repository: Repository,
): Promise<BuiltinPackRestoreResult> {
  const result = await syncBuiltinAssetsAtomically(repository, 'restore');
  return {
    restored: result.installed,
    restoredPersonas: result.installedPersonas,
    restoredLibraryCount: result.installedLibraryCount,
    updatedBindings: result.updatedBindings,
    skipped: result.skipped,
    presetLibraryChanged: result.presetLibraryChanged,
  };
}
