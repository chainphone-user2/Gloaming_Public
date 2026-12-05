import { useEffect, useMemo, useState } from 'react';
import { ConfirmButton } from './confirm-button';
import { DismissibleBanner } from './dismissible-notice';
import { Icon } from './icon';
import { Modal } from './modal';
import type { Character, Session } from './core/models';
import {
  WORKSHOP_ASSET_META,
  validateWorkshopAsset,
  validateWorkshopCharacterBundle,
  type WorkshopAssetKind,
  type WorkshopCharacterBundleDraft,
  type WorkshopPsychologyDraft,
  type WorkshopStylePackDraft,
  type WorkshopWorldBookDraft,
} from './core/workshop';
import type { Repository } from './data/repository';
import {
  applyStylePackToActivePreset,
  findWorkspaceImportDuplicate,
  importWorkshopCharacterBundle,
  importWorkshopPsychology,
  importWorkshopWorldBook,
} from './services/workshop';
import {
  buildWorkshopExportFilename,
  deleteWorkshopLibraryItem,
  loadWorkshopLibrary,
  updateWorkshopLibraryItem,
  type WorkshopLibraryItem,
} from './services/workshop-store';
import type { Workspace } from './services/workspace';

type LibraryFilter = 'all' | WorkshopAssetKind;

const FILTER_TABS: ReadonlyArray<{ id: LibraryFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'character', label: '人物卡' },
  { id: 'worldbook', label: '世界书' },
  { id: 'psychology', label: '心理矩阵' },
  { id: 'preset', label: '风格包' },
];

export function WorkshopLibraryPanel({
  repository,
  workspace,
  characters,
  sessions,
  activeCharacterId,
  activeSessionId,
  onChanged,
  onClose,
}: {
  repository: Repository;
  workspace: Workspace;
  characters: Character[];
  sessions: Session[];
  activeCharacterId?: string;
  activeSessionId?: string;
  onChanged: () => Promise<void> | void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<WorkshopLibraryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<LibraryFilter>('all');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [bindCharByItem, setBindCharByItem] = useState<Record<string, string>>({});
  const [sessionByItem, setSessionByItem] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<{
    id: string;
    kind: WorkshopAssetKind;
    name: string;
    description: string;
    payloadJson: string;
  } | null>(null);
  const [pendingDuplicate, setPendingDuplicate] = useState<{
    item: WorkshopLibraryItem;
    existingId: string;
    title: string;
    detail: string;
    allowKeepCopy: boolean;
  } | null>(null);

  useEffect(() => {
    let live = true;
    const refresh = () => {
      void loadWorkshopLibrary(repository)
        .then(list => {
          if (live) {
            setItems(list);
            setLoading(false);
          }
        })
        .catch(e => {
          if (live) {
            setError(e instanceof Error ? e.message : String(e));
            setLoading(false);
          }
        });
    };
    refresh();
    const off = repository.onChange(refresh);
    return () => {
      live = false;
      off();
    };
  }, [repository]);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(item => {
      if (filter !== 'all' && item.kind !== filter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.summary.toLowerCase().includes(q) ||
        (item.description ?? '').toLowerCase().includes(q)
      );
    });
  }, [items, filter, query]);

  const editValidation = useMemo(() => {
    if (!editing) return null;
    if (!editing.payloadJson.trim()) {
      return { ok: false, summary: 'JSON 不能为空', errors: ['请输入有效 JSON'], warnings: [] as string[] };
    }
    return editing.kind === 'character'
      ? validateWorkshopCharacterBundle(editing.payloadJson)
      : validateWorkshopAsset(editing.kind, editing.payloadJson);
  }, [editing]);

  function exportItem(item: WorkshopLibraryItem) {
    const blob = new Blob([item.payloadJson], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = buildWorkshopExportFilename(item);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setError('');
    setStatus(`已导出「${item.name}」。`);
  }

  async function importItem(item: WorkshopLibraryItem, resolution?: { overwrite: boolean; existingId?: string }) {
    if (busyId) return;
    setBusyId(item.id);
    setError('');
    setStatus('');
    if (resolution) setPendingDuplicate(null);
    try {
      const targetPsychSessionId = sessionByItem[item.id] ?? activeSessionId ?? sessions[0]?.id ?? '';
      const targetPsychSession = sessions.find(s => s.id === targetPsychSessionId);
      const targetPsychCharName = characters.find(c => c.id === targetPsychSession?.characterId)?.name;
      const checked =
        item.kind === 'character'
          ? validateWorkshopCharacterBundle(item.payloadJson)
          : validateWorkshopAsset(
              item.kind,
              item.payloadJson,
              item.kind === 'psychology' && targetPsychCharName ? { characterName: targetPsychCharName } : {},
            );
      if (!checked.ok || !checked.normalized) {
        throw Error(checked.errors[0] || checked.summary || '资料校验未通过');
      }

      const targetCharId = bindCharByItem[item.id] ?? activeCharacterId ?? '';
      if (!resolution) {
        const dup = await findWorkspaceImportDuplicate(repository, item.kind, checked.normalized, {
          bindCharacterId: item.kind === 'worldbook' ? targetCharId || undefined : undefined,
          targetSessionId: item.kind === 'psychology' ? targetPsychSessionId || undefined : undefined,
        });
        if (dup) {
          setPendingDuplicate({
            item,
            existingId: dup.id,
            title: `${dup.detail}：「${dup.name}」`,
            detail:
              item.kind === 'psychology'
                ? '目标会话已有心理矩阵配置，继续将覆盖当前会话的心理矩阵。'
                : item.kind === 'preset'
                  ? '选择「覆盖更新现有项」将替换同名风格段落，选择「仍保留为新副本」则会额外追加一份。'
                  : '选择「覆盖更新现有项」将更新已有资产，选择「仍保留为新副本」则会创建新的一份。',
            allowKeepCopy: item.kind !== 'psychology',
          });
          return;
        }
      }

      if (item.kind === 'character') {
        const res = await importWorkshopCharacterBundle(
          workspace,
          repository,
          checked.normalized as WorkshopCharacterBundleDraft,
          resolution?.overwrite && resolution.existingId ? { overwriteCharacterId: resolution.existingId } : undefined,
        );
        await onChanged();
        setStatus(
          res.worldBook
            ? `${resolution?.overwrite ? '已覆盖更新' : '已导入'}人物卡「${res.character.name}」并绑定世界书「${res.worldBook.book.title}」（${res.worldBook.entries.length} 条）。`
            : `${resolution?.overwrite ? '已覆盖更新' : '已导入'}人物卡「${res.character.name}」。`,
        );
      } else if (item.kind === 'worldbook') {
        const res = await importWorkshopWorldBook(
          repository,
          checked.normalized as WorkshopWorldBookDraft,
          targetCharId || undefined,
          resolution?.overwrite && resolution.existingId ? { overwriteBookId: resolution.existingId } : undefined,
        );
        await onChanged();
        const boundName = characters.find(c => c.id === targetCharId)?.name;
        setStatus(
          res.merged
            ? `已合并至「${res.book.title}」（新增 ${res.addedCount} 条，更新 ${res.updatedCount} 条）。`
            : `已导入世界书「${res.book.title}」（${res.entries.length} 条）${boundName ? `并绑定至「${boundName}」` : ''}。`,
        );
      } else if (item.kind === 'psychology') {
        const targetSession = sessionByItem[item.id] ?? activeSessionId ?? sessions[0]?.id ?? '';
        if (!targetSession) throw Error('请先选择目标会话后再导入心理矩阵。');
        await importWorkshopPsychology(
          repository,
          targetSession,
          (checked.normalized as WorkshopPsychologyDraft).coreConfig,
        );
        await onChanged();
        const sessTitle = sessions.find(s => s.id === targetSession)?.title ?? targetSession;
        setStatus(`已将心理矩阵「${item.name}」写入会话「${sessTitle}」。`);
      } else {
        const pack = checked.normalized as WorkshopStylePackDraft;
        const applied = await applyStylePackToActivePreset(
          repository,
          {
            ...pack,
            name: item.name || pack.name,
          },
          { replaceExistingBlocks: Boolean(resolution?.overwrite) },
        );
        await onChanged();
        setStatus(
          `已将风格包「${item.name}」${resolution?.overwrite ? '覆盖更新' : '叠加'}到当前预设「${applied.presetName}」（新增 ${applied.addedCount} 段）；也可在预设编辑器图层下拉菜单中按需叠加。`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  async function saveEdit() {
    if (!editing || !editValidation?.ok || busyId) return;
    setBusyId(editing.id);
    setError('');
    setStatus('');
    try {
      const updated = await updateWorkshopLibraryItem(repository, editing.id, {
        name: editing.name,
        description: editing.description,
        payloadJson: editing.payloadJson,
      });
      setItems(prev =>
        [updated, ...prev.filter(x => x.id !== updated.id)].sort((a, b) =>
          b.updatedAt.localeCompare(a.updatedAt),
        ),
      );
      setEditing(null);
      setStatus(`已保存修改「${updated.name}」。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  async function removeItem(item: WorkshopLibraryItem) {
    if (busyId) return;
    setBusyId(item.id);
    setError('');
    setStatus('');
    try {
      await deleteWorkshopLibraryItem(repository, item.id);
      setItems(prev => prev.filter(x => x.id !== item.id));
      if (editing?.id === item.id) setEditing(null);
      setStatus(`已删除工坊资料「${item.name}」。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Modal
      label="工坊资料"
      size="xl"
      onBack={editing ? () => setEditing(null) : undefined}
      onClose={onClose}
    >
      <div className="heading">
        <h2>工坊资料</h2>
        <button type="button" disabled={Boolean(busyId)} onClick={onClose}>
          关闭
        </button>
      </div>
      <p className="hint">
        集中存放并管理剧场工坊生成的人物卡、世界书、心理矩阵与独立风格包（支持在「数据备份与恢复」中勾选随 JSON 快照备份）。所有工坊产出的编辑、导入使用与 JSON 文件导出均在此统一进行；风格包也可在预设编辑器的图层按钮中直接叠加到任意基底预设。
      </p>

      <DismissibleBanner kind="error" message={error} onDismiss={() => setError('')} />
      <DismissibleBanner kind="status" message={status} onDismiss={() => setStatus('')} />

      {pendingDuplicate && (
        <div className="workshop-duplicate-box" role="alert">
          <strong>{pendingDuplicate.title}</strong>
          <p>{pendingDuplicate.detail}</p>
          <div className="inline-actions-row">
            <button
              type="button"
              className="btn-primary"
              disabled={Boolean(busyId)}
              onClick={() =>
                void importItem(pendingDuplicate.item, {
                  overwrite: true,
                  existingId: pendingDuplicate.existingId,
                })
              }
            >
              覆盖更新现有项
            </button>
            {pendingDuplicate.allowKeepCopy && (
              <button
                type="button"
                disabled={Boolean(busyId)}
                onClick={() => void importItem(pendingDuplicate.item, { overwrite: false })}
              >
                仍保留为新副本
              </button>
            )}
            <button
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => setPendingDuplicate(null)}
            >
              取消
            </button>
          </div>
        </div>
      )}

      {editing ? (
        <section className="workshop-library-editor" aria-label="编辑工坊资料">
          <div className="workshop-col-header">
            <strong>
              编辑{WORKSHOP_ASSET_META[editing.kind].label} · {editing.name || '未命名'}
            </strong>
            <button type="button" disabled={Boolean(busyId)} onClick={() => setEditing(null)}>
              返回列表
            </button>
          </div>
          <label>
            名称
            <input
              value={editing.name}
              disabled={Boolean(busyId)}
              onChange={e => setEditing(prev => (prev ? { ...prev, name: e.target.value } : prev))}
            />
          </label>
          <label>
            说明（选填）
            <input
              value={editing.description}
              disabled={Boolean(busyId)}
              onChange={e => setEditing(prev => (prev ? { ...prev, description: e.target.value } : prev))}
            />
          </label>
          <label>
            JSON 源码
            <textarea
              className="workshop-json-editor"
              rows={14}
              spellCheck={false}
              disabled={Boolean(busyId)}
              value={editing.payloadJson}
              onChange={e => setEditing(prev => (prev ? { ...prev, payloadJson: e.target.value } : prev))}
            />
          </label>
          {editValidation && (
            <div className={'workshop-validation ' + (editValidation.ok ? 'is-ok' : 'is-bad')}>
              <strong>{editValidation.summary}</strong>
              {editValidation.errors.length > 0 && (
                <ul>
                  {editValidation.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              )}
              {editValidation.warnings.length > 0 && (
                <ul>
                  {editValidation.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="inline-actions-row">
            <button
              type="button"
              className="btn-primary"
              disabled={Boolean(busyId) || !editValidation?.ok || !editing.name.trim()}
              onClick={() => void saveEdit()}
            >
              <Icon name="check" /> 保存修订
            </button>
            <button type="button" disabled={Boolean(busyId)} onClick={() => setEditing(null)}>
              取消
            </button>
          </div>
        </section>
      ) : (
        <>
          <div className="workshop-library-toolbar">
            <div className="segmented-tabs workshop-library-tabs" role="tablist" aria-label="工坊资料分类">
              {FILTER_TABS.map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === tab.id}
                  onClick={() => setFilter(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
            <input
              className="workshop-library-search"
              type="search"
              aria-label="搜索工坊资料"
              placeholder="搜索名称、说明或摘要…"
              value={query}
              onChange={e => setQuery(e.target.value)}
            />
          </div>

          {loading ? (
            <p className="hint">正在读取工坊资料…</p>
          ) : filteredItems.length === 0 ? (
            <div className="empty">
              <p>{items.length === 0 ? '工坊资料库为空。可在剧场工坊生成资产后点击「存入工坊资料」。' : '没有匹配的工坊资料。'}</p>
            </div>
          ) : (
            <div className="workshop-library-list">
              {filteredItems.map(item => {
                const isBusy = busyId === item.id;
                const targetCharId = bindCharByItem[item.id] ?? activeCharacterId ?? '';
                const targetSessionId = sessionByItem[item.id] ?? activeSessionId ?? sessions[0]?.id ?? '';
                return (
                  <article key={item.id} className="workshop-library-card">
                    <div className="workshop-library-card-head">
                      <strong>{item.name}</strong>
                      <small className="workshop-library-meta">
                        <span>{WORKSHOP_ASSET_META[item.kind].label}</span>
                        {item.updatedAt && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span>{new Date(item.updatedAt).toLocaleString()}</span>
                          </>
                        )}
                      </small>
                    </div>
                    <p className="hint workshop-library-summary">{item.summary}</p>
                    {item.description && <p className="workshop-library-desc">{item.description}</p>}

                    {item.kind === 'worldbook' && (
                      <label className="workshop-inline-field">
                        <span>导入绑定</span>
                        <select
                          disabled={Boolean(busyId)}
                          value={targetCharId}
                          onChange={e => setBindCharByItem(prev => ({ ...prev, [item.id]: e.target.value }))}
                        >
                          <option value="">暂不绑定（新建手动书）</option>
                          {characters.map(c => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    {item.kind === 'psychology' && (
                      <label className="workshop-inline-field">
                        <span>写入会话</span>
                        <select
                          disabled={Boolean(busyId)}
                          value={targetSessionId}
                          onChange={e => setSessionByItem(prev => ({ ...prev, [item.id]: e.target.value }))}
                        >
                          <option value="">请选择会话…</option>
                          {sessions.map(s => (
                            <option key={s.id} value={s.id}>
                              {s.title}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}

                    <div className="workshop-library-actions">
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={Boolean(busyId) || (item.kind === 'psychology' && !targetSessionId)}
                        onClick={() => void importItem(item)}
                      >
                        <Icon name={item.kind === 'preset' ? 'layers' : 'check'} />{' '}
                        {isBusy
                          ? '处理中…'
                          : item.kind === 'preset'
                            ? '叠加到当前预设'
                            : '导入使用'}
                      </button>
                      <button
                        type="button"
                        disabled={Boolean(busyId)}
                        onClick={() =>
                          setEditing({
                            id: item.id,
                            kind: item.kind,
                            name: item.name,
                            description: item.description ?? '',
                            payloadJson: item.payloadJson,
                          })
                        }
                      >
                        <Icon name="edit" /> 编辑
                      </button>
                      <button type="button" disabled={Boolean(busyId)} onClick={() => exportItem(item)}>
                        <Icon name="download" /> 导出
                      </button>
                      <ConfirmButton
                        disabled={Boolean(busyId)}
                        label="删除"
                        question={`确认删除工坊资料「${item.name}」？不会删除已导入剧场的角色、世界书或预设。`}
                        onConfirm={() => void removeItem(item)}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
