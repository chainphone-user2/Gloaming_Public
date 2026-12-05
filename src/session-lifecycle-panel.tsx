import {useState} from 'react';import {Modal} from './modal';
import type {Session,RecordEntity} from './core/models';import type {Repository} from './data/repository';
import {transitionSession,type LifecycleAction} from './services/session-lifecycle';
export function SessionLifecyclePanel({session,records,repository,onChanged,onClose}:{session:Session;records:RecordEntity[];repository:Repository;onChanged:()=>Promise<void>;onClose:()=>void}){
 const [reason,R]=useState(''),[busy,B]=useState(false),[error,E]=useState(''),state=session.branchState??'active',character=records.find(r=>r.id===session.characterId&&r.kind==='character'),replaced=session.conversationType==='main'&&character?.kind==='character'&&character.mainSessionId!==session.id;
 function close(){if(!busy&&(!reason||confirm('操作原因尚未提交，确认关闭？')))onClose();}
 async function act(action:LifecycleAction){B(true);E('');try{await transitionSession(repository,session,action,reason);await onChanged();onClose();}catch(e){E(String(e));}finally{B(false);}}
 return <Modal label="会话生命周期" onClose={close}><div className="heading"><h2>会话生命周期</h2><button disabled={busy} onClick={close}>关闭</button></div><p>{session.title} · {state==='active'?'进行中':state==='ended'?'已结束':'已归档'}</p>
 <p>结束和归档保留原文、记忆及来源，暂停业务写入。重新开启保留原状态，不重放旧更新或重复结算。生成任务进行中时不能切换。</p>
 {(session.candidateRecovery||(session.sourceData as any)?.auxiliaryBranchRecovery||session.memorySnapshot?.state==='needs-recovery')&&<p role="status">此会话存在待恢复资料。重新开启不会自动解除来源、心理或记忆限制，请按各面板核对。</p>}
 {replaced&&<p role="status">此主线已被替代，不能直接重新开启。请继续当前主线，或从旧楼建立小剧场；历史顺序保持不变。</p>}
 <label>生命周期操作原因<textarea aria-label="生命周期操作原因" value={reason} rows={3} disabled={busy} onChange={e=>R(e.target.value)}/></label>
 {error&&<p role="alert">{error}</p>}<div className="dialog-actions">{state==='active'&&<button disabled={busy||!reason.trim()} onClick={()=>void act('end')}>结束会话</button>}{state!=='archived'&&<button disabled={busy||!reason.trim()} onClick={()=>void act('archive')}>归档会话</button>}{state!=='active'&&<button disabled={busy||!reason.trim()||replaced} onClick={()=>void act('reopen')}>重新开启会话</button>}</div>
 <details><summary>生命周期记录</summary>{session.lifecycle?.transitions.map(t=><p key={t.id}>{t.at} · {t.action==='end'?'结束':t.action==='archive'?'归档':'重新开启'} · {t.reason}</p>)??<p>暂无操作记录。</p>}</details></Modal>;
}
