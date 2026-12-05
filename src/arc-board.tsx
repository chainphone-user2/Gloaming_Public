import { useEffect, useState } from 'react';
import { Modal } from './modal';
import { ConfirmButton } from './confirm-button';
import type { ArcEvent, ArcInjectionMode, ArcStage } from './core/arc';
import { effectiveArcInjectionMode } from './services/arc/state';
import './arc-board.css';

export const stageNames: Record<ArcStage, string> = {
  intention: '愿望／新目标', decision: '决定', practice: '尝试中',
  established: '稳定改变', completed: '已达成', abandoned: '已放弃／搁置',
};

const groups = [
  { name: '进行中', icon: '❗', color: 'ongoing', stages: ['intention', 'decision', 'practice'] },
  { name: '已达成', icon: '✓', color: 'completed', stages: ['completed'] },
  { name: '已放弃／搁置', icon: '✕', color: 'abandoned', stages: ['abandoned'] },
  { name: '已沉淀人物设定与稳定态', icon: '◆', color: 'stable', stages: ['established'] },
];

interface BoardProps {
  onOpenResult?: (id:string)=>void;
  canOpenResult?: boolean;
  states: ArcEvent[];
  events: ArcEvent[];
  disabled: boolean;
  busy: boolean;
  onAdd: (title: string, description: string) => Promise<void>;
  onReview: (event: ArcEvent, approve: boolean) => void;
  onSetPersistent?: (event: ArcEvent, persistent: boolean) => void;
  onUpdateMeta?: (event: ArcEvent, patch: { injectionMode?: ArcInjectionMode; keywords?: string[] }) => void;
  onRevoke?: (event: ArcEvent) => void;
  onPromote?: (event: ArcEvent) => void;
}

export function ArcBoard({ states, events, disabled, busy, onAdd, onReview, onOpenResult, canOpenResult, onSetPersistent, onUpdateMeta, onRevoke, onPromote }: BoardProps) {
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [keywordDraft, setKeywordDraft] = useState('');
  const detail = events.find(e => e.id === selected);
  const pending = events.filter(e => e.status === 'pending');

  useEffect(() => {
    setKeywordDraft((detail?.keywords ?? []).join(', '));
  }, [detail?.id, detail?.keywords]);

  function closeForm() {
    if (busy || ((title || description) && !confirm('放弃未保存的目标？'))) return;
    setAdding(false); setTitle(''); setDescription(''); setError('');
  }
  async function save() {
    try {
      await onAdd(title.trim(), description.trim() || title.trim());
      setAdding(false); setTitle(''); setDescription(''); setError('');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  return <>
    {pending.length > 0 && <section><h3>待确认（{pending.length}）</h3>{pending.map(event =>
      <article key={event.id}><button onClick={() => setSelected(event.id)}>{event.title} · {event.kind === 'lore' ? '自设待确认' : stageNames[event.stage]}</button>
        <p>{event.state}</p>
        {event.keywords?.length ? <p className="hint">触发词：{event.keywords.join('、')}</p> : null}
        <button disabled={disabled} onClick={() => onReview(event, true)}>确认节点</button>
        {event.stage === 'completed' && onSetPersistent && (
          <button disabled={disabled} onClick={() => onSetPersistent(event, true)}>转为持续目标</button>
        )}
        <button disabled={disabled} onClick={() => onReview(event, false)}>拒绝</button>
      </article>)}</section>}
    {groups.map(group => {
      const notes = states.filter(e => {
        if (group.color === 'stable') {
          return e.stage !== 'completed' && e.stage !== 'abandoned' && (e.stage === 'established' || e.persistent === true || e.kind === 'lore');
        }
        if (group.color === 'ongoing') {
          return group.stages.includes(e.stage) && !e.persistent && e.kind !== 'lore';
        }
        return group.stages.includes(e.stage);
      });
      return <section key={group.color}><div className="heading"><h3>{group.name}（{notes.length}）</h3>
        {group.color === 'ongoing' && <button disabled={disabled} onClick={() => setAdding(true)}>＋ 添加目标</button>}</div>
        <div className="arc-notes">{notes.map(event => {
          const isStableLike = event.stage === 'established' || event.persistent === true || event.kind === 'lore';
          const modeLabel = effectiveArcInjectionMode(event) === 'recall' ? '按需' : '常驻';
          return <button type="button" key={event.id}
            className={'arc-note ' + group.color} onClick={() => setSelected(event.id)}>
            <span aria-hidden="true">{group.icon}</span><strong>{event.title}</strong>
            <small>
              {stageNames[event.stage]}
              {event.persistent ? ' · 持续' : ''}
              {event.kind === 'lore' ? ' · 自设' : ''}
              {isStableLike && event.stage !== 'completed' && event.stage !== 'abandoned' ? ` · ${modeLabel}` : ''}
            </small>
          </button>;
        })}</div></section>;
    })}
    {detail && <Modal label="成长详情" onClose={() => setSelected('')}><h3>{detail.title}</h3>
      <p>
        {stageNames[detail.stage]} · {detail.topic}
        {detail.persistent ? ' · 持续目标' : ''}
        {detail.kind === 'lore' ? ' · 角色自设' : ''}
        {detail.claimLevel === 'claimed' ? ' · 口头提及' : ''}
        {detail.stage !== 'completed' && detail.stage !== 'abandoned' ? ` · ${effectiveArcInjectionMode(detail) === 'recall' ? '按需召回' : '常驻底色'}` : ''}
      </p>
      <p>{detail.state}</p>{detail.behavior && <p>{detail.behavior}</p>}
      <small>{detail.author === 'user' ? '人工记录' : '系统提炼'} · {new Date(detail.createdAt).toLocaleString()}</small>
      {detail.reason && <p>{detail.reason}</p>}
      {detail.status === 'applied' && detail.stage !== 'completed' && detail.stage !== 'abandoned' && (
        <div className="inline-actions-row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
          {onSetPersistent && (
            <button type="button" disabled={disabled} onClick={() => onSetPersistent(detail, !detail.persistent)}>
              {detail.persistent ? '取消持续锁定' : '设为持续目标'}
            </button>
          )}
          {onUpdateMeta && (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onUpdateMeta(detail, { injectionMode: effectiveArcInjectionMode(detail) === 'recall' ? 'always' : 'recall' })}
            >
              {effectiveArcInjectionMode(detail) === 'recall' ? '切换为常驻底色' : '切换为按需召回'}
            </button>
          )}
          {onPromote && (
            <button type="button" disabled={disabled} onClick={() => onPromote(detail)}>
              {detail.promotedWorldEntryId ? '更新角色世界书条目' : '晋升为角色绑定世界书'}
            </button>
          )}
          {onRevoke && (
            <ConfirmButton
              label="撤销节点"
              confirmLabel="确认撤销"
              question="撤销后将停用此节点并从记忆书移除受控条目，确认撤销？"
              disabled={disabled}
              onConfirm={() => { onRevoke(detail); setSelected(''); }}
            />
          )}
        </div>
      )}
      {detail.status === 'applied' && detail.stage !== 'completed' && detail.stage !== 'abandoned' && onUpdateMeta && (
        <div style={{ marginTop: 8 }}>
          <label>
            按需触发词（逗号分隔，用于 @Depth 2 原文召回）
            <input
              value={keywordDraft}
              disabled={disabled}
              placeholder="例如：过敏, 芒果, 左肩旧伤"
              onChange={e => setKeywordDraft(e.target.value)}
            />
          </label>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUpdateMeta(detail, { keywords: keywordDraft.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean) })}
          >
            保存触发词
          </button>
        </div>
      )}
      {detail.sources.length > 0 && (
        <details style={{ marginTop: 8 }}>
          <summary>逐字原话依据（{detail.sources.length}）</summary>
          {detail.sources.map((source,i) => <blockquote key={i}>{source.quote}<footer>剧情顺序 {source.storySequence}</footer></blockquote>)}
        </details>
      )}
      {detail.stage==='completed' && detail.status==='applied' && states.some(s => s.id === detail.id) && (canOpenResult ?? !disabled) && onOpenResult && <button onClick={()=>onOpenResult(detail.id)}>查看记忆书结果</button>}
      <button onClick={() => setSelected('')}>返回看板</button>
    </Modal>}
    {adding && <Modal label="添加目标" onClose={closeForm}><h3>添加目标</h3>
      <label>目标名称<input maxLength={120} value={title} disabled={busy} onChange={e => setTitle(e.target.value)}/></label>
      <label>目标说明（选填）<textarea maxLength={6000} value={description} disabled={busy} onChange={e => setDescription(e.target.value)}/></label>
      {error && <p role="alert">{error}</p>}
      <button disabled={disabled || !title.trim()} onClick={() => void save()}>保存目标</button>
      <button disabled={busy} onClick={closeForm}>取消</button></Modal>}
  </>;
}
