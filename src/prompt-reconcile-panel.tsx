import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './modal';
import { Icon } from './icon';
import { ConfirmButton } from './confirm-button';
import { DismissibleBanner } from './dismissible-notice';
import { newId } from './core/id';
import {
  normalizeGuideState,
  PACING_LABELS,
  summarizeSceneState,
  type GuidePacing,
  type GuideTag,
  type SessionGuideState,
} from './core/guide';
import type { Character, Message, RecordEntity, Session } from './core/models';
import type {
  PromptAdjustmentProposal,
  PromptConflictItem,
  SessionTemporaryPreset,
} from './core/prompt-reconcile';
import type { Workspace } from './services/workspace';
import { resolvePersona } from './services/workspace';
import { loadLibraryEditor, loadPreset, saveLibrary } from './services/preset';
import { prepareContext } from './services/request-context';
import { formatPreview } from './services/context';
import type { ChatTurn } from './services/provider';
import {
  draftGuideTagWithAssistant,
  loadCustomGuideTags,
  updateCustomGuideTags,
} from './services/guide';
import {
  analyzeAndReconcilePrompt,
  assembleAdjustmentsText,
} from './services/prompt-reconcile';

export function PromptReconcilePanel({
  session,
  character,
  records,
  messages,
  draftText,
  workspace,
  canRegenerate = false,
  readOnly = false,
  tagsRevision = 0,
  onOpenScene,
  onOpenGlobalLibrary,
  onTagsChanged,
  onRegenerate,
  onSaved,
  onClose,
}: {
  session: Session;
  character: Character;
  records: RecordEntity[];
  messages: Message[];
  draftText: string;
  workspace: Workspace;
  canRegenerate?: boolean;
  readOnly?: boolean;
  tagsRevision?: number;
  onOpenScene?: () => void;
  onOpenGlobalLibrary?: () => void;
  onTagsChanged?: () => void;
  onRegenerate?: () => void;
  onSaved: (saved?: Session) => Promise<void> | void;
  onClose: () => void;
}) {
  const isReadOnly = Boolean(readOnly) || (session.branchState ?? 'active') !== 'active';
  const existing = session.temporaryPreset;
  const [guideState, setGuideState] = useState<SessionGuideState>(() =>
    normalizeGuideState(session.guideState),
  );
  const guideStateRef = useRef<SessionGuideState>(guideState);
  guideStateRef.current = guideState;

  const [tags, setTags] = useState<GuideTag[]>([]);
  const [tagsLoaded, setTagsLoaded] = useState(false);
  const [tagsLoadFailed, setTagsLoadFailed] = useState(false);
  const tagsRef = useRef<GuideTag[]>(tags);
  tagsRef.current = tags;
  const tagsLoadedRef = useRef(tagsLoaded);
  tagsLoadedRef.current = tagsLoaded;
  const tagsLoadFailedRef = useRef(tagsLoadFailed);
  tagsLoadFailedRef.current = tagsLoadFailed;
  const [tagQuery, setTagQuery] = useState('');
  const [addingTag, setAddingTag] = useState(false);
  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [newInstruction, setNewInstruction] = useState('');

  // AI assistant section (collapsible)
  const [aiOpen, setAiOpen] = useState(Boolean(existing?.enabled));
  const [casualDraft, setCasualDraft] = useState('');
  const [conflicts, setConflicts] = useState<PromptConflictItem[]>(existing?.conflicts ?? []);
  const [adjustments, setAdjustments] = useState<PromptAdjustmentProposal[]>(existing?.adjustments ?? []);
  const [reconciledPrompt, setReconciledPrompt] = useState(existing?.reconciledPrompt ?? '');
  const [sourcePresetName, setSourcePresetName] = useState(existing?.sourcePresetName ?? '');
  const [modelLabel, setModelLabel] = useState(existing?.modelLabel ?? '');
  const [hasProposal, setHasProposal] = useState(Boolean(existing));

  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void persistGuideState(guideStateRef.current);
      }
      abortRef.current?.abort();
    };
  }, [workspace.repository]);

  useEffect(() => {
    let live = true;
    setTagsLoaded(false);
    setTagsLoadFailed(false);
    void loadCustomGuideTags(workspace.repository)
      .then(loaded => {
        if (live) {
          setTags(loaded);
          tagsRef.current = loaded;
          setTagsLoaded(true);
          tagsLoadedRef.current = true;
        }
      })
      .catch(e => {
        if (live) {
          setTagsLoadFailed(true);
          tagsLoadFailedRef.current = true;
          setError('读取全局导演小纸条失败：' + (e instanceof Error ? e.message : String(e)));
        }
      });
    return () => {
      live = false;
    };
  }, [workspace.repository, tagsRevision]);

  const activeValidTags = useMemo(
    () => tags.filter(tag => guideState.activeTagIds.includes(tag.id)),
    [tags, guideState.activeTagIds],
  );

  const visibleTags = useMemo(() => {
    const q = tagQuery.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter(
      tag =>
        tag.label.toLowerCase().includes(q) ||
        tag.instruction.toLowerCase().includes(q),
    );
  }, [tags, tagQuery]);

  function pruneOrphanTagIds(next: SessionGuideState): SessionGuideState {
    if (!tagsLoadedRef.current || tagsLoadFailedRef.current || !next.activeTagIds.length) {
      return next;
    }
    const validIds = new Set(tagsRef.current.map(t => t.id));
    const filtered = next.activeTagIds.filter(id => validIds.has(id));
    if (filtered.length === next.activeTagIds.length) return next;
    return { ...next, activeTagIds: filtered };
  }

  function persistGuideState(next: SessionGuideState) {
    if (isReadOnly) return persistQueueRef.current;
    const cleaned = pruneOrphanTagIds(next);
    if (cleaned !== next && mountedRef.current) {
      setGuideState(cleaned);
      guideStateRef.current = cleaned;
    }
    persistQueueRef.current = persistQueueRef.current
      .then(async () => {
        const latestRecords = await workspace.repository.list();
        const latestSession = latestRecords.find(
          (r): r is Session => r.kind === 'session' && r.id === session.id && !r.deletedAt,
        );
        if (!latestSession || (latestSession.branchState ?? 'active') !== 'active') return;
        const saved = await workspace.save({ ...latestSession, guideState: cleaned });
        await onSaved(saved);
      })
      .catch(e => {
        if (mountedRef.current) setError(e instanceof Error ? e.message : String(e));
      });
    return persistQueueRef.current;
  }

  function updateGuideImmediate(patch: Partial<SessionGuideState>) {
    if (isReadOnly) return;
    const next = normalizeGuideState({ ...guideStateRef.current, ...patch });
    setGuideState(next);
    guideStateRef.current = next;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    void persistGuideState(next);
  }

  function updateNextInstruction(value: string) {
    if (isReadOnly) return;
    const next = normalizeGuideState({ ...guideStateRef.current, nextInstruction: value });
    setGuideState(next);
    guideStateRef.current = next;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      void persistGuideState(guideStateRef.current);
    }, 800);
  }

  async function flushGuideState() {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      await persistGuideState(guideStateRef.current);
    } else {
      await persistQueueRef.current;
    }
  }

  async function handleClose() {
    if (busy) return;
    await flushGuideState();
    onClose();
  }

  async function handleRerollNow() {
    if (busy || isReadOnly || !canRegenerate || !onRegenerate) return;
    await flushGuideState();
    onClose();
    onRegenerate();
  }

  function toggleTag(id: string) {
    if (isReadOnly) return;
    const prev = guideStateRef.current.activeTagIds;
    const nextIds = prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id];
    updateGuideImmediate({ activeTagIds: nextIds });
  }

  function startEditTag(tag: GuideTag) {
    if (isReadOnly) return;
    setEditingTagId(tag.id);
    setNewLabel(tag.label);
    setNewInstruction(tag.instruction);
    setAddingTag(true);
    setError('');
  }

  async function handleAddCustomTag() {
    if (busy || isReadOnly || tagsLoadFailed) return;
    const label = newLabel.trim();
    const instruction = newInstruction.trim();
    if (!label || !instruction) {
      setError('请填写小纸条名称和具体指令');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (editingTagId) {
        const targetId = editingTagId;
        const nextTags = await updateCustomGuideTags(workspace.repository, current =>
          current.map(t => (t.id === targetId ? { ...t, label, instruction } : t)),
        );
        if (!mountedRef.current) return;
        setTags(nextTags);
        tagsRef.current = nextTags;
        onTagsChanged?.();
        setEditingTagId(null);
        setNewLabel('');
        setNewInstruction('');
        setAddingTag(false);
        setStatus(`已同步更新全局小纸条「${label}」`);
        return;
      }
      const created: GuideTag = { id: newId(), label, instruction };
      const nextTags = await updateCustomGuideTags(workspace.repository, current => [...current, created]);
      if (!mountedRef.current) return;
      setTags(nextTags);
      tagsRef.current = nextTags;
      onTagsChanged?.();
      updateGuideImmediate({ activeTagIds: [...guideStateRef.current.activeTagIds, created.id] });
      setNewLabel('');
      setNewInstruction('');
      setAddingTag(false);
      setStatus(`已存入全局小纸条库并在本对话启用「${label}」`);
    } catch (e) {
      if (mountedRef.current) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleDeleteCustomTag(id: string) {
    if (busy || isReadOnly || tagsLoadFailed) return;
    setBusy(true);
    setError('');
    try {
      const target = tagsRef.current.find(item => item.id === id);
      const nextTags = await updateCustomGuideTags(workspace.repository, current =>
        current.filter(item => item.id !== id),
      );
      if (!mountedRef.current) return;
      setTags(nextTags);
      tagsRef.current = nextTags;
      onTagsChanged?.();
      if (guideStateRef.current.activeTagIds.includes(id)) {
        updateGuideImmediate({
          activeTagIds: guideStateRef.current.activeTagIds.filter(item => item !== id),
        });
      }
      if (editingTagId === id) {
        setEditingTagId(null);
        setNewLabel('');
        setNewInstruction('');
        setAddingTag(false);
      }
      if (target) setStatus(`已从全局库删除「${target.label}」`);
    } catch (e) {
      if (mountedRef.current) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleDraftTagWithAI() {
    if (busy || isReadOnly || tagsLoadFailed || !casualDraft.trim()) return;
    setBusy(true);
    setError('');
    setStatus('正在让 AI 助手整理小纸条…');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await draftGuideTagWithAssistant(
        workspace.repository,
        casualDraft,
        controller.signal,
      );
      const created: GuideTag = {
        id: newId(),
        label: result.label,
        instruction: result.instruction,
      };
      const nextTags = await updateCustomGuideTags(workspace.repository, current => [...current, created]);
      if (!mountedRef.current) return;
      setTags(nextTags);
      tagsRef.current = nextTags;
      onTagsChanged?.();
      updateGuideImmediate({ activeTagIds: [...guideStateRef.current.activeTagIds, created.id] });
      setCasualDraft('');
      setStatus(`已由 ${result.modelLabel} 生成并存入全局库，同时在本对话启用「${created.label}」`);
    } catch (e) {
      if (!controller.signal.aborted && mountedRef.current) {
        setError(e instanceof Error ? e.message : String(e));
        setStatus('');
      }
    } finally {
      abortRef.current = null;
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleAnalyze() {
    if (busy || isReadOnly) return;
    await flushGuideState();
    setBusy(true);
    setError('');
    setStatus('正在预编译当前 Prompt 并交由写作助手进行冲突体检…');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const preset = await loadPreset(workspace.repository);
      const sessionMsgs = messages
        .filter(m => m.sessionId === session.id && !m.contextExcluded)
        .sort((a, b) => (a.createdAt ?? a.updatedAt).localeCompare(b.createdAt ?? b.updatedAt));
      const turns: ChatTurn[] = sessionMsgs.map(m => ({
        role: m.role,
        text: m.text,
        messageId: m.id,
        speakerName: m.speakerName,
      }));
      if (draftText.trim()) turns.push({ role: 'user', text: draftText.trim() });

      let previewPrompt = '';
      try {
        const storyWithoutTemp: Session = {
          ...resolvePersona(session, records),
          temporaryPreset: undefined,
          guideState: guideStateRef.current,
        };
        const prepared = await prepareContext(
          workspace.repository,
          character,
          storyWithoutTemp,
          preset,
          records,
          turns,
          controller.signal,
        );
        previewPrompt = formatPreview(
          prepared.modelConfig?.model ?? '未配置',
          prepared.modelConfig?.kind ?? '未配置',
          prepared,
        );
      } catch {
        // Preview is read-only reference; continue even if model config is incomplete.
      }

      const selectedPreferences = tags.filter(t => guideStateRef.current.activeTagIds.includes(t.id));
      const output = await analyzeAndReconcilePrompt({
        repository: workspace.repository,
        preset,
        selectedPreferences,
        customNote: guideStateRef.current.nextInstruction,
        previewPrompt,
        characterName: character.name,
        sessionTitle: session.title,
        signal: controller.signal,
      });

      setConflicts(output.conflicts);
      setAdjustments(output.adjustments);
      setReconciledPrompt(output.reconciledPrompt);
      setSourcePresetName(preset.name);
      setModelLabel(output.modelLabel);
      setHasProposal(true);
      setStatus(`冲突体检完成（由 ${output.modelLabel} 分析）：可勾选建议后启用本局临时调和。`);
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(e instanceof Error ? e.message : String(e));
        setStatus('');
      } else {
        setStatus('已取消体检');
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  }

  function toggleAdjustment(id: string) {
    if (isReadOnly) return;
    setAdjustments(prev => {
      const next = prev.map(item => (item.id === id ? { ...item, accepted: !item.accepted } : item));
      setReconciledPrompt(assembleAdjustmentsText(next));
      return next;
    });
  }

  async function saveTemporaryPreset(enabled: boolean) {
    if (busy || isReadOnly) return;
    await flushGuideState();
    setBusy(true);
    setError('');
    try {
      const latestRecords = await workspace.repository.list();
      const latestSession = latestRecords.find(
        (r): r is Session => r.kind === 'session' && r.id === session.id && !r.deletedAt,
      );
      if (!latestSession) throw Error('会话已不存在');
      const nextTemp: SessionTemporaryPreset = {
        version: 1,
        enabled,
        selectedPreferenceIds: guideStateRef.current.activeTagIds,
        customNote: guideStateRef.current.nextInstruction,
        conflicts,
        adjustments,
        reconciledPrompt: reconciledPrompt.trim() || assembleAdjustmentsText(adjustments),
        sourcePresetName,
        modelLabel,
        updatedAt: new Date().toISOString(),
      };
      const saved = await workspace.save({ ...latestSession, guideState: guideStateRef.current, temporaryPreset: nextTemp });
      await onSaved(saved);
      setStatus(enabled ? '已启用本局临时调和（不修改原预设与世界书）。' : '已停用本局临时调和。');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function saveAsNewPreset() {
    if (busy) return;
    const text = (reconciledPrompt.trim() || assembleAdjustmentsText(adjustments)).trim();
    if (!text) {
      setError('当前没有可写入的新预设内容');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const state = await loadLibraryEditor(workspace.repository);
      const active = state.library.items.find(i => i.id === state.library.activeId)?.preset;
      if (!active) throw Error('当前激活预设不存在');
      const names = new Set(state.library.items.map(i => i.preset.name));
      const base = `${active.name} · 导演调和`;
      let name = base;
      let n = 1;
      while (names.has(name)) name = `${base}_${n++}`;
      const newPreset = {
        ...structuredClone(active),
        name,
        blocks: [
          ...active.blocks.map(b => ({ ...structuredClone(b), id: newId() })),
          {
            id: newId(),
            name: '导演指引与调和',
            content: text,
            enabled: true,
            role: 'system' as const,
            injectionPosition: 1 as const,
            injectionDepth: 0,
            injectionOrder: 120,
          },
        ],
      };
      const newPresetId = newId();
      await saveLibrary(
        workspace.repository,
        {
          activeId: state.library.activeId,
          items: [...state.library.items, { id: newPresetId, preset: newPreset }],
        },
        state.snapshot,
      );
      setStatus(`已另存为新预设「${name}」，原预设保持不变。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const sceneSummary = summarizeSceneState(session.sceneState?.text);

  return (
    <Modal label="导演指引与调和" wide onClose={() => void handleClose()}>
      <div className="heading">
        <div>
          <small>会话：{session.title} · 角色：{character.name}</small>
          <h2>导演指引与调和（Guide）</h2>
        </div>
        <button
          type="button"
          className="icon-close-btn"
          disabled={busy}
          aria-label="关闭"
          onClick={() => void handleClose()}
        >
          <Icon name="close" />
        </button>
      </div>

      {isReadOnly && (
        <p className="hint" role="status">
          当前会话已结束或归档，导演指引与调和为只读状态。
        </p>
      )}
      <DismissibleBanner kind="error" message={error} onDismiss={() => setError('')} />
      <DismissibleBanner kind="status" message={status} onDismiss={() => setStatus('')} />

      {/* 1. Scene State Shortcut Card */}
      <section className="guide-section guide-scene-card" aria-label="当前场景状态">
        <div className="guide-scene-info">
          <strong>当前场景状态（@Depth 2）</strong>
          <small className="hint">{sceneSummary}</small>
        </div>
        {onOpenScene && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              await flushGuideState();
              onOpenScene();
            }}
          >
            查看 / 编辑场景
          </button>
        )}
      </section>

      {/* 2. Pacing Mode */}
      <section className="guide-section" aria-label="节奏档位">
        <div className="guide-section-head">
          <strong>节奏档位</strong>
          <small className="hint">慢放粘性常驻；转场发完一轮自动弹回常规</small>
        </div>
        <div className="guide-pacing-group" role="radiogroup" aria-label="节奏档位选择">
          {(['slow', 'normal', 'transition'] as GuidePacing[]).map(mode => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={guideState.pacing === mode}
              className={'guide-pacing-btn' + (guideState.pacing === mode ? ' is-active' : '')}
              disabled={busy || isReadOnly}
              onClick={() => updateGuideImmediate({ pacing: mode })}
            >
              {PACING_LABELS[mode]}
            </button>
          ))}
        </div>
      </section>

      {/* 3. Global Director Notes (on-demand selection per session, remembered automatically) */}
      <section className="guide-section" aria-label="导演小纸条（全局库调用）">
        <div className="guide-section-head">
          <div>
            <strong>
              导演小纸条（已选 {activeValidTags.length} / {tags.length}）
            </strong>
            <small className="hint" style={{ display: 'block' }}>
              从全局小纸条库按需勾选，本对话会自动记住选择
            </small>
          </div>
          <div className="guide-section-actions">
            {activeValidTags.length > 0 && !isReadOnly && (
              <button
                type="button"
                disabled={busy}
                onClick={() => updateGuideImmediate({ activeTagIds: [] })}
              >
                清空勾选
              </button>
            )}
            {onOpenGlobalLibrary && (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  await flushGuideState();
                  onOpenGlobalLibrary();
                }}
              >
                管理全局库
              </button>
            )}
            <button
              type="button"
              disabled={busy || isReadOnly || tagsLoadFailed}
              onClick={() => {
                if (addingTag) {
                  setAddingTag(false);
                  setEditingTagId(null);
                  setNewLabel('');
                  setNewInstruction('');
                } else {
                  setEditingTagId(null);
                  setNewLabel('');
                  setNewInstruction('');
                  setAddingTag(true);
                }
              }}
            >
              {addingTag ? '收起' : '+ 新增到全局'}
            </button>
          </div>
        </div>

        {tags.length > 5 && (
          <input
            type="search"
            className="guide-tag-search"
            aria-label="筛选全局小纸条"
            placeholder="筛选全局小纸条…"
            value={tagQuery}
            onChange={e => setTagQuery(e.target.value)}
          />
        )}

        {tags.length > 0 ? (
          visibleTags.length > 0 ? (
            <div className="guide-tag-list">
              {visibleTags.map(tag => {
                const checked = guideState.activeTagIds.includes(tag.id);
                return (
                  <span key={tag.id} className={'guide-tag-chip' + (checked ? ' is-active' : '')}>
                    <button
                      type="button"
                      className="guide-tag-toggle"
                      title={tag.instruction}
                      disabled={busy || isReadOnly}
                      aria-pressed={checked}
                      onClick={() => toggleTag(tag.id)}
                    >
                      {checked ? '✓ ' : ''}
                      {tag.label}
                    </button>
                    <button
                      type="button"
                      className="guide-tag-del"
                      title="编辑全局小纸条"
                      aria-label={`编辑小纸条 ${tag.label}`}
                      disabled={busy || isReadOnly || tagsLoadFailed}
                      onClick={() => startEditTag(tag)}
                    >
                      ✎
                    </button>
                  </span>
                );
              })}
            </div>
          ) : (
            <p className="hint">没有匹配「{tagQuery}」的全局小纸条。</p>
          )
        ) : (
          <p className="hint">
            全局小纸条库暂无条目；点「+ 新增到全局」、「管理全局库」或用下方 AI 助手一句话起草。
          </p>
        )}

        {activeValidTags.length > 0 && (
          <div className="guide-active-preview" aria-label="本对话已启用的小纸条">
            {activeValidTags.map(tag => (
              <div key={tag.id} className="guide-active-preview-item">
                <b>{tag.label}</b>
                <span>{tag.instruction}</span>
              </div>
            ))}
          </div>
        )}

        {addingTag && (
          <div className="guide-add-tag-box">
            <small className="hint">
              {editingTagId
                ? '正在编辑全局小纸条，保存后将同步影响所有已勾选它的对话。'
                : '新建后将存入全局小纸条库，并自动为本对话勾选启用。'}
            </small>
            <input
              type="text"
              maxLength={32}
              placeholder="小纸条短名称（如：本场纯剧情、精简字数）"
              value={newLabel}
              disabled={busy}
              onChange={e => setNewLabel(e.target.value)}
            />
            <textarea
              rows={2}
              maxLength={600}
              placeholder="具体执行指令（勾选即生效，0 额外模型消耗）"
              value={newInstruction}
              disabled={busy}
              onChange={e => setNewInstruction(e.target.value)}
            />
            <div className="inline-actions-row">
              <button
                type="button"
                className="btn-primary"
                disabled={busy || tagsLoadFailed}
                onClick={() => void handleAddCustomTag()}
              >
                {editingTagId ? '保存修改' : '存入全局并启用'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setAddingTag(false);
                  setEditingTagId(null);
                  setNewLabel('');
                  setNewInstruction('');
                }}
              >
                取消
              </button>
              {editingTagId && (
                <ConfirmButton
                  disabled={busy || tagsLoadFailed}
                  label="从全局库删除"
                  question="确定从全局小纸条库永久删除？所有对话将不再保留此便签。"
                  onConfirm={() => handleDeleteCustomTag(editingTagId)}
                />
              )}
            </div>
          </div>
        )}
      </section>

      {/* 4. Extra Instruction (auto-saved, never auto-cleared) */}
      <section className="guide-section" aria-label="额外指示">
        <div className="guide-section-head">
          <strong>额外指示（发送 / 续写 / 重 roll 均生效）</strong>
          <small className="hint">自动保存，发完保留不自动清空</small>
        </div>
        <textarea
          rows={3}
          disabled={busy || isReadOnly}
          aria-label="额外指示内容"
          placeholder="除已选节奏与便签外的临时补充要求（如：本轮只写到试探停手为止；或：语气再冷一点，收尾别用问号）…"
          value={guideState.nextInstruction}
          onChange={e => updateNextInstruction(e.target.value)}
          onBlur={() => void flushGuideState()}
        />
        <div className="inline-actions-row" style={{ marginTop: 6 }}>
          <button
            type="button"
            className="btn-primary"
            disabled={busy || isReadOnly || !canRegenerate || !onRegenerate}
            onClick={() => void handleRerollNow()}
          >
            立即重 roll
          </button>
          <button
            type="button"
            disabled={busy || isReadOnly || !guideState.nextInstruction}
            onClick={() => updateGuideImmediate({ nextInstruction: '' })}
          >
            清空
          </button>
        </div>
      </section>

      {/* 5. Collapsible AI Assistant Collaboration */}
      <details
        className="guide-ai-details"
        open={aiOpen}
        onToggle={e => setAiOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>
          AI 助手协作（口语起草便签 / 冲突体检与临时调和）
          {existing?.enabled ? ' · 调和生效中' : ''}
        </summary>

        <div className="guide-ai-body">
          <div className="guide-ai-draft-row">
            <input
              type="text"
              disabled={busy || isReadOnly}
              placeholder="说一句大白话（如：他现在话太密像说教，帮我写条便签压一下）"
              value={casualDraft}
              onChange={e => setCasualDraft(e.target.value)}
            />
            <button
              type="button"
              disabled={busy || isReadOnly || !casualDraft.trim()}
              onClick={() => void handleDraftTagWithAI()}
            >
              AI 起草便签
            </button>
          </div>

          <div className="inline-actions-row">
            <button
              type="button"
              className="btn-primary"
              disabled={busy || isReadOnly}
              onClick={() => void handleAnalyze()}
            >
              {busy ? '分析中…' : '冲突体检与临时调和'}
            </button>
            {busy && (
              <button type="button" onClick={() => abortRef.current?.abort()}>
                停止
              </button>
            )}
            {existing?.enabled && (
              <button type="button" disabled={busy || isReadOnly} onClick={() => void saveTemporaryPreset(false)}>
                停用临时调和
              </button>
            )}
          </div>

          {hasProposal && (
            <div className="guide-reconcile-result">
              {conflicts.length > 0 && (
                <div>
                  <strong>检测到的冲突（{conflicts.length}）</strong>
                  {conflicts.map(item => (
                    <p key={item.id} className="hint">
                      [{item.severity}] {item.where}：{item.summary} → {item.suggestion}
                    </p>
                  ))}
                </div>
              )}

              {adjustments.length > 0 && (
                <div>
                  <strong>调和建议</strong>
                  {adjustments.map(item => (
                    <label key={item.id} className="guide-adjust-row">
                      <input
                        type="checkbox"
                        disabled={busy || isReadOnly}
                        checked={item.accepted}
                        onChange={() => toggleAdjustment(item.id)}
                      />
                      <span>
                        <b>{item.title}</b>：{item.detail}
                      </span>
                    </label>
                  ))}
                </div>
              )}

              <label>
                本局临时调和正文（可微调）
                <textarea
                  rows={4}
                  disabled={busy || isReadOnly}
                  value={reconciledPrompt}
                  onChange={e => setReconciledPrompt(e.target.value)}
                />
              </label>

              <div className="inline-actions-row">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy || isReadOnly || !reconciledPrompt.trim()}
                  onClick={() => void saveTemporaryPreset(true)}
                >
                  启用本局临时调和
                </button>
                <button
                  type="button"
                  disabled={busy || !reconciledPrompt.trim()}
                  onClick={() => void saveAsNewPreset()}
                >
                  另存为新预设
                </button>
              </div>
            </div>
          )}
        </div>
      </details>
    </Modal>
  );
}
