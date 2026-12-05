import {ModelAssignmentLink} from './model-assignment-link';
import { ArcBoard, stageNames as stages } from './arc-board';
import { useEffect, useMemo, useState } from 'react';
import { CharacterAttributesTab } from './character-attributes-tab';
import { Modal } from './modal';
import { ConfirmButton } from './confirm-button';
import type { Session, RecordEntity } from './core/models';
import type { ArcStage } from './core/arc';
import type { Repository } from './data/repository';
import { newId } from './core/id';
import { arcProjection, emptyArc } from './services/arc/state';
import { decideArcEvent, manualArcEvent, saveArcRule, saveArcSettings, queueArcHistory, pauseArcHistory, setArcPersistent, updateArcEventMeta, skipStuckArcBatch, promoteArcEventToCharacterWorldBook } from './services/arc/actions';
import { extractArc } from './services/arc/extraction';
import { readConversationEvidence } from './services/memory/evidence-access';
import { exportSnapshot } from './services/snapshot';
import { clearPsychologyExperiment } from './services/arc/cleanup';

export function ArcPanel({ session, records, repository, onChanged, onClose, onOpenAdvanced, onOpenLegacy, onOpenResult, initialTab = 'attributes' }: {
  session: Session; records: RecordEntity[]; repository: Repository; onChanged: () => Promise<void>; onClose: () => void; onOpenAdvanced?: () => void; onOpenLegacy?: () => void; onOpenResult?: (id:string)=>void; initialTab?: 'arc' | 'attributes';
}) {
  const arc = session.arc ?? emptyArc();
  const [tab, setTab] = useState<'arc' | 'attributes'>(initialTab);
  const [advanced, Advanced] = useState(false), [busy, Busy] = useState(false), [status, Status] = useState('');
  const [topic, Topic] = useState(''), [title, Title] = useState(''), [state, State] = useState(''), [behavior, Behavior] = useState('');
  const [stage, Stage] = useState<ArcStage>('decision'), [reason, Reason] = useState(''), [conditions, Conditions] = useState(''), [exclusions, Exclusions] = useState('');
  const [historyOpen, HistoryOpen] = useState(false);
  const [from, From] = useState(1), [to, To] = useState(1);
  const [limit, Limit] = useState(arc.maxCalls);
  useEffect(() => Limit(arc.maxCalls), [arc.maxCalls]);
  const [savedDraft, SavedDraft] = useState('');
  const [backup, Backup] = useState(false);
  const [deviceId, DeviceId] = useState('');
  useEffect(()=>{let live=true;void repository.deviceId().then(id=>{if(live)DeviceId(id);});return()=>{live=false;};},[repository]);
  let rows: ReturnType<typeof readConversationEvidence> = [], unavailable = '';
  try { rows = readConversationEvidence(records, { characterId: session.characterId, sessionId: session.id }); }
  catch (e) { unavailable = String(e instanceof Error ? e.message : e); }
  const projection = useMemo(() => arcProjection(records, session), [records, session]);
  const statuses = { pending: '待确认', applied: '已生效', rejected: '已拒绝', revoked: '已撤销' };
  const pendingAttrCount = session.characterState?.pending?.length ?? 0;
  const writable = !unavailable && (session.branchState ?? 'active') === 'active';
  const processed = new Set(arc.processed.map(p => JSON.stringify([p.messageId,p.candidateId,p.contentVersion])));
  const waiting = rows.filter(r => r.role === 'assistant' && !processed.has(JSON.stringify([r.reference.messageId,r.reference.candidateId,r.reference.contentVersion]))).length;
  const remaining = Math.max(0, arc.every - waiting);
  const runtime = !writable ? '会话只读或不可分析' : !arc.enabled ? '自动分析已关闭' :
    deviceId && deviceId !== arc.analysisDeviceId ? '自动分析由其他设备负责，请在高级功能接管' :
    arc.calls >= arc.maxCalls ? '暂停 · 已达调用上限，可在高级功能调整' : arc.lastError ? '暂停 · ' + arc.lastError :
    arc.history?.remaining.length ? (arc.history.paused ? '历史补提已暂停' : '正在补提旧历史') :
    remaining ? '运行中 · 距下次分析还差 ' + remaining + ' 条完整回复' : '等待分析';
  const draftFingerprint = JSON.stringify([topic,title,state,behavior,stage,reason,conditions,exclusions]);
  const dirty = !!(topic || title || state || behavior || reason || conditions || exclusions) && draftFingerprint !== savedDraft;
  const leave = (next: () => void) => { if (!busy && (!dirty || confirm('人工成长草稿尚未保存，确认离开？'))) next(); };
  async function run(action: () => Promise<unknown>, successText = '已保存') {
    Busy(true); Status('');
    try { await action(); await onChanged(); Status(successText); }
    catch (error) { Status(error instanceof Error ? error.message : String(error)); await onChanged(); }
    finally { Busy(false); }
  }
  return <Modal label="角色心境与成长" onClose={() => leave(onClose)}>
    <div className="heading">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h2>角色心境与成长</h2>
        <div className="inline-actions-row" role="tablist" aria-label="人物弧光标签页" style={{ margin: 0 }}>
          <button type="button" role="tab" disabled={busy} aria-selected={tab === 'attributes'} className={tab === 'attributes' ? 'btn-primary' : undefined} onClick={() => setTab('attributes')}>
            即时心理与属性{pendingAttrCount > 0 ? ` (${pendingAttrCount})` : ''}
          </button>
          <button type="button" role="tab" disabled={busy} aria-selected={tab === 'arc'} className={tab === 'arc' ? 'btn-primary' : undefined} onClick={() => setTab('arc')}>长期目标与成长</button>
        </div>
      </div>
      <button disabled={busy} onClick={() => leave(onClose)}>关闭</button>
    </div>
    {tab === 'attributes' ? (
      <CharacterAttributesTab
        session={session}
        records={records}
        repository={repository}
        onChanged={onChanged}
      />
    ) : <>
    <ArcBoard onOpenResult={onOpenResult} canOpenResult={!unavailable} states={projection.states} events={arc.events} disabled={busy || !writable} busy={busy}
      onReview={(event, approve) => void run(() => decideArcEvent(repository, session, event.id, approve ? 'approve' : 'reject', approve ? '用户审核确认' : '用户拒绝'))}
      onSetPersistent={(event, persistent) => void run(() => setArcPersistent(repository, session, event.id, persistent), persistent ? '已设为长期持续目标' : '已取消持续锁定')}
      onUpdateMeta={(event, patch) => void run(() => updateArcEventMeta(repository, session, event.id, patch))}
      onRevoke={event => void run(() => decideArcEvent(repository, session, event.id, 'revoke', '用户撤销'), '已撤销并同步记忆书')}
      onPromote={event => void run(() => promoteArcEventToCharacterWorldBook(repository, session, event.id), '已同步至角色绑定世界书')}
      onAdd={async (name, description) => {
        if (projection.states.some(event => event.topic === name)) throw Error('已有同名议题，请使用其他目标名称。');
        Busy(true);
        try {
          await manualArcEvent(repository, session, { topic: name, title: name, state: description, behavior: '', stage: 'intention', quotes: [] }, '手动添加目标');
          await onChanged();
        } catch (err) {
          await onChanged().catch(() => {});
          throw err;
        } finally { Busy(false); }
      }}/>
    {unavailable && <p role="alert">{unavailable}。请先在会话归属中选择主线或小剧场；待恢复的底本需要先核对。</p>}
    <label>自动分析模式<select value={!arc.enabled ? 'off' : arc.review ? 'review' : 'auto'} disabled={busy || !writable}
      onChange={e => {const mode=e.target.value; void run(() => saveArcSettings(repository,session,{...(mode==='off'||!arc.enabled ? {enabled:mode!=='off'} : {}),review:mode==='review'}));}}>
      <option value="off">关闭</option><option value="auto">自动记录（静默生效，自设仍需确认）</option><option value="review">自动记录（生效前确认）</option></select></label>
    <label>分析频率<select value={arc.every} disabled={busy || !writable} onChange={e=>void run(()=>saveArcSettings(repository,session,{every:Number(e.target.value)}))}>
      {[...new Set([1,3,5,10,arc.every])].sort((a,b)=>a-b).map(n=><option key={n} value={n}>每 {n} 条完整回复</option>)}</select></label>
    <p role="status">{runtime} · 已用 {arc.calls}/{arc.maxCalls} 次分析</p>
    {arc.calls >= arc.maxCalls && arc.enabled && (
      <div className="inline-actions-row">
        <span className="hint">已达到本会话调用上限，请在「高级功能」中调高分析上限后再继续。</span>
        <button type="button" disabled={busy} onClick={() => Advanced(true)}>前往调整上限</button>
      </div>
    )}
    {arc.lastError && arc.enabled && arc.calls < arc.maxCalls && (
      <div className="inline-actions-row">
        <button disabled={busy || !writable || deviceId!==arc.analysisDeviceId} onClick={()=>void run(()=>extractArc(repository,session.id,{retry:true}))}>一键重试</button>
        <button disabled={busy || !writable} onClick={()=>void run(()=>skipStuckArcBatch(repository,session),'已跳过当前卡住批次并恢复自动分析')}>跳过当前卡住批次并恢复自动分析</button>
      </div>
    )}
    <button aria-expanded={historyOpen} onClick={()=>HistoryOpen(!historyOpen)}>从旧历史补提</button>
    <ModelAssignmentLink repository={repository} purpose="arc"/>
    <button aria-expanded={advanced} onClick={() => Advanced(!advanced)}>高级功能</button>
    {advanced && <section>
      <h3>审核与分析设置</h3>
      <button disabled={busy || !writable} onClick={()=>void run(()=>saveArcSettings(repository,session,{enabled:true}))}>在本机接管自动分析</button>
      <label>本会话累计分析调用上限<input type="number" min={1} max={10000} value={limit} onChange={e => Limit(Number(e.target.value))}/></label>
      <button disabled={busy || !writable} onClick={() => void run(() => saveArcSettings(repository, session, { maxCalls: limit }))}>保存分析设置</button>
      <h3>自定义成长／人工纠正</h3>
      <label>议题<input value={topic} maxLength={120} onChange={e => Topic(e.target.value)}/></label>
      <label>节点标题<input value={title} maxLength={300} onChange={e => Title(e.target.value)}/></label>
      <label>当前状态或目标<textarea value={state} onChange={e => State(e.target.value)}/></label>
      <label>后续表现<textarea value={behavior} onChange={e => Behavior(e.target.value)}/></label>
      <label>阶段<select value={stage} onChange={e => Stage(e.target.value as ArcStage)}>{Object.entries(stages).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
      <label>必要条件<textarea value={conditions} onChange={e => Conditions(e.target.value)}/></label>
      <label>排除条件<textarea value={exclusions} onChange={e => Exclusions(e.target.value)}/></label>
      <label>人工修改原因<input value={reason} onChange={e => Reason(e.target.value)}/></label>
      <button disabled={busy || !writable || !topic.trim() || !state.trim()} onClick={() => void run(async () => { await saveArcRule(repository, session, { id: arc.rules.find(r => r.topic === topic.trim())?.id ?? newId(), topic: topic.trim(), goal: state, conditions, exclusions, behavior, enabled: true }); SavedDraft(draftFingerprint); })}>保存成长方向（不会立即改变人物）</button>
      <button disabled={busy || !writable || !topic.trim() || !title.trim() || !state.trim() || !reason.trim()} onClick={() => void run(async () => { await manualArcEvent(repository, session, { topic, title, state, behavior, stage, quotes: [] }, reason); SavedDraft(draftFingerprint); })}>确认人工状态／纠正</button>
      {arc.rules.map(rule => <div key={rule.id}><p>{rule.topic}：{rule.goal} · {rule.enabled ? '人工方向优先' : '已停用'}</p><button disabled={busy || !writable} onClick={() => { Topic(rule.topic); State(rule.goal); Conditions(rule.conditions); Exclusions(rule.exclusions); Behavior(rule.behavior); }}>载入编辑</button><button disabled={busy || !writable} onClick={() => void run(() => saveArcRule(repository, session, { ...rule, enabled: !rule.enabled }))}>{rule.enabled ? '停用规则' : '启用规则'}</button></div>)}
    </section>}
    {historyOpen && <section><h3>按原文范围补提</h3>
      <p className="hint">以下序号是当前可读原文列表的位置，仅用于选择；保存证据使用稳定消息身份。补提会调用模型。暂停补提时，本会话的自动分析一并暂停，继续后按进度处理。</p>
      <label>起始位置<input type="number" min={1} max={rows.length} value={from} onChange={e => From(Number(e.target.value))}/></label>
      <label>结束位置<input type="number" min={from} max={rows.length} value={to} onChange={e => To(Number(e.target.value))}/></label>
      <p>{rows.slice(Math.max(0, from - 1), to).map((row, i) => <span key={row.reference.messageId}>{from + i}：{row.text.slice(0, 70)}<br/></span>)}</p>
      <button disabled={busy || !writable || !arc.enabled || !Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > rows.length} onClick={() => void run(() => queueArcHistory(repository, session, rows.slice(from - 1, to).map(row => row.reference.messageId)))}>排队分析所选原文（每批最多20条）</button>
      {arc.history && <div><p>补提进度 {arc.history.done}/{arc.history.total} · {arc.history.remaining.length ? arc.history.paused ? '已暂停' : '排队中' : '已完成'}</p>{arc.history.remaining.length > 0 && <button disabled={busy || !writable} onClick={() => void run(() => pauseArcHistory(repository, session, !arc.history!.paused))}>{arc.history.paused ? '继续补提' : '暂停补提'}</button>}</div>}
    </section>}
    {advanced && <section><h3>旧实验心理数据</h3>
      <p className="hint">只清理本会话的心理配置及相关快照，不删除聊天原文、人物卡、无关辅助变量或成长历程。请先导出备份；旧设备使用V1继续写入或导入旧备份可能重新带回旧值。</p>
      <button disabled={busy} onClick={() => void run(async () => {
        const snapshot = await exportSnapshot(repository);
        const url = URL.createObjectURL(new Blob([JSON.stringify(snapshot)], { type: 'application/json' }));
        const a = document.createElement('a'); a.href = url; a.download = '小手机_清理前备份.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 30000);
      })}>导出完整备份</button>
      <label><input type="checkbox" checked={backup} onChange={e => Backup(e.target.checked)}/>我已保存并核对清理前备份</label>
      <ConfirmButton label="清理本会话实验心理数据" confirmLabel="确认清理" question="将清除本会话的心理配置、消息候选和历史中的心理实验快照；聊天原文保留。确认已备份？" disabled={busy || (session.branchState ?? 'active') !== 'active' || !backup} onConfirm={() => run(() => clearPsychologyExperiment(repository, session, backup))}/>
    </section>}
    <details><summary>成长历程（{arc.events.length}）</summary>{!arc.events.length && <p>重要变化会记录在这里。</p>}{[...arc.events].reverse().map(event => <article key={event.id}>
      <h4>{event.title} · {projection.issues.has(event.id) ? '待复核（暂停生效）' : statuses[event.status]}</h4><p>{event.state}</p><p className="hint">{event.author === 'user' ? '人工确认' : '系统提炼'} · {stages[event.stage]} · 剧情顺序 {event.sequence}{event.inherited ? ' · 继承底本' : ''}</p>
      {projection.issues.has(event.id) && <p role="alert">{projection.issues.get(event.id)}，当前不使用此节点。</p>}
      {advanced && <>{event.status === 'pending' && <><button disabled={busy || !writable} onClick={() => void run(() => decideArcEvent(repository, session, event.id, 'approve', '用户审核确认'))}>确认节点</button><button disabled={busy || !writable} onClick={() => void run(() => decideArcEvent(repository, session, event.id, 'reject', '用户拒绝'))}>拒绝／删除</button></>}{event.status === 'applied' && <ConfirmButton label="撤销此节点" confirmLabel="确认撤销" question="撤销后将重算依赖此节点的后续状态，历史保留为已撤销。" disabled={busy || !writable} onConfirm={() => run(() => decideArcEvent(repository, session, event.id, 'revoke', reason || '用户撤销'))}/>}<button onClick={() => { Topic(event.topic); Title(event.title); State(event.state); Behavior(event.behavior); Stage(event.stage); }}>载入为人工修改草稿</button></>}
      <details><summary>剧情依据与时间</summary><p>{new Date(event.createdAt).toLocaleString()} · {event.reason}</p>{event.sources.map((source, i) => <div key={i}><blockquote>{source.quote}</blockquote><p className="hint">剧情顺序 {source.storySequence} · {source.messageId}</p><details><summary>保存的原文版本</summary><p>{source.text}</p></details></div>)}</details>
    </article>)}</details>
    {status && <p role="status">{status}</p>}
    </>}
    <details><summary>高级兼容工具</summary>
      {onOpenAdvanced && <button disabled={busy} onClick={() => leave(onOpenAdvanced)}>辅助变量与宏</button>}
      {(session.psychology?.enabled || Object.keys(session.auxiliary?.message.stat_data ?? {}).length > 0) && onOpenLegacy &&
        <button disabled={busy} onClick={() => leave(onOpenLegacy)}>旧版人物性格状态</button>}
    </details>
  </Modal>;
}
