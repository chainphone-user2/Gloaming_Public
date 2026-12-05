import {stamp,type MemoryRecord,type RecordEntity,type Session} from '../../core/models';
import type {Repository} from '../../data/repository';
import {newId} from '../../core/id';
import {messageSources,memoryGraph,projectMemory,sourceVersion} from './frame';
import {canWrite,sourceValid} from './policy';

export interface MemoryDraft {text:string;sourceIds:string[];recallMode?:'summary'|'verbatim';status?:MemoryRecord['status'];manualReason?:string;idempotencyKey?:string}
export function makeMemory(records:RecordEntity[],session:Session,draft:MemoryDraft):MemoryRecord {
 const sources=messageSources(records),selected=draft.sourceIds.map(id=>{const source=sources.find(s=>s.id===id&&s.sessionId===session.id);if(!source||!sourceValid(memoryGraph(records),source))throw Error('来源不存在、未完成或已排除');return source;});
 const last=sources.filter(s=>s.sessionId===session.id).sort((a,b)=>b.storySequence-a.storySequence)[0];
 const m:MemoryRecord={...stamp('memory'),kind:'memory',memoryVersion:2,characterId:session.characterId,scope:session.conversationType==='main'?'character_canon':'theatre_branch',ownerId:session.conversationType==='main'?session.characterId:session.id,sourceConversationId:session.id,text:draft.text.trim(),recallMode:draft.recallMode??'summary',status:draft.status??'candidate',sourceSnapshots:structuredClone(selected),manualReason:draft.manualReason,idempotencyKey:draft.idempotencyKey,...(!selected.length?{effectiveAt:{sessionId:session.id,storySequence:last?.storySequence??0,mainlineEpoch:session.mainlineEpoch}}:{})};
 const decision=canWrite(memoryGraph(records),session.id,projectMemory(m,sources));if(!decision.allowed)throw Error('不能写入记忆：'+decision.reason);if(!m.text)throw Error('记忆不能为空');return m;
}
function audit(m:MemoryRecord,before:MemoryRecord|undefined,sessionId:string,action:string){const plain=(r:MemoryRecord)=>{const {audit:_,...value}=r;return structuredClone(value);};m.audit=[...(before?.audit??[]),{id:newId(),at:new Date().toISOString(),action,actorSessionId:sessionId,before:before?plain(before):undefined,after:plain(m)}].slice(-500);return m;}
export async function writeMemory(repository:Repository,expected:Session,draft:MemoryDraft){let id='';await repository.command(records=>{const s=records.find((r):r is Session=>r.kind==='session'&&r.id===expected.id);if(!s||s.revision!==expected.revision)throw Error('会话已变化，请刷新');if(draft.idempotencyKey&&records.some(r=>r.kind==='memory'&&r.ownerId===(s.conversationType==='main'?s.characterId:s.id)&&r.idempotencyKey===draft.idempotencyKey))return [];const m=makeMemory(records,s,draft);id=m.id;return [audit(m,undefined,s.id,'create')];});return id;}
export async function updateMemory(repository:Repository,sessionId:string,expected:MemoryRecord,action:'commit'|'reject'|'archive'|'review',text?:string){
 await repository.command(records=>{const m=records.find((r):r is MemoryRecord=>r.kind==='memory'&&r.id===expected.id&&!r.deletedAt),s=records.find((r):r is Session=>r.kind==='session'&&r.id===sessionId&&!r.deletedAt);if(s&&(s.branchState??'active')!=='active')throw Error('会话已结束或归档，记忆只读');if(!m||m.revision!==expected.revision||!s||m.ownerId!==(s.conversationType==='main'?s.characterId:s.id)||(s.branchState??'active')!=='active')throw Error('记忆已变化或不属于当前会话');
  const next=structuredClone(m);if(text!==undefined)next.text=text.trim();if(action==='commit')next.status='committed';if(action==='reject')next.status='rejected';if(action==='archive')next.status='archived';
  if(action==='review'){if(next.recallMode==='verbatim')throw Error('旧原文不能通过摘要复核替换来源');const ids=new Set([...next.sourceSnapshots,...next.extraction?.inputs??[]].map(s=>s.id)),graph=memoryGraph(records),sources=messageSources(records).filter(s=>ids.has(s.id));if(sources.length!==ids.size||sources.some(s=>!sourceValid(graph,s)))throw Error('来源缺失，不能复核');next.sourceReview={reviewedAt:new Date().toISOString(),sources:sources.map(sourceVersion)};}
  const decision=canWrite(memoryGraph(records),s.id,projectMemory(next,messageSources(records)));if(!['archive','reject'].includes(action)&&!decision.allowed)throw Error('不能修改记忆：'+decision.reason);return [audit(next,m,s.id,action)];
 });
}

export {audit as auditMemory};
