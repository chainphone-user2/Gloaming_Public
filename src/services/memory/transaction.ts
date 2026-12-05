import {speaker,stVariant,validVariant} from './frame';
import {psychologyEpoch} from '../arc/compatibility';
import {newId} from '../../core/id';
import type {RecordEntity,Message} from '../../core/models';
import {validateMemoryChanges} from './validation';
/** Reserve the whole batch before any put/change. Historical evidence is never rewritten. */
export function finalizeMemoryWrites(before:RecordEntity[],input:RecordEntity[]):RecordEntity[]{
 if(new Set(input.map(v=>v.id)).size!==input.length)throw Error('事务含重复身份');
 const values=structuredClone(input),old=new Map(before.map(v=>[v.id,v]));
 const messages=before.filter((r):r is Message=>r.kind==='message'),max=new Map<string,number>();
 const counts=new Map<string,number>();for(const m of messages)counts.set(m.sessionId,(counts.get(m.sessionId)??0)+1);for(const m of messages)max.set(m.sessionId,Math.max(max.get(m.sessionId)??0,m.storySequence??counts.get(m.sessionId)??0));
 for(const value of values){const previous=old.get(value.id);if(previous&&previous.revision!==value.revision)throw Error('资料已变化，请刷新后重试');
  if(value.kind==='message'){if(previous?.kind==='message'){value.storySequence=previous.storySequence??value.storySequence;value.memoryVariant=previous.text!==value.text||previous.role!==value.role||speaker(previous.speakerName)!==speaker(value.speakerName)||JSON.stringify(stVariant(previous))!==JSON.stringify(stVariant(value))?(previous.memoryVariant??(validVariant(previous)?stVariant(previous) as number:0))+1:previous.memoryVariant??(validVariant(previous)?stVariant(previous) as number:0);}else if(value.storySequence===undefined){value.storySequence=(max.get(value.sessionId)??0)+1;max.set(value.sessionId,value.storySequence);}if(!previous&&value.storySequence!==undefined)max.set(value.sessionId,Math.max(max.get(value.sessionId)??0,value.storySequence)); }
 }
 const revisions=new Map(values.map(v=>[v.id,newId()]));
 for(const value of values)if(value.kind==='message'){const owner=[...values,...before].find(r=>r.kind==='session'&&r.id===value.sessionId);if(owner?.kind==='session'&&psychologyEpoch(owner))value.sourceData={...(value.sourceData as object??{}),psychologyClearEpoch:psychologyEpoch(owner)};}
 for(const value of values){value.parentRevision=old.get(value.id)?.revision??null;value.revision=revisions.get(value.id)!;value.updatedAt=new Date().toISOString();
  if(value.kind==='memory'){
   for(const p of [...value.sourceSnapshots,...value.extraction?.inputs??[],...value.sourceReview?.sources??[]])if(!old.has(p.id)&&revisions.has(p.id))p.revision=revisions.get(p.id)!;
   const last=value.audit?.at(-1);if(last&&last.after.id===value.id)last.after.revision=value.revision;
  }
 }
 const after=new Map(before.map(v=>[v.id,v]));values.forEach(v=>after.set(v.id,v));validateMemoryChanges(before,[...after.values()],values);return values;
}
