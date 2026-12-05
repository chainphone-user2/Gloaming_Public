import {messageViews,textViews} from '../message-views';
import {sourceRefMatchesText} from '../continuity';
import {pinnedRecords} from './pinned';
import type {RecordEntity,Session,Message,Summary} from '../../core/models';
import type {MemoryEpisode,MemoryBase} from '../../core/memory';
import {messageSources,memoryGraph} from './frame';
import {sourceValidator,recoveryRequired,eligibleAtCutoff} from './policy';
import {bm25Scores} from './bm25';
/** Ordinary experience keeps existing Summary/Message as authority, not extra MemoryRecords. */
function episodeReader(input:RecordEntity[],readerId:string){
 // One immutable read, scoped to one reader. Never retain this cache across writes.
 const records=pinnedRecords(input,readerId),sources=messageSources(records),sourceById=new Map(sources.map(q=>[q.id,q])),graph=memoryGraph(records,undefined,sources);
 const validSource=sourceValidator(graph);const locals=new Map<string,MemoryEpisode[]>(),localKeys=new Map<string,Set<string>>();
 const sessions=new Map(records.filter((r):r is Session=>r.kind==='session').map(s=>[s.id,s]));
 function localEpisodes(s:Session):MemoryEpisode[]{
  const cached=locals.get(s.id);if(cached)return cached;
  const summaries=records.filter((r):r is Summary=>r.kind==='summary'&&!r.deletedAt&&r.sessionId===s.id);
  const valid=summaries.filter(r=>r.sources.length&&r.sources.every(p=>{const q=sourceById.get(p.id);return Boolean(q&&sourceRefMatchesText(p,q.text)&&validSource(q));})&&(!r.memorySources||r.memorySources.every(p=>validSource(p))));
  const replaced=new Set(valid.flatMap(r=>r.supersedes??[])),active=valid.filter(r=>!replaced.has(r.id)),covered=new Set(active.flatMap(r=>r.sources.map(p=>p.id)));
  const result=[...active.map(r=>({id:r.id,revision:r.revision,sessionId:s.id,type:'summary' as const,text:r.text,sources:r.memorySources??r.sources.map(p=>sourceById.get(p.id)!)})),...records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===s.id&&!r.deletedAt&&(!covered.has(r.id)||!!r.specialMemory)).map(r=>{const source=sourceById.get(r.id)!;return {id:r.id,revision:r.revision,sessionId:s.id,type:'message' as const,text:`[${source.speakerName??source.role}] ${messageViews(r,s).extraction}`,sources:[source]};}).filter(e=>e.sources.every(p=>validSource(p)))];
  locals.set(s.id,result);localKeys.set(s.id,new Set(result.map(e=>JSON.stringify([e.id,e.type]))));return result;
 }
 function validEpisode(e:MemoryEpisode){const origin=sessions.get(e.sessionId);if(!origin||origin.deletedAt||!e.sources.length)return false;if(!e.sources.every(p=>p.sessionId===origin.id&&validSource(p)))return false;localEpisodes(origin);return localKeys.get(origin.id)!.has(JSON.stringify([e.id,e.type]));}
 function read(s:Session,visited:Set<string>):MemoryEpisode[]{
  if(s.deletedAt||visited.has(s.id)||!s.conversationType)return [];const next=new Set(visited).add(s.id);
  if(s.conversationType==='main')return [...sessions.values()].filter(r=>!r.deletedAt&&r.characterId===s.characterId&&r.conversationType==='main').flatMap(localEpisodes);
  const projection=graph.sessions.find(p=>p.id===s.id);if(!projection||recoveryRequired(graph,projection))return [];
  const base=s.memorySnapshot?.base,parent=base&&records.find((r):r is Session=>r.kind==='session'&&r.id===base.sessionId&&!r.deletedAt),inherited=s.memorySnapshot?.episodes??[];
  const parents=new Set((parent?read(parent,next):[]).map(p=>p.id));
  const frozen=inherited.filter(e=>validEpisode(e)&&parents.has(e.id)&&(!parent||parent.conversationType==='main'||!e.sources.some(p=>p.sessionId===parent.id)||episodeBeforeGraph(graph,e,base!)));
  return [...frozen,...localEpisodes(s)];
 }
 return (s:Session,visited=new Set<string>())=>read(s,visited);
}
export function readableEpisodes(records:RecordEntity[],s:Session,visited=new Set<string>(),readerId=s.id):MemoryEpisode[]{
 if(s.deletedAt||visited.has(s.id)||!s.conversationType)return [];
 return episodeReader(records,readerId)(s,visited);
}
function episodeBeforeGraph(graph:ReturnType<typeof memoryGraph>,e:MemoryEpisode,base:MemoryBase){return eligibleAtCutoff(graph,{memoryVersion:2,id:e.id,revision:e.revision,characterId:graph.sessions.find(s=>s.id===e.sessionId)?.characterId??'',scope:'character_canon',ownerId:'',sourceConversationId:e.sessionId,status:'committed',text:e.text,recallMode:'summary',sourceSnapshots:e.sources},base);}
export function episodeBefore(records:RecordEntity[],e:MemoryEpisode,base:MemoryBase){return episodeBeforeGraph(memoryGraph(records),e,base);}
export function freezeEpisodes(records:RecordEntity[],s:Session,base:MemoryBase){const graph=memoryGraph(records),inherited=new Set(s.memorySnapshot?.episodes?.map(p=>p.id));return structuredClone(readableEpisodes(records,s).filter(e=>s.conversationType==='theatre'&&inherited.has(e.id)||episodeBeforeGraph(graph,e,base)));}
function episodeView(records:RecordEntity[],e:MemoryEpisode){if(e.type!=='message')return e.text;const p=e.sources[0],owner=records.find((r):r is Session=>r.kind==='session'&&r.id===p.sessionId),host=records.find((r):r is Message=>r.kind==='message'&&r.id===p.id);const body=textViews(p.text,p.role==='assistant'&&!!(owner?.psychology?.enabled||host?.psychologyReport||host?.auxiliary?.after.psychology)).extraction;return '['+(p.speakerName??p.role)+'] '+body;}
export function selectEpisodes(records:RecordEntity[],s:Session,query:string){const existing=new Set(records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===s.id).map(r=>(r.sourceData as any)?.memoryOriginId??r.id));const pool=readableEpisodes(records,s).filter(e=>e.sessionId!==s.id&&!e.sources.every(p=>existing.has(p.id))).map(e=>({...e,text:episodeView(records,e)})),scores=bm25Scores(query,pool);let budget=4000;return pool.filter(e=>(scores.get(e.id)??0)>0).sort((a,b)=>(scores.get(b.id)??0)-(scores.get(a.id)??0)||a.id.localeCompare(b.id)).filter(e=>{if(e.text.length>budget)return false;budget-=e.text.length;return true;}).slice(0,6);}
export const renderEpisodes=(items:MemoryEpisode[])=>items.map(e=>`[${e.type==='summary'?'历史经历摘要':'历史对话片段'} ${e.id}] ${e.text}`).join('\n\n');
export const queryEpisodes=(records:RecordEntity[],s:Session,query:string)=>renderEpisodes(selectEpisodes(records,s,query));
