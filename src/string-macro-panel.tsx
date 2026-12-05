import {useEffect,useState} from 'react';
import {Modal} from './modal';
import type {Repository} from './data/repository';
import type {RecordEntity,Session} from './core/models';
import {loadMacroState,saveStringMacroBaseline} from './services/preset-macro-state';
export function StringMacroPanel({session,records,repository,onChanged,onClose}:{session:Session;records:RecordEntity[];repository:Repository;onChanged:()=>Promise<void>;onClose:()=>void}){
 const [snapshot,S]=useState<Awaited<ReturnType<typeof loadMacroState>>>(),[local,L]=useState('{}'),[global,G]=useState('{}'),[reason,R]=useState(''),[error,E]=useState(''),[busy,B]=useState(false);
 useEffect(()=>{let active=true;void loadMacroState(repository,session.id,'normal',true).then(s=>{if(active){S(s);L(JSON.stringify(s.local.value.variables,null,2));G(JSON.stringify(s.global.value.variables,null,2));}}).catch(e=>{if(active)E(String(e));});return()=>{active=false;};},[repository,session.id]);
 const dirty=!!snapshot&&(local!==JSON.stringify(snapshot.local.value.variables,null,2)||global!==JSON.stringify(snapshot.global.value.variables,null,2)||!!reason);
 function close(){if(!busy&&(!dirty||confirm('ST宏草稿尚未保存，确认关闭？')))onClose();}
 async function save(reasonOverride?:string){if(!snapshot)return;B(true);E('');try{await saveStringMacroBaseline(repository,session.id,snapshot,JSON.parse(local),JSON.parse(global),(reasonOverride??reason).trim());await onChanged();onClose();}catch(e){E(String(e));}finally{B(false);}}
 return <Modal label="ST字符串宏状态" onClose={close}><div className="heading"><h2>ST字符串宏状态</h2><button disabled={busy} onClick={close}>关闭</button></div>
 <p>这是ST字符串宏状态，与辅助JSON变量分别保存。所有值必须是字符串；数组仍以JSON字符串保存。预览只读，回复与宏状态同事务提交。</p>
 {session.candidateRecovery?.macros&&<p role="alert">回复版本宏状态待恢复：{session.candidateRecovery.reason}</p>}
 {(session.sourceData as any)?.presetMacroRecovery&&<p role="alert">{(session.sourceData as any).presetMacroRecovery.reason}</p>}
 <label>局部ST宏 JSON<textarea aria-label="局部ST宏 JSON" rows={8} value={local} disabled={busy||!snapshot} onChange={e=>L(e.target.value)}/></label>
 <label>全局ST宏 JSON<textarea aria-label="全局ST宏 JSON" rows={8} value={global} disabled={busy||!snapshot} onChange={e=>G(e.target.value)}/></label>
 <p>全局值跨会话共享。载入历史只改草稿；保存需要填写原因并重新检查版本，不自动回滚其他会话。</p>
 <label>宏基线修改原因<input aria-label="宏基线修改原因" value={reason} disabled={busy} onChange={e=>R(e.target.value)}/></label>
 {error&&<p role="alert">{error}</p>}
 <div className="inline-actions-row">
  <button disabled={busy||!snapshot||!reason.trim()} onClick={()=>void save()}>保存ST宏基线</button>
  <button type="button" className="btn-primary" disabled={busy||!snapshot} onClick={()=>void save(reason.trim()||'按当前对话消息重新核对并校准ST宏基线')}>按当前对话一键校准基线</button>
 </div>
 <details><summary>局部宏历史快照</summary>{records.filter(r=>r.kind==='message'&&r.sessionId===session.id&&!r.deletedAt&&r.presetMacroReply).map(r=>r.kind==='message'&&r.presetMacroReply&&<div key={r.id}><p>{r.id}</p><pre>{JSON.stringify(r.presetMacroReply,null,2)}</pre><button disabled={busy} onClick={()=>{L(JSON.stringify(r.presetMacroReply!.after.variables,null,2));R('人工恢复宏回复快照 '+r.id);}}>载入局部宏为草稿</button></div>)}</details>
 <details><summary>备份中的全局宏副本</summary>{records.filter(r=>r.kind==='auxiliaryState'&&r.archive&&!r.deletedAt&&r.presetMacros).map(r=>r.kind==='auxiliaryState'&&r.presetMacros&&<div key={r.id}><pre>{JSON.stringify(r.presetMacros.variables,null,2)}</pre><button disabled={busy} onClick={()=>{G(JSON.stringify(r.presetMacros!.variables,null,2));R('人工恢复备份全局宏 '+r.id);}}>载入全局宏副本为草稿</button></div>)}</details>
 </Modal>;
}
