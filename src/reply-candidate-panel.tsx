import {useState} from 'react';
import {Modal} from './modal';
import type {Message,Session,RecordEntity} from './core/models';
import type {Repository} from './data/repository';
import {replyCandidates,selectReplyCandidate} from './services/reply-candidates';
import {logicalIdentity} from './services/state-identity';
export function ReplyCandidatePanel({session,message,records,repository,onChanged,onClose}:{session:Session;message:Message;records:RecordEntity[];repository:Repository;onChanged:()=>Promise<void>;onClose:()=>void}){
 const [busy,B]=useState(false),[error,E]=useState('');let choices:ReturnType<typeof replyCandidates>=[],initialError='';try{choices=replyCandidates(message,session,records);}catch(e){initialError=String(e);}
 const active=logicalIdentity(message).candidateId;
 async function choose(id:string){if(!confirm('切换此回复及对应状态？历史楼层切换会使后续状态待恢复，输入草稿保留。'))return;B(true);E('');try{await selectReplyCandidate(repository,session,message,id);await onChanged();onClose();}catch(e){E(String(e));}finally{B(false);}}
 return <Modal label="回复版本" onClose={()=>{if(!busy)onClose();}}><div className="heading"><h2>回复版本</h2><button disabled={busy} onClick={onClose}>关闭</button></div>
 <p>切换选择已有正文和快照，不请求模型、不重放模板。缺失快照、共享全局冲突或历史后续依赖会明确进入待恢复。</p>
 {(error||initialError)&&<p role="alert">{error||initialError}</p>}
 {choices.map((c,i)=><section key={c.identity.candidateId}><p>版本 {i+1} · {active===c.identity.candidateId?'当前版本':c.availability==='complete'?'已有状态快照':'需核对状态'}</p><pre className="card-text">{c.text}</pre><button disabled={busy||active===c.identity.candidateId} onClick={()=>void choose(c.identity.candidateId)}>使用版本 {i+1}</button></section>)}
 </Modal>;
}
