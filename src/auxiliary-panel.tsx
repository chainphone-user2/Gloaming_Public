import {arcProjection} from './services/arc/state';
import {PsychologyConfigPanel} from './psychology-config-panel';
import {StringMacroPanel} from './string-macro-panel';
import {sessionMessages} from './services/continuity';
import {useState} from 'react';
import {Modal} from './modal';
import type {RecordEntity,Session,Message} from './core/models';
import type {Repository} from './data/repository';
import {globalState,saveVariableBaseline,validSources} from './services/auxiliary/state';
import {readTemplateSnapshot} from './services/auxiliary/read';

export function AuxiliaryPanel({session,records,repository,onChanged,onClose}:{session:Session;records:RecordEntity[];repository:Repository;onChanged:()=>Promise<void>;onClose:()=>void}){
 const [strings,Strings]=useState(false),[psychology,Psychology]=useState(false);
 const fallback=readTemplateSnapshot(session,records.filter(r=>r.kind==='message'),[]),global=globalState(records);
 const [expectedMessages]=useState(()=>sessionMessages(records.filter((r):r is Message=>r.kind==='message'&&!r.contextExcluded),session.id).map(m=>({id:m.id,revision:m.revision})));
 const [base]=useState(session),[globalRevision]=useState(global?.revision??null);
 const [local,L]=useState(JSON.stringify(session.auxiliary?.local??fallback.scopes?.local??{},null,2));
 const [message,M]=useState(JSON.stringify(session.auxiliary?.message??fallback.scopes?.message??{},null,2));
 const [globalText,G]=useState(JSON.stringify(global?.variables??{},null,2));
 const [reason,R]=useState(''),[busy,B]=useState(false),[error,E]=useState('');
 const attempts=records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===session.id&&!r.deletedAt&&!!r.auxiliary).sort((a,b)=>(b.createdAt??b.updatedAt).localeCompare(a.createdAt??a.updatedAt));
 const history=(session.sourceData as any)?.auxiliaryHistory??[];
 const dirty=local!==JSON.stringify(session.auxiliary?.local??fallback.scopes?.local??{},null,2)||message!==JSON.stringify(session.auxiliary?.message??fallback.scopes?.message??{},null,2)||globalText!==JSON.stringify(global?.variables??{},null,2);
 function close(){if(!busy&&(!dirty||confirm('变量草稿尚未保存，确认关闭？')))onClose();}
 async function save(){B(true);E('');try{await saveVariableBaseline(repository,base,JSON.parse(local),JSON.parse(message),JSON.parse(globalText),globalRevision,reason,expectedMessages);await onChanged();onClose();}catch(e){E(e instanceof Error?e.message:String(e));}finally{B(false);}}
 if(psychology)return <PsychologyConfigPanel session={session} records={records} repository={repository} onChanged={onChanged} onClose={()=>Psychology(false)}/>; if(strings)return <StringMacroPanel session={session} records={records} repository={repository} onChanged={onChanged} onClose={()=>Strings(false)}/>;
 return <Modal label="辅助变量" onClose={close}><div className="heading"><h2>辅助变量</h2><button disabled={busy} onClick={close}>关闭</button></div>
  <button disabled={busy} onClick={()=>Psychology(true)}>心理规则、状态JSON与兼容配置</button><button disabled={busy} onClick={()=>Strings(true)}>ST字符串宏状态与恢复</button>
  <details><summary>人物弧光只读变量</summary><p>模板可用 <code>{'getvar("character_arc.0.state", {scope:"initial"})'}</code> 读取；索引按当前状态顺序，topic 标识议题。写入请通过人物弧光高级功能。</p><pre>{JSON.stringify(arcProjection(records,session).states.map(e=>({topic:e.topic,state:e.state,behavior:e.behavior,stage:e.stage})),null,2)}</pre></details><p>local 属于当前会话，message 是下一轮读取的消息变量，global 在会话间共享。cache、initial 只在单次模板运行中存在。预览不会写入；有文字的完整或未完成回复保存时，与变量一同提交。</p>
  {session.candidateRecovery&&<p role="alert">回复版本状态待恢复：{session.candidateRecovery.reason}。辅助、心理、ST宏分别确认；确认此面板只恢复辅助变量。</p>}
  {session.auxiliary&&!validSources(session.auxiliary.sources,records,session.id)&&<p role="alert">来源消息已变化，状态已暂停注入。请核对变量并填写原因，保存为新的基线。</p>}
  <p className="hint">stat_data/schema 等心理字段只读。手动保存确认当前对话并将基线绑定到最新消息；在该回复重生成会从新基线计算。历史快照保留，全局变量不随分支回退。</p>
  {(session.sourceData as any)?.auxiliaryBranchRecovery&&<p role="status">{(session.sourceData as any).auxiliaryBranchRecovery.reason}</p>}
  <label>会话变量 JSON<textarea aria-label="会话变量 JSON" rows={7} value={local} disabled={busy} onChange={e=>L(e.target.value)}/></label>
  <label>消息变量 JSON<textarea aria-label="消息变量 JSON" rows={7} value={message} disabled={busy} onChange={e=>M(e.target.value)}/></label>
  <label>全局变量 JSON<textarea aria-label="全局变量 JSON" rows={7} value={globalText} disabled={busy} onChange={e=>G(e.target.value)}/></label>
  <label>修改原因<input aria-label="修改原因" value={reason} disabled={busy} onChange={e=>R(e.target.value)}/></label>
  {error&&<p role="alert">{error}</p>}<button disabled={busy||!reason.trim()} onClick={()=>void save()}>保存变量基线</button>
  <details><summary>回复变量历史（{attempts.length}）</summary>{attempts.slice(0,20).map(r=>r.kind==='message'&&r.auxiliary&&<div key={r.id}><p>{r.createdAt??r.updatedAt} · {r.incomplete?'未完成回复':'回复'} · {r.auxiliary.generationId}</p><details><summary>查看此次回复的变量快照 JSON</summary><pre>{JSON.stringify({...r.auxiliary,before:{...r.auxiliary.before,sources:`[已省略 ${r.auxiliary.before.sources?.length??0} 条来源引用]`},after:{...r.auxiliary.after,sources:`[已省略 ${r.auxiliary.after.sources?.length??0} 条来源引用]`}},null,2)}</pre></details><button disabled={busy} onClick={()=>{L(JSON.stringify(r.auxiliary!.after.local,null,2));M(JSON.stringify(r.auxiliary!.after.message,null,2));R('人工恢复回复快照 '+r.id);}}>载入此回复变量为草稿</button><button disabled={busy} onClick={()=>{L(JSON.stringify(r.auxiliary!.before.local,null,2));M(JSON.stringify(r.auxiliary!.before.message,null,2));R('人工恢复回复生成前快照 '+r.id);}}>载入生成前变量为草稿</button><details><summary>重生成前的候选存档</summary><pre>{JSON.stringify(((r.sourceData as any)?.replyAttempts??[]).map((a:any)=>({...a,auxiliary:undefined,auxiliaryBaseline:undefined})),null,2)}</pre></details></div>)}</details>
  <p className="hint">人工历史最多64条、总计2MiB；过大的历史快照仅保留省略说明。载入历史变量只是当前基线草稿，不确认旧历史节点。</p><details><summary>人工修改历史（{history.length}）</summary><pre>{JSON.stringify(history.slice(-15).map((h:any)=>({...h,before:h?.before?{...h.before,sources:`[${h.before.sources?.length??0}条来源]`}:undefined,after:h?.after?{...h.after,sources:`[${h.after.sources?.length??0}条来源]`}:undefined})),null,2)}</pre></details>
  <details><summary>备份恢复的全局变量副本</summary>{records.filter(r=>r.kind==='auxiliaryState'&&r.archive&&!r.deletedAt).map(r=>r.kind==='auxiliaryState'&&<div key={r.id}><pre>{JSON.stringify(r.variables,null,2)}</pre><button disabled={busy} onClick={()=>{G(JSON.stringify(r.variables,null,2));R('人工恢复全局备份 '+r.id);}}>载入全局副本为草稿</button></div>)}</details>
 </Modal>;
}
