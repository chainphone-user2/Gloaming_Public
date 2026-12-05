import {remapMemoryBookOrigin,memoryBookReferences} from './book-provenance';
import type {RecordEntity,MemoryRecord} from '../../core/models';
/** Identity rewrite only. Evidence revisions remain historical, never a permission grant. */
export function remapMemory(record:RecordEntity,map:Map<string,string>,missing=true){
 remapMemoryBookOrigin(record,map,missing);const targets=new Set(map.values());const id=(v:string)=>map.get(v)??(targets.has(v)||v.startsWith('missing:')?v:missing?'missing:'+v:v);
 const position=(p:any)=>{if(p.sessionId)p.sessionId=id(p.sessionId);if(p.id)p.id=id(p.id);if(p.atMessageId)p.atMessageId=id(p.atMessageId);};
 const memory=(m:MemoryRecord)=>{m.id=id(m.id);m.characterId=id(m.characterId);m.ownerId=id(m.ownerId);m.sourceConversationId=id(m.sourceConversationId);m.sourceSnapshots.forEach(position);m.extraction?.inputs.forEach(position);m.sourceReview?.sources.forEach(position);if(m.effectiveAt)position(m.effectiveAt);for(const a of m.audit??[]){a.actorSessionId=id(a.actorSessionId);if(a.before)memory(a.before);memory(a.after);}};
 if(record.kind==='character'&&record.mainSessionId)record.mainSessionId=map.get(record.mainSessionId);
 if(record.kind==='summary')record.memorySources?.forEach(position);
 if(record.kind==='memory')memory(record);
 if(record.kind==='session'&&record.memorySnapshot){const s=record.memorySnapshot;if(s.base){const missingBase=!map.has(s.base.sessionId)||!!s.base.atMessageId&&!map.has(s.base.atMessageId);position(s.base);if(missingBase)s.state='needs-recovery';}for(const e of s.episodes??[]){e.id=id(e.id);e.sessionId=id(e.sessionId);e.sources.forEach(position);}
 for(const m of s.memories){const missingRecord=!map.has(m.id)||m.sourceSnapshots.some(s=>!map.has(s.id));memory(m);if(missingRecord)s.state='needs-recovery';}}
}
export function memoryReferences(record:RecordEntity):string[]{
 const result:string[]=[...memoryBookReferences(record)];if(record.kind==='summary')record.memorySources?.forEach(p=>result.push(p.id,p.sessionId));if(record.kind==='character'&&record.mainSessionId)result.push(record.mainSessionId);
 const memory=(m:MemoryRecord)=>{result.push(m.characterId,m.ownerId,m.sourceConversationId,...m.sourceSnapshots.flatMap(s=>[s.id,s.sessionId]),...m.extraction?.inputs.flatMap(s=>[s.id,s.sessionId])??[],...m.sourceReview?.sources.flatMap(s=>[s.id,s.sessionId])??[]);if(m.effectiveAt)result.push(m.effectiveAt.sessionId);};
 if(record.kind==='memory')memory(record);
 if(record.kind==='session'){for(const e of record.memorySnapshot?.episodes??[])result.push(e.id,e.sessionId,...e.sources.flatMap(s=>[s.id,s.sessionId]));if(record.memorySnapshot?.base)result.push(record.memorySnapshot.base.sessionId,...record.memorySnapshot.base.atMessageId?[record.memorySnapshot.base.atMessageId]:[]);record.memorySnapshot?.memories.forEach(m=>{result.push(m.id);memory(m);});}
 return result;
}
