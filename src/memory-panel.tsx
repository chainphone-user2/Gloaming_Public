import {ModelAssignmentLink} from './model-assignment-link';
import {promoteArcEventToCharacterWorldBook} from './services/arc/actions';
import {arcProjection,effectiveArcInjectionMode} from './services/arc/state';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ConfirmButton } from './confirm-button';
import type { Message, RecordEntity, Session, Summary, WorldBook, WorldEntry } from './core/models';
import { MemorySearchPanel } from './memory-search-panel';
import { Modal } from './modal';
import { sessionMessages } from './services/continuity';
import { isArcCanonEntry, isFloorSummaryEntry, isRetrievedSummaryEntry, upsertRetrievedSummaryEntry, writeSummaryToHistory } from './services/history-book';
import { formatSummaryIndexNote, type SummaryIndexResult } from './services/summary-index';
import { ownedBook } from './services/memory/book-provenance';
import { classifyConversation } from './services/memory/conversations';
import {
  clearBatchSummaryJob,
  createBatchSummaryJob,
  pauseBatchSummaryJob,
  planNextBatchSegment,
  readBatchSummaryJob,
  runBatchSummary,
  runBatchSummaryStep,
  type BatchSummaryJob,
} from './services/memory/batch-summary';
import {
  commitFloorSummary,
  draftFloorSummary,
  inspectMemoryEntryEvidence,
  previewFloorRange,
  rollbackFloorSummary,
  suggestNextFloorRange,
  type FloorSummaryDraft,
} from './services/memory/floor-summary';
import {
  DEFAULT_CUSTOM_DESENSITIZE_TEXT,
  detectSensitiveMemoryTerms,
  sanitizeMemoryPayload,
} from './services/memory/desensitize';
import { loadGlobalRoleProfiles, profiles, type GlobalRoleProfiles, type ModelProfile } from './services/model-profiles';
import { promoteSpecialMemoryToCharacterWorldBook, specialMemoryView, updateSpecialMemoryMeta } from './services/special-memory';
import { activeSummaries, generateOverview } from './services/summarization';
import { summaryValid } from './services/summary-valid';
import type { Workspace } from './services/workspace';

export type MemoryPanelTab = 'summary' | 'book' | 'retrieval';

function NumericField({
  value,
  onChange,
  min = 0,
  max,
  fallback,
  disabled,
}: {
  value: number;
  onChange: (next: number) => void;
  min?: number;
  max?: number;
  fallback: number;
  disabled?: boolean;
}) {
  const [text, setText] = useState(() => String(value));
  const lastEmitted = useRef(value);
  useEffect(() => {
    if (value !== lastEmitted.current) {
      lastEmitted.current = value;
      setText(String(value));
    }
  }, [value]);
  return (
    <input
      disabled={disabled}
      type="text"
      inputMode="numeric"
      className="no-spin-input"
      value={text}
      onChange={e => {
        const raw = e.target.value.replace(/[^\d]/g, '');
        setText(raw);
        if (raw === '') return;
        let next = Number(raw);
        if (max !== undefined && next > max) next = max;
        lastEmitted.current = next;
        if (next !== value) onChange(next);
      }}
      onBlur={() => {
        let next = text === '' ? fallback : Number(text);
        if (!Number.isFinite(next)) next = fallback;
        if (next < min) next = min;
        if (max !== undefined && next > max) next = max;
        setText(String(next));
        lastEmitted.current = next;
        if (next !== value) onChange(next);
      }}
    />
  );
}

export function MemoryPanel({
  session,
  messages,
  summaries,
  workspace,
  onChanged,
  onClose,
  initialTab = 'summary', focusArcId,
  onOpenRag,
}: {
  session: Session;
  messages: Message[];
  summaries: Summary[];
  workspace: Workspace;
  onChanged: () => Promise<void>;
  onClose: () => void;
  initialTab?: MemoryPanelTab; focusArcId?: string;
  onOpenRag?: () => void;
}) {
  const readOnly = (session.branchState ?? 'active') !== 'active';
  const list = sessionMessages(messages, session.id);
  const [tab, setTab] = useState<MemoryPanelTab>(initialTab);
  const [records, setRecords] = useState<RecordEntity[]>([]);
  const [from, setFrom] = useState(1);
  const [to, setTo] = useState(Math.max(1, list.length));
  const [step, setStep] = useState(session.summaryEvery ?? 20);
  const [settings, setSettings] = useState(session);
  const [connections, setConnections] = useState<ModelProfile[]>([]);
  const [globalRoles, setGlobalRoles] = useState<GlobalRoleProfiles>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [merge, setMerge] = useState(false);
  const [chosen, setChosen] = useState<Summary | null>(null);
  const [draft, setDraft] = useState<FloorSummaryDraft | null>(null);
  const [batchJob, setBatchJob] = useState<BatchSummaryJob | null>(null);
  const [batchRunningLocal, setBatchRunningLocal] = useState(false);
  const [, setLeaseTick] = useState(0);
  const [confirmOverwriteManual, setConfirmOverwriteManual] = useState(false);
  const [editingSpecial, setEditingSpecial] = useState<{ message: Message; excerpt: string; keywords: string } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const searchState = useRef({ busy: false, dirty: false });

  useEffect(() => setTab(initialTab), [initialTab]);
  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    setSettings(session);
  }, [session.id, session.conversationType]);
  useEffect(() => {
    setFrom(1);
    setTo(Math.max(1, list.length));
    setStep(session.summaryEvery ?? 20);
    setDraft(null);
    setChosen(null);
    setBatchJob(null);
    setBatchRunningLocal(false);
    setConfirmOverwriteManual(false);
    setStatus('');
  }, [session.id]);
  useEffect(() => {
    if (batchRunningLocal || batchJob?.status !== 'running' || !batchJob.lease) return;
    const remaining = batchJob.lease.expiresAt - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => setLeaseTick(v => v + 1), remaining + 250);
    return () => clearTimeout(timer);
  }, [batchRunningLocal, batchJob]);

  useEffect(() => {
    const refresh = () => {
      void profiles(workspace.repository).then(setConnections).catch(e => setStatus(String(e)));
      void loadGlobalRoleProfiles(workspace.repository).then(setGlobalRoles).catch(() => {});
      void workspace.repository.list().then(setRecords).catch(e => setStatus(String(e)));
      void readBatchSummaryJob(workspace.repository, session.id).then(res => setBatchJob(res.job)).catch(() => {});
    };
    refresh();
    return workspace.repository.onChange(refresh);
  }, [workspace, session.id]);

  const globalSummaryConn = connections.find(c => c.id === globalRoles.summaryProfileId);
  const effectiveSummaryLabel = globalSummaryConn
      ? `${globalSummaryConn.name} · ${globalSummaryConn.config.model}（全局默认）`
      : '跟随当前聊天连接';

  const active = useMemo(() => new Set(activeSummaries(summaries, list).map(s => s.id)), [summaries, list]);

  const nextSuggestion = useMemo(() => {
    if (!records.some(r => r.kind === 'session' && r.id === session.id && !r.deletedAt)) return null;
    try {
      return suggestNextFloorRange(records, session.id, step);
    } catch {
      return null;
    }
  }, [records, session.id, step]);

  const rangePreview = useMemo(() => {
    if (!records.some(r => r.kind === 'session' && r.id === session.id && !r.deletedAt)) return null;
    try {
      return previewFloorRange(records, session.id, from, to);
    } catch {
      return null;
    }
  }, [records, session.id, from, to]);

  const batchNextPlan = useMemo(() => {
    if (!records.some(r => r.kind === 'session' && r.id === session.id && !r.deletedAt)) return null;
    const planFrom = batchJob && batchJob.status !== 'completed' ? batchJob.from : from;
    const planTo = batchJob && batchJob.status !== 'completed' ? batchJob.to : to;
    const planStep = batchJob && batchJob.status !== 'completed' ? batchJob.step : step;
    try {
      return planNextBatchSegment(records, session.id, planFrom, planTo, planStep);
    } catch {
      return null;
    }
  }, [records, session.id, batchJob, from, to, step]);

  async function action(fn: (signal: AbortSignal) => Promise<void>) {
    if (readOnly) {
      setStatus('会话已结束或归档，业务资料只读；请先重新开启。');
      return;
    }
    setBusy(true);
    const aborter = new AbortController();
    controller.current = aborter;
    try {
      await fn(aborter.signal);
      await onChanged();
    } catch (e) {
      setStatus(aborter.signal.aborted ? '已停止请求，旧摘要与记忆书保留。' : e instanceof Error ? e.message : '操作失败');
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }

  function close() {
    if (busy || searchState.current.busy) return;
    if (draft && !confirm('当前有尚未写入记忆书的总结草稿，确定放弃？')) return;
    if (searchState.current.dirty && !confirm('检索策略仍有未保存的修改，确定放弃？')) return;
    onClose();
  }

  function applyNextSegment() {
    if (!nextSuggestion?.hasMore) {
      setStatus('当前所有可用楼层均已被有效总结覆盖。');
      return;
    }
    setFrom(nextSuggestion.from);
    setTo(nextSuggestion.to);
    setDraft(null);
    setConfirmOverwriteManual(false);
    setStatus(`已定位下一段未覆盖范围：第 ${nextSuggestion.from}—${nextSuggestion.to} 楼（本地免费预览，未调用模型）。`);
  }

  function adoptSuggestedRange() {
    if (!rangePreview?.suggestedRange) return;
    setFrom(rangePreview.suggestedRange.from);
    setTo(rangePreview.suggestedRange.to);
    setDraft(null);
    setConfirmOverwriteManual(false);
    setStatus(`已扩大到完整范围：第 ${rangePreview.suggestedRange.from}—${rangePreview.suggestedRange.to} 楼。`);
  }

  async function runDraft(signal: AbortSignal) {
    setStatus('正在调用总结模型生成草稿（草稿期间不写入记忆书）…');
    const nextDraft = await draftFloorSummary(workspace.repository, settings, from, to, { merge, signal });
    setDraft(nextDraft);
    setConfirmOverwriteManual(false);
    setStatus(`草稿已生成（第 ${nextDraft.from}—${nextDraft.to} 楼，尚未写书）；请核对后确认写入记忆书。`);
  }

  const overlapLabel = rangePreview
    ? rangePreview.overlapKind === 'none'
      ? '新增范围（无重叠）'
      : rangePreview.overlapKind === 'exact'
        ? '同范围重做（将替换已有条目）'
        : rangePreview.overlapKind === 'contains'
          ? '包含已有范围（将合并替换）'
          : '部分重叠（建议先扩大到完整旧条目）'
    : '';

  const currentMemoryBook = useMemo(() => {
    if (session.conversationType) {
      return records.find((r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && ownedBook(r, session)) ?? records.find((r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && r.id === session.historyBookId) ?? null;
    }
    return records.find((r): r is WorldBook => r.kind === 'worldBook' && !r.deletedAt && r.id === session.historyBookId) ?? null;
  }, [records, session]);

  const memoryBookEntries = useMemo(() => {
    if (!currentMemoryBook) return [];
    const valid = arcProjection(records,session).valid;
    return records
      .filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === currentMemoryBook.id && (!r.arcCompletionId || r.sessionId === session.id && valid.has(r.arcCompletionId)) && (!isArcCanonEntry(r) || r.historySessionId === session.id))
      .sort((a, b) => (a.historyRange?.from ?? 0) - (b.historyRange?.from ?? 0) || a.updatedAt.localeCompare(b.updatedAt));
  }, [records, currentMemoryBook, session]);

  useEffect(()=>{if(tab==='book' && focusArcId) document.getElementById('growth-result-'+focusArcId)?.scrollIntoView({block:'center'});},[tab,focusArcId,memoryBookEntries]);
  const modalTitle = tab === 'book' ? '记忆书与特别记忆' : tab === 'retrieval' ? '检索与召回' : '按楼层总结';

  return (
    <Modal label={modalTitle} onClose={close}>
      <div className="memory-layout">
        <div className="heading">
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
            <h2>{modalTitle}</h2>
            {tab === 'summary' && (
              <label className="checkbox-row" style={{ margin: 0, fontWeight: 500 }}>
                <input
                  disabled={busy || readOnly}
                  type="checkbox"
                  checked={settings.autoSummary ?? false}
                  onChange={e => {
                    const nextAuto = e.target.checked;
                    setSettings({ ...settings, autoSummary: nextAuto });
                    void action(async () => {
                      const all = await workspace.repository.list();
                      const current = all.find(r => r.id === session.id);
                      if (current?.kind !== 'session') throw Error('会话已不存在');
                      const currentMessages = sessionMessages(all.filter((r): r is Message => r.kind === 'message'), current.id);
                      let autoSummaryStartAfter = current.autoSummaryStartAfter;
                      if (!current.autoSummary && nextAuto) {
                        const lastMessage = currentMessages.at(-1);
                        autoSummaryStartAfter = lastMessage
                          ? { messageId: lastMessage.id, timestamp: lastMessage.createdAt ?? lastMessage.updatedAt }
                          : undefined;
                      }
                      const saved = await workspace.save({
                        ...current,
                        autoSummary: nextAuto,
                        autoSummaryStartAfter,
                      });
                      setSettings(prev => ({ ...prev, autoSummary: saved.autoSummary, autoSummaryStartAfter: saved.autoSummaryStartAfter }));
                      setStatus(nextAuto ? `已开启自动总结（每新增 ${saved.summaryEvery ?? 20} 楼自动写书）` : '已关闭自动总结');
                    });
                  }}
                />
                自动总结（{settings.autoSummary ? `每新增 ${settings.summaryEvery ?? 20} 楼自动写书` : '已关闭'}）
              </label>
            )}
          </div>
          <div>
            <button disabled={busy} onClick={close}>关闭</button>
          </div>
        </div>

        {!session.conversationType && (
          <section>
            <p>此会话尚未分类，仍使用旧记忆路径。分类后才能使用人物主线唯一记忆书或小剧场独立底本。</p>
            <button disabled={busy || readOnly} onClick={() => void action(() => classifyConversation(workspace.repository, session, 'main'))}>
              明确设为人物主线
            </button>
            <button disabled={busy || readOnly} onClick={() => void action(() => classifyConversation(workspace.repository, session, 'theatre'))}>
              明确设为独立小剧场（空底本）
            </button>
          </section>
        )}

        {tab === 'retrieval' && (
          <section className="memory-single-pane">
            <p className="hint">在此配置 BM25 / Echo 检索策略并预览实际召回结果；向量与重排连接可在「向量与重排设置」中配置。</p>
            {onOpenRag && (
              <button type="button" disabled={busy} onClick={onOpenRag}>
                打开向量与重排设置（Embedding / Rerank）
              </button>
            )}
            <MemorySearchPanel
              repository={workspace.repository}
              session={session}
              onState={state => { searchState.current = state; }}
            />
          </section>
        )}

        {tab === 'book' && (() => {
          const canonEntries = memoryBookEntries.filter(e => Boolean(e.arcCompletionId) || isArcCanonEntry(e));
          const summaryEntries = memoryBookEntries.filter(e => !e.arcCompletionId && !isArcCanonEntry(e));
          return (
          <div className="memory-halves">
            <section className="memory-half">
              <h3>当前会话记忆书</h3>
              <p className="hint">
                归属：{session.conversationType === 'main' ? '人物主线唯一记忆书' : session.conversationType === 'theatre' ? '小剧场独立记忆书（不回流主线）' : '旧会话历史世界书'} · 角色已确立设定与楼层总结分区管理，不互相挤占
              </p>
              {currentMemoryBook ? (
                <>
                  <p>
                    <b>{currentMemoryBook.title}</b> · {currentMemoryBook.enabled ? '已启用' : '已停用'} · {session.worldBookIds?.includes(currentMemoryBook.id) ? '已绑定本会话' : '未绑定本会话'} · 共 {memoryBookEntries.length} 条
                  </p>
                  {memoryBookEntries.length === 0 ? (
                    <p className="hint">当前记忆书尚无条目，可在「按楼层总结」中生成并写入，或在「角色心境与成长」确认自设。</p>
                  ) : (
                    <>
                      {canonEntries.length > 0 && (
                        <>
                          <h4>角色已确立设定与持续目标（{canonEntries.length}）</h4>
                          {canonEntries.map(entry => {
                            if (entry.arcCompletionId) {
                              return (
                                <details key={entry.id} id={'growth-result-' + entry.arcCompletionId} open={entry.arcCompletionId === focusArcId}>
                                  <summary>{entry.title} · 完成结果</summary>
                                  <p>{entry.content}</p>
                                  <small>按需检索 · {entry.retrievalKeywords?.join('、')}</small>
                                </details>
                              );
                            }
                            const meta = (entry.sourceData as any)?.arcCanonEntry as { eventId?: string; kind?: string; persistent?: boolean; injectionMode?: string } | undefined;
                            const sourceEvent = session.arc?.events.find(e => e.id === meta?.eventId);
                            const modeLabel = (sourceEvent ? effectiveArcInjectionMode(sourceEvent) : meta?.injectionMode) === 'recall' ? '按需召回' : '常驻底色';
                            return (
                              <details key={entry.id}>
                                <summary>
                                  {entry.title} · {meta?.kind === 'lore' ? '自设' : meta?.persistent ? '持续目标' : '稳定态'} · {modeLabel}
                                </summary>
                                <p className="card-text">{entry.content}</p>
                                {(entry.retrievalKeywords ?? entry.keywords)?.length ? (
                                  <small>触发词：{(entry.retrievalKeywords ?? entry.keywords)!.join('、')}</small>
                                ) : null}
                                {meta?.eventId && sourceEvent?.status === 'applied' && (
                                  <div style={{ marginTop: 6 }}>
                                    <button
                                      type="button"
                                      disabled={busy || readOnly}
                                      onClick={() => void action(async () => {
                                        await promoteArcEventToCharacterWorldBook(workspace.repository, session, meta.eventId!);
                                        setStatus('已同步晋升为角色绑定世界书（跨会话永久生效）');
                                      })}
                                    >
                                      {sourceEvent.promotedWorldEntryId ? '更新角色绑定世界书' : '一键晋升为角色绑定世界书'}
                                    </button>
                                  </div>
                                )}
                              </details>
                            );
                          })}
                        </>
                      )}
                      {summaryEntries.length > 0 && (
                        <>
                          <h4>按楼层总结与动态检索注入（{summaryEntries.length}）</h4>
                          {summaryEntries.map(entry => {
                            const isRetrievalSynth = isRetrievedSummaryEntry(entry);
                            const ev = inspectMemoryEntryEvidence(records, entry);
                            return (
                              <details key={entry.id} open={isRetrievalSynth}>
                                <summary>
                                  {entry.title}
                                  {isRetrievalSynth
                                    ? ' · 动态检索合成注入（启用）'
                                    : `${entry.historyRange ? ` · 第${entry.historyRange.from}—${entry.historyRange.to}楼` : ''} · ${entry.enabled ? '固定开启' : '按需检索（默认不单独开启）'} · ${ev.status === 'unchanged' ? `原文一致（${ev.details.length}条引用）` : ev.status === 'changed' ? '原文已变更（需重总结）' : '旧版条目'}`}
                                </summary>
                                <p className="card-text">{entry.content || '（尚无合成内容，发送或预览时按检索动态合成）'}</p>
                                {(entry.retrievalKeywords ?? entry.keywords)?.length ? (
                                  <small>检索词：{(entry.retrievalKeywords ?? entry.keywords)!.join('、')}</small>
                                ) : null}
                                {entry.memoryDictionary && entry.memoryDictionary.length > 0 && (
                                  <dl>
                                    {entry.memoryDictionary.map(item => (
                                      <div key={item.term}>
                                        <dt>{item.term}</dt>
                                        <dd>{item.description}</dd>
                                      </div>
                                    ))}
                                  </dl>
                                )}
                              </details>
                            );
                          })}
                        </>
                      )}
                    </>
                  )}
                </>
              ) : (
                <p className="hint">尚未生成记忆书条目；在「按楼层总结」确认写书或确认角色自设后将自动建立并绑定。</p>
              )}
            </section>
            <section className="memory-half">
              <h3>特别记忆</h3>
              {list.filter(m => m.specialMemory).length === 0 && <p className="hint">暂无标记的特别记忆（在聊天消息菜单中点击「标记特别记忆」后，默认平时 0 Token 占用，聊到相关内容时按需原文召回）。</p>}
              {list.filter(m => m.specialMemory).map(m => {
                const floorNum = list.findIndex(item => item.id === m.id) + 1;
                const view = specialMemoryView(m);
                const snippet = view.text.replace(/\s+/g, ' ').slice(0, 36) + (view.text.length > 36 ? '…' : '');
                const modeLabel = view.injectMode === 'recall' ? '按需召回' : '始终常驻';
                return (
                  <details className="memory-item" key={m.id}>
                    <summary>
                      {floorNum > 0 ? `第 ${floorNum} 楼 · ` : ''}
                      {view.label} · {modeLabel}
                      {` · ${snippet}`}
                    </summary>
                    <p className="card-text" style={{ marginTop: 6 }}>{view.text}</p>
                    {m.retrievalKeywords?.length ? (
                      <small style={{ display: 'block', marginBottom: 6 }}>触发词：{m.retrievalKeywords.join('、')}</small>
                    ) : null}
                    <div className="inline-actions-row" style={{ flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={busy || readOnly}
                        onClick={() => void action(async () => {
                          await updateSpecialMemoryMeta(workspace.repository, session.id, m.id, {
                            injectMode: view.injectMode === 'recall' ? 'always' : 'recall',
                          });
                        })}
                      >
                        {view.injectMode === 'recall' ? '切换为始终常驻' : '切换为按需召回'}
                      </button>
                      <button
                        type="button"
                        disabled={busy || readOnly}
                        onClick={() => setEditingSpecial({
                          message: m,
                          excerpt: view.excerpt ?? '',
                          keywords: (m.retrievalKeywords ?? []).join(', '),
                        })}
                      >
                        编辑摘录/触发词
                      </button>
                      <button
                        type="button"
                        disabled={busy || readOnly}
                        onClick={() => void action(async () => {
                          await promoteSpecialMemoryToCharacterWorldBook(workspace.repository, session.id, m.id);
                          setStatus('已晋升为角色绑定世界书（跨会话永久生效）');
                        })}
                      >
                        {view.promotedWorldEntryId ? '更新角色绑定世界书' : '转为角色世界书'}
                      </button>
                      <button disabled={busy || readOnly} onClick={() => void action(async () => { await workspace.save({ ...m, specialMemory: false }); })}>
                        取消标记
                      </button>
                    </div>
                  </details>
                );
              })}
            </section>
          </div>
          );
        })()}

        {tab === 'summary' && (
          <div className="memory-single-pane">
            {status && (
              <p role="status" className="inline-panel" style={{ margin: '0 0 10px 0', padding: '8px 12px', borderLeft: '3px solid var(--accent, #334c3d)' }}>
                {status}
              </p>
            )}
            <details open className="summary-fold-section">
              <summary className="summary-fold-title">手动与连续总结</summary>
              <div className="summary-fold-body">
                {(() => {
                  const hiddenCount = list.filter(m => m.contextExcluded).length;
                  const visibleIndices = list.map((m, idx) => (!m.contextExcluded ? idx + 1 : -1)).filter(n => n > 0);
                  const firstVisible = visibleIndices[0] ?? 1;
                  const lastVisible = visibleIndices.at(-1) ?? Math.max(1, list.length);
                  return (
                    <div className="inline-actions-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 4 }}>
                      <small className="hint" style={{ margin: 0 }}>
                        会话共 <b>{list.length}</b> 楼（当前可见 <b>{visibleIndices.length}</b> 楼
                        {hiddenCount > 0 ? ` · 已隐藏 ${hiddenCount} 楼` : ''}
                        {nextSuggestion ? ` · 已总结覆盖 ${nextSuggestion.coveredCount} 楼 · 待总结 ${nextSuggestion.uncoveredCount} 楼` : ''}）
                      </small>
                      {hiddenCount > 0 && visibleIndices.length > 0 && (
                        <button
                          type="button"
                          disabled={busy || readOnly}
                          onClick={() => {
                            setFrom(firstVisible);
                            setTo(lastVisible);
                            setDraft(null);
                            setStatus(`已定位到当前未隐藏的可见楼层范围：第 ${firstVisible}—${lastVisible} 楼。`);
                          }}
                        >
                          定位可见楼层（第 {firstVisible}—{lastVisible} 楼）
                        </button>
                      )}
                    </div>
                  );
                })()}
                <p className="hint" style={{ marginTop: 0 }}>楼层按聊天原顺序计数；不可用或已隐藏（/hide）的消息自动跳过。草稿期间不写书，确认后将摘要与记忆书条目同事务写入。</p>

                <div className="range-fields">
                  <label>
                    <span>起始楼</span>
                    <NumericField
                      disabled={busy || readOnly}
                      value={from}
                      min={1}
                      fallback={1}
                      onChange={v => {
                        setFrom(v);
                        setDraft(null);
                      }}
                    />
                  </label>
                  <label>
                    <span>结束楼</span>
                    <NumericField
                      disabled={busy || readOnly}
                      value={to}
                      min={1}
                      fallback={Math.max(1, list.length)}
                      onChange={v => {
                        setTo(v);
                        setDraft(null);
                      }}
                    />
                  </label>
                  <label>
                    <span>每段楼层数</span>
                    <NumericField
                      disabled={busy || readOnly}
                      value={step}
                      min={1}
                      max={500}
                      fallback={session.summaryEvery ?? 20}
                      onChange={setStep}
                    />
                  </label>
                </div>

                <div className="inline-actions-row">
                  <button
                    type="button"
                    disabled={busy || readOnly || !nextSuggestion?.hasMore}
                    onClick={applyNextSegment}
                  >
                    {nextSuggestion?.hasMore
                      ? `预览下一段（第 ${nextSuggestion.from}—${nextSuggestion.to} 楼）`
                      : '全部楼层已覆盖'}
                  </button>
                  {nextSuggestion && (
                    <small>已覆盖 {nextSuggestion.coveredCount} 楼 · 待总结 {nextSuggestion.uncoveredCount} 楼</small>
                  )}
                </div>

                {rangePreview && (
                  <section className="inline-panel">
                    <h4>范围预览（本地免费）</h4>
                    <p>
                      目标书：{rangePreview.targetBook.title}（{rangePreview.targetBook.scopeLabel}
                      {rangePreview.targetBook.exists ? ' · 已存在' : ' · 确认写书时新建'}）
                    </p>
                    {rangePreview.targetBook.exists && (!rangePreview.targetBook.enabled || !rangePreview.targetBook.bound) && (
                      <p className="hint">
                        注意：目标记忆书当前{!rangePreview.targetBook.enabled ? '已停用' : ''}{!rangePreview.targetBook.enabled && !rangePreview.targetBook.bound ? '且' : ''}{!rangePreview.targetBook.bound ? '未绑定到当前会话' : ''}；写入后不会自动注入提示词，请在世界书设置中启用并绑定。
                      </p>
                    )}
                    <p>
                      选中 {rangePreview.selectedFloors.length} 楼
                      {rangePreview.skippedFloors.length ? ` · 跳过 ${rangePreview.skippedFloors.length} 楼` : ''}
                      {' · '}约 {rangePreview.estimatedChars} 字 · {overlapLabel}
                    </p>
                    {rangePreview.reason && <p className="hint">{rangePreview.reason}</p>}
                    {rangePreview.overlapKind === 'partial' && rangePreview.suggestedRange && (
                      <button type="button" disabled={busy || readOnly} onClick={adoptSuggestedRange}>
                        扩大到完整范围（第 {rangePreview.suggestedRange.from}—{rangePreview.suggestedRange.to} 楼）
                      </button>
                    )}
                    {rangePreview.hasManualConflict && (
                      <p className="hint">注意：待替换范围内有人工修改过的记忆书条目，生成草稿后可核对差异再决定是否覆盖。</p>
                    )}
                    {rangePreview.snippets.length > 0 && (
                      <div>
                        {rangePreview.snippets.map(snippet => (
                          <small key={snippet.floor} style={{ display: 'block' }}>
                            第{snippet.floor}楼 [{snippet.speaker}]：{snippet.text}
                          </small>
                        ))}
                      </div>
                    )}
                  </section>
                )}

                <label className="checkbox-row">
                  <input disabled={busy || readOnly} type="checkbox" checked={merge} onChange={e => { setMerge(e.target.checked); setDraft(null); }} />
                  整合此前有效总结，生成新版摘要
                </label>

                <div className="inline-actions-row">
                  <button
                    disabled={busy || readOnly || !list.length || !rangePreview?.canGenerate || rangePreview?.overlapKind === 'partial'}
                    onClick={() => void action(runDraft)}
                  >
                    生成总结草稿（不立即写书）
                  </button>
                  {session.conversationType && (
                    <button
                      disabled={busy || readOnly || !list.length}
                      onClick={() => void action(async signal => {
                        setStatus('正在整合有效摘要与尚未覆盖的正文…');
                        let overviewIndexResult: SummaryIndexResult | undefined;
                        const saved = await generateOverview(workspace.repository, session, undefined, signal, {
                          onIndexResult: res => { overviewIndexResult = res; },
                        });
                        setChosen(saved);
                        const indexNote = formatSummaryIndexNote(overviewIndexResult);
                        setStatus(
                          indexNote
                            ? `剧情概览已保存，旧摘要保留为历史；概览长度取已保存设置。${indexNote}`
                            : '剧情概览已保存，旧摘要保留为历史；概览长度取已保存设置。',
                        );
                      })}
                    >
                      生成剧情概览（整合有效摘要）
                    </button>
                  )}
                  {busy && <button onClick={() => controller.current?.abort()}>停止生成</button>}
                </div>

                {draft && (
                  <section className="inline-panel">
                    <div className="inline-actions-row" style={{ justifyContent: 'space-between' }}>
                      <h4>待确认总结草稿（尚未写入记忆书 · 可直接修改）</h4>
                      <button
                        type="button"
                        disabled={busy || readOnly}
                        onClick={() => {
                          const cleaned = sanitizeMemoryPayload(
                            draft.text,
                            draft.memoryIndex,
                            settings.memoryDesensitizeRules ?? DEFAULT_CUSTOM_DESENSITIZE_TEXT,
                          );
                          setDraft({ ...draft, text: cleaned.text, memoryIndex: cleaned.index });
                          setStatus(
                            cleaned.replaced.length
                              ? `已执行安全脱敏清洗，共替换 ${cleaned.replaced.length} 处高危词（${cleaned.replaced.join('，')}）。`
                              : '已检查草稿：未发现待替换的内置或自定义高危词。',
                          );
                        }}
                      >
                        一键安全脱敏清洗
                      </button>
                    </div>
                    <p>
                      范围：第 {draft.from}—{draft.to} 楼 · 目标书：{draft.targetBookTitle} · 模型：{draft.model} · {draft.text.length} 字
                      {draft.evidenceReferences.length ? ` · 已绑定 ${draft.evidenceReferences.length} 条原文引用` : ''}
                    </p>
                    {(() => {
                      const hits = detectSensitiveMemoryTerms(
                        draft.text,
                        draft.memoryIndex,
                        settings.memoryDesensitizeRules ?? DEFAULT_CUSTOM_DESENSITIZE_TEXT,
                      );
                      return hits.length > 0 ? (
                        <p role="alert" className="hint" style={{ color: '#b45309', fontWeight: 600 }}>
                          检测到疑似易触发 API 截断的高危词：{hits.join('、')}。建议点击右上角「一键安全脱敏清洗」或直接在下方文本框修改后再写入记忆书。
                        </p>
                      ) : null;
                    })()}
                    <div className="range-fields" style={{ marginTop: 6 }}>
                      <label>
                        <span>索引标题</span>
                        <input
                          disabled={busy || readOnly}
                          value={draft.memoryIndex.title}
                          onChange={e => setDraft({
                            ...draft,
                            memoryIndex: { ...draft.memoryIndex, title: e.target.value },
                          })}
                        />
                      </label>
                      <label style={{ gridColumn: 'span 2' }}>
                        <span>检索关键词（逗号分隔，用于动态检索召回）</span>
                        <input
                          disabled={busy || readOnly}
                          value={draft.memoryIndex.keywords.join('，')}
                          onChange={e => setDraft({
                            ...draft,
                            memoryIndex: {
                              ...draft.memoryIndex,
                              keywords: e.target.value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
                            },
                          })}
                        />
                      </label>
                    </div>
                    <label style={{ display: 'block', marginTop: 6 }}>
                      <span>摘要正文（写入记忆书前可自由删改敏感字眼）</span>
                      <textarea
                        rows={6}
                        disabled={busy || readOnly}
                        value={draft.text}
                        onChange={e => setDraft({ ...draft, text: e.target.value })}
                      />
                    </label>
                    {draft.memoryIndex.dictionary.length > 0 && (
                      <dl>
                        {draft.memoryIndex.dictionary.map(item => (
                          <div key={item.term}>
                            <dt>{item.term}</dt>
                            <dd>{item.description}</dd>
                          </div>
                        ))}
                      </dl>
                    )}

                    {draft.replacedEntries.length > 0 && (
                      <div>
                        <h5>将替换的旧记忆书条目（共 {draft.replacedEntries.length} 条）</h5>
                        {draft.replacedEntries.map(oldEntry => (
                          <details key={oldEntry.id} open={oldEntry.manuallyEdited}>
                            <summary>
                              {oldEntry.title}
                              {oldEntry.manuallyEdited ? ' · 人工修改过（需确认覆盖）' : ' · 自动生成，可安全替换'}
                            </summary>
                            <p className="card-text">旧内容：{oldEntry.content}</p>
                          </details>
                        ))}
                      </div>
                    )}

                    {draft.hasManualConflict && (
                      <label className="checkbox-row">
                        <input
                          disabled={busy || readOnly}
                          type="checkbox"
                          checked={confirmOverwriteManual}
                          onChange={e => setConfirmOverwriteManual(e.target.checked)}
                        />
                        我已核对差异，确认覆盖人工修改过的记忆书条目
                      </label>
                    )}

                    <div className="inline-actions-row">
                      <button
                        disabled={busy || readOnly || (draft.hasManualConflict && !confirmOverwriteManual)}
                        onClick={() => void action(async signal => {
                          setStatus('正在校验原文与目标记忆书并提交…');
                          const committed = await commitFloorSummary(workspace.repository, draft, {
                            forceOverwriteManual: confirmOverwriteManual,
                            signal,
                          });
                          setChosen(committed.summary);
                          setDraft(null);
                          setConfirmOverwriteManual(false);
                          const indexNote = formatSummaryIndexNote(committed.indexResult);
                          setStatus(`已写入记忆书「${committed.book.title}」：${committed.entry.title}${indexNote ? ` · ${indexNote}` : ''}`);
                        })}
                      >
                        确认写入记忆书
                      </button>
                      <button disabled={busy || readOnly} onClick={() => void action(runDraft)}>
                        重新生成草稿
                      </button>
                      <button disabled={busy} onClick={() => { setDraft(null); setConfirmOverwriteManual(false); setStatus('已放弃草稿，记忆书未改动。'); }}>
                        放弃草稿
                      </button>
                    </div>
                  </section>
                )}

                <section className="inline-panel">
                  <h4>连续总结任务（按段保存）</h4>
                  <p className="hint">按起止楼层与每段楼层数逐段生成并写入记忆书，进度本地持久化，支持暂停继续、失败重试当前段并自动跳过已覆盖楼层。</p>
                  {(() => {
                    const hasLiveLease = !!batchJob?.lease && batchJob.lease.expiresAt > Date.now();
                    const isBatchActive = batchRunningLocal || (batchJob?.status === 'running' && hasLiveLease);
                    const isStaleRunning = !batchRunningLocal && batchJob?.status === 'running' && !hasLiveLease;
                    if (!batchJob) {
                      return (
                        <>
                          {batchNextPlan && !batchNextPlan.done && batchNextPlan.segment ? (
                            <p className="hint">
                              下一段预览（本地免费）：第 {batchNextPlan.segment.from}—{batchNextPlan.segment.to} 楼 · 范围内共 {batchNextPlan.remainingUncoveredCount} 楼未覆盖（预计 {batchNextPlan.remainingSegmentsEstimate} 段）
                            </p>
                          ) : (
                            <p className="hint">当前起止范围内暂无待总结的未覆盖楼层。</p>
                          )}
                          {batchNextPlan?.preview?.overlapKind === 'partial' && (
                            <p className="hint">{batchNextPlan.preview.reason}</p>
                          )}
                          {batchNextPlan?.preview?.hasManualConflict && (
                            <p className="hint">注意：下一段对应记忆书条目已人工修改，连续任务将在该段安全暂停。</p>
                          )}
                          <button
                            type="button"
                            disabled={busy || readOnly || !list.length || !batchNextPlan || batchNextPlan.done}
                            onClick={() => void action(async signal => {
                              setBatchRunningLocal(true);
                              try {
                                const created = await createBatchSummaryJob(workspace.repository, session.id, from, to, step);
                                setBatchJob(created);
                                setStatus(`已创建连续总结任务（第 ${created.from}—${created.to} 楼，每段 ${created.step} 楼），开始按段执行…`);
                                let batchIndexResult: SummaryIndexResult | undefined;
                                const result = await runBatchSummary(workspace.repository, settings, {
                                  signal,
                                  onProgress: job => {
                                    setBatchJob(job);
                                    setStatus(`连续总结进度：已完成 ${job.completedSegments} / 预计 ${Math.max(job.completedSegments, job.totalEstimatedSegments)} 段`);
                                  },
                                  onIndexResult: res => { batchIndexResult = res; },
                                });
                                setBatchJob(result);
                                const indexNote = formatSummaryIndexNote(batchIndexResult);
                                setStatus((result.status === 'completed' ? '连续总结已全部完成并写入记忆书。' : '连续总结已暂停，进度已持久化保存。') + (indexNote ? ` ${indexNote}` : ''));
                              } finally {
                                setBatchRunningLocal(false);
                              }
                            })}
                          >
                            开始连续总结（第 {from}—{to} 楼，每段 {step} 楼）
                          </button>
                        </>
                      );
                    }
                    return (
                      <>
                        <p>
                          范围：第 {batchJob.from}—{batchJob.to} 楼 · 每段 {batchJob.step} 楼 · 状态：
                          {isBatchActive
                            ? '运行中'
                            : isStaleRunning
                              ? '上次运行中断（可继续）'
                              : batchJob.status === 'paused'
                                ? '已暂停'
                                : batchJob.status === 'failed'
                                  ? '失败待重试'
                                  : '已完成'}
                          {' · '}已完成 {batchJob.completedSegments} / 预计 {Math.max(batchJob.completedSegments, batchJob.totalEstimatedSegments)} 段
                        </p>
                        {batchNextPlan && !batchNextPlan.done && batchNextPlan.segment && (
                          <p className="hint">
                            下一待处理段（本地免费预览）：第 {batchNextPlan.segment.from}—{batchNextPlan.segment.to} 楼（剩余待总结 {batchNextPlan.remainingUncoveredCount} 楼）
                          </p>
                        )}
                        {batchJob.lastError && <p className="hint">上次失败原因：{batchJob.lastError}</p>}
                        <div className="inline-actions-row">
                          {isBatchActive ? (
                            <button
                              type="button"
                              onClick={() => {
                                if (batchRunningLocal) {
                                  controller.current?.abort();
                                } else {
                                  void pauseBatchSummaryJob(workspace.repository, session.id)
                                    .then(setBatchJob)
                                    .catch(e => setStatus(e instanceof Error ? e.message : String(e)));
                                }
                              }}
                            >
                              暂停连续任务
                            </button>
                          ) : batchJob.status !== 'completed' ? (
                            <>
                              <button
                                type="button"
                                disabled={busy || readOnly}
                                onClick={() => void action(async signal => {
                                  setBatchRunningLocal(true);
                                  try {
                                    setStatus('正在继续按段总结并写入记忆书…');
                                    let batchIndexResult: SummaryIndexResult | undefined;
                                    const result = await runBatchSummary(workspace.repository, settings, {
                                      signal,
                                      onProgress: job => {
                                        setBatchJob(job);
                                        setStatus(`连续总结进度：已完成 ${job.completedSegments} / 预计 ${Math.max(job.completedSegments, job.totalEstimatedSegments)} 段`);
                                      },
                                      onIndexResult: res => { batchIndexResult = res; },
                                    });
                                    setBatchJob(result);
                                    const indexNote = formatSummaryIndexNote(batchIndexResult);
                                    setStatus((result.status === 'completed' ? '连续总结已全部完成并写入记忆书。' : '连续总结已暂停，当前进度已保存。') + (indexNote ? ` ${indexNote}` : ''));
                                  } finally {
                                    setBatchRunningLocal(false);
                                  }
                                })}
                              >
                                {batchJob.status === 'failed' ? '重试当前段并继续' : '继续连续总结'}
                              </button>
                              <button
                                type="button"
                                disabled={busy || readOnly}
                                onClick={() => void action(async signal => {
                                  setBatchRunningLocal(true);
                                  try {
                                    setStatus('正在执行单段连续总结…');
                                    const res = await runBatchSummaryStep(workspace.repository, settings, { signal });
                                    setBatchJob(res.job);
                                    const indexNote = formatSummaryIndexNote(res.committed?.indexResult);
                                    setStatus((res.outcome === 'completed'
                                      ? '连续总结已全部完成。'
                                      : res.outcome === 'paused'
                                        ? '连续总结已暂停。'
                                        : `已完成单段并写入记忆书（累计 ${res.job.completedSegments} 段）。`) + (indexNote ? ` ${indexNote}` : ''));
                                  } finally {
                                    setBatchRunningLocal(false);
                                  }
                                })}
                              >
                                {batchJob.status === 'failed' ? '仅重试当前段' : '仅执行下一段'}
                              </button>
                              <button
                                type="button"
                                disabled={busy || readOnly}
                                onClick={() => void action(async () => {
                                  await clearBatchSummaryJob(workspace.repository, session.id);
                                  setBatchJob(null);
                                  setStatus('已清除连续总结任务进度，已写入记忆书的条目保留。');
                                })}
                              >
                                清除任务
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              disabled={busy || readOnly}
                              onClick={() => void action(async () => {
                                await clearBatchSummaryJob(workspace.repository, session.id);
                                setBatchJob(null);
                                setStatus('已清除已完成任务记录。');
                              })}
                            >
                              清除已完成记录
                            </button>
                          )}
                        </div>
                      </>
                    );
                  })()}
                </section>

                {summaries.length > 0 && (
                  <section className="inline-panel">
                    <h4>已保存摘要与历史版本（共 {summaries.length} 条）</h4>
                    {[...summaries]
                      .sort((a, b) => (a.from - b.from) || (a.to - b.to) || a.updatedAt.localeCompare(b.updatedAt))
                      .map(summary => {
                      const isValid = summaryValid(summary, list);
                      const isActive = active.has(summary.id);
                      const isSuperseded = isValid && !isActive;
                      return (
                        <details key={summary.id}>
                          <summary onClick={() => setChosen(summary)}>
                            {summary.summaryRole === 'overview' ? '概览' : '分段'} · 第{summary.from}—{summary.to}楼 · {!isValid ? '来源或候选版本过期' : isActive ? '使用中' : '已整合，历史摘要（可回滚或删除）'}
                          </summary>
                          <p className="card-text">{summary.text}</p>
                          <small>来源{summary.sources.length}楼 · {summary.text.length}字 · 模型{summary.model}</small>
                          <div className="inline-actions-row">
                            <button
                              type="button"
                              disabled={busy || readOnly}
                              onClick={() => {
                                const floorById = new Map(list.map((m, idx) => [m.id, idx + 1]));
                                const liveFloors = summary.sources.map(s => floorById.get(s.id)).filter((n): n is number => n !== undefined);
                                const nextFrom = liveFloors.length ? Math.min(...liveFloors) : summary.from;
                                const nextTo = liveFloors.length ? Math.max(...liveFloors) : summary.to;
                                setFrom(nextFrom);
                                setTo(nextTo);
                                setDraft(null);
                                setConfirmOverwriteManual(false);
                                setStatus(`已载入第 ${nextFrom}—${nextTo} 楼范围，可直接生成新草稿并同范围替换。`);
                              }}
                            >
                              重做此范围
                            </button>
                            {isSuperseded && (
                              <button
                                type="button"
                                disabled={busy || readOnly}
                                onClick={() => void action(async () => {
                                  const restored = await rollbackFloorSummary(workspace.repository, session.id, summary.id);
                                  setChosen(restored.summary);
                                  const indexNote = formatSummaryIndexNote(restored.indexResult);
                                  setStatus(`已回滚并恢复历史摘要（第 ${restored.summary.from}—${restored.summary.to} 楼），记忆书已同步恢复。${indexNote ? ` ${indexNote}` : ''}`);
                                })}
                              >
                                回滚到此版本
                              </button>
                            )}
                            <ConfirmButton
                              disabled={busy || readOnly}
                              question="删除此总结及对应的历史条目？其他绑定会话也不再调用该条目；原消息保留。"
                              onConfirm={() => action(async () => {
                                await workspace.repository.command(current => {
                                  const currentSummary = current.find(record => record.id === summary.id);
                                  if (currentSummary?.kind !== 'summary' || currentSummary.revision !== summary.revision) throw Error('总结已变化，请刷新');
                                  const time = new Date().toISOString();
                                  const deletedFloorEntries = current
                                    .filter((record): record is WorldEntry => record.kind === 'worldEntry' && !record.deletedAt && !isRetrievedSummaryEntry(record) && !!record.summaryIds?.includes(summary.id))
                                    .map(record => ({ ...record, deletedAt: time }));
                                  const deletedIds = new Set(deletedFloorEntries.map(e => e.id));
                                  const updates: RecordEntity[] = [
                                    { ...currentSummary, deletedAt: time },
                                    ...deletedFloorEntries,
                                  ];
                                  const bookId = deletedFloorEntries[0]?.bookId ?? currentMemoryBook?.id;
                                  if (bookId) {
                                    const remaining = current
                                      .filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === bookId && !deletedIds.has(r.id) && isFloorSummaryEntry(r))
                                      .sort((a, b) => (a.historyRange?.from ?? 0) - (b.historyRange?.from ?? 0));
                                    const recent = remaining.slice(-3);
                                    updates.push(upsertRetrievedSummaryEntry(
                                      current,
                                      bookId,
                                      session.id,
                                      recent.map(e => `[${e.title}]\n${e.content}`).join('\n\n'),
                                      recent.flatMap(e => e.summaryIds ?? []),
                                    ));
                                  }
                                  return updates;
                                });
                                if (chosen?.id === summary.id) setChosen(null);
                              })}
                            />
                          </div>
                        </details>
                      );
                    })}
                  </section>
                )}

                {chosen && (
                  <section className="inline-panel">
                    <h3>历史世界书条目</h3>
                    <p className="card-text">{chosen.text}</p>
                    <p>索引标题：{chosen.memoryIndex?.title ?? '阶段总结'} · 检索词：{chosen.memoryIndex?.keywords.join('、') || '模型未提供，可在世界书中补充'}</p>
                    <dl>
                      {chosen.memoryIndex?.dictionary.map(item => (
                        <div key={item.term}>
                          <dt>{item.term}</dt>
                          <dd>{item.description}</dd>
                        </div>
                      ))}
                    </dl>
                    <div className="inline-actions-row">
                      <button
                        disabled={busy || readOnly || !summaryValid(chosen, list)}
                        onClick={() => void action(async () => {
                          const idxRes = await writeSummaryToHistory(workspace.repository, session.id, chosen);
                          const indexNote = formatSummaryIndexNote(idxRes);
                          setStatus(`已写入/更新历史世界书，不会重复新增同一范围${indexNote ? ` · ${indexNote}` : ''}`);
                        })}
                      >
                        写入/更新历史世界书
                      </button>
                      <button
                        type="button"
                        disabled={busy || readOnly || !summaryValid(chosen, list)}
                        onClick={() => void action(async () => {
                          const baseIndex = chosen.memoryIndex ?? { title: '阶段总结', keywords: [], dictionary: [] };
                          const cleaned = sanitizeMemoryPayload(
                            chosen.text,
                            baseIndex,
                            settings.memoryDesensitizeRules ?? DEFAULT_CUSTOM_DESENSITIZE_TEXT,
                          );
                          const saved = await workspace.save({
                            ...chosen,
                            text: cleaned.text,
                            memoryIndex: cleaned.index,
                          });
                          const idxRes = await writeSummaryToHistory(workspace.repository, session.id, saved);
                          const indexNote = formatSummaryIndexNote(idxRes);
                          setChosen(saved);
                          setStatus(
                            (cleaned.replaced.length
                              ? `已脱敏清洗 ${cleaned.replaced.length} 处高危词并同步更新记忆书（${cleaned.replaced.join('，')}）。`
                              : '已检查该总结并同步更新记忆书（无高危词需替换）。') + (indexNote ? ` ${indexNote}` : ''),
                          );
                        })}
                      >
                        一键脱敏并更新记忆书
                      </button>
                    </div>
                  </section>
                )}
              </div>
            </details>

            <details className="summary-fold-section">
              <summary className="summary-fold-title">
                自动总结与连接设置（{settings.memorySafeDesensitize !== false ? '防截断安全脱敏：已开启' : '防截断安全脱敏：已关闭'} · 连接：{effectiveSummaryLabel}）
              </summary>
              <div className="summary-fold-body">
                <p className="hint">
                  
                  主对话与携带底本的小剧场默认启用，无底本小剧场默认关闭；首次启用从当前最新楼层之后开始。
                </p>

                <div className="range-fields">
                  <ModelAssignmentLink repository={workspace.repository} purpose="summary"/>
                  <label>
                    <span>每新增多少楼自动总结</span>
                    <NumericField
                      disabled={busy || readOnly}
                      value={settings.summaryEvery ?? 20}
                      min={2}
                      max={500}
                      fallback={20}
                      onChange={v => setSettings(prev => ({ ...prev, summaryEvery: v }))}
                    />
                  </label>
                  <label>
                    <span>总结后保留最近楼层数</span>
                    <NumericField
                      disabled={busy || readOnly}
                      value={settings.summaryKeepRecent ?? 10}
                      min={0}
                      max={100}
                      fallback={10}
                      onChange={v => setSettings(prev => ({ ...prev, summaryKeepRecent: v }))}
                    />
                  </label>
                </div>
                <p className="hint">保留最近楼层数：0—100楼，默认10楼；保存设置后生效。已被总结覆盖的更早楼层隐藏原文（特别记忆除外），最后一条输入始终发送。</p>

                {session.conversationType && (
                  <div className="range-fields">
                    {(['summaryLength', 'overviewLength'] as const).map((key, index) => (
                      <label key={key}>
                        <span>{index ? '概览长度' : '分段摘要长度'}</span>
                        <select
                          disabled={busy || readOnly}
                          value={settings[key]?.mode ?? 'standard'}
                          onChange={e => setSettings({ ...settings, [key]: { ...settings[key], mode: e.target.value as any } })}
                        >
                          <option value="short">简短</option>
                          <option value="standard">标准</option>
                          <option value="detailed">详细</option>
                          <option value="custom">自定义字数</option>
                        </select>
                        {settings[key]?.mode === 'custom' && (
                          <NumericField
                            disabled={busy || readOnly}
                            value={settings[key]?.characters ?? 800}
                            min={80}
                            max={12000}
                            fallback={800}
                            onChange={v => setSettings(prev => ({ ...prev, [key]: { mode: 'custom', characters: v } }))}
                          />
                        )}
                      </label>
                    ))}
                  </div>
                )}

                <div className="inline-panel" style={{ marginTop: 8 }}>
                  <label className="checkbox-row" style={{ margin: 0, fontWeight: 600 }}>
                    <input
                      type="checkbox"
                      disabled={busy || readOnly}
                      checked={settings.memorySafeDesensitize !== false}
                      onChange={e => setSettings({ ...settings, memorySafeDesensitize: e.target.checked })}
                    />
                    启用记忆防截断安全脱敏（总结时保留剧情与关系事实，自动把露骨器官/体液/高危词转为安全叙事表述，防 Recall 时触发 API 拦截）
                  </label>
                  <details style={{ marginTop: 6 }}>
                    <summary>自定义高危词脱敏替换表（可选，内置已含常用生理与高危词映射）</summary>
                    <textarea
                      rows={4}
                      disabled={busy || readOnly}
                      placeholder={DEFAULT_CUSTOM_DESENSITIZE_TEXT}
                      value={settings.memoryDesensitizeRules ?? DEFAULT_CUSTOM_DESENSITIZE_TEXT}
                      onChange={e => setSettings({ ...settings, memoryDesensitizeRules: e.target.value })}
                      style={{ marginTop: 6 }}
                    />
                  </details>
                </div>

                <div>
                  <button
                    disabled={
                      busy || readOnly
                      || !Number.isInteger(settings.summaryEvery ?? 20) || (settings.summaryEvery ?? 20) < 2 || (settings.summaryEvery ?? 20) > 500
                      || !Number.isInteger(settings.summaryKeepRecent ?? 10) || (settings.summaryKeepRecent ?? 10) < 0 || (settings.summaryKeepRecent ?? 10) > 100
                    }
                    onClick={() => void action(async () => {
                      const all = await workspace.repository.list();
                      const current = all.find(r => r.id === session.id);
                      if (current?.kind !== 'session') throw Error('会话已不存在');
                      const currentMessages = sessionMessages(all.filter((r): r is Message => r.kind === 'message'), current.id);
                      let autoSummaryStartAfter = current.autoSummaryStartAfter;
                      if (!current.autoSummary && settings.autoSummary) {
                        const lastMessage = currentMessages.at(-1);
                        autoSummaryStartAfter = lastMessage
                          ? { messageId: lastMessage.id, timestamp: lastMessage.createdAt ?? lastMessage.updatedAt }
                          : undefined;
                      }
                      const saved = await workspace.save({
                        ...current,
                        summaryLength: settings.summaryLength,
                        overviewLength: settings.overviewLength,
                        summaryKeepRecent: settings.summaryKeepRecent,
                        autoSummary: settings.autoSummary,
                        autoSummaryStartAfter,
                        summaryEvery: settings.summaryEvery,
                        memorySafeDesensitize: settings.memorySafeDesensitize !== false,
                        memoryDesensitizeRules: settings.memoryDesensitizeRules,
                      });
                      setSettings(saved);
                      setStatus('自动总结与防截断脱敏设置已保存');
                    })}
                  >
                    保存自动总结设置
                  </button>
                </div>
              </div>
            </details>

            <p role="status">{status}</p>
          </div>
        )}
      </div>
      {editingSpecial && (
        <Modal label="编辑特别记忆摘录与触发词" onClose={() => setEditingSpecial(null)}>
          <div className="heading">
            <h2>编辑特别记忆摘录与触发词</h2>
            <button type="button" onClick={() => setEditingSpecial(null)}>关闭</button>
          </div>
          <p className="hint">修改摘录仅影响展示与按需召回文本，不会破坏原楼层的原始引文哈希校验。</p>
          <label>
            按需触发词（逗号分隔，留空清空）
            <input
              value={editingSpecial.keywords}
              placeholder="例如：过敏, 左肩旧伤, 誓约"
              onChange={e => setEditingSpecial(prev => prev ? { ...prev, keywords: e.target.value } : prev)}
            />
          </label>
          <label>
            摘录片段（留空恢复整楼原文）
            <textarea
              rows={5}
              value={editingSpecial.excerpt}
              onChange={e => setEditingSpecial(prev => prev ? { ...prev, excerpt: e.target.value } : prev)}
            />
          </label>
          <div className="inline-actions-row">
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => {
                const target = editingSpecial;
                setEditingSpecial(null);
                void action(async () => {
                  await updateSpecialMemoryMeta(workspace.repository, session.id, target.message.id, {
                    keywords: target.keywords.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean),
                    excerpt: target.excerpt,
                  });
                });
              }}
            >
              保存
            </button>
            <button type="button" onClick={() => setEditingSpecial(null)}>取消</button>
          </div>
        </Modal>
      )}
    </Modal>
  );
}
