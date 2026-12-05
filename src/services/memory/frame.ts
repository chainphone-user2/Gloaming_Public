import {pinnedRecords} from './pinned';
import {rawCandidate,hasValidCandidate,logicalIdentity} from '../state-identity';
import type {RecordEntity,Message,Session,MemoryRecord,MemorySource,MemorySourceVersion} from '../../core/models';
import {fallbackSha256} from '../chunk-transfer';
import {hasUnresolvedPsychologyRecovery} from '../psychology/runtime';
import type {GraphContract,MemoryContract} from './policy-types';
import {canRecall,validateGraph} from './policy';

export const stVariant=rawCandidate;
export const validVariant=hasValidCandidate;
export const speaker=(value:unknown):string|undefined=>value===undefined||value===null||value===''?undefined:typeof value==='string'?value:undefined;
export function contentKey(source:Pick<MemorySource,'text'|'role'|'speakerName'|'variant'>){return fallbackSha256(new TextEncoder().encode(JSON.stringify([source.role,speaker(source.speakerName)??null,source.text,source.variant])).buffer as ArrayBuffer);}
export function messageSources(records:RecordEntity[],readerId?:string):MemorySource[]{
 records=pinnedRecords(records,readerId);
 const sessions=new Map(records.filter((r):r is Session=>r.kind==='session').map(s=>[s.id,s]));
 const groups=new Map<string,Message[]>();for(const r of records)if(r.kind==='message'){const rows=groups.get(r.sessionId)??[];rows.push(r);groups.set(r.sessionId,rows);}
 return [...groups.values()].flatMap(rows=>rows.sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)||a.id.localeCompare(b.id)).map((m,i)=>({id:m.id,revision:m.revision,sessionId:m.sessionId,storySequence:m.storySequence??i+1,mainlineEpoch:sessions.get(m.sessionId)?.mainlineEpoch,role:m.role,text:m.text,speakerName:speaker(m.speakerName),...logicalIdentity(m),variant:m.replyIdentity?.variant??m.memoryVariant??(validVariant(m)?stVariant(m) as number:0)})));
}
export const sourceVersion=(s:MemorySource):MemorySourceVersion=>({id:s.id,revision:s.revision,sessionId:s.sessionId,storySequence:s.storySequence,mainlineEpoch:s.mainlineEpoch,variant:s.variant,candidateId:s.candidateId,contentVersion:s.contentVersion,contentKey:contentKey(s)});
export function projectMemory(m:MemoryRecord,sources:MemorySource[],sourceMap?:ReadonlyMap<string,MemorySource>):MemoryContract {
 const byId=sourceMap??new Map(sources.map(s=>[s.id,s]));
 const expand=(v:MemorySourceVersion):MemorySource=>{const row=byId.get(v.id);return row&&(v.candidateId===undefined?contentKey(row)===v.contentKey:row.candidateId===v.candidateId&&row.contentVersion===v.contentVersion)&&row.sessionId===v.sessionId&&row.storySequence===v.storySequence&&row.mainlineEpoch===v.mainlineEpoch?{...row,revision:v.revision}:{id:v.id,revision:v.revision,sessionId:v.sessionId,storySequence:v.storySequence,mainlineEpoch:v.mainlineEpoch,variant:v.variant,role:'system',text:'\u0000unavailable-memory-input'};};
 return {memoryVersion:2,id:m.id,revision:m.revision,characterId:m.characterId,scope:m.scope,ownerId:m.ownerId,sourceConversationId:m.sourceConversationId,status:m.status,text:m.text,recallMode:m.recallMode,sourceSnapshots:m.sourceSnapshots.map(s=>({...s,speakerName:speaker(s.speakerName)})),effectiveAt:m.effectiveAt,extractionInputs:m.extraction?.inputs.map(expand),reviewedSources:m.sourceReview?.sources.map(expand),deleted:!!m.deletedAt};
}
export function memoryGraph(records:RecordEntity[],readerId?:string,precomputedSources?:MemorySource[]):GraphContract {
 const scoped=precomputedSources&&readerId===undefined?records:pinnedRecords(records,readerId);
 const sources=precomputedSources??messageSources(scoped);
 const sourceMap=new Map(sources.map(s=>[s.id,s]));
 const messageById=new Map<string,Message>();
 const characters:GraphContract['characters']=[],sessions:Session[]=[],memories:MemoryRecord[]=[];
 for(const r of scoped){
  if(r.kind==='character')characters.push({id:r.id,revision:r.revision,mainSessionId:r.mainSessionId,mainlineEpoch:r.mainlineEpoch??0,deleted:!!r.deletedAt});
  else if(r.kind==='session')sessions.push(r);
  else if(r.kind==='message')messageById.set(r.id,r);
  else if(r.kind==='memory')memories.push(r);
 }
 return {characters,sessions:sessions.map(s=>({id:s.id,revision:s.revision,characterId:s.characterId,conversationType:s.conversationType,mainlineEpoch:s.mainlineEpoch,branchState:s.branchState??'active',branchOf:s.branchOf,branchAt:s.branchAt,memoryReadMode:s.memoryReadMode,memorySnapshot:s.memorySnapshot?{...s.memorySnapshot,memories:s.memorySnapshot.memories.map(m=>projectMemory(m,sources,sourceMap))}:undefined,deleted:!!s.deletedAt,psychologyPending:!!s.candidateRecovery||hasUnresolvedPsychologyRecovery(s)})),messages:sources.map(s=>{const m=messageById.get(s.id)!;return {...s,deleted:!!m.deletedAt,excluded:!!m.contextExcluded||!!m.replyDependencyInvalidated||!validVariant(m),incomplete:!!m.incomplete};}),memories:memories.map(m=>projectMemory(m,sources,sourceMap))};
}
export function readableMemory(records:RecordEntity[],sessionId:string):MemoryRecord[]{
 const session=records.find((r):r is Session=>r.kind==='session'&&r.id===sessionId);if(!session?.conversationType)return [];
 const scoped=pinnedRecords(records,sessionId),sources=messageSources(scoped),sourceMap=new Map(sources.map(s=>[s.id,s])),graph=memoryGraph(scoped,undefined,sources);
 const pool=[...(session.memorySnapshot?.memories??[]),...records.filter((r):r is MemoryRecord=>r.kind==='memory')],seen=new Set<string>();
 return pool.filter(m=>{if(seen.has(m.id))return false;const allow=canRecall(graph,sessionId,projectMemory(m,sources,sourceMap)).allowed;if(allow)seen.add(m.id);return allow;});
}
export function validateMemoryGraph(records:RecordEntity[],precomputedGraph?:GraphContract){validateGraph(precomputedGraph??memoryGraph(records));}
