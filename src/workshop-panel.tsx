import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './icon';
import { Modal } from './modal';
import { ConfirmButton } from './confirm-button';
import { DismissibleBanner } from './dismissible-notice';
import { ModelAssignmentLink } from './model-assignment-link';
import type { Character, Session } from './core/models';
import {
  DEFAULT_CHARACTER_DRAFT_TEMPLATE,
  DEFAULT_PSYCHOLOGY_FORM,
  WORKSHOP_ASSET_META,
  applyPsychologyFormToV31Json,
  buildPsychologyFormUserPrompt,
  extractNameHintFromDraft,
  psychologyDraftToForm,
  validateWorkshopAsset,
  validateWorkshopCharacterBundle,
  type PsychologyVolatility,
  type WorkshopAssetKind,
  type WorkshopCharacterBundleDraft,
  type WorkshopCustomDimension,
  type WorkshopDecayKey,
  type WorkshopDimensionDecay,
  type WorkshopPsychologyDraft,
  type WorkshopPsychologyForm,
  type WorkshopStylePackBlock,
  type WorkshopStylePackDraft,
  type WorkshopWorldBookDraft,
  type WorkshopWorldEntryDraft,
} from './core/workshop';
import {
  parseBlueprintArchetypeSummary,
  routeWorkshopInput,
} from './core/workshop-v2/router';
import type {
  BlueprintArchetypeSummary,
  CharacterBundle,
  CompiledWorkshopV2Package,
  ContentRating,
  ExpansionDepth,
  PsychFSM,
  SeedExpanderOutput,
  StylePack,
  ValidationError,
  WorkshopCompileIntensity,
  WorkshopNarrativeMode,
} from './core/workshop-v2/types';
import { validateCompiledAssets } from './core/workshop-v2/validator';
import type { Repository } from './data/repository';
import { readCardFile, type CardDraft } from './services/character-card';
import type { ChatTurn } from './services/provider';
import {
  applyStylePackToActivePreset,
  buildBridgedDraftsFromPackage,
  findWorkspaceImportDuplicate,
  importCompiledWorkshopV2Package,
  importWorkshopCharacterBundle,
  importWorkshopPsychology,
  importWorkshopWorldBook,
  loadExistingCharacterPackageForWorkshop,
  saveCompiledWorkshopV2ToLibrary,
  sendWorkshopTurn,
} from './services/workshop';
import {
  compileWorkshopModules,
  expandWorkshopSeed,
  repairSingleWorkshopModule,
  runWorkshopBlueprintStage,
  type WorkshopCompileModule,
  type WorkshopModuleStatus,
} from './services/workshop-compiler';
import {
  clearWorkshopCharacterDraft,
  createWorkshopNotebookNote,
  deleteWorkshopNotebookNote,
  findWorkshopLibraryDuplicate,
  loadWorkshopCharacterDraft,
  loadWorkshopNotebook,
  saveWorkshopCharacterDraft,
  saveWorkshopLibraryItem,
  saveWorkshopNotebookNote,
  selectWorkshopNotebookNote,
  type WorkshopNoteItem,
} from './services/workshop-store';
import type { Workspace } from './services/workspace';
import { WorkshopBardView } from './workshop-bard-view';

type WorkshopTab = WorkshopAssetKind | 'notes';
type WorkshopMode = 'wizard' | 'bard' | 'advanced';
type WizardStep = 1 | 2 | 3;

interface PendingWorkshopDuplicate {
  scope: 'wizard-library' | 'wizard-import' | 'draft-library' | 'draft-import';
  title: string;
  detail: string;
  existingId?: string;
  allowKeepCopy: boolean;
}

const ASSET_KINDS: WorkshopAssetKind[] = ['character', 'worldbook', 'psychology', 'preset'];

const COMPILE_MODULE_LABELS: Record<WorkshopCompileModule, string> = {
  bundle: '核心实体与纯事实库',
  fsm: 'Schema 3.1 心理状态机',
  style: '双层叙事风格包',
};

const RATING_LABELS: Record<ContentRating, string> = {
  SFW_DAILY: '日常向 (SFW)',
  ROMANCE: '轻恋爱',
  ACTION_DARK: '硬核 / 暗黑动作',
  MATURE_INTIMATE: '成熟向亲密',
};

const COMPILE_INTENSITY_OPTIONS: ReadonlyArray<{
  id: WorkshopCompileIntensity;
  label: string;
  desc: string;
}> = [
  { id: 'cleaned', label: '清洗', desc: '常驻与动态层均做脱敏清洗，最适配审核较严的官方 API' },
  { id: 'standard', label: '标准', desc: '常驻层保持洁净防误触，动态覆层与触发规则保留原卡张力' },
  { id: 'raw', label: '原味', desc: '不做成人向内容清洗，专注三层解耦（仅保留结构与亲密向成年底线）' },
];

const COMPILE_INTENSITY_LABEL: Record<WorkshopCompileIntensity, string> = {
  cleaned: '清洗',
  standard: '标准',
  raw: '原味',
};

const NARRATIVE_MODE_OPTIONS: ReadonlyArray<{
  id: WorkshopNarrativeMode;
  label: string;
  desc: string;
}> = [
  {
    id: 'roleplay',
    label: 'Role Play（1v1 扮演）',
    desc: '经典交互模式：你扮演戏内角色 {{user}}，AI 扮演当前人物卡并与你实时互动',
  },
  {
    id: 'director',
    label: '导演卡（第三方全剧情）',
    desc: '你是场外导演/读者，AI 以第三人称同时演绎男女主与全员剧情，并保留完整心理状态机与条件覆层',
  },
];

const DECAY_DIMENSIONS: readonly { key: WorkshopDecayKey; label: string; toward: number; rate: number }[] = [
  { key: 'bond', label: '情感羁绊', toward: 30, rate: 2 },
  { key: 'trust', label: '真心信任', toward: 25, rate: 2 },
  { key: 'guardedness', label: '心理戒备', toward: 70, rate: 3 },
  { key: 'sanity', label: '理智防线', toward: 85, rate: 4 },
  { key: 'arousal', label: '生理唤起', toward: 0, rate: 12 },
  { key: 'acceptance', label: '心理接纳度', toward: 20, rate: 5 },
  { key: 'stamina', label: '体力耐受', toward: 100, rate: 10 },
];

const KIND_ICONS: Record<WorkshopAssetKind, 'user' | 'book' | 'brain' | 'preset'> = {
  character: 'user',
  worldbook: 'book',
  psychology: 'brain',
  preset: 'preset',
};

export function WorkshopPanel({
  repository,
  workspace,
  characters,
  sessions,
  activeCharacterId,
  activeSessionId,
  inline,
  onOpenLibrary,
  onChanged,
  onClose,
}: {
  repository: Repository;
  workspace: Workspace;
  characters: Character[];
  sessions: Session[];
  activeCharacterId?: string;
  activeSessionId?: string;
  inline?: boolean;
  onOpenLibrary?: () => void;
  onChanged: () => Promise<void> | void;
  onClose?: () => void;
}) {
  const [activeTab, setActiveTab] = useState<WorkshopTab>('character');
  const kind: WorkshopAssetKind = activeTab === 'notes' ? 'character' : activeTab;

  // Unified large character draft textarea + auto-save until finalized draft is submitted
  const [charDraft, setCharDraft] = useState<string>(DEFAULT_CHARACTER_DRAFT_TEMPLATE);
  const [charDraftFinalized, setCharDraftFinalized] = useState(false);
  const [charDraftSubmitted, setCharDraftSubmitted] = useState(false);
  const [charDraftLoaded, setCharDraftLoaded] = useState(false);
  const [charDraftLoadFailed, setCharDraftLoadFailed] = useState(false);
  const [charDraftSaveState, setCharDraftSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [charDraftUpdatedAt, setCharDraftUpdatedAt] = useState('');
  const [charDraftError, setCharDraftError] = useState('');
  const charDraftContentRef = useRef(DEFAULT_CHARACTER_DRAFT_TEMPLATE);
  const charDraftFinalizedRef = useRef(false);
  const charDraftSubmittedRef = useRef(false);
  const charDraftLastSavedRef = useRef('');
  const charDraftDirtyRef = useRef(false);
  const charDraftInFlightRef = useRef<Promise<boolean> | null>(null);
  const charDraftPendingFlushRef = useRef(false);
  const charDraftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // SPEC v2.0 3-step compiler workbench state
  const [workshopMode, setWorkshopMode] = useState<WorkshopMode>('wizard');
  const [wizardStep, setWizardStep] = useState<WizardStep>(1);
  const [importedCard, setImportedCard] = useState<CardDraft | null>(null);
  const [forceSeedExpand, setForceSeedExpand] = useState(false);
  const [expansionDepth, setExpansionDepth] = useState<ExpansionDepth>('enriched');
  const [compileIntensity, setCompileIntensity] = useState<WorkshopCompileIntensity>('cleaned');
  const [narrativeMode, setNarrativeMode] = useState<WorkshopNarrativeMode>('roleplay');
  const [hintGenre, setHintGenre] = useState('');
  const [hintRating, setHintRating] = useState<ContentRating | ''>('');
  const [hintStyleRef, setHintStyleRef] = useState('');
  const [seedOutput, setSeedOutput] = useState<SeedExpanderOutput | null>(null);
  const [rawFirstMes, setRawFirstMes] = useState('');
  const [blueprintText, setBlueprintText] = useState('');
  const [archetypeSummary, setArchetypeSummary] = useState<BlueprintArchetypeSummary | null>(null);
  const [compilerBusyPhase, setCompilerBusyPhase] = useState<'idle' | 'c0' | 'c1' | 'compile' | 'repair'>('idle');
  const [compilerProgressText, setCompilerProgressText] = useState('');
  const [moduleStatuses, setModuleStatuses] = useState<Record<WorkshopCompileModule, WorkshopModuleStatus>>({
    bundle: 'idle',
    fsm: 'idle',
    style: 'idle',
  });
  const [repairAttempts, setRepairAttempts] = useState<Record<WorkshopCompileModule, number>>({
    bundle: 0,
    fsm: 0,
    style: 0,
  });
  const [compiledPackage, setCompiledPackage] = useState<CompiledWorkshopV2Package | null>(null);
  const [wizardTargetSessionId, setWizardTargetSessionId] = useState('');
  const [overlayOnImport, setOverlayOnImport] = useState(true);
  const cardFileInputRef = useRef<HTMLInputElement | null>(null);

  // Psychology form + dirty-sync tracking
  const [psychForm, setPsychForm] = useState<WorkshopPsychologyForm>(DEFAULT_PSYCHOLOGY_FORM);
  const [psychFormDirty, setPsychFormDirty] = useState(false);
  const psychSyncedTurningPointsRef = useRef('');

  const [worldPrompt, setWorldPrompt] = useState('');
  const [presetPrompt, setPresetPrompt] = useState('');
  const [refineInputs, setRefineInputs] = useState<Record<WorkshopAssetKind, string>>({
    character: '', worldbook: '', psychology: '', preset: '',
  });
  const [drafts, setDrafts] = useState<Record<WorkshopAssetKind, string>>({
    character: '', worldbook: '', psychology: '', preset: '',
  });
  const [histories, setHistories] = useState<Record<WorkshopAssetKind, ChatTurn[]>>({
    character: [], worldbook: [], psychology: [], preset: [],
  });
  const [bindWorldCharId, setBindWorldCharId] = useState<string>(activeCharacterId || '');
  const [targetSessionId, setTargetSessionId] = useState<string>(activeSessionId || sessions[0]?.id || '');
  const [loadSourceCharId, setLoadSourceCharId] = useState<string>(activeCharacterId || characters[0]?.id || '');
  const [loadingExistingPackage, setLoadingExistingPackage] = useState(false);
  const [loadedExistingPackage, setLoadedExistingPackage] = useState<{
    characterId: string;
    characterName: string;
    notes: string[];
  } | null>(null);
  const [generating, setGenerating] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [importing, setImporting] = useState(false);
  const [savingToLibrary, setSavingToLibrary] = useState(false);
  const [modelLabel, setModelLabel] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [undoDrafts, setUndoDrafts] = useState<Partial<Record<WorkshopAssetKind, string>>>({});
  const [numDrafts, setNumDrafts] = useState<Record<string, string>>({});
  const abortRef = useRef<AbortController | null>(null);

  // Multi-note instant auto-saving notebook ("标签" tab + notebook drawer + add note button)
  const [notesList, setNotesList] = useState<WorkshopNoteItem[]>([]);
  const [activeNoteId, setActiveNoteId] = useState('');
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [notebookOpen, setNotebookOpen] = useState(false);
  const [noteLoaded, setNoteLoaded] = useState(false);
  const [noteLoadFailed, setNoteLoadFailed] = useState(false);
  const [noteSaveState, setNoteSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [noteUpdatedAt, setNoteUpdatedAt] = useState('');
  const [noteError, setNoteError] = useState('');
  const activeNoteIdRef = useRef('');
  const noteTitleRef = useRef('');
  const noteContentRef = useRef('');
  const noteLastSavedTitleRef = useRef('');
  const noteLastSavedRef = useRef('');
  const noteDirtyRef = useRef(false);
  const noteInFlightRef = useRef<Promise<boolean> | null>(null);
  const notePendingFlushRef = useRef(false);
  const noteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);

  const [bardBusy, setBardBusy] = useState(false);
  const [pendingDuplicate, setPendingDuplicate] = useState<PendingWorkshopDuplicate | null>(null);
  const compilerRunning = compilerBusyPhase !== 'idle';
  const anyBusy = generating || compilerRunning || importing || savingToLibrary || loadingExistingPackage || bardBusy;

  // --- Character Draft Auto-save (stops once finalized draft is submitted) ---
  const persistCharacterDraft = useCallback(
    async (override?: { content?: string; finalized?: boolean }): Promise<boolean> => {
      if (charDraftTimerRef.current) {
        clearTimeout(charDraftTimerRef.current);
        charDraftTimerRef.current = null;
      }
      if (charDraftSubmittedRef.current) return true;
      if (override?.content !== undefined) charDraftContentRef.current = override.content;
      if (override?.finalized !== undefined) charDraftFinalizedRef.current = override.finalized;
      const serializedKey = `${charDraftFinalizedRef.current ? '1' : '0'}:${charDraftContentRef.current}`;
      if (!charDraftDirtyRef.current && serializedKey === charDraftLastSavedRef.current) {
        return charDraftInFlightRef.current ? await charDraftInFlightRef.current : true;
      }
      if (charDraftInFlightRef.current) {
        charDraftPendingFlushRef.current = true;
        return await charDraftInFlightRef.current;
      }

      const run = (async () => {
        try {
          while (true) {
            charDraftPendingFlushRef.current = false;
            if (charDraftSubmittedRef.current) break;
            const snapContent = charDraftContentRef.current;
            const snapFinalized = charDraftFinalizedRef.current;
            const snapKey = `${snapFinalized ? '1' : '0'}:${snapContent}`;
            if (!charDraftDirtyRef.current && snapKey === charDraftLastSavedRef.current) break;
            if (mountedRef.current) {
              setCharDraftSaveState('saving');
              setCharDraftError('');
            }
            const saved = await saveWorkshopCharacterDraft(repository, {
              content: snapContent,
              finalized: snapFinalized,
            });
            const savedKey = `${saved.finalized ? '1' : '0'}:${saved.content}`;
            charDraftLastSavedRef.current = savedKey;
            const latestKey = `${charDraftFinalizedRef.current ? '1' : '0'}:${charDraftContentRef.current}`;
            if (latestKey === savedKey) {
              charDraftDirtyRef.current = false;
              if (mountedRef.current) {
                setCharDraftUpdatedAt(saved.updatedAt);
                setCharDraftSaveState('saved');
                setCharDraftError('');
              }
              if (!charDraftPendingFlushRef.current) break;
            } else if (mountedRef.current) {
              setCharDraftUpdatedAt(saved.updatedAt);
            }
          }
          return true;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (mountedRef.current) {
            setCharDraftSaveState('error');
            setCharDraftError(`人物草稿自动保存失败（当前内容已保留）：${msg}`);
          }
          return false;
        } finally {
          charDraftInFlightRef.current = null;
        }
      })();

      charDraftInFlightRef.current = run;
      return await run;
    },
    [repository],
  );

  const reloadCharacterDraft = useCallback(async () => {
    setCharDraftLoaded(false);
    setCharDraftLoadFailed(false);
    setCharDraftError('');
    try {
      const stored = await loadWorkshopCharacterDraft(repository);
      if (!mountedRef.current || charDraftDirtyRef.current) return;
      if (stored) {
        charDraftContentRef.current = stored.content;
        charDraftFinalizedRef.current = stored.finalized;
        charDraftSubmittedRef.current = false;
        charDraftLastSavedRef.current = `${stored.finalized ? '1' : '0'}:${stored.content}`;
        charDraftDirtyRef.current = false;
        setCharDraft(stored.content);
        setCharDraftFinalized(stored.finalized);
        setCharDraftSubmitted(false);
        setCharDraftUpdatedAt(stored.updatedAt);
        setCharDraftSaveState(stored.updatedAt ? 'saved' : 'idle');
      } else {
        charDraftContentRef.current = DEFAULT_CHARACTER_DRAFT_TEMPLATE;
        charDraftFinalizedRef.current = false;
        charDraftSubmittedRef.current = false;
        charDraftLastSavedRef.current = `0:${DEFAULT_CHARACTER_DRAFT_TEMPLATE}`;
        charDraftDirtyRef.current = false;
        setCharDraft(DEFAULT_CHARACTER_DRAFT_TEMPLATE);
        setCharDraftFinalized(false);
        setCharDraftSubmitted(false);
        setCharDraftUpdatedAt('');
        setCharDraftSaveState('idle');
      }
      setCharDraftLoaded(true);
      setCharDraftLoadFailed(false);
    } catch (e) {
      if (!mountedRef.current) return;
      setCharDraftLoaded(true);
      setCharDraftLoadFailed(true);
      setCharDraftSaveState('error');
      setCharDraftError(`读取人物草稿失败（已锁定编辑，避免覆盖原稿）：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [repository]);

  function handleCharDraftChange(next: string) {
    setCharDraft(next);
    charDraftContentRef.current = next;
    setCharDraftError('');
    if (charDraftSubmittedRef.current) {
      // Once finalized draft was submitted, do not keep auto-saving further edits.
      return;
    }
    const nextKey = `${charDraftFinalizedRef.current ? '1' : '0'}:${next}`;
    charDraftDirtyRef.current = nextKey !== charDraftLastSavedRef.current;
    if (charDraftTimerRef.current) clearTimeout(charDraftTimerRef.current);
    if (!charDraftDirtyRef.current) {
      setCharDraftSaveState(charDraftUpdatedAt ? 'saved' : 'idle');
      return;
    }
    setCharDraftSaveState('saving');
    charDraftTimerRef.current = setTimeout(() => {
      void persistCharacterDraft();
    }, 450);
  }

  function resetCharacterDraftTemplate() {
    if (anyBusy) return;
    if (charDraftTimerRef.current) {
      clearTimeout(charDraftTimerRef.current);
      charDraftTimerRef.current = null;
    }
    charDraftContentRef.current = DEFAULT_CHARACTER_DRAFT_TEMPLATE;
    charDraftFinalizedRef.current = false;
    charDraftSubmittedRef.current = false;
    charDraftDirtyRef.current = false;
    charDraftLastSavedRef.current = `0:${DEFAULT_CHARACTER_DRAFT_TEMPLATE}`;
    setCharDraft(DEFAULT_CHARACTER_DRAFT_TEMPLATE);
    setCharDraftFinalized(false);
    setCharDraftSubmitted(false);
    setCharDraftUpdatedAt('');
    setCharDraftSaveState('idle');
    setCharDraftError('');
    setImportedCard(null);
    setSeedOutput(null);
    setRawFirstMes('');
    setBlueprintText('');
    setArchetypeSummary(null);
    setModuleStatuses({ bundle: 'idle', fsm: 'idle', style: 'idle' });
    setRepairAttempts({ bundle: 0, fsm: 0, style: 0 });
    setCompiledPackage(null);
    setWizardStep(1);
    void clearWorkshopCharacterDraft(repository).catch(() => {});
  }

  // --- Multi-note Scratchpad Notebook Auto-save ---
  const applyNotebookState = useCallback((notes: WorkshopNoteItem[], nextActiveId: string) => {
    const active = notes.find(n => n.id === nextActiveId) ?? notes[0];
    setNotesList(notes);
    setActiveNoteId(active.id);
    setNoteTitle(active.title);
    setNoteContent(active.content);
    setNoteUpdatedAt(active.updatedAt);
    activeNoteIdRef.current = active.id;
    noteTitleRef.current = active.title;
    noteContentRef.current = active.content;
    noteLastSavedTitleRef.current = active.title;
    noteLastSavedRef.current = active.content;
    noteDirtyRef.current = false;
    setNoteSaveState(active.updatedAt ? 'saved' : 'idle');
  }, []);

  const persistScratchpad = useCallback(async (override?: { title?: string; content?: string }): Promise<boolean> => {
    if (noteTimerRef.current) {
      clearTimeout(noteTimerRef.current);
      noteTimerRef.current = null;
    }
    if (override?.title !== undefined) noteTitleRef.current = override.title;
    if (override?.content !== undefined) noteContentRef.current = override.content;
    if (
      !noteDirtyRef.current &&
      noteContentRef.current === noteLastSavedRef.current &&
      noteTitleRef.current === noteLastSavedTitleRef.current
    ) {
      return noteInFlightRef.current ? await noteInFlightRef.current : true;
    }
    if (noteInFlightRef.current) {
      notePendingFlushRef.current = true;
      return await noteInFlightRef.current;
    }

    const run = (async () => {
      try {
        while (true) {
          notePendingFlushRef.current = false;
          const targetId = activeNoteIdRef.current;
          const snapshotTitle = noteTitleRef.current;
          const snapshotContent = noteContentRef.current;
          if (
            !noteDirtyRef.current &&
            snapshotContent === noteLastSavedRef.current &&
            snapshotTitle === noteLastSavedTitleRef.current
          ) {
            break;
          }
          if (mountedRef.current) {
            setNoteSaveState('saving');
            setNoteError('');
          }
          const nb = await saveWorkshopNotebookNote(repository, targetId, {
            title: snapshotTitle,
            content: snapshotContent,
          });
          const savedNote = nb.notes.find(n => n.id === targetId) ?? nb.notes[0];
          if (activeNoteIdRef.current !== targetId) {
            // User switched note right after queuing; list still reflects latest save
            if (mountedRef.current) setNotesList(nb.notes);
            break;
          }
          noteLastSavedRef.current = savedNote.content;
          noteLastSavedTitleRef.current = savedNote.title;
          if (mountedRef.current) {
            setNotesList(nb.notes);
            setNoteUpdatedAt(savedNote.updatedAt);
          }
          if (noteContentRef.current === savedNote.content && noteTitleRef.current === snapshotTitle) {
            noteDirtyRef.current = false;
            if (mountedRef.current) {
              setNoteTitle(savedNote.title);
              noteTitleRef.current = savedNote.title;
              setNoteSaveState('saved');
              setNoteError('');
            }
            if (!notePendingFlushRef.current) break;
          }
        }
        return true;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (mountedRef.current) {
          setNoteSaveState('error');
          setNoteError(`便签自动保存失败（当前草稿已保留）：${msg}`);
        }
        return false;
      } finally {
        noteInFlightRef.current = null;
      }
    })();

    noteInFlightRef.current = run;
    return await run;
  }, [repository]);

  const reloadScratchpad = useCallback(async () => {
    setNoteLoaded(false);
    setNoteLoadFailed(false);
    setNoteError('');
    try {
      const nb = await loadWorkshopNotebook(repository);
      if (!mountedRef.current || noteDirtyRef.current) return;
      applyNotebookState(nb.notes, nb.activeNoteId);
      setNoteLoaded(true);
      setNoteLoadFailed(false);
    } catch (e) {
      if (!mountedRef.current) return;
      setNoteLoaded(true);
      setNoteLoadFailed(true);
      setNoteSaveState('error');
      setNoteError(`读取便签失败（已锁定编辑，避免覆盖原便签）：${e instanceof Error ? e.message : String(e)}`);
    }
  }, [repository, applyNotebookState]);

  useEffect(() => {
    mountedRef.current = true;
    void reloadScratchpad();
    void reloadCharacterDraft();
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (noteTimerRef.current) {
        clearTimeout(noteTimerRef.current);
        noteTimerRef.current = null;
      }
      if (charDraftTimerRef.current) {
        clearTimeout(charDraftTimerRef.current);
        charDraftTimerRef.current = null;
      }
      if (noteDirtyRef.current && activeNoteIdRef.current) {
        void saveWorkshopNotebookNote(repository, activeNoteIdRef.current, {
          title: noteTitleRef.current,
          content: noteContentRef.current,
        }).catch(() => {});
      }
      if (charDraftDirtyRef.current && !charDraftSubmittedRef.current) {
        void saveWorkshopCharacterDraft(repository, {
          content: charDraftContentRef.current,
          finalized: charDraftFinalizedRef.current,
        }).catch(() => {});
      }
    };
  }, [repository, reloadScratchpad, reloadCharacterDraft]);

  useEffect(() => {
    const flushOnHide = () => {
      if (noteDirtyRef.current) {
        void persistScratchpad();
      }
      if (charDraftDirtyRef.current && !charDraftSubmittedRef.current) {
        void persistCharacterDraft();
      }
    };
    const onVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        flushOnHide();
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', flushOnHide);
      window.addEventListener('beforeunload', flushOnHide);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibility);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('pagehide', flushOnHide);
        window.removeEventListener('beforeunload', flushOnHide);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
    };
  }, [persistScratchpad, persistCharacterDraft]);

  function scheduleNoteSave() {
    noteDirtyRef.current =
      noteContentRef.current !== noteLastSavedRef.current ||
      noteTitleRef.current !== noteLastSavedTitleRef.current;
    setNoteError('');
    if (noteTimerRef.current) clearTimeout(noteTimerRef.current);
    if (!noteDirtyRef.current) {
      setNoteSaveState(noteUpdatedAt ? 'saved' : 'idle');
      return;
    }
    setNoteSaveState('saving');
    noteTimerRef.current = setTimeout(() => {
      void persistScratchpad();
    }, 450);
  }

  function handleNoteChange(next: string) {
    setNoteContent(next);
    noteContentRef.current = next;
    scheduleNoteSave();
  }

  function handleNoteTitleChange(next: string) {
    setNoteTitle(next);
    noteTitleRef.current = next;
    scheduleNoteSave();
  }

  async function handleCreateNewNote() {
    if (!noteLoaded || noteLoadFailed) return;
    if (noteDirtyRef.current || noteInFlightRef.current) {
      const ok = await persistScratchpad();
      if (!ok) return;
    }
    try {
      const { notebook } = await createWorkshopNotebookNote(repository);
      if (!mountedRef.current) return;
      applyNotebookState(notebook.notes, notebook.activeNoteId);
      setNotebookOpen(false);
    } catch (e) {
      if (mountedRef.current) {
        setNoteError(`新建标签失败：${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  async function handleSelectNote(noteId: string) {
    if (noteId === activeNoteIdRef.current) {
      setNotebookOpen(false);
      return;
    }
    if (noteDirtyRef.current || noteInFlightRef.current) {
      const ok = await persistScratchpad();
      if (!ok) return;
    }
    try {
      const nb = await selectWorkshopNotebookNote(repository, noteId);
      if (!mountedRef.current) return;
      applyNotebookState(nb.notes, nb.activeNoteId);
      setNotebookOpen(false);
    } catch (e) {
      if (mountedRef.current) {
        setNoteError(`切换标签失败：${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  async function handleDeleteNote(noteId: string) {
    if (noteId === activeNoteIdRef.current && (noteDirtyRef.current || noteInFlightRef.current)) {
      noteDirtyRef.current = false;
      if (noteTimerRef.current) {
        clearTimeout(noteTimerRef.current);
        noteTimerRef.current = null;
      }
      if (noteInFlightRef.current) {
        await noteInFlightRef.current;
      }
    }
    try {
      const nb = await deleteWorkshopNotebookNote(repository, noteId);
      if (!mountedRef.current) return;
      applyNotebookState(nb.notes, nb.activeNoteId);
    } catch (e) {
      if (mountedRef.current) {
        setNoteError(`删除标签失败：${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }

  function switchTab(next: WorkshopTab) {
    if (activeTab === 'notes' && next !== 'notes' && noteDirtyRef.current) {
      void persistScratchpad();
    }
    if (activeTab === 'character' && next !== 'character' && charDraftDirtyRef.current && !charDraftSubmittedRef.current) {
      void persistCharacterDraft();
    }
    setActiveTab(next);
    setError('');
    setStatus('');
  }

  // Helper to update psychForm and mark dirty when a psychology draft JSON already exists
  function updatePsychForm(updater: (prev: WorkshopPsychologyForm) => WorkshopPsychologyForm) {
    setPsychForm(prev => updater(prev));
    if (drafts.psychology.trim()) {
      setPsychFormDirty(true);
    }
  }

  function readNumInput(key: string, value: number): string {
    return Object.hasOwn(numDrafts, key) ? numDrafts[key] : String(value);
  }

  function clearNumDraftKeys(keys: string[]) {
    setNumDrafts(prev => {
      if (!keys.some(k => Object.hasOwn(prev, k))) return prev;
      const next = { ...prev };
      for (const k of keys) delete next[k];
      return next;
    });
  }

  function changeNumInput(
    key: string,
    raw: string,
    min: number,
    max: number,
    commit: (next: number) => void,
  ) {
    setNumDrafts(prev => ({ ...prev, [key]: raw }));
    if (raw.trim() === '') return;
    const parsed = Number(raw);
    if (Number.isFinite(parsed)) {
      commit(Math.max(min, Math.min(max, Math.round(parsed))));
    }
  }

  function blurNumInput(
    key: string,
    domValue: string,
    fallback: number,
    min: number,
    max: number,
    commit: (next: number) => void,
  ) {
    clearNumDraftKeys([key]);
    const parsed = domValue.trim() === '' ? fallback : Number(domValue);
    const clamped = Number.isFinite(parsed)
      ? Math.max(min, Math.min(max, Math.round(parsed)))
      : fallback;
    commit(clamped);
  }

  const meta = WORKSHOP_ASSET_META[kind];
  const draftJson = drafts[kind];
  const history = histories[kind];

  const validation = useMemo(() => {
    if (!draftJson.trim()) {
      return { ok: false, kind, summary: '尚未生成草稿', errors: [] as string[], warnings: [] as string[] };
    }
    if (kind === 'character') return validateWorkshopCharacterBundle(draftJson);
    return validateWorkshopAsset(kind, draftJson, { characterName: psychForm.characterName.trim() || '角色' });
  }, [kind, draftJson, psychForm.characterName]);

  const rawWorldBookDraft = useMemo(() => {
    if (kind !== 'worldbook' || !draftJson.trim()) return null;
    try {
      const parsed = JSON.parse(draftJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Array.isArray(parsed.entries)) return null;
      return parsed as { title?: unknown; entries: unknown[] };
    } catch {
      return null;
    }
  }, [kind, draftJson]);

  const rawStylePackDraft = useMemo(() => {
    if (kind !== 'preset' || !draftJson.trim()) return null;
    try {
      const parsed = JSON.parse(draftJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      const blocks = Array.isArray(parsed.customBlocks)
        ? parsed.customBlocks
        : Array.isArray(parsed.blocks)
          ? parsed.blocks
          : null;
      if (!blocks) return null;
      return { parsed, key: Array.isArray(parsed.customBlocks) ? 'customBlocks' : 'blocks', blocks };
    } catch {
      return null;
    }
  }, [kind, draftJson]);

  async function flushAllBeforeExit(): Promise<boolean> {
    if (noteDirtyRef.current || noteInFlightRef.current) {
      const ok = await persistScratchpad();
      if (!ok) return false;
    }
    if (!charDraftSubmittedRef.current && (charDraftDirtyRef.current || charDraftInFlightRef.current)) {
      const ok = await persistCharacterDraft();
      if (!ok) return false;
    }
    return true;
  }

  async function closeSafely() {
    if (importing || savingToLibrary) return;
    if (generating || compilerRunning) {
      abortRef.current?.abort();
      abortRef.current = null;
      setGenerating(false);
      setCompilerBusyPhase('idle');
    }
    const ok = await flushAllBeforeExit();
    if (!ok) return;
    onClose?.();
  }

  function updateDraft(next: string) {
    setDrafts(prev => ({ ...prev, [kind]: next }));
    if (kind === 'psychology') {
      if (next.trim()) {
        const checked = validateWorkshopAsset('psychology', next);
        if (checked.ok && checked.normalized) {
          const mapped = psychologyDraftToForm(
            checked.normalized as WorkshopPsychologyDraft,
            psychForm.characterName,
          );
          setPsychForm(mapped);
          psychSyncedTurningPointsRef.current = mapped.turningPoints;
          setNumDrafts({});
        }
      }
      setPsychFormDirty(false);
    }
  }

  function patchWorldEntryDraft(index: number, patch: Partial<WorkshopWorldEntryDraft>) {
    try {
      const parsed = JSON.parse(draftJson);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.entries) || !parsed.entries[index]) return;
      const nextEntries = parsed.entries.map((entry: Record<string, unknown>, i: number) =>
        i === index ? { ...entry, ...patch } : entry,
      );
      updateDraft(JSON.stringify({ ...parsed, entries: nextEntries }, null, 2));
    } catch {
      // Ignore malformed JSON during manual source editing.
    }
  }

  function patchStylePackBlockDraft(index: number, patch: Partial<WorkshopStylePackBlock>) {
    if (!rawStylePackDraft) return;
    try {
      const { parsed, key, blocks } = rawStylePackDraft;
      if (!blocks[index]) return;
      const nextBlocks = blocks.map((b: Record<string, unknown>, i: number) =>
        i === index ? { ...b, ...patch } : b,
      );
      updateDraft(JSON.stringify({ ...parsed, [key]: nextBlocks }, null, 2));
    } catch {
      // Ignore malformed JSON during manual source editing.
    }
  }

  const routeDecision = useMemo(
    () => routeWorkshopInput({
      rawText: charDraft,
      forceSeedExpand,
      cardDraft: importedCard ?? undefined,
      rawFirstMes: rawFirstMes || undefined,
    }),
    [charDraft, forceSeedExpand, importedCard, rawFirstMes],
  );

  function syncPackageToAdvancedDrafts(pkg: CompiledWorkshopV2Package) {
    try {
      const bridged = buildBridgedDraftsFromPackage(pkg);
      const nextCharJson = JSON.stringify(
        {
          character: bridged.charBundle.character,
          ...(bridged.charBundle.worldBook ? { worldbook: bridged.charBundle.worldBook } : {}),
        },
        null,
        2,
      );
      const nextWbJson = bridged.worldBook ? JSON.stringify(bridged.worldBook, null, 2) : '';
      const nextPsychJson = JSON.stringify(bridged.psychologyJson, null, 2);
      const nextStyleJson = JSON.stringify(bridged.stylePack, null, 2);

      setDrafts(prev => ({
        character: nextCharJson,
        worldbook: nextWbJson || prev.worldbook,
        psychology: nextPsychJson,
        preset: nextStyleJson,
      }));
      const psychChecked = validateWorkshopAsset('psychology', nextPsychJson, {
        characterName: pkg.bundle.name,
      });
      if (psychChecked.ok && psychChecked.normalized) {
        const mapped = psychologyDraftToForm(
          psychChecked.normalized as WorkshopPsychologyDraft,
          pkg.bundle.name,
        );
        setPsychForm(mapped);
        psychSyncedTurningPointsRef.current = mapped.turningPoints;
        setPsychFormDirty(false);
        setNumDrafts({});
      }
    } catch {
      // 桥接异常时保留原始三件套报错展示
    }
  }

  async function handleCardFileSelected(file: File | undefined) {
    if (!file || anyBusy) return;
    setError('');
    setStatus('');
    try {
      const card = await readCardFile(file);
      setImportedCard(card);
      setRawFirstMes(card.firstMessage);
      const summaryText = [
        `姓名- ${card.name}`,
        card.tags.length ? `标签- ${card.tags.join('、')}` : '',
        card.description ? `核心设定-\n${card.description}` : '',
        card.personality ? `性格-\n${card.personality}` : '',
        card.scenario ? `初始场景-\n${card.scenario}` : '',
      ].filter(Boolean).join('\n\n');
      handleCharDraftChange(summaryText);
      setForceSeedExpand(false);
      setStatus(`已载入外部角色卡「${card.name}」（已独立保真开场白，将直通 Stage 1 合规拆解）。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  // --- SPEC v2.0 Stage 0: Seed Expander (Temperature 0.80) ---
  async function startWizardSeedExpand(overrideDepth?: ExpansionDepth) {
    if (anyBusy) return;
    const trimmed = charDraft.trim();
    if (!trimmed || trimmed === DEFAULT_CHARACTER_DRAFT_TEMPLATE.trim()) {
      setError('请先在文本框中填写简单设定或灵感草稿。');
      return;
    }
    const depthToUse = overrideDepth ?? expansionDepth;
    if (overrideDepth) setExpansionDepth(overrideDepth);

    setError('');
    setStatus('');
    setCompilerBusyPhase('c0');
    setCompilerProgressText('Stage 0 · 旗舰创意扩写与开场白升华中…');
    setStreamingText('');
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const res = await expandWorkshopSeed({
        repository,
        input: {
          rawSeedText: trimmed,
          expansionDepth: depthToUse,
          compileIntensity,
          narrativeMode,
          optionalHints: {
            ...(hintGenre.trim() ? { genre: hintGenre.trim() } : {}),
            ...(hintRating ? { rating: hintRating } : {}),
            ...(hintStyleRef.trim() ? { styleReference: hintStyleRef.trim() } : {}),
          },
        },
        signal: controller.signal,
        onText: partial => setStreamingText(partial),
      });
      setModelLabel(res.modelLabel);
      setSeedOutput(res.output);
      setRawFirstMes(res.output.refinedFirstMessage);
      setBlueprintText('');
      setArchetypeSummary(null);
      setWizardStep(2);
      setStatus('已完成 Stage 0 灵感扩写，请核对上方「补充设定摘要」并微调人设与开场白后继续。');
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e));
      } else {
        setStatus('已停止灵感扩写。');
      }
    } finally {
      abortRef.current = null;
      setCompilerBusyPhase('idle');
      setCompilerProgressText('');
      setStreamingText('');
    }
  }

  // --- SPEC v2.0 Stage 1: Architect Blueprint (Temperature 0.40) ---
  async function startWizardBlueprint(sourceTextOverride?: string, firstMesOverride?: string) {
    if (anyBusy) return;
    const rawData = (sourceTextOverride ?? routeDecision.rawCharacterData).trim();
    if (!rawData || rawData === DEFAULT_CHARACTER_DRAFT_TEMPLATE.trim()) {
      setError('请先填写角色资料或导入 ST 角色卡。');
      return;
    }

    setError('');
    setStatus('');
    setCompilerBusyPhase('c1');
    setCompilerProgressText(
      compileIntensity === 'raw'
        ? 'Stage 1 · 正在生成题材画像与原味三层蓝图…'
        : compileIntensity === 'standard'
          ? 'Stage 1 · 正在生成题材画像与标准分层蓝图…'
          : 'Stage 1 · 正在生成题材画像、三层解耦与五大红线脱敏蓝图…',
    );
    setStreamingText('');
    setWizardStep(2);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      if (firstMesOverride !== undefined) {
        setRawFirstMes(firstMesOverride);
      } else if (!rawFirstMes && routeDecision.rawFirstMes) {
        setRawFirstMes(routeDecision.rawFirstMes);
      }
      const res = await runWorkshopBlueprintStage({
        repository,
        rawCharacterData: rawData,
        compileIntensity,
        narrativeMode,
        signal: controller.signal,
        onText: partial => setStreamingText(partial),
      });
      setModelLabel(res.modelLabel);
      setBlueprintText(res.blueprint);
      setArchetypeSummary(parseBlueprintArchetypeSummary(res.blueprint));
      setStatus('Stage 1《V2 引擎重构蓝图》已生成，确认题材画像与开关无误后即可并发编译三件套。');
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e));
      } else {
        setStatus('已停止蓝图编译。');
      }
    } finally {
      abortRef.current = null;
      setCompilerBusyPhase('idle');
      setCompilerProgressText('');
      setStreamingText('');
    }
  }

  // --- SPEC v2.0 Stage 2 & 3: Concurrent C2/C3/C4 + Deterministic Validator + C5 Auto-Repair ---
  async function startWizardCompileModules(blueprintOverride?: string, firstMesOverride?: string) {
    if (anyBusy) return;
    const bp = (blueprintOverride ?? blueprintText).trim();
    if (!bp) {
      setError('请先完成 Stage 1 蓝图编译。');
      return;
    }

    setError('');
    setStatus('');
    setWizardStep(3);
    setCompilerBusyPhase('compile');
    setCompilerProgressText('Stage 2 · 并发编译核心实体、Schema 3.1 状态机与双层风格包…');
    setModuleStatuses({ bundle: 'compiling', fsm: 'compiling', style: 'compiling' });
    setRepairAttempts({ bundle: 0, fsm: 0, style: 0 });
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const pkg = await compileWorkshopModules({
        repository,
        blueprint: bp,
        rawFirstMes: firstMesOverride ?? (rawFirstMes || routeDecision.rawFirstMes),
        sourceRoute: seedOutput ? 'c0' : 'c1',
        compileIntensity,
        narrativeMode,
        signal: controller.signal,
        onProgress: ev => {
          setCompilerProgressText(ev.message);
          if (ev.phase === 'repair') setCompilerBusyPhase('repair');
          if (ev.module && ev.status) {
            setModuleStatuses(prev => ({ ...prev, [ev.module!]: ev.status! }));
          }
          if (ev.module && typeof ev.repairAttempt === 'number') {
            setRepairAttempts(prev => ({ ...prev, [ev.module!]: ev.repairAttempt! }));
          }
        },
      });
      setCompiledPackage(pkg);
      syncPackageToAdvancedDrafts(pkg);

      if (pkg.errors.length === 0) {
        setCharDraftFinalized(true);
        setCharDraftSubmitted(true);
        charDraftFinalizedRef.current = true;
        charDraftSubmittedRef.current = true;
        charDraftDirtyRef.current = false;
        if (charDraftTimerRef.current) {
          clearTimeout(charDraftTimerRef.current);
          charDraftTimerRef.current = null;
        }
        setCharDraftSaveState('idle');
        void clearWorkshopCharacterDraft(repository).catch(() => {});
        setStatus('全部三件套已通过确定性代码门禁校验！可一键存入工坊资料或直接打包导入剧场。');
      } else {
        setStatus(`编译完成，门禁拦截到 ${pkg.errors.length} 项待修问题，可点击对应模块单步重修或切入自定义微调。`);
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e));
        setModuleStatuses(prev => ({
          bundle: prev.bundle === 'passed' ? 'passed' : 'failed',
          fsm: prev.fsm === 'passed' ? 'passed' : 'failed',
          style: prev.style === 'passed' ? 'passed' : 'failed',
        }));
      } else {
        setStatus('已停止并发编译。');
      }
    } finally {
      abortRef.current = null;
      setCompilerBusyPhase('idle');
      setCompilerProgressText('');
    }
  }

  async function retrySingleCompilerModule(mod: WorkshopCompileModule) {
    if (anyBusy || !compiledPackage) return;
    const modErrors = compiledPackage.errors.filter(e => e.module === mod);
    const broken = mod === 'bundle'
      ? compiledPackage.bundle
      : mod === 'fsm'
        ? compiledPackage.fsm
        : compiledPackage.style;

    const syntheticErrors: ValidationError[] = modErrors.length > 0
      ? modErrors
      : [{
          module: mod,
          path: '',
          code: 'MALFORMED_STRUCTURE',
          message: '用户主动请求按蓝图与安全规范重检并优化该模块结构。',
        }];

    setError('');
    setStatus('');
    setCompilerBusyPhase('repair');
    setCompilerProgressText(`正在定向重修 ${COMPILE_MODULE_LABELS[mod]}…`);
    setModuleStatuses(prev => ({ ...prev, [mod]: 'repairing' }));
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const fixed = await repairSingleWorkshopModule({
        repository,
        module: mod,
        errors: syntheticErrors,
        brokenJson: broken,
        signal: controller.signal,
      });
      const nextBundle: CharacterBundle = mod === 'bundle' ? (fixed as CharacterBundle) : compiledPackage.bundle;
      const nextFsm: PsychFSM = mod === 'fsm' ? (fixed as PsychFSM) : compiledPackage.fsm;
      const nextStyle: StylePack = mod === 'style' ? (fixed as StylePack) : compiledPackage.style;
      const nextErrors = validateCompiledAssets(nextBundle, nextFsm, nextStyle, compiledPackage.compileIntensity ?? compileIntensity);
      const nextRepairAttempts = {
        ...compiledPackage.repairAttempts,
        [mod]: compiledPackage.repairAttempts[mod] + 1,
      };
      const nextPkg: CompiledWorkshopV2Package = {
        ...compiledPackage,
        bundle: nextBundle,
        fsm: nextFsm,
        style: nextStyle,
        errors: nextErrors,
        repairAttempts: nextRepairAttempts,
      };
      setCompiledPackage(nextPkg);
      setRepairAttempts(nextRepairAttempts);
      setModuleStatuses({
        bundle: nextErrors.some(e => e.module === 'bundle') ? 'failed' : 'passed',
        fsm: nextErrors.some(e => e.module === 'fsm') ? 'failed' : 'passed',
        style: nextErrors.some(e => e.module === 'style') ? 'failed' : 'passed',
      });
      syncPackageToAdvancedDrafts(nextPkg);
      setStatus(
        nextErrors.length === 0
          ? `「${COMPILE_MODULE_LABELS[mod]}」重修通过，全部门禁已绿灯！`
          : `已完成「${COMPILE_MODULE_LABELS[mod]}」重修，全包尚余 ${nextErrors.length} 项待修。`,
      );
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      setModuleStatuses(prev => ({ ...prev, [mod]: 'failed' }));
    } finally {
      abortRef.current = null;
      setCompilerBusyPhase('idle');
      setCompilerProgressText('');
    }
  }

  async function executeSavePackageToLibrary(overwriteByName: boolean) {
    if (anyBusy || !compiledPackage || compiledPackage.errors.length > 0) return;
    setError('');
    setStatus('');
    setPendingDuplicate(null);
    setSavingToLibrary(true);
    try {
      const items = await saveCompiledWorkshopV2ToLibrary(repository, compiledPackage, { overwriteByName });
      await onChanged();
      setStatus(
        overwriteByName
          ? `已覆盖更新「${compiledPackage.bundle.name}」的 ${items.length} 项工坊资料。`
          : `已将「${compiledPackage.bundle.name}」的 ${items.length} 项合规资产全部存入工坊资料库。`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingToLibrary(false);
    }
  }

  async function savePackageToLibrary() {
    if (anyBusy || !compiledPackage || compiledPackage.errors.length > 0) return;
    setError('');
    setStatus('');
    const bridged = buildBridgedDraftsFromPackage(compiledPackage);
    const dup = await findWorkshopLibraryDuplicate(repository, {
      kind: 'character',
      name: `${compiledPackage.bundle.name} · 标准包`,
      payloadJson: JSON.stringify(
        {
          character: bridged.charBundle.character,
          ...(bridged.charBundle.worldBook ? { worldbook: bridged.charBundle.worldBook } : {}),
          specV2Bundle: compiledPackage.bundle,
        },
        null,
        2,
      ),
    });
    if (dup) {
      setPendingDuplicate({
        scope: 'wizard-library',
        title: `工坊资料库中已存在「${dup.item.name}」`,
        detail:
          dup.reason === 'same_content'
            ? '检测到相同内容的工坊资产，是否覆盖更新现有项，还是另存为新副本？'
            : '检测到同名工坊资产，是否覆盖更新现有项，还是另存为新副本？',
        allowKeepCopy: true,
      });
      return;
    }
    await executeSavePackageToLibrary(false);
  }

  async function executeImportPackageIntoTheater(overwriteCharacterId?: string) {
    if (anyBusy || !compiledPackage || compiledPackage.errors.length > 0) return;
    setError('');
    setStatus('');
    setPendingDuplicate(null);
    setImporting(true);
    try {
      const res = await importCompiledWorkshopV2Package(workspace, repository, compiledPackage, {
        targetSessionId: wizardTargetSessionId || undefined,
        createMainSession: !wizardTargetSessionId,
        overlayPreset: overlayOnImport,
        saveToLibrary: true,
        overwriteCharacterId,
        overwriteLibrary: Boolean(overwriteCharacterId),
      });
      await onChanged();
      const parts = [
        overwriteCharacterId ? `已更新人物卡「${res.character.name}」` : `人物卡「${res.character.name}」`,
        res.worldBook ? `世界书「${res.worldBook.book.title}」（${res.worldBook.entries.length} 条）` : '',
        res.mainSession ? `主线对话「${res.mainSession.title}」` : '',
        res.psychologyAppliedToSessionId ? '心理矩阵已绑定并写入主线' : '',
        res.styleOverlayResult ? `已绑定专属预设「${res.styleOverlayResult.presetName}」` : '',
      ].filter(Boolean);
      setStatus(`打包入库成功：${parts.join(' + ')}（并已同步存入工坊资料库）。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  }

  async function importPackageIntoTheater() {
    if (anyBusy || !compiledPackage || compiledPackage.errors.length > 0) return;
    setError('');
    setStatus('');
    const bridged = buildBridgedDraftsFromPackage(compiledPackage);
    const dup = await findWorkspaceImportDuplicate(repository, 'character', bridged.charBundle);
    if (dup) {
      setPendingDuplicate({
        scope: 'wizard-import',
        existingId: dup.id,
        title: `剧场中已存在同名人物卡「${dup.name}」`,
        detail: '选择「覆盖更新现有项」将更新该角色卡及其绑定的世界书、专属预设与心理矩阵，选择「仍保留为新副本」则会创建新角色卡。',
        allowKeepCopy: true,
      });
      return;
    }
    await executeImportPackageIntoTheater(undefined);
  }

  // --- Independent Single-Tab Generation & Refinement (Advanced Mode) ---
  async function runGeneration(promptText: string, mode: 'fresh' | 'refine' = 'fresh', targetKind: WorkshopAssetKind = kind) {
    if (anyBusy) return;
    const text = promptText.trim();
    if (!text) {
      setError('请先填写表单内容或修改说明。');
      return;
    }
    setError('');
    setStatus('');
    setGenerating(true);
    setStreamingText('');
    const controller = new AbortController();
    abortRef.current = controller;
    const prevHistory = mode === 'refine' ? histories[targetKind] : [];
    const currentDraft = drafts[targetKind];
    const contextDraft = mode === 'refine' ? (currentDraft || undefined) : undefined;
    try {
      const result = await sendWorkshopTurn({
        repository,
        kind: targetKind,
        history: prevHistory,
        userInput: text,
        currentDraftJson: contextDraft,
        characterNameHint: targetKind === 'psychology' ? psychForm.characterName.trim() || undefined : undefined,
        signal: controller.signal,
        onText: partial => setStreamingText(partial),
      });
      setHistories(prev => ({
        ...prev,
        [targetKind]: mode === 'refine'
          ? [...prev[targetKind], { role: 'user', text }, { role: 'assistant', text: result.replyText }]
          : [{ role: 'user', text }, { role: 'assistant', text: result.replyText }],
      }));
      if (mode === 'refine') setRefineInputs(prev => ({ ...prev, [targetKind]: '' }));
      setModelLabel(result.modelLabel);
      if (result.extractedDraftJson) {
        if (currentDraft) setUndoDrafts(prev => ({ ...prev, [targetKind]: currentDraft }));
        setDrafts(prev => ({ ...prev, [targetKind]: result.extractedDraftJson! }));
        const checked = targetKind === 'character'
          ? validateWorkshopCharacterBundle(result.extractedDraftJson)
          : result.validation;
        if (targetKind === 'psychology' && checked?.ok && checked.normalized) {
          const mapped = psychologyDraftToForm(
            checked.normalized as WorkshopPsychologyDraft,
            psychForm.characterName.trim(),
          );
          setPsychForm(mapped);
          psychSyncedTurningPointsRef.current = mapped.turningPoints;
          setPsychFormDirty(false);
          setNumDrafts({});
        }
        setStatus(checked?.ok ? `已生成并通过校验：${checked.summary}` : `已提取草稿，请检查提示：${checked?.summary ?? ''}`);
      } else {
        setStatus('已收到助手回复，可继续补充要求。');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!controller.signal.aborted) setError(msg);
      else setStatus('已停止本次生成。');
    } finally {
      abortRef.current = null;
      setGenerating(false);
      setStreamingText('');
    }
  }

  function submitForm() {
    if (kind === 'character') {
      setWorkshopMode('wizard');
      if (routeDecision.stage === 'c0') {
        void startWizardSeedExpand();
      } else {
        void startWizardBlueprint();
      }
    } else if (kind === 'psychology') {
      void runGeneration(buildPsychologyFormUserPrompt(psychForm), 'fresh', 'psychology');
    } else if (kind === 'preset') {
      if (!presetPrompt.trim()) { setError('请先填写风格包需求。'); return; }
      const fullPrompt = [
        '请为暮间剧场生成风格包 JSON（包含 name 与 customBlocks 自定义指令段落，专注文风、人物语言风格与做派规则）：',
        presetPrompt.trim(),
      ].join('\n');
      void runGeneration(fullPrompt, 'fresh', 'preset');
    } else {
      if (!worldPrompt.trim()) { setError('请先填写世界书内容需求。'); return; }
      void runGeneration(worldPrompt, 'fresh', 'worldbook');
    }
  }

  function refreshPsychologyJsonFromForm() {
    if (anyBusy) return;
    setError('');
    setStatus('');
    const turningPointsEdited =
      psychForm.turningPoints.trim() !== psychSyncedTurningPointsRef.current.trim();
    if (!drafts.psychology.trim() || turningPointsEdited) {
      // Natural-language turning points / rules changed -> invoke Workshop Assistant to update JSON rules
      void runGeneration(
        buildPsychologyFormUserPrompt(psychForm),
        drafts.psychology.trim() ? 'refine' : 'fresh',
        'psychology',
      );
      return;
    }
    try {
      const nextJson = applyPsychologyFormToV31Json(psychForm, drafts.psychology);
      setUndoDrafts(prev => ({ ...prev, psychology: drafts.psychology }));
      setDrafts(prev => ({ ...prev, psychology: nextJson }));
      setPsychFormDirty(false);
      setStatus('已按最新表单参数刷新心理矩阵 JSON，现可存入工坊资料或导入会话。');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  const psychActionBlocked = kind === 'psychology' && psychFormDirty;

  async function handleLoadExistingPackage() {
    if (!loadSourceCharId || anyBusy) return;
    setError('');
    setStatus('');
    setPendingDuplicate(null);
    setLoadingExistingPackage(true);
    try {
      const pkg = await loadExistingCharacterPackageForWorkshop(repository, loadSourceCharId);
      setDrafts({
        character: pkg.characterJson,
        worldbook: pkg.worldbookJson ?? '',
        psychology: pkg.psychologyJson ?? '',
        preset: pkg.presetJson ?? '',
      });
      setHistories({ character: [], worldbook: [], psychology: [], preset: [] });
      setUndoDrafts({});
      handleCharDraftChange(pkg.characterDraftText);
      if (pkg.psychologyJson) {
        const psychChecked = validateWorkshopAsset('psychology', pkg.psychologyJson, {
          characterName: pkg.characterName,
        });
        if (psychChecked.ok && psychChecked.normalized) {
          const mapped = psychologyDraftToForm(
            psychChecked.normalized as WorkshopPsychologyDraft,
            pkg.characterName,
          );
          setPsychForm(mapped);
          psychSyncedTurningPointsRef.current = mapped.turningPoints;
          setPsychFormDirty(false);
          setNumDrafts({});
        }
      } else {
        setPsychForm({ ...DEFAULT_PSYCHOLOGY_FORM, characterName: pkg.characterName });
        psychSyncedTurningPointsRef.current = '';
        setPsychFormDirty(false);
        setNumDrafts({});
      }
      setLoadedExistingPackage({
        characterId: pkg.characterId,
        characterName: pkg.characterName,
        notes: pkg.notes,
      });
      const loadedParts = [
        '人物卡',
        pkg.worldbookJson ? `世界书「${pkg.worldbookTitle}」` : null,
        pkg.psychologyJson ? `心理矩阵（${pkg.psychologySourceLabel}）` : null,
        pkg.presetJson ? `风格包（来自「${pkg.presetName}」）` : null,
      ].filter(Boolean);
      const noteSuffix = pkg.notes.length ? `；未载入项：${pkg.notes.join('；')}` : '';
      setStatus(
        `已载入「${pkg.characterName}」的独立副本（${loadedParts.join('、')}）${noteSuffix}。当前修改不会改动原角色与原预设，完成后可另存新版本到工坊资料库。`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoadingExistingPackage(false);
    }
  }

  function resolveDraftLibraryName(): string | undefined {
    const baseName = kind === 'psychology' && psychForm.characterName.trim()
      ? `${psychForm.characterName.trim()} · 心理矩阵`
      : undefined;
    if (!loadedExistingPackage) return baseName;
    if (baseName) return `${baseName}（修订）`;
    const charName = loadedExistingPackage.characterName;
    if (kind === 'character') return `${charName} · 人物卡（修订）`;
    if (kind === 'worldbook') return `${charName} · 世界书（修订）`;
    if (kind === 'psychology') return `${charName} · 心理矩阵（修订）`;
    return `${charName} · 风格包（修订）`;
  }

  async function executeSaveDraftToLibrary(overwriteByName: boolean) {
    if (!validation.ok || !draftJson.trim() || savingToLibrary || importing || psychActionBlocked) return;
    setError('');
    setStatus('');
    setPendingDuplicate(null);
    setSavingToLibrary(true);
    try {
      const saved = await saveWorkshopLibraryItem(repository, {
        kind,
        name: resolveDraftLibraryName(),
        payloadJson: draftJson,
        overwriteByName: loadedExistingPackage ? false : overwriteByName,
      });
      await onChanged();
      setStatus(
        loadedExistingPackage
          ? `已将修改后的${meta.label}另存为新版本「${saved.name}」到工坊资料库（原角色与原资产未被覆盖）。`
          : overwriteByName
            ? `已覆盖更新工坊资料「${saved.name}」。`
            : kind === 'preset'
              ? `已将风格包「${saved.name}」存入「工坊资料」；可在预设编辑器图层按钮中一键叠加到任意基底预设。`
              : `已将${meta.label}「${saved.name}」存入「工坊资料」，可在工坊资料库随时编辑、导入或导出。`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSavingToLibrary(false);
    }
  }

  async function saveDraftToLibrary() {
    if (!validation.ok || !draftJson.trim() || savingToLibrary || importing || psychActionBlocked) return;
    if (loadedExistingPackage) {
      await executeSaveDraftToLibrary(false);
      return;
    }
    setError('');
    setStatus('');
    const dup = await findWorkshopLibraryDuplicate(repository, {
      kind,
      name: resolveDraftLibraryName(),
      payloadJson: draftJson,
    });
    if (dup) {
      setPendingDuplicate({
        scope: 'draft-library',
        title: `工坊资料库中已存在「${dup.item.name}」`,
        detail:
          dup.reason === 'same_content'
            ? '检测到完全相同的内容，是否覆盖更新现有项，还是另存为新副本？'
            : '检测到同名资料，是否覆盖更新现有项，还是另存为新副本？',
        allowKeepCopy: true,
      });
      return;
    }
    await executeSaveDraftToLibrary(false);
  }

  async function executeImportIntoTheater(resolution?: { overwrite: boolean; existingId?: string }) {
    if (!validation.ok || !validation.normalized || importing || savingToLibrary || psychActionBlocked) return;
    setError('');
    setStatus('');
    setPendingDuplicate(null);
    setImporting(true);
    try {
      if (kind === 'character') {
        const res = await importWorkshopCharacterBundle(
          workspace,
          repository,
          validation.normalized as WorkshopCharacterBundleDraft,
          resolution?.overwrite && resolution.existingId ? { overwriteCharacterId: resolution.existingId } : undefined,
        );
        await onChanged();
        setStatus(
          res.worldBook
            ? `${resolution?.overwrite ? '已覆盖更新' : '已创建'}人物卡「${res.character.name}」并绑定世界书「${res.worldBook.book.title}」（${res.worldBook.entries.length} 条）。`
            : `${resolution?.overwrite ? '已覆盖更新' : '已创建'}人物卡「${res.character.name}」。`,
        );
      } else if (kind === 'worldbook') {
        const res = await importWorkshopWorldBook(
          repository,
          validation.normalized as WorkshopWorldBookDraft,
          bindWorldCharId || undefined,
          resolution?.overwrite && resolution.existingId ? { overwriteBookId: resolution.existingId } : undefined,
        );
        await onChanged();
        const boundName = characters.find(c => c.id === bindWorldCharId)?.name;
        if (res.merged) {
          setStatus(`已合并至「${res.book.title}」（新增 ${res.addedCount} 条，更新 ${res.updatedCount} 条，共 ${res.entries.length} 条）。`);
        } else {
          setStatus(`已新建世界书「${res.book.title}」（${res.entries.length} 条）${boundName ? `并绑定至「${boundName}」` : ''}。`);
        }
      } else if (kind === 'psychology') {
        if (!targetSessionId) throw Error('请先选择一个目标会话。');
        const draft = validation.normalized as WorkshopPsychologyDraft;
        await importWorkshopPsychology(repository, targetSessionId, draft.coreConfig);
        await onChanged();
        const sessionTitle = sessions.find(s => s.id === targetSessionId)?.title ?? targetSessionId;
        setStatus(`已将心理矩阵写入会话「${sessionTitle}」。`);
      } else {
        const pack = validation.normalized as WorkshopStylePackDraft;
        await saveWorkshopLibraryItem(repository, {
          kind: 'preset',
          payloadJson: draftJson,
          name: pack.name,
          description: pack.description,
          overwriteByName: Boolean(resolution?.overwrite),
        });
        const applied = await applyStylePackToActivePreset(repository, pack, {
          replaceExistingBlocks: Boolean(resolution?.overwrite),
        });
        await onChanged();
        setStatus(`已将风格包「${pack.name}」存入工坊资料，并叠加到当前预设「${applied.presetName}」（新增 ${applied.addedCount} 段）。`);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setImporting(false);
    }
  }

  async function importIntoTheater() {
    if (!validation.ok || !validation.normalized || importing || savingToLibrary || psychActionBlocked) return;
    setError('');
    setStatus('');
    const dup = await findWorkspaceImportDuplicate(repository, kind, validation.normalized, {
      bindCharacterId: kind === 'worldbook' ? bindWorldCharId || undefined : undefined,
      targetSessionId: kind === 'psychology' ? targetSessionId || undefined : undefined,
    });
    if (dup) {
      setPendingDuplicate({
        scope: 'draft-import',
        existingId: dup.id,
        title: `${dup.detail}：「${dup.name}」`,
        detail:
          kind === 'psychology'
            ? '目标会话已有心理矩阵配置，继续将覆盖当前会话的心理矩阵。'
            : kind === 'preset'
              ? '选择「覆盖更新现有项」将替换同名风格段落，选择「仍保留为新副本」则会额外追加一份。'
              : '选择「覆盖更新现有项」将更新已有资产，选择「仍保留为新副本」则会创建新的一份。',
        allowKeepCopy: kind !== 'psychology',
      });
      return;
    }
    await executeImportIntoTheater();
  }

  const duplicatePromptNode = pendingDuplicate && (
    <div className="workshop-duplicate-box" role="alert">
      <strong>{pendingDuplicate.title}</strong>
      <p>{pendingDuplicate.detail}</p>
      <div className="inline-actions-row">
        <button
          type="button"
          className="btn-primary"
          disabled={anyBusy}
          onClick={() => {
            const current = pendingDuplicate;
            if (current.scope === 'wizard-library') void executeSavePackageToLibrary(true);
            else if (current.scope === 'wizard-import') void executeImportPackageIntoTheater(current.existingId);
            else if (current.scope === 'draft-library') void executeSaveDraftToLibrary(true);
            else void executeImportIntoTheater({ overwrite: true, existingId: current.existingId });
          }}
        >
          覆盖更新现有项
        </button>
        {pendingDuplicate.allowKeepCopy && (
          <button
            type="button"
            disabled={anyBusy}
            onClick={() => {
              const current = pendingDuplicate;
              if (current.scope === 'wizard-library') void executeSavePackageToLibrary(false);
              else if (current.scope === 'wizard-import') void executeImportPackageIntoTheater(undefined);
              else if (current.scope === 'draft-library') void executeSaveDraftToLibrary(false);
              else void executeImportIntoTheater({ overwrite: false });
            }}
          >
            仍保留为新副本
          </button>
        )}
        <button type="button" disabled={anyBusy} onClick={() => setPendingDuplicate(null)}>
          取消
        </button>
      </div>
    </div>
  );

  const iconTabs = (
    <div className="workshop-icon-tabs" role="tablist" aria-label="工坊模块">
      {ASSET_KINDS.map(item => (
        <button
          key={item}
          type="button"
          role="tab"
          aria-selected={activeTab === item && workshopMode === 'advanced'}
          aria-label={WORKSHOP_ASSET_META[item].label}
          title={`自定义 · ${WORKSHOP_ASSET_META[item].label}`}
          className={'icon-action-btn' + (activeTab === item && workshopMode === 'advanced' ? ' is-active' : '')}
          disabled={anyBusy}
          onClick={() => {
            setPendingDuplicate(null);
            setWorkshopMode('advanced');
            switchTab(item);
          }}
        >
          <Icon name={KIND_ICONS[item]}/>
        </button>
      ))}
      <button
        type="button"
        role="tab"
        aria-selected={activeTab === 'notes'}
        aria-label="标签"
        title="标签（多页即时便签）"
        className={'icon-action-btn' + (activeTab === 'notes' ? ' is-active' : '')}
        disabled={anyBusy}
        onClick={() => {
          setPendingDuplicate(null);
          switchTab('notes');
        }}
      >
        <Icon name="note"/>
      </button>
    </div>
  );

  const modeSwitch = activeTab !== 'notes' && (
    <div className="workshop-mode-switch" role="group" aria-label="工坊工作模式">
      <button
        type="button"
        className={'workshop-mode-pill' + (workshopMode === 'wizard' ? ' is-active' : '')}
        disabled={anyBusy}
        onClick={() => {
          setPendingDuplicate(null);
          setWorkshopMode('wizard');
        }}
      >
        标准
      </button>
      <button
        type="button"
        className={'workshop-mode-pill' + (workshopMode === 'bard' ? ' is-active' : '')}
        disabled={anyBusy}
        onClick={() => {
          setPendingDuplicate(null);
          setWorkshopMode('bard');
        }}
      >
        游吟诗人
      </button>
      <button
        type="button"
        className={'workshop-mode-pill' + (workshopMode === 'advanced' ? ' is-active' : '')}
        disabled={anyBusy}
        onClick={() => {
          setPendingDuplicate(null);
          setWorkshopMode('advanced');
        }}
      >
        自定义
      </button>
    </div>
  );

  const notesBody = (
    <section className="workshop-notes-shell" aria-label="工坊标签便签">
      <div className="workshop-notes-header">
        <div className="workshop-notes-title-group">
          <input
            className="workshop-note-title-input"
            aria-label="当前标签标题"
            placeholder="未命名标签"
            value={noteTitle}
            disabled={!noteLoaded || noteLoadFailed}
            onChange={e => handleNoteTitleChange(e.target.value)}
            onBlur={() => {
              if (!noteLoadFailed && noteDirtyRef.current) void persistScratchpad();
            }}
          />
          <small className="workshop-notes-status" role="status">
            {!noteLoaded
              ? '正在读取便签…'
              : noteLoadFailed
                ? '读取失败（已锁定编辑）'
                : noteSaveState === 'saving'
                  ? '正在自动保存…'
                  : noteSaveState === 'error'
                    ? '自动保存失败'
                    : noteUpdatedAt || noteSaveState === 'saved'
                      ? '已自动保存'
                      : ''}
          </small>
        </div>
        <div className="workshop-notes-actions">
          {noteLoadFailed ? (
            <button type="button" onClick={() => void reloadScratchpad()}>
              重新读取
            </button>
          ) : (
            <>
              {noteSaveState === 'error' && (
                <button type="button" onClick={() => void persistScratchpad()}>
                  重试保存
                </button>
              )}
              <button
                type="button"
                className="icon-action-btn"
                aria-label="送入灵感扩写"
                title="将当前标签内容送入标准工坊向导"
                disabled={!noteLoaded || !noteContent.trim() || anyBusy}
                onClick={() => {
                  const text = noteContent.trim();
                  if (!text) return;
                  setImportedCard(null);
                  setRawFirstMes('');
                  handleCharDraftChange(text);
                  setWorkshopMode('wizard');
                  setWizardStep(1);
                  setActiveTab('character');
                  setStatus('已将当前便签送入工坊原料框，点击下方按钮即可开始扩写或编译。');
                }}
              >
                <Icon name="send"/>
              </button>
              <button
                type="button"
                className={'icon-action-btn' + (notebookOpen ? ' is-active' : '')}
                aria-label="打开标签簿"
                title="打开标签簿"
                disabled={!noteLoaded}
                onClick={() => setNotebookOpen(o => !o)}
              >
                <Icon name="books"/>
              </button>
              <button
                type="button"
                className="icon-action-btn"
                aria-label="新建标签"
                title="新建标签"
                disabled={!noteLoaded}
                onClick={() => void handleCreateNewNote()}
              >
                <Icon name="plus"/>
              </button>
            </>
          )}
        </div>
      </div>

      <DismissibleBanner kind="error" message={noteError} onDismiss={() => setNoteError('')} />

      {notebookOpen && (
        <div className="workshop-notebook-drawer" role="region" aria-label="标签簿">
          <div className="workshop-notebook-drawer-head">
            <strong>标签簿（{notesList.length}）</strong>
            <button
              type="button"
              className="icon-action-btn"
              aria-label="关闭标签簿"
              title="关闭标签簿"
              onClick={() => setNotebookOpen(false)}
            >
              <Icon name="close"/>
            </button>
          </div>
          <div className="workshop-notebook-list">
            {notesList.map(item => {
              const isCurrent = item.id === activeNoteId;
              const displayTitle = item.title.trim() || '未命名标签';
              const preview = item.content.replace(/\s+/g, ' ').trim().slice(0, 60);
              return (
                <div
                  key={item.id}
                  className={'workshop-notebook-item' + (isCurrent ? ' is-active' : '')}
                >
                  <button
                    type="button"
                    className="workshop-notebook-select"
                    onClick={() => void handleSelectNote(item.id)}
                  >
                    <strong>{displayTitle}</strong>
                    <small>
                      {preview || '空白标签'}
                      {item.updatedAt ? ` · ${new Date(item.updatedAt).toLocaleString()}` : ''}
                    </small>
                  </button>
                  <ConfirmButton
                    iconOnly
                    label={`删除标签 ${displayTitle}`}
                    question={`删除「${displayTitle}」？`}
                    onConfirm={() => handleDeleteNote(item.id)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      )}

      <textarea
        className="workshop-notes-textarea"
        aria-label="工坊即时便签"
        placeholder="随时记录角色灵感、台词片段、世界观设想或文风笔记；支持通过右上角标签簿与加号管理多张标签，内容自动保存。"
        value={noteContent}
        disabled={!noteLoaded || noteLoadFailed}
        onChange={e => handleNoteChange(e.target.value)}
        onBlur={() => {
          if (!noteLoadFailed && noteDirtyRef.current) void persistScratchpad();
        }}
      />
    </section>
  );

  const wizardBody = (
    <div className="workshop-wizard-shell">
      <DismissibleBanner kind="error" message={error} onDismiss={() => setError('')} />
      <DismissibleBanner kind="status" message={status} onDismiss={() => setStatus('')} />

      <nav className="workshop-stepper" aria-label="标准工坊编译步骤">
        {([
          [1, '① 原料'],
          [2, '② 蓝图'],
          [3, '③ 编译入库'],
        ] as const).map(([stepNum, label]) => {
          const canJump = stepNum === 1 || (stepNum === 2 && (Boolean(seedOutput) || Boolean(blueprintText))) || (stepNum === 3 && Boolean(compiledPackage));
          return (
            <button
              key={stepNum}
              type="button"
              className={
                'workshop-step-tab' +
                (wizardStep === stepNum ? ' is-active' : '') +
                (wizardStep > stepNum ? ' is-done' : '')
              }
              disabled={anyBusy || (!canJump && wizardStep !== stepNum)}
              onClick={() => setWizardStep(stepNum)}
            >
              {label}
            </button>
          );
        })}
      </nav>

      {wizardStep === 1 && (
        <section className="workshop-wizard-card" aria-label="步骤一：原料输入与智能分流">
          <div className="workshop-col-header">
            <strong>投料入口{modelLabel ? ` · ${modelLabel}` : ''}</strong>
            <div className="workshop-char-draft-meta">
              <small className="workshop-notes-status" role="status">
                {!charDraftLoaded
                  ? '正在读取草稿…'
                  : charDraftLoadFailed
                    ? '读取失败'
                    : charDraftSaveState === 'saving'
                      ? '正在保存草稿…'
                      : charDraftUpdatedAt
                        ? `自动保存 · ${new Date(charDraftUpdatedAt).toLocaleTimeString()}`
                        : '自动保存于本机'}
              </small>
              <input
                ref={cardFileInputRef}
                type="file"
                accept=".json,.png,application/json,image/png"
                style={{ display: 'none' }}
                onChange={e => {
                  const file = e.target.files?.[0];
                  e.currentTarget.value = '';
                  void handleCardFileSelected(file);
                }}
              />
              <button
                type="button"
                className="workshop-text-btn"
                disabled={anyBusy}
                onClick={() => cardFileInputRef.current?.click()}
              >
                导入 ST 卡 (PNG/JSON)
              </button>
              <button
                type="button"
                className="workshop-text-btn"
                disabled={anyBusy}
                onClick={resetCharacterDraftTemplate}
              >
                重置模板
              </button>
            </div>
          </div>

          <DismissibleBanner kind="error" message={charDraftError} onDismiss={() => setCharDraftError('')} />

          {importedCard && (
            <div className="workshop-route-banner is-c1">
              <span>已载入 ST 角色卡「{importedCard.name}」（保留原开场白 {importedCard.firstMessage.length} 字）</span>
              <button
                type="button"
                className="workshop-text-btn"
                disabled={anyBusy}
                onClick={() => {
                  setImportedCard(null);
                  setRawFirstMes('');
                }}
              >
                清除卡导入
              </button>
            </div>
          )}

          <textarea
            className="workshop-char-draft-textarea"
            aria-label="人物设定完整文稿"
            rows={11}
            disabled={!charDraftLoaded || charDraftLoadFailed || anyBusy}
            value={charDraft}
            placeholder="输入几句极简灵感（<500字将自动进入 Stage 0 扩写），或粘贴完整人设 / 拖入 ST 角色卡…"
            onChange={e => handleCharDraftChange(e.target.value)}
            onBlur={() => {
              if (!charDraftLoadFailed && !charDraftSubmittedRef.current && charDraftDirtyRef.current) {
                void persistCharacterDraft();
              }
            }}
          />

          <div className="workshop-hints-grid">
            <label>扩充深度（灵感模式）
              <select
                value={expansionDepth}
                disabled={anyBusy || Boolean(importedCard)}
                onChange={e => setExpansionDepth(e.target.value as ExpansionDepth)}
              >
                <option value="enriched">深度丰满 (enriched · 补全背景与弧光)</option>
                <option value="faithful">强忠实 (faithful · 仅润色与具象化)</option>
              </select>
            </label>
            <label>题材偏好（可选）
              <input
                placeholder="留空由 AI 自动识别，如：轻喜剧日常 / 悬疑权谋"
                value={hintGenre}
                disabled={anyBusy || Boolean(importedCard)}
                onChange={e => setHintGenre(e.target.value)}
              />
            </label>
            <label>内容分级（可选）
              <select
                value={hintRating}
                disabled={anyBusy || Boolean(importedCard)}
                onChange={e => setHintRating(e.target.value as ContentRating | '')}
              >
                <option value="">自动判定</option>
                {(Object.keys(RATING_LABELS) as ContentRating[]).map(r => (
                  <option key={r} value={r}>{RATING_LABELS[r]}</option>
                ))}
              </select>
            </label>
            <label>文风关键词（可选）
              <input
                placeholder="如：冷冽写实 / 轻快吐槽 / 古典细腻"
                value={hintStyleRef}
                disabled={anyBusy || Boolean(importedCard)}
                onChange={e => setHintStyleRef(e.target.value)}
              />
            </label>
          </div>

          <div className="workshop-intensity-bar" role="radiogroup" aria-label="叙事卡模式">
            <div className="workshop-intensity-head">
              <strong>叙事卡模式</strong>
              <div className="workshop-mode-switch">
                {NARRATIVE_MODE_OPTIONS.map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={narrativeMode === opt.id}
                    disabled={anyBusy}
                    className={'workshop-mode-pill' + (narrativeMode === opt.id ? ' is-active' : '')}
                    onClick={() => setNarrativeMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <p className="hint">{NARRATIVE_MODE_OPTIONS.find(o => o.id === narrativeMode)?.desc}</p>
          </div>

          <div className="workshop-intensity-bar" role="radiogroup" aria-label="编译模式">
            <div className="workshop-intensity-head">
              <strong>编译模式</strong>
              <div className="workshop-mode-switch">
                {COMPILE_INTENSITY_OPTIONS.map(opt => (
                  <button
                    key={opt.id}
                    type="button"
                    role="radio"
                    aria-checked={compileIntensity === opt.id}
                    disabled={anyBusy}
                    className={'workshop-mode-pill' + (compileIntensity === opt.id ? ' is-active' : '')}
                    onClick={() => setCompileIntensity(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <p className="hint">{COMPILE_INTENSITY_OPTIONS.find(o => o.id === compileIntensity)?.desc}</p>
          </div>

          <div className={'workshop-route-banner ' + (routeDecision.stage === 'c0' ? 'is-c0' : 'is-c1')}>
            <div>
              <strong>
                智能分流：{routeDecision.stage === 'c0'
                  ? 'Stage 0 灵感扩写 → 确认 → 编译'
                  : `直通 Stage 1 架构解构（${COMPILE_INTENSITY_LABEL[compileIntensity]}）`}
              </strong>
              <p className="hint">{routeDecision.reason}</p>
            </div>
            {!importedCard && (
              <label className="workshop-checkbox-field">
                <input
                  type="checkbox"
                  checked={forceSeedExpand}
                  disabled={anyBusy}
                  onChange={e => setForceSeedExpand(e.target.checked)}
                />
                强制灵感扩写
              </label>
            )}
          </div>

          <div className="workshop-wizard-actions">
            {compilerRunning ? (
              <button type="button" onClick={() => abortRef.current?.abort()}>
                <Icon name="stop"/> 停止执行
              </button>
            ) : routeDecision.stage === 'c0' ? (
              <>
                <button
                  type="button"
                  disabled={!charDraftLoaded || charDraftLoadFailed || anyBusy}
                  onClick={() => void startWizardBlueprint()}
                >
                  跳过扩写，直通 Stage 1 蓝图
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={!charDraftLoaded || charDraftLoadFailed || anyBusy}
                  onClick={() => void startWizardSeedExpand()}
                >
                  <Icon name="send"/> 开始灵感扩写（Stage 0）
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn-primary"
                disabled={!charDraftLoaded || charDraftLoadFailed || anyBusy}
                onClick={() => void startWizardBlueprint()}
              >
                <Icon name="send"/> 生成题材画像与{COMPILE_INTENSITY_LABEL[compileIntensity]}蓝图（Stage 1）
              </button>
            )}
          </div>
        </section>
      )}

      {wizardStep === 2 && (
        <section className="workshop-wizard-card" aria-label="步骤二：扩写与蓝图人机确认卡点">
          {compilerRunning && (
            <div className="workshop-turn workshop-turn-assistant">
              <small>{compilerProgressText || '正在处理…'}</small>
              <pre>{streamingText || '正在生成…'}</pre>
            </div>
          )}

          {seedOutput && (
            <div className="workshop-seed-review">
              <div className="workshop-col-header">
                <strong>Stage 0 灵感扩写确认 · 推断题材：{seedOutput.detectedGenre}</strong>
                <div className="workshop-draft-btns">
                  <button type="button" disabled={anyBusy} onClick={() => void startWizardSeedExpand()}>
                    <Icon name="refresh"/> 重骰扩写
                  </button>
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() => void startWizardSeedExpand(expansionDepth === 'enriched' ? 'faithful' : 'enriched')}
                  >
                    切换为 {expansionDepth === 'enriched' ? '强忠实 (faithful)' : '深度丰满 (enriched)'}
                  </button>
                </div>
              </div>

              {seedOutput.addedElementsSummary.length > 0 && (
                <div className="workshop-added-summary">
                  <strong>本次新增补充设定核对（请确认未偏离原核）：</strong>
                  <ul>
                    {seedOutput.addedElementsSummary.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="workshop-seed-grid">
                <label>完整人设文稿（可微调，确认后强制走 Stage 1 合规清洗）
                  <textarea
                    rows={12}
                    disabled={anyBusy}
                    value={seedOutput.richCharacterDoc}
                    onChange={e => setSeedOutput(prev => (prev ? { ...prev, richCharacterDoc: e.target.value } : prev))}
                  />
                </label>
                <label>电影感开场白（独立保真传入 Stage 2）
                  <textarea
                    rows={12}
                    disabled={anyBusy}
                    value={seedOutput.refinedFirstMessage}
                    onChange={e => {
                      const val = e.target.value;
                      setRawFirstMes(val);
                      setSeedOutput(prev => (prev ? { ...prev, refinedFirstMessage: val } : prev));
                    }}
                  />
                </label>
              </div>

              <div className="workshop-wizard-actions">
                <button type="button" disabled={anyBusy} onClick={() => setWizardStep(1)}>返回修改原料</button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={anyBusy || !seedOutput.richCharacterDoc.trim()}
                  onClick={() => void startWizardBlueprint(seedOutput.richCharacterDoc, seedOutput.refinedFirstMessage)}
                >
                  <Icon name="check"/> 保存微调并生成架构蓝图（Stage 1）
                </button>
              </div>
            </div>
          )}

          {blueprintText && (
            <div className="workshop-blueprint-review">
              <div className="workshop-col-header">
                <strong>
                  Stage 1《V2 引擎重构蓝图》确认 · {narrativeMode === 'director' ? '导演卡 · ' : ''}{COMPILE_INTENSITY_LABEL[compileIntensity]}模式
                </strong>
                <button
                  type="button"
                  className="workshop-text-btn"
                  disabled={anyBusy}
                  onClick={() => void startWizardBlueprint(seedOutput?.richCharacterDoc)}
                >
                  <Icon name="refresh"/> 重新生成蓝图
                </button>
              </div>

              {archetypeSummary && (
                <div className="workshop-badge-row" aria-label="题材画像摘要">
                  {narrativeMode === 'director' && <span className="workshop-badge is-on">导演卡（第三方全剧情）</span>}
                  {archetypeSummary.genre && <span className="workshop-badge">题材：{archetypeSummary.genre}</span>}
                  {archetypeSummary.rating && (
                    <span className="workshop-badge">分级：{RATING_LABELS[archetypeSummary.rating] ?? archetypeSummary.rating}</span>
                  )}
                  {archetypeSummary.enableIntimacyModule !== undefined && (
                    <span className={'workshop-badge ' + (archetypeSummary.enableIntimacyModule ? 'is-on' : 'is-off')}>
                      亲密模块：{archetypeSummary.enableIntimacyModule ? '开启' : '关闭'}
                    </span>
                  )}
                  {archetypeSummary.enableDarkOrCrisisArc !== undefined && (
                    <span className={'workshop-badge ' + (archetypeSummary.enableDarkOrCrisisArc ? 'is-on' : 'is-off')}>
                      暗黑/危机弧光：{archetypeSummary.enableDarkOrCrisisArc ? '开启' : '关闭'}
                    </span>
                  )}
                  {archetypeSummary.supportsAgeProgression && (
                    <span className="workshop-badge is-on">跨龄/穿越门控：开启</span>
                  )}
                  {archetypeSummary.primaryOverlayTypes.map(ov => (
                    <span key={ov} className="workshop-badge is-overlay">覆层：{ov}</span>
                  ))}
                </div>
              )}

              <details open={!seedOutput}>
                <summary>查看 / 微调重构蓝图全文（Markdown）</summary>
                <textarea
                  rows={12}
                  disabled={anyBusy}
                  value={blueprintText}
                  onChange={e => {
                    setBlueprintText(e.target.value);
                    setArchetypeSummary(parseBlueprintArchetypeSummary(e.target.value));
                  }}
                />
              </details>

              <div className="workshop-wizard-actions">
                {compilerRunning ? (
                  <button type="button" onClick={() => abortRef.current?.abort()}>
                    <Icon name="stop"/> 停止执行
                  </button>
                ) : (
                  <>
                    <button type="button" disabled={anyBusy} onClick={() => setWizardStep(1)}>返回上一步</button>
                    <button
                      type="button"
                      className="btn-primary"
                      disabled={anyBusy || !blueprintText.trim()}
                      onClick={() => void startWizardCompileModules()}
                    >
                      <Icon name="send"/> 确认蓝图并并发编译三件套（Stage 2 + 门禁）
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {wizardStep === 3 && (
        <section className="workshop-wizard-card" aria-label="步骤三：并发编译与门禁体检入库">
          <div className="workshop-col-header">
            <strong>Stage 2 & 3 · 三件套并发编译与确定性门禁</strong>
            {compilerRunning ? (
              <button type="button" onClick={() => abortRef.current?.abort()}>
                <Icon name="stop"/> 停止编译
              </button>
            ) : (
              <button type="button" disabled={anyBusy || !blueprintText.trim()} onClick={() => void startWizardCompileModules()}>
                <Icon name="refresh"/> 重新并发编译
              </button>
            )}
          </div>

          {compilerProgressText && (
            <p className="hint" role="status">{compilerProgressText}</p>
          )}

          <div className="workshop-module-cards">
            {(['bundle', 'fsm', 'style'] as const).map(mod => {
              const st = moduleStatuses[mod];
              const modErrors = compiledPackage?.errors.filter(e => e.module === mod) ?? [];
              const attempts = repairAttempts[mod];
              const stateText = st === 'compiling'
                ? '并发编译中…'
                : st === 'validating'
                  ? '门禁体检中…'
                  : st === 'repairing'
                    ? `C5 定向修复中 (第 ${attempts} 次)…`
                    : st === 'passed'
                      ? (attempts > 0 ? `已修复并绿灯 (修 ${attempts} 次)` : '门禁绿灯通过')
                      : st === 'failed'
                        ? `未通过 (${modErrors.length} 处报错)`
                        : '等待中';
              return (
                <div key={mod} className={`workshop-module-card is-${st}`}>
                  <div className="workshop-module-card-head">
                    <strong>{COMPILE_MODULE_LABELS[mod]}</strong>
                    <span className="workshop-module-status">{stateText}</span>
                  </div>
                  {compiledPackage && mod === 'bundle' && (
                    <small className="hint">
                      角色：{compiledPackage.bundle.name} · 动态示例 {compiledPackage.bundle.dynamicExamples?.length ?? 0} 档 · 纯事实 {compiledPackage.bundle.loreFacts?.length ?? 0} 条
                    </small>
                  )}
                  {compiledPackage && mod === 'fsm' && (
                    <small className="hint">
                      题材：{compiledPackage.fsm.archetype?.genre} · 数值维度 {compiledPackage.fsm.numericFields?.length ?? 0} 个 · 规则 {compiledPackage.fsm.stressRules?.length ?? 0} 条
                    </small>
                  )}
                  {compiledPackage && mod === 'style' && (
                    <small className="hint">
                      风格：{compiledPackage.style.stylePackName} · 条件覆层 {Object.keys(compiledPackage.style.conditionalOverlays ?? {}).length} 个
                    </small>
                  )}
                  {compiledPackage && !compilerRunning && (
                    <div className="workshop-module-card-actions">
                      <button
                        type="button"
                        className="workshop-text-btn"
                        disabled={anyBusy}
                        onClick={() => void retrySingleCompilerModule(mod)}
                      >
                        <Icon name="refresh"/> {modErrors.length > 0 ? '定向修复本模块' : '单模块重洗'}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {compiledPackage && (
            <div className={'workshop-validation ' + (compiledPackage.errors.length === 0 ? 'is-ok' : 'is-bad')}>
              <strong>
                {compiledPackage.errors.length === 0
                  ? (compiledPackage.compileIntensity === 'raw'
                    ? `✓ 门禁 0 报错（${compiledPackage.narrativeMode === 'director' ? '导演卡 · ' : ''}原味模式）：结构引用、迟滞防抖、防截断锁与成年底线均已达标`
                    : compiledPackage.compileIntensity === 'standard'
                      ? `✓ 门禁 0 报错（${compiledPackage.narrativeMode === 'director' ? '导演卡 · ' : ''}标准模式）：常驻层洁净，动态覆层保留原味，迟滞与步长锁达标`
                      : `✓ 确定性门禁 0 报错（${compiledPackage.narrativeMode === 'director' ? '导演卡 · ' : ''}清洗模式）：常驻层 100% 洁净，迟滞防抖与防截断步长锁均已达标`)
                  : `✕ 门禁拦截到 ${compiledPackage.errors.length} 项违规（支持单模块重修或切入自定义微调）`}
              </strong>
              {compiledPackage.errors.length > 0 && (
                <ul>
                  {compiledPackage.errors.map((err, i) => (
                    <li key={i}>
                      <code>[{err.module}] {err.code}</code> {err.path ? `(${err.path}) ` : ''}— {err.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {compiledPackage && (
            <details>
              <summary>查看原生三件套 JSON（character_bundle / psych_fsm / style_pack）</summary>
              <pre className="workshop-spec-json-preview">
                {JSON.stringify(
                  {
                    character_bundle: compiledPackage.bundle,
                    psych_fsm: compiledPackage.fsm,
                    style_pack: compiledPackage.style,
                  },
                  null,
                  2,
                )}
              </pre>
            </details>
          )}

          <div className="workshop-import-bar">
            <label className="workshop-inline-field">
              <span>心理矩阵写入目标</span>
              <select value={wizardTargetSessionId} disabled={anyBusy} onChange={e => setWizardTargetSessionId(e.target.value)}>
                <option value="">自动为新角色建立主线对话并写入（推荐）</option>
                {sessions.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
              </select>
            </label>
            <label className="workshop-checkbox-field">
              <input
                type="checkbox"
                checked={overlayOnImport}
                disabled={anyBusy}
                onChange={e => setOverlayOnImport(e.target.checked)}
              />
              导入时自动创建并绑定专属预设（叠加风格包）
            </label>

            {pendingDuplicate && (pendingDuplicate.scope === 'wizard-library' || pendingDuplicate.scope === 'wizard-import') && duplicatePromptNode}

            <div className="workshop-import-actions">
              <button
                type="button"
                disabled={anyBusy}
                onClick={() => setWorkshopMode('advanced')}
              >
                切入自定义微调
              </button>
              <button
                type="button"
                disabled={anyBusy || !compiledPackage || compiledPackage.errors.length > 0}
                onClick={() => void savePackageToLibrary()}
              >
                <Icon name="archive"/> {savingToLibrary ? '正在存入…' : '全部存入工坊资料'}
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={anyBusy || !compiledPackage || compiledPackage.errors.length > 0}
                onClick={() => void importPackageIntoTheater()}
              >
                <Icon name="check"/> {importing ? '正在打包导入…' : '一键打包导入剧场'}
              </button>
            </div>
          </div>
        </section>
      )}
    </div>
  );

  const advancedBody = (
    <>
      <DismissibleBanner kind="error" message={error} onDismiss={() => setError('')} />
      <DismissibleBanner kind="status" message={status} onDismiss={() => setStatus('')} />

      {characters.length > 0 && (
        <div className="workshop-load-existing-bar">
          <div className="workshop-load-existing-controls">
            <label className="workshop-inline-field">
              <span>载入已有角色包定向修改</span>
              <select
                value={loadSourceCharId}
                disabled={anyBusy}
                onChange={e => setLoadSourceCharId(e.target.value)}
              >
                <option value="">请选择角色…</option>
                {characters.map(c => (
                  <option key={c.id} value={c.id}>
                    {c.name}{c.cardRole === 'director' ? '（导演卡）' : c.cardRole === 'bard' ? '（游吟诗人）' : ''}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={anyBusy || !loadSourceCharId}
              onClick={() => void handleLoadExistingPackage()}
            >
              <Icon name="upload"/> {loadingExistingPackage ? '正在载入…' : '载入四件套'}
            </button>
          </div>
          {loadedExistingPackage && (
            <div className="workshop-load-existing-active" role="status">
              <span>
                定向修改副本：<b>{loadedExistingPackage.characterName}</b>（只读提取，不覆盖原角色与原预设）
              </span>
              <button
                type="button"
                className="workshop-text-btn"
                disabled={anyBusy}
                onClick={() => setLoadedExistingPackage(null)}
              >
                退出定向标记
              </button>
            </div>
          )}
        </div>
      )}

      <div className="workshop-grid">
        <section className="workshop-chat-col" aria-label={`${meta.label}表单`}>
          <div className="workshop-col-header">
            <strong>{meta.label}{modelLabel ? ` · ${modelLabel}` : ''}</strong>
            {kind === 'character' && (
              <div className="workshop-char-draft-meta">
                <small className="workshop-notes-status" role="status">
                  {!charDraftLoaded
                    ? '正在读取草稿…'
                    : charDraftLoadFailed
                      ? '读取失败'
                      : charDraftSubmitted
                        ? '定稿已提交（不再自动保存）'
                        : charDraftSaveState === 'saving'
                          ? '正在保存草稿…'
                          : charDraftSaveState === 'error'
                            ? '保存失败'
                            : charDraftFinalized
                              ? '已定稿 · 自动保存于本机'
                              : charDraftUpdatedAt
                                ? `草稿已保存 · ${new Date(charDraftUpdatedAt).toLocaleTimeString()}`
                                : '自动保存于本机'}
                </small>
                {charDraftLoadFailed ? (
                  <button type="button" onClick={() => void reloadCharacterDraft()}>重新读取</button>
                ) : (
                  <button
                    type="button"
                    className="workshop-text-btn"
                    disabled={anyBusy}
                    title="清空并恢复初始模板"
                    onClick={resetCharacterDraftTemplate}
                  >
                    重置模板
                  </button>
                )}
              </div>
            )}
          </div>

          {kind === 'character' && (
            <div className="workshop-form-stack workshop-char-draft-stack">
              <DismissibleBanner kind="error" message={charDraftError} onDismiss={() => setCharDraftError('')} />
              <textarea
                className="workshop-char-draft-textarea"
                aria-label="人物设定完整文稿"
                rows={14}
                disabled={!charDraftLoaded || charDraftLoadFailed || anyBusy}
                value={charDraft}
                onChange={e => handleCharDraftChange(e.target.value)}
                onBlur={() => {
                  if (!charDraftLoadFailed && !charDraftSubmittedRef.current && charDraftDirtyRef.current) {
                    void persistCharacterDraft();
                  }
                }}
              />
            </div>
          )}

          {kind === 'psychology' && (
            <div className="workshop-form-stack">
              <div className="workshop-form-2col">
                <label>
                  <span className="workshop-field-label">
                    角色名称
                    {!psychForm.characterName.trim() && <span className="workshop-pending-hint">待填写</span>}
                  </span>
                  <input
                    disabled={anyBusy}
                    placeholder="待填写"
                    value={psychForm.characterName}
                    onChange={e => updatePsychForm(f => ({ ...f, characterName: e.target.value }))}
                  />
                </label>
                <label>情绪变化幅度
                  <select disabled={anyBusy} value={psychForm.volatility} onChange={e => updatePsychForm(f => ({ ...f, volatility: e.target.value as PsychologyVolatility }))}>
                    <option value="steady">克制慢热</option>
                    <option value="balanced">适中自然</option>
                    <option value="volatile">剧烈敏感</option>
                  </select>
                </label>
              </div>
              <div className="workshop-sliders-grid">
                {([
                  ['bond', '情感羁绊'],
                  ['trust', '真心信任'],
                  ['guardedness', '心理戒备'],
                  ['sanity', '理智防线'],
                ] as const).map(([field, label]) => (
                  <label key={field} className="workshop-slider-row">
                    <span>{label}：<b>{psychForm[field]}</b></span>
                    <input type="range" min={0} max={100} disabled={anyBusy} value={psychForm[field]} onChange={e => updatePsychForm(f => ({ ...f, [field]: Number(e.target.value) }))}/>
                  </label>
                ))}
              </div>
              <div className="workshop-subhead"><span>甜点区（亲密调节器）</span></div>
              <div className="workshop-sliders-3col">
                {([
                  ['arousal', '生理唤起'],
                  ['acceptance', '心理接纳度'],
                  ['stamina', '体力耐受'],
                ] as const).map(([field, label]) => (
                  <label key={field} className="workshop-slider-row">
                    <span>{label}：<b>{psychForm[field]}</b></span>
                    <input type="range" min={0} max={100} disabled={anyBusy} value={psychForm[field]} onChange={e => updatePsychForm(f => ({ ...f, [field]: Number(e.target.value) }))}/>
                  </label>
                ))}
              </div>
              <label>
                <span className="workshop-field-label">
                  亲密偏好
                  {!psychForm.intimacyPreferences.trim() && <span className="workshop-pending-hint">待填写</span>}
                </span>
                <textarea rows={2} disabled={anyBusy} placeholder="待填写" value={psychForm.intimacyPreferences} onChange={e => updatePsychForm(f => ({ ...f, intimacyPreferences: e.target.value }))}/>
              </label>
              <div className="workshop-subhead">
                <span>自定义维度（可选）</span>
                <button
                  type="button"
                  className="icon-action-btn"
                  title="添加自定义维度"
                  aria-label="添加自定义维度"
                  disabled={anyBusy}
                  onClick={() => {
                    const nextDim: WorkshopCustomDimension = {
                      id: `dim-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                      label: '',
                      initial: 50,
                      decayEnabled: false,
                      decayToward: 0,
                      decayRate: 5,
                    };
                    updatePsychForm(f => ({ ...f, customDimensions: [...f.customDimensions, nextDim] }));
                  }}
                ><Icon name="plus"/></button>
              </div>
              {psychForm.customDimensions.length > 0 && (
                <div className="workshop-custom-dim-list">
                  {psychForm.customDimensions.map((dim, idx) => (
                    <div key={dim.id} className="workshop-custom-dim-row">
                      <input
                        aria-label={`自定义维度名称 ${idx + 1}`}
                        placeholder="待填写"
                        disabled={anyBusy}
                        value={dim.label}
                        onChange={e => updatePsychForm(f => ({
                          ...f,
                          customDimensions: f.customDimensions.map(d => d.id === dim.id ? { ...d, label: e.target.value } : d),
                        }))}
                      />
                      <label className="workshop-inline-num">初始
                        <input
                          type="number"
                          min={0}
                          max={100}
                          disabled={anyBusy}
                          value={readNumInput(`custom:${dim.id}:initial`, dim.initial)}
                          onChange={e => changeNumInput(`custom:${dim.id}:initial`, e.target.value, 0, 100, val =>
                            updatePsychForm(f => ({
                              ...f,
                              customDimensions: f.customDimensions.map(d => d.id === dim.id ? { ...d, initial: val } : d),
                            })),
                          )}
                          onBlur={e => blurNumInput(`custom:${dim.id}:initial`, e.currentTarget.value, 50, 0, 100, val =>
                            updatePsychForm(f => ({
                              ...f,
                              customDimensions: f.customDimensions.map(d => d.id === dim.id ? { ...d, initial: val } : d),
                            })),
                          )}
                        />
                      </label>
                      <label className="workshop-checkbox-field">
                        <input
                          type="checkbox"
                          disabled={anyBusy}
                          checked={dim.decayEnabled}
                          onChange={e => {
                            if (!e.target.checked) clearNumDraftKeys([`custom:${dim.id}:toward`, `custom:${dim.id}:rate`]);
                            updatePsychForm(f => ({
                              ...f,
                              customDimensions: f.customDimensions.map(d => d.id === dim.id ? { ...d, decayEnabled: e.target.checked } : d),
                            }));
                          }}
                        />每轮回落
                      </label>
                      {dim.decayEnabled && (
                        <>
                          <label className="workshop-inline-num">目标
                            <input
                              type="number"
                              min={0}
                              max={100}
                              disabled={anyBusy}
                              value={readNumInput(`custom:${dim.id}:toward`, dim.decayToward)}
                              onChange={e => changeNumInput(`custom:${dim.id}:toward`, e.target.value, 0, 100, val =>
                                updatePsychForm(f => ({
                                  ...f,
                                  customDimensions: f.customDimensions.map(d => d.id === dim.id ? { ...d, decayToward: val } : d),
                                })),
                              )}
                              onBlur={e => blurNumInput(`custom:${dim.id}:toward`, e.currentTarget.value, 0, 0, 100, val =>
                                updatePsychForm(f => ({
                                  ...f,
                                  customDimensions: f.customDimensions.map(d => d.id === dim.id ? { ...d, decayToward: val } : d),
                                })),
                              )}
                            />
                          </label>
                          <label className="workshop-inline-num">速率
                            <input
                              type="number"
                              min={1}
                              max={50}
                              disabled={anyBusy}
                              value={readNumInput(`custom:${dim.id}:rate`, dim.decayRate)}
                              onChange={e => changeNumInput(`custom:${dim.id}:rate`, e.target.value, 1, 50, val =>
                                updatePsychForm(f => ({
                                  ...f,
                                  customDimensions: f.customDimensions.map(d => d.id === dim.id ? { ...d, decayRate: val } : d),
                                })),
                              )}
                              onBlur={e => blurNumInput(`custom:${dim.id}:rate`, e.currentTarget.value, 5, 1, 50, val =>
                                updatePsychForm(f => ({
                                  ...f,
                                  customDimensions: f.customDimensions.map(d => d.id === dim.id ? { ...d, decayRate: val } : d),
                                })),
                              )}
                            />
                          </label>
                        </>
                      )}
                      <button
                        type="button"
                        className="icon-action-btn"
                        title="删除自定义维度"
                        aria-label={`删除自定义维度 ${dim.label || idx + 1}`}
                        disabled={anyBusy}
                        onClick={() => {
                          clearNumDraftKeys([`custom:${dim.id}:initial`, `custom:${dim.id}:toward`, `custom:${dim.id}:rate`]);
                          updatePsychForm(f => ({
                            ...f,
                            customDimensions: f.customDimensions.filter(d => d.id !== dim.id),
                          }));
                        }}
                      ><Icon name="close"/></button>
                    </div>
                  ))}
                </div>
              )}
              <label>
                <span className="workshop-field-label">
                  核心创伤与恐惧
                  {!psychForm.coreWound.trim() && <span className="workshop-pending-hint">待填写</span>}
                </span>
                <textarea rows={2} disabled={anyBusy} placeholder="待填写" value={psychForm.coreWound} onChange={e => updatePsychForm(f => ({ ...f, coreWound: e.target.value }))}/>
              </label>
              <label>
                <span className="workshop-field-label">
                  绝不触碰的底线
                  {!psychForm.hardLimits.trim() && <span className="workshop-pending-hint">待填写</span>}
                </span>
                <textarea rows={2} disabled={anyBusy} placeholder="待填写" value={psychForm.hardLimits} onChange={e => updatePsychForm(f => ({ ...f, hardLimits: e.target.value }))}/>
              </label>
              <label>
                <span className="workshop-field-label">
                  关系转折与补充规则
                  {!psychForm.turningPoints.trim() && <span className="workshop-pending-hint">待填写</span>}
                </span>
                <textarea rows={3} disabled={anyBusy} placeholder="待填写" value={psychForm.turningPoints} onChange={e => updatePsychForm(f => ({ ...f, turningPoints: e.target.value }))}/>
              </label>
              <details className="workshop-decay-details">
                <summary>高级：各维度自然回落与速率</summary>
                <div className="workshop-decay-list">
                  {DECAY_DIMENSIONS.map(item => {
                    const entry: WorkshopDimensionDecay = psychForm.dimensionDecays[item.key] ?? {
                      enabled: false,
                      toward: item.toward,
                      rate: item.rate,
                    };
                    return (
                      <div key={item.key} className="workshop-decay-row">
                        <label className="workshop-checkbox-field">
                          <input
                            type="checkbox"
                            disabled={anyBusy}
                            checked={entry.enabled}
                            onChange={e => {
                              const enabled = e.target.checked;
                              if (!enabled) clearNumDraftKeys([`decay:${item.key}:toward`, `decay:${item.key}:rate`]);
                              updatePsychForm(f => {
                                const prev = f.dimensionDecays[item.key] ?? { enabled: false, toward: item.toward, rate: item.rate };
                                return {
                                  ...f,
                                  dimensionDecays: {
                                    ...f.dimensionDecays,
                                    [item.key]: { ...prev, enabled },
                                  },
                                };
                              });
                            }}
                          />
                          <span>{item.label}</span>
                        </label>
                        {entry.enabled && (
                          <div className="workshop-decay-inputs">
                            <label className="workshop-inline-num">目标
                              <input
                                type="number"
                                min={0}
                                max={100}
                                disabled={anyBusy}
                                value={readNumInput(`decay:${item.key}:toward`, entry.toward)}
                                onChange={e => changeNumInput(`decay:${item.key}:toward`, e.target.value, 0, 100, toward =>
                                  updatePsychForm(f => {
                                    const prev = f.dimensionDecays[item.key] ?? { enabled: true, toward: item.toward, rate: item.rate };
                                    return {
                                      ...f,
                                      dimensionDecays: {
                                        ...f.dimensionDecays,
                                        [item.key]: { ...prev, toward },
                                      },
                                    };
                                  }),
                                )}
                                onBlur={e => blurNumInput(`decay:${item.key}:toward`, e.currentTarget.value, item.toward, 0, 100, toward =>
                                  updatePsychForm(f => {
                                    const prev = f.dimensionDecays[item.key] ?? { enabled: true, toward: item.toward, rate: item.rate };
                                    return {
                                      ...f,
                                      dimensionDecays: {
                                        ...f.dimensionDecays,
                                        [item.key]: { ...prev, toward },
                                      },
                                    };
                                  }),
                                )}
                              />
                            </label>
                            <label className="workshop-inline-num">速率
                              <input
                                type="number"
                                min={1}
                                max={50}
                                disabled={anyBusy}
                                value={readNumInput(`decay:${item.key}:rate`, entry.rate)}
                                onChange={e => changeNumInput(`decay:${item.key}:rate`, e.target.value, 1, 50, rate =>
                                  updatePsychForm(f => {
                                    const prev = f.dimensionDecays[item.key] ?? { enabled: true, toward: item.toward, rate: item.rate };
                                    return {
                                      ...f,
                                      dimensionDecays: {
                                        ...f.dimensionDecays,
                                        [item.key]: { ...prev, rate },
                                      },
                                    };
                                  }),
                                )}
                                onBlur={e => blurNumInput(`decay:${item.key}:rate`, e.currentTarget.value, item.rate, 1, 50, rate =>
                                  updatePsychForm(f => {
                                    const prev = f.dimensionDecays[item.key] ?? { enabled: true, toward: item.toward, rate: item.rate };
                                    return {
                                      ...f,
                                      dimensionDecays: {
                                        ...f.dimensionDecays,
                                        [item.key]: { ...prev, rate },
                                      },
                                    };
                                  }),
                                )}
                              />
                            </label>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </details>
            </div>
          )}

          {kind === 'worldbook' && (
            <div className="workshop-form-stack">
              <label>世界书条目需求
                <textarea rows={7} disabled={anyBusy} value={worldPrompt} onChange={e => setWorldPrompt(e.target.value)}/>
              </label>
            </div>
          )}

          {kind === 'preset' && (
            <div className="workshop-form-stack">
              <label>风格包要求
                <textarea rows={7} disabled={anyBusy} value={presetPrompt} onChange={e => setPresetPrompt(e.target.value)}/>
              </label>
            </div>
          )}

          <div className="workshop-compose-actions">
            {generating || compilerRunning ? (
              <button type="button" onClick={() => abortRef.current?.abort()}>
                <Icon name="stop"/> 停止生成
              </button>
            ) : (
              <button
                type="button"
                className="btn-primary"
                disabled={(kind === 'character' && (!charDraftLoaded || charDraftLoadFailed)) || anyBusy}
                onClick={submitForm}
              >
                <Icon name="send"/> {kind === 'character' ? '进入标准编译向导' : '提交工坊助手'}
              </button>
            )}
          </div>

          {draftJson.trim() && (
            <div className="workshop-compose">
              <label>微调当前草稿
                <textarea rows={2} disabled={anyBusy} value={refineInputs[kind]} onChange={e => setRefineInputs(prev => ({ ...prev, [kind]: e.target.value }))}/>
              </label>
              <div className="workshop-compose-actions">
                <button type="button" disabled={anyBusy || !refineInputs[kind].trim()} onClick={() => void runGeneration(refineInputs[kind], 'refine')}>
                  发送微调意见
                </button>
              </div>
            </div>
          )}
        </section>

        <section className="workshop-draft-col" aria-label="生成结果与导入">
          <div className="workshop-col-header">
            <strong>生成预览与导入</strong>
            <div className="workshop-draft-btns">
              {undoDrafts[kind] !== undefined && (
                <button type="button" disabled={anyBusy} onClick={() => {
                  updateDraft(undoDrafts[kind]!);
                  setUndoDrafts(prev => { const next = { ...prev }; delete next[kind]; return next; });
                  setStatus('已撤回上次覆盖。');
                }}>撤回</button>
              )}
              {history.length > 0 && (
                <button type="button" disabled={anyBusy} onClick={() => setHistories(prev => ({ ...prev, [kind]: [] }))}>清空记录</button>
              )}
            </div>
          </div>

          {generating && (
            <div className="workshop-turn workshop-turn-assistant">
              <small>正在生成…</small>
              <pre>{streamingText || '正在生成…'}</pre>
            </div>
          )}

          {draftJson.trim() && (
            <div className={'workshop-validation ' + (validation.ok ? 'is-ok' : 'is-bad')}>
              <strong>{validation.ok ? '✓ 已就绪' : '✕ 需修正'} · {validation.summary}</strong>
              {validation.errors.length > 0 && <ul>{validation.errors.map((err, i) => <li key={i}>{err}</li>)}</ul>}
              {validation.warnings.length > 0 && <ul className="workshop-warnings">{validation.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
            </div>
          )}

          {validation.ok && Boolean(validation.normalized) && kind === 'character' && (() => {
            const b = validation.normalized as WorkshopCharacterBundleDraft;
            return (
              <div className="workshop-preview-card">
                <p><b>姓名：</b>{b.character.name}</p>
                {b.character.description && <p><b>设定：</b>{b.character.description.slice(0, 220)}</p>}
                {b.character.personality && <p><b>性格：</b>{b.character.personality.slice(0, 160)}</p>}
                {b.worldBook && <p><b>同步事实世界书：</b>{b.worldBook.title}（{b.worldBook.entries.map(e => e.title).join('、')}）</p>}
              </div>
            );
          })()}

          {kind === 'worldbook' && rawWorldBookDraft && rawWorldBookDraft.entries.length > 0 && (
            <div className="workshop-preview-card workshop-wb-preview">
              <p><b>书名：</b>{typeof rawWorldBookDraft.title === 'string' && rawWorldBookDraft.title.trim() ? rawWorldBookDraft.title : '（未命名）'}（共 {rawWorldBookDraft.entries.length} 条）</p>
              <div className="workshop-wb-list">
                {rawWorldBookDraft.entries.map((rawItem, idx) => {
                  if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return null;
                  const raw = rawItem as Record<string, unknown>;
                  const title = typeof raw.title === 'string' ? raw.title : '';
                  const enabled = raw.enabled !== false;
                  const priority = typeof raw.priority === 'number' && Number.isFinite(raw.priority) ? raw.priority : 10;
                  const group = typeof raw.group === 'string' ? raw.group : '';
                  const scanDepth = typeof raw.scanDepth === 'number' && Number.isInteger(raw.scanDepth) ? raw.scanDepth : '';
                  const mode: WorkshopWorldEntryDraft['mode'] =
                    raw.mode === 'always' || raw.mode === 'semantic' ? raw.mode : 'keyword';
                  const placement: WorkshopWorldEntryDraft['placement'] =
                    raw.placement === 'after' || raw.placement === 'depth' ? raw.placement : 'before';
                  const depth = typeof raw.depth === 'number' && Number.isFinite(raw.depth) ? Math.max(0, Math.floor(raw.depth)) : 4;
                  const keywords = Array.isArray(raw.keywords) ? raw.keywords.filter((k): k is string => typeof k === 'string') : [];
                  return (
                    <div key={idx} className="workshop-wb-entry">
                      <div className="workshop-wb-entry-head">
                        <input
                          type="checkbox"
                          aria-label={`启用条目 ${title || idx + 1}`}
                          checked={enabled}
                          disabled={importing}
                          onChange={e => patchWorldEntryDraft(idx, { enabled: e.target.checked })}
                        />
                        <input
                          aria-label={`条目名称 ${idx + 1}`}
                          value={title}
                          disabled={importing}
                          onChange={e => patchWorldEntryDraft(idx, { title: e.target.value })}
                        />
                      </div>
                      <div className="workshop-wb-attrs">
                        <label>Order
                          <input
                            type="number"
                            value={priority}
                            disabled={importing}
                            onChange={e => patchWorldEntryDraft(idx, { priority: Number(e.target.value) || 0 })}
                          />
                        </label>
                        <label>互斥组
                          <input
                            value={group}
                            disabled={importing}
                            onChange={e => patchWorldEntryDraft(idx, { group: e.target.value || undefined })}
                            onBlur={e => patchWorldEntryDraft(idx, { group: e.target.value.trim() || undefined })}
                          />
                        </label>
                        <label>扫描深度
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={scanDepth}
                            disabled={importing}
                            onChange={e => {
                              const v = e.target.value.trim();
                              patchWorldEntryDraft(idx, {
                                scanDepth: v ? Math.max(1, Math.min(100, Math.floor(Number(v) || 1))) : undefined,
                              });
                            }}
                          />
                        </label>
                        <label>模式
                          <select
                            value={mode}
                            disabled={importing}
                            onChange={e => patchWorldEntryDraft(idx, { mode: e.target.value as WorkshopWorldEntryDraft['mode'] })}
                          >
                            <option value="always">常驻</option>
                            <option value="keyword">关键词</option>
                            <option value="semantic">语义</option>
                          </select>
                        </label>
                        <label>位置
                          <select
                            value={placement}
                            disabled={importing}
                            onChange={e => patchWorldEntryDraft(idx, {
                              placement: e.target.value as WorkshopWorldEntryDraft['placement'],
                              depth: e.target.value === 'depth' ? depth : undefined,
                            })}
                          >
                            <option value="before">前置</option>
                            <option value="after">后置</option>
                            <option value="depth">@D深度</option>
                          </select>
                        </label>
                        {placement === 'depth' && (
                          <label>深度
                            <input
                              type="number"
                              min={0}
                              max={100}
                              value={depth}
                              disabled={importing}
                              onChange={e => patchWorldEntryDraft(idx, { depth: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                            />
                          </label>
                        )}
                      </div>
                      {mode === 'keyword' && (
                        <label className="workshop-wb-keywords">关键词
                          <input
                            value={keywords.join('，')}
                            disabled={importing}
                            onChange={e => patchWorldEntryDraft(idx, {
                              keywords: e.target.value.split(/[,，]/),
                            })}
                            onBlur={e => patchWorldEntryDraft(idx, {
                              keywords: e.target.value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
                            })}
                          />
                        </label>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {validation.ok && Boolean(validation.normalized) && kind === 'psychology' && (() => {
            const p = validation.normalized as WorkshopPsychologyDraft;
            const regular = p.coreConfig.fields.filter(f => f.group !== 'intimacy' && !f.transient);
            const intimacy = p.coreConfig.fields.filter(f => f.group === 'intimacy');
            const formatDim = (f: (typeof p.coreConfig.fields)[number]) =>
              `${f.label}(${f.default}${f.decay ? ` ↳${f.decay.toward}/${f.decay.rate}` : ''})`;
            return (
              <div className="workshop-preview-card">
                <p><b>常驻与自定义维度：</b>{regular.map(formatDim).join('、')}</p>
                {intimacy.length > 0 && <p><b>甜点区维度：</b>{intimacy.map(formatDim).join('、')}</p>}
                {p.coreConfig.profile.preferences.trim() && (
                  <p><b>亲密偏好：</b>{p.coreConfig.profile.preferences.slice(0, 180)}</p>
                )}
                <p><b>行为规则：</b>{p.coreConfig.rules.length} 条</p>
              </div>
            );
          })()}

          {validation.ok && Boolean(validation.normalized) && kind === 'preset' && (() => {
            const pack = validation.normalized as WorkshopStylePackDraft;
            return (
              <div className="workshop-preview-card">
                <p><b>风格包名称：</b>{pack.name}</p>
                {pack.description && <p><b>风格说明：</b>{pack.description}</p>}
                {rawStylePackDraft && rawStylePackDraft.blocks.length > 0 && (
                  <div className="workshop-wb-list">
                    {rawStylePackDraft.blocks.map((rawBlock: Record<string, unknown>, idx: number) => {
                      const bName = typeof rawBlock.name === 'string' ? rawBlock.name : `风格段落 ${idx + 1}`;
                      const bContent = typeof rawBlock.content === 'string' ? rawBlock.content : '';
                      const bEnabled = rawBlock.enabled !== false;
                      return (
                        <div key={idx} className="workshop-wb-entry">
                          <div className="workshop-wb-entry-head">
                            <input
                              type="checkbox"
                              aria-label={`启用风格段 ${bName}`}
                              checked={bEnabled}
                              disabled={importing}
                              onChange={e => patchStylePackBlockDraft(idx, { enabled: e.target.checked })}
                            />
                            <input
                              aria-label={`风格段名称 ${idx + 1}`}
                              value={bName}
                              disabled={importing}
                              onChange={e => patchStylePackBlockDraft(idx, { name: e.target.value })}
                            />
                          </div>
                          <textarea
                            rows={3}
                            aria-label={`风格段正文 ${bName}`}
                            value={bContent}
                            disabled={importing}
                            onChange={e => patchStylePackBlockDraft(idx, { content: e.target.value })}
                          />
                        </div>
                      );
                    })}
                  </div>
                )}
                <p className="hint">无基底独立图层：存入「工坊资料」后，可在预设编辑器列表右侧的图层下拉按钮中一键叠加到任意基底预设。</p>
              </div>
            );
          })()}

          <details>
            <summary>JSON 源码</summary>
            <textarea
              className="workshop-json-editor"
              aria-label={`${meta.label} JSON 源码`}
              spellCheck={false}
              value={draftJson}
              disabled={importing || savingToLibrary}
              onChange={e => updateDraft(e.target.value)}
            />
          </details>

          {psychActionBlocked && (
            <p className="hint workshop-psych-dirty-hint" role="status">
              心理矩阵表单已修改，请先点击下方「刷新 JSON」同步后再存入资料库或导入会话。
            </p>
          )}

          <div className="workshop-import-bar">
            {!loadedExistingPackage && kind === 'worldbook' && (
              <label className="workshop-inline-field">
                <span>绑定人物</span>
                <select value={bindWorldCharId} disabled={importing || savingToLibrary} onChange={e => setBindWorldCharId(e.target.value)}>
                  <option value="">暂不绑定（新建世界书）</option>
                  {characters.map(c => <option key={c.id} value={c.id}>{c.name}（自动绑定/合并）</option>)}
                </select>
              </label>
            )}
            {!loadedExistingPackage && kind === 'psychology' && (
              <label className="workshop-inline-field">
                <span>写入会话</span>
                <select value={targetSessionId} disabled={importing || savingToLibrary} onChange={e => setTargetSessionId(e.target.value)}>
                  <option value="">请选择会话…</option>
                  {sessions.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}
                </select>
              </label>
            )}
            {loadedExistingPackage && (
              <small className="hint">
                定向修改模式仅另存为工坊资料新版本，不直接覆盖原角色/预设/世界书。
              </small>
            )}

            {pendingDuplicate && (pendingDuplicate.scope === 'draft-library' || pendingDuplicate.scope === 'draft-import') && duplicatePromptNode}

            <div className="workshop-import-actions">
              {psychActionBlocked && (
                <button
                  type="button"
                  className="btn-primary"
                  disabled={anyBusy}
                  onClick={refreshPsychologyJsonFromForm}
                >
                  <Icon name="refresh"/> 刷新 JSON
                </button>
              )}
              <button
                type="button"
                className={loadedExistingPackage || kind === 'preset' ? 'btn-primary' : undefined}
                disabled={anyBusy || !validation.ok || psychActionBlocked}
                onClick={() => void saveDraftToLibrary()}
              >
                <Icon name="archive"/>{' '}
                {savingToLibrary
                  ? '正在存入…'
                  : loadedExistingPackage
                    ? '另存新版本到工坊资料'
                    : '存入工坊资料'}
              </button>
              {!loadedExistingPackage && (
                <button
                  type="button"
                  className={kind === 'preset' || psychActionBlocked ? undefined : 'btn-primary'}
                  disabled={anyBusy || !validation.ok || psychActionBlocked || (kind === 'psychology' && !targetSessionId)}
                  onClick={() => void importIntoTheater()}
                >
                  <Icon name={kind === 'preset' ? 'layers' : 'check'}/>{' '}
                  {importing ? '正在处理…' : kind === 'preset' ? '存入并叠加当前预设' : `一键导入${meta.label}`}
                </button>
              )}
            </div>
          </div>
        </section>
      </div>
    </>
  );

  const bardBody = (
    <WorkshopBardView
      repository={repository}
      workspace={workspace}
      onChanged={onChanged}
      onBusyChange={setBardBusy}
    />
  );

  const body =
    activeTab === 'notes'
      ? notesBody
      : workshopMode === 'wizard'
        ? wizardBody
        : workshopMode === 'bard'
          ? bardBody
          : advancedBody;

  if (inline) {
    return (
      <div className="workshop-inline-shell">
        <div className="mobile-top-header">
          <h1>剧场工坊</h1>
          {iconTabs}
        </div>
        {modeSwitch}
        {activeTab !== 'notes' && (
          <div className="workshop-inline-model-bar">
            <ModelAssignmentLink repository={repository} purpose="assistant" />
          </div>
        )}
        {body}
      </div>
    );
  }

  return (
    <Modal label="剧场工坊" size="xl" onClose={() => void closeSafely()}>
      <div className="workshop-head">
        <div className="workshop-head-main">
          <h2><Icon name="assistant"/> 剧场工坊</h2>
          {iconTabs}
          {modeSwitch}
        </div>
        <div className="workshop-head-corner">
          {onOpenLibrary && (
            <button
              type="button"
              disabled={importing || savingToLibrary}
              title="打开工坊资料"
              onClick={() => {
                void (async () => {
                  const ok = await flushAllBeforeExit();
                  if (!ok) return;
                  onOpenLibrary();
                })();
              }}
            >
              <Icon name="archive"/> 工坊资料
            </button>
          )}
          {activeTab !== 'notes' && <ModelAssignmentLink repository={repository} purpose="assistant" />}
          <button
            type="button"
            className="icon-close-btn workshop-desktop-close"
            disabled={importing || savingToLibrary}
            aria-label="关闭"
            title="关闭"
            onClick={() => void closeSafely()}
          >
            <Icon name="close"/>
          </button>
        </div>
      </div>
      {body}
    </Modal>
  );
}
