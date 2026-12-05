import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from './modal';
import { Icon } from './icon';
import { ConfirmButton } from './confirm-button';
import { DismissibleBanner } from './dismissible-notice';
import { newId } from './core/id';
import type { GuideTag } from './core/guide';
import type { Repository } from './data/repository';
import {
  draftGuideTagWithAssistant,
  loadCustomGuideTags,
  updateCustomGuideTags,
} from './services/guide';

export interface DirectorNotesLibraryProps {
  repository: Repository;
  activeSessionTitle?: string;
  activeSessionTagIds?: readonly string[];
  onOpenSessionReconcile?: () => void;
  onChanged?: () => void;
  onClose: () => void;
}

export function DirectorNotesLibrary({
  repository,
  activeSessionTitle,
  activeSessionTagIds,
  onOpenSessionReconcile,
  onChanged,
  onClose,
}: DirectorNotesLibraryProps) {
  const [tags, setTags] = useState<GuideTag[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [query, setQuery] = useState('');

  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [draftInstruction, setDraftInstruction] = useState('');

  const [casualDraft, setCasualDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');

  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const persistQueueRef = useRef<Promise<void>>(Promise.resolve());
  const tagsRef = useRef<GuideTag[]>(tags);
  tagsRef.current = tags;

  useEffect(() => {
    mountedRef.current = true;
    let live = true;
    setLoading(true);
    setLoadFailed(false);
    void loadCustomGuideTags(repository)
      .then(loaded => {
        if (!live) return;
        setTags(loaded);
        tagsRef.current = loaded;
        setLoading(false);
      })
      .catch(e => {
        if (!live) return;
        setLoadFailed(true);
        setLoading(false);
        setError('读取全局导演小纸条失败：' + (e instanceof Error ? e.message : String(e)));
      });
    return () => {
      live = false;
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, [repository]);

  const activeSet = useMemo(
    () => new Set(activeSessionTagIds ?? []),
    [activeSessionTagIds],
  );

  const filteredTags = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return tags;
    return tags.filter(
      tag =>
        tag.label.toLowerCase().includes(q) ||
        tag.instruction.toLowerCase().includes(q),
    );
  }, [tags, query]);

  function enqueuePersist(computeNext: (current: GuideTag[]) => GuideTag[], successMsg?: string) {
    if (loadFailed) return Promise.resolve(false);
    let ok = false;
    persistQueueRef.current = persistQueueRef.current
      .then(async () => {
        const saved = await updateCustomGuideTags(repository, computeNext);
        if (mountedRef.current) {
          setTags(saved);
          tagsRef.current = saved;
          if (successMsg) setStatus(successMsg);
        }
        onChanged?.();
        ok = true;
      })
      .catch(e => {
        if (mountedRef.current) {
          setError(e instanceof Error ? e.message : String(e));
        }
      });
    return persistQueueRef.current.then(() => ok);
  }

  function openNewForm() {
    setEditingId(null);
    setDraftLabel('');
    setDraftInstruction('');
    setFormOpen(true);
    setError('');
  }

  function openEditForm(tag: GuideTag) {
    setEditingId(tag.id);
    setDraftLabel(tag.label);
    setDraftInstruction(tag.instruction);
    setFormOpen(true);
    setError('');
  }

  function closeForm() {
    setFormOpen(false);
    setEditingId(null);
    setDraftLabel('');
    setDraftInstruction('');
  }

  async function handleSaveForm() {
    if (busy || loadFailed) return;
    const label = draftLabel.trim();
    const instruction = draftInstruction.trim();
    if (!label || !instruction) {
      setError('请填写小纸条标题和具体执行指令');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const ok = editingId
        ? await enqueuePersist(
            current => current.map(t => (t.id === editingId ? { ...t, label, instruction } : t)),
            `已更新全局小纸条「${label}」`,
          )
        : await enqueuePersist(
            current => [...current, { id: newId(), label, instruction }],
            `已新增全局小纸条「${label}」，可在任意对话中按需勾选`,
          );
      if (ok && mountedRef.current) closeForm();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleDuplicate(tag: GuideTag) {
    if (busy || loadFailed) return;
    setBusy(true);
    setError('');
    try {
      const copyLabel = `${tag.label.slice(0, 28)} 副本`;
      await enqueuePersist(
        current => [...current, { id: newId(), label: copyLabel, instruction: tag.instruction }],
        `已复制小纸条「${copyLabel}」`,
      );
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    if (busy || loadFailed) return;
    setBusy(true);
    setError('');
    try {
      const target = tagsRef.current.find(t => t.id === id);
      const ok = await enqueuePersist(
        current => current.filter(t => t.id !== id),
        target ? `已从全局库删除「${target.label}」` : '已删除小纸条',
      );
      if (ok && editingId === id && mountedRef.current) closeForm();
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleDraftWithAI() {
    if (busy || loadFailed || !casualDraft.trim()) return;
    setBusy(true);
    setError('');
    setStatus('正在让 AI 助手整理全局小纸条…');
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await draftGuideTagWithAssistant(
        repository,
        casualDraft,
        controller.signal,
      );
      const created: GuideTag = {
        id: newId(),
        label: result.label,
        instruction: result.instruction,
      };
      const ok = await enqueuePersist(
        current => [...current, created],
        `已由 ${result.modelLabel} 生成并加入全局小纸条库：「${created.label}」`,
      );
      if (ok && mountedRef.current) setCasualDraft('');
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

  async function handleClose() {
    if (busy) return;
    await persistQueueRef.current;
    onClose();
  }

  return (
    <Modal label="导演小纸条库" wide onClose={() => void handleClose()}>
      <div className="heading">
        <div>
          <small>全局导演便签库 · 共 {tags.length} 张</small>
          <h2>导演小纸条</h2>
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

      <p className="hint">
        全局维护导演小纸条，在任意对话的「导演指引与调和」中按需勾选调用，每个对话独立记住选择（0 额外模型消耗）。
      </p>

      <DismissibleBanner kind="error" message={error} onDismiss={() => setError('')} />
      <DismissibleBanner kind="status" message={status} onDismiss={() => setStatus('')} />

      <div className="director-notes-toolbar">
        <input
          type="search"
          aria-label="搜索导演小纸条"
          placeholder="搜索标题或指令内容…"
          value={query}
          disabled={loading}
          onChange={e => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="btn-primary"
          disabled={busy || loading || loadFailed}
          onClick={() => (formOpen && !editingId ? closeForm() : openNewForm())}
        >
          {formOpen && !editingId ? '收起' : '+ 新增小纸条'}
        </button>
        {onOpenSessionReconcile && activeSessionTitle && (
          <button
            type="button"
            disabled={busy}
            title={`前往当前会话「${activeSessionTitle}」勾选小纸条`}
            onClick={() => {
              void handleClose().then(() => onOpenSessionReconcile());
            }}
          >
            去对话调用
          </button>
        )}
      </div>

      {formOpen && (
        <section className="guide-section director-note-editor" aria-label={editingId ? '编辑小纸条' : '新增小纸条'}>
          <div className="guide-section-head">
            <strong>{editingId ? '编辑全局小纸条' : '新增全局小纸条'}</strong>
            <small className="hint">修改后将同步影响所有已勾选此便签的对话</small>
          </div>
          <label className="director-note-field">
            <span>短名称（{draftLabel.trim().length}/32）</span>
            <input
              type="text"
              maxLength={32}
              placeholder="例如：本场纯剧情、精简字数、去翻译腔"
              value={draftLabel}
              disabled={busy}
              onChange={e => setDraftLabel(e.target.value)}
            />
          </label>
          <label className="director-note-field">
            <span>执行指令（{draftInstruction.trim().length}/600）</span>
            <textarea
              rows={3}
              maxLength={600}
              placeholder="写清楚想让角色/叙事遵守的具体规则（对话中勾选即生效，0 额外模型消耗）"
              value={draftInstruction}
              disabled={busy}
              onChange={e => setDraftInstruction(e.target.value)}
            />
          </label>
          <div className="inline-actions-row">
            <button
              type="button"
              className="btn-primary"
              disabled={busy || !draftLabel.trim() || !draftInstruction.trim()}
              onClick={() => void handleSaveForm()}
            >
              {editingId ? '保存修改' : '存入全局库'}
            </button>
            <button type="button" disabled={busy} onClick={closeForm}>
              取消
            </button>
          </div>
        </section>
      )}

      <section className="guide-section director-notes-ai-box" aria-label="AI 助手起草小纸条">
        <div className="guide-section-head">
          <strong>AI 一句话起草</strong>
          <small className="hint">口语说出需求，自动提炼为全局小纸条</small>
        </div>
        <div className="guide-ai-draft-row">
          <input
            type="text"
            disabled={busy || loading || loadFailed}
            placeholder="例如：别老用排比句总结，结尾留白停在动作上"
            value={casualDraft}
            onChange={e => setCasualDraft(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && casualDraft.trim()) {
                e.preventDefault();
                void handleDraftWithAI();
              }
            }}
          />
          <button
            type="button"
            disabled={busy || loading || loadFailed || !casualDraft.trim()}
            onClick={() => void handleDraftWithAI()}
          >
            {busy && abortRef.current ? '起草中…' : 'AI 起草'}
          </button>
          {busy && abortRef.current && (
            <button type="button" onClick={() => abortRef.current?.abort()}>
              停止
            </button>
          )}
        </div>
      </section>

      {loading ? (
        <p className="hint">正在读取全局导演小纸条…</p>
      ) : filteredTags.length > 0 ? (
        <div className="director-notes-list">
          {filteredTags.map(tag => {
            const isActiveInCurrent = activeSet.has(tag.id);
            return (
              <article key={tag.id} className={'director-note-card' + (isActiveInCurrent ? ' is-active-session' : '')}>
                <div className="director-note-card-head">
                  <strong>{tag.label}</strong>
                  {isActiveInCurrent && (
                    <span className="mini-tag">当前对话已勾选</span>
                  )}
                </div>
                <p className="director-note-instruction">{tag.instruction}</p>
                <div className="director-note-card-actions">
                  <button
                    type="button"
                    disabled={busy || loadFailed}
                    onClick={() => openEditForm(tag)}
                  >
                    编辑
                  </button>
                  <button
                    type="button"
                    disabled={busy || loadFailed}
                    onClick={() => void handleDuplicate(tag)}
                  >
                    复制
                  </button>
                  <ConfirmButton
                    disabled={busy || loadFailed}
                    label="删除"
                    question={`确定从全局库删除「${tag.label}」？已勾选此便签的对话将不再注入该指令。`}
                    onConfirm={() => handleDelete(tag.id)}
                  />
                </div>
              </article>
            );
          })}
        </div>
      ) : tags.length === 0 ? (
        <div className="empty director-notes-empty">
          <p>还没有全局导演小纸条。</p>
          <p className="hint">点上方「+ 新增小纸条」手动创建，或用「AI 一句话起草」快速生成。</p>
        </div>
      ) : (
        <p className="hint">没有匹配「{query}」的小纸条。</p>
      )}
    </Modal>
  );
}
