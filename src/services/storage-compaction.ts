import type {AuxiliaryState,VariableSource} from '../core/auxiliary';
import type {Message,RecordEntity,Session,SourceRef,Summary} from '../core/models';
import type {ReplyCandidate} from '../core/reply-candidates';
import type {StringMacroState} from '../core/string-macros';
import type {Repository} from '../data/repository';
import {appendLog} from './app-log';
import {chainDigestSourcesFromEntries} from './auxiliary/state';
import {sourceTextHash} from './continuity';
import {hasValidCandidate,isChainDigestSource,logicalIdentity} from './state-identity';

export const STORAGE_COMPACTION_VERSION = 5;
export const STORAGE_COMPACTION_META_KEY = 'storageCompactionVersion';
const SHA256_RE = /^sha256:[a-f0-9]{64}$/;

function hasVerifiedFingerprint(s:{candidateId?:string;contentVersion?:string}):boolean{
 return (
  typeof s.candidateId==='string'&&
  s.candidateId.length>0&&
  typeof s.contentVersion==='string'&&
  SHA256_RE.test(s.contentVersion)
 );
}

function compactSourceRefs(sources:SourceRef[]|undefined):{next:SourceRef[]|undefined;changed:boolean}{
 if(!Array.isArray(sources)||!sources.length)return {next:sources,changed:false};
 let changed=false;
 const next=sources.map(s=>{
  if(!s||typeof s.id!=='string'||typeof s.text!=='string')return s;
  const validHash=typeof s.textHash==='string'&&SHA256_RE.test(s.textHash);
  if(s.text.length===0&&validHash)return s;
  changed=true;
  return {...s,text:'',textHash:validHash?s.textHash:sourceTextHash(s.text)};
 });
 return {next:changed?next:sources,changed};
}

function compactSourcesArray(sources:VariableSource[]|undefined):{next:VariableSource[]|undefined;changed:boolean}{
 if(!Array.isArray(sources)||!sources.length)return {next:sources,changed:false};
 if(sources.length===1&&isChainDigestSource(sources[0]))return {next:sources,changed:false};
 // v3: Reuse chainDigestSourcesFromEntries() as the single source of truth to fold verified O(N) arrays into O(1).
 const folded=chainDigestSourcesFromEntries(sources);
 if(folded)return {next:folded,changed:true};
 // Fallback for mixed/legacy unverified arrays: strip text only on verified entries, keep legacy untouched.
 let changed=false;
 const next=sources.map(s=>{
  if(s&&typeof s.text==='string'&&s.text.length>0&&hasVerifiedFingerprint(s)){
   changed=true;
   return {...s,text:''};
  }
  return s;
 });
 return {next:changed?next:sources,changed};
}

function compactAuxiliaryState(state:AuxiliaryState|undefined):{next:AuxiliaryState|undefined;changed:boolean}{
 if(!state)return {next:state,changed:false};
 const {next:sources,changed}=compactSourcesArray(state.sources);
 return changed?{next:{...state,sources:sources!},changed:true}:{next:state,changed:false};
}

function compactMacroState(state:StringMacroState|undefined,stripApplied=false):{next:StringMacroState|undefined;changed:boolean}{
 if(!state)return {next:state,changed:false};
 const {next:sources,changed:srcChanged}=compactSourcesArray(state.sources);
 const dropApplied=stripApplied&&Array.isArray(state.applied)&&state.applied.length>0;
 if(!srcChanged&&!dropApplied)return {next:state,changed:false};
 return {
  next:{
   ...state,
   ...(srcChanged?{sources}:{}),
   ...(dropApplied?{applied:[]}:{}),
  },
  changed:true,
 };
}

function compactAuxMessage(aux:Message['auxiliary']):{next:Message['auxiliary'];changed:boolean}{
 if(!aux)return {next:aux,changed:false};
 const b=compactAuxiliaryState(aux.before);
 const a=compactAuxiliaryState(aux.after);
 if(!b.changed&&!a.changed)return {next:aux,changed:false};
 return {next:{...aux,before:b.next!,after:a.next!},changed:true};
}

function compactMacroReply(reply:Message['presetMacroReply']):{next:Message['presetMacroReply'];changed:boolean}{
 if(!reply)return {next:reply,changed:false};
 const b=compactMacroState(reply.before,true);
 const a=compactMacroState(reply.after,true);
 const gb=compactMacroState(reply.globalBefore,true);
 const ga=compactMacroState(reply.globalAfter,true);
 if(!b.changed&&!a.changed&&!gb.changed&&!ga.changed)return {next:reply,changed:false};
 return {next:{...reply,before:b.next!,after:a.next!,globalBefore:gb.next!,globalAfter:ga.next!},changed:true};
}

function compactCandidate(c:ReplyCandidate):{next:ReplyCandidate;changed:boolean}{
 let changed=false;
 let next=c;
 const aux=compactAuxMessage(c.auxiliary);
 if(aux.changed){next={...next,auxiliary:aux.next};changed=true;}
 if(c.auxiliaryBaseline){
  const st=compactAuxiliaryState(c.auxiliaryBaseline.state);
  if(st.changed){next={...next,auxiliaryBaseline:{...c.auxiliaryBaseline,state:st.next!}};changed=true;}
 }
 const mr=compactMacroReply(c.presetMacroReply);
 if(mr.changed){next={...next,presetMacroReply:mr.next};changed=true;}
 if(c.presetMacroBaseline){
  const st=compactMacroState(c.presetMacroBaseline.state,true);
  if(st.changed){next={...next,presetMacroBaseline:{...c.presetMacroBaseline,state:st.next!}};changed=true;}
 }
 return {next,changed};
}

function compactEmbeddedWorkbenchSessionMeta(nw:any):{next:any;changed:boolean}{
 if(!nw||typeof nw!=='object')return {next:nw,changed:false};
 let changed=false;
 let next=nw;
 const aux=compactAuxiliaryState(nw.auxiliary);
 if(aux.changed){next={...next,auxiliary:aux.next};changed=true;}
 const pm=compactMacroState(nw.presetMacros);
 if(pm.changed){next={...next,presetMacros:pm.next};changed=true;}
 if(nw.stateBase&&typeof nw.stateBase==='object'){
  const sbAux=compactAuxiliaryState(nw.stateBase.auxiliary);
  const sbPm=compactMacroState(nw.stateBase.presetMacros);
  if(sbAux.changed||sbPm.changed){
   next={...next,stateBase:{...nw.stateBase,auxiliary:sbAux.next,presetMacros:sbPm.next}};
   changed=true;
  }
 }
 return {next,changed};
}

function compactEmbeddedWorkbenchMessageMeta(nw:any,hasNativeSnapshots:boolean):{next:any;changed:boolean}{
 if(!nw||typeof nw!=='object')return {next:nw,changed:false};
 let changed=false;
 let next={...nw};
 if(hasNativeSnapshots){
  for(const k of ['auxiliary','auxiliaryBaseline','presetMacroReply','presetMacroBaseline','replyCandidates']){
   if(next[k]!==undefined){delete next[k];changed=true;}
  }
  return {next,changed};
 }
 const aux=compactAuxMessage(next.auxiliary);
 if(aux.changed){next.auxiliary=aux.next;changed=true;}
 if(next.auxiliaryBaseline){
  const st=compactAuxiliaryState(next.auxiliaryBaseline.state);
  if(st.changed){next.auxiliaryBaseline={...next.auxiliaryBaseline,state:st.next!};changed=true;}
 }
 const mr=compactMacroReply(next.presetMacroReply);
 if(mr.changed){next.presetMacroReply=mr.next;changed=true;}
 if(next.presetMacroBaseline){
  const st=compactMacroState(next.presetMacroBaseline.state,true);
  if(st.changed){next.presetMacroBaseline={...next.presetMacroBaseline,state:st.next!};changed=true;}
 }
 if(Array.isArray(next.replyCandidates)&&next.replyCandidates.length){
  let cChanged=false;
  const nextCands=next.replyCandidates.map((c:ReplyCandidate)=>{
   const r=compactCandidate(c);
   if(r.changed)cChanged=true;
   return r.next;
  });
  if(cChanged){next.replyCandidates=nextCands;changed=true;}
 }
 return {next,changed};
}

function stripFields(obj:Record<string,any>,keys:readonly string[]):boolean{
 let changed=false;
 for(const k of keys){
  if(obj[k]!==undefined){delete obj[k];changed=true;}
 }
 return changed;
}

function emptyStrings(obj:Record<string,any>,keys:readonly string[]):boolean{
 let changed=false;
 for(const k of keys){
  if(typeof obj[k]==='string'&&obj[k].length>0){obj[k]='';changed=true;}
 }
 return changed;
}

/**
 * Strips dead bodies, avatars, state snapshots, and sourceData from ALL soft-deleted sync tombstones
 * while strictly preserving every required identity, revision, foreign-key, and schema-validated field.
 */
function compactDeletedTombstone<T extends RecordEntity>(record:T):{record:T;changed:boolean}{
 const next:any={...record};
 let changed=false;
 switch(record.kind){
  case 'message':
   changed=stripFields(next,['auxiliary','auxiliaryBaseline','presetMacroReply','presetMacroBaseline','replyCandidates','psychologyReport','characterStateSnapshot','sourceData','specialMemorySnapshot','memoryText','importWarning','replyDependencyInvalidated'])||changed;
   if(next.specialMemory){next.specialMemory=false;changed=true;}
   changed=emptyStrings(next,['text'])||changed;
   break;
  case 'session':
   changed=stripFields(next,['auxiliary','presetMacros','stateBase','sceneState','sourceData','userAvatar','temporaryPreset','guideState','characterState','characterStateConfig','psychology','arc','lifecycle','candidateRecovery','generationParameters','userDescription','worldIds','worldBookIds','historyBookId','autoSummaryStartAfter','retrievalKeywords'])||changed;
   changed=emptyStrings(next,['background'])||changed;
   if(next.conversationType==='theatre'&&next.memorySnapshot){
    const s=next.memorySnapshot;
    const alreadyMinimal=s.version===2&&s.state==='needs-recovery'&&!s.base&&Array.isArray(s.memories)&&s.memories.length===0&&s.episodes===undefined;
    if(!alreadyMinimal){
     next.memorySnapshot={version:2,state:'needs-recovery',capturedAt:Number.isFinite(s.capturedAt)?s.capturedAt:0,memories:[]};
     changed=true;
    }
   }else if(next.memorySnapshot!==undefined){
    delete next.memorySnapshot;
    changed=true;
   }
   break;
  case 'character':
   changed=stripFields(next,['avatar','personality','scenario','firstMessage','exampleDialogue','alternateGreetings','sourceData','adapters','presetOverrides','generationParameters','retrievalKeywords','worldBookIds','auxiliaryWorldBookIds','importNotes'])||changed;
   changed=emptyStrings(next,['description'])||changed;
   break;
  case 'persona':
   changed=stripFields(next,['avatar','sourceData','retrievalKeywords'])||changed;
   changed=emptyStrings(next,['description'])||changed;
   break;
  case 'worldBook':
   changed=stripFields(next,['sourceData','retrievalKeywords'])||changed;
   break;
  case 'worldEntry':
   changed=stripFields(next,['keywords','retrievalKeywords','historySources','historySourceChecks','memoryEvidence','memoryBookOrigin','sourceData','summaryIds','importWarning'])||changed;
   changed=emptyStrings(next,['content'])||changed;
   break;
  case 'summary':
   changed=stripFields(next,['memorySources','sourceData','supersedes','retrievalKeywords'])||changed;
   if(Array.isArray(next.sources)&&next.sources.length>0){next.sources=[];changed=true;}
   changed=emptyStrings(next,['text'])||changed;
   break;
  case 'project':
   changed=stripFields(next,['presetMacros','storybook','outlineStructure','assistantConfig','sourceData','retrievalKeywords'])||changed;
   changed=emptyStrings(next,['outline'])||changed;
   break;
  case 'chapter':
   changed=stripFields(next,['richBody','sourceData','retrievalKeywords'])||changed;
   changed=emptyStrings(next,['body','outline','scene','foreshadow','notes'])||changed;
   break;
  case 'writingNote':
   changed=stripFields(next,['sourceData','retrievalKeywords'])||changed;
   changed=emptyStrings(next,['content'])||changed;
   break;
  case 'writingAssistantMessage':
   changed=stripFields(next,['sourceData','proposals','meta'])||changed;
   changed=emptyStrings(next,['text'])||changed;
   break;
  case 'writingAssistantMemory':
   changed=stripFields(next,['sourceData','retrievalKeywords'])||changed;
   changed=emptyStrings(next,['content'])||changed;
   break;
  case 'auxiliaryState':
   changed=stripFields(next,['presetMacros','sourceData'])||changed;
   if(next.variables&&Object.keys(next.variables).length>0){next.variables={};changed=true;}
   break;
  case 'memory':
   // validateMemoryRecord requires non-empty text.trim() and valid sourceSnapshots/effectiveAt;
   // safely strip only heavy audit history and extraction inputs.
   changed=stripFields(next,['audit','extraction','retrievalKeywords'])||changed;
   break;
 }
 return changed?{record:next as T,changed:true}:{record,changed:false};
}

function compactSessionRecord(session:Session):{record:Session;changed:boolean}{
 let changed=false;
 let next=session;
 const aux=compactAuxiliaryState(session.auxiliary);
 if(aux.changed){next={...next,auxiliary:aux.next};changed=true;}
 const pm=compactMacroState(session.presetMacros);
 if(pm.changed){next={...next,presetMacros:pm.next};changed=true;}
 if(session.stateBase){
  const sbAux=compactAuxiliaryState(session.stateBase.auxiliary);
  const sbPm=compactMacroState(session.stateBase.presetMacros);
  if(sbAux.changed||sbPm.changed){
   next={...next,stateBase:{...session.stateBase,auxiliary:sbAux.next,presetMacros:sbPm.next}};
   changed=true;
  }
 }
 if(session.sceneState?.sources?.length){
  const sc=compactSourceRefs(session.sceneState.sources);
  if(sc.changed){
   next={...next,sceneState:{...session.sceneState,sources:sc.next!}};
   changed=true;
  }
 }
 if(session.sourceData&&typeof session.sourceData==='object'){
  const sd=session.sourceData as Record<string,unknown>;
  let sdChanged=false;
  const nextSd:Record<string,unknown>={...sd};
  if(Array.isArray(sd.auxiliaryHistory)){
   let hChanged=false;
   const nextHist=(sd.auxiliaryHistory as any[]).map(entry=>{
    if(!entry||typeof entry!=='object')return entry;
    const b=compactAuxiliaryState(entry.before);
    const a=compactAuxiliaryState(entry.after);
    if(!b.changed&&!a.changed)return entry;
    hChanged=true;
    return {...entry,before:b.next,after:a.next};
   });
   if(hChanged){nextSd.auxiliaryHistory=nextHist;sdChanged=true;}
  }
  if(Array.isArray(sd.presetMacroHistory)){
   let hChanged=false;
   const nextHist=(sd.presetMacroHistory as any[]).map(entry=>{
    if(!entry||typeof entry!=='object')return entry;
    const b=compactMacroState(entry.before,true);
    const a=compactMacroState(entry.after,true);
    if(!b.changed&&!a.changed)return entry;
    hChanged=true;
    return {...entry,before:b.next,after:a.next};
   });
   if(hChanged){nextSd.presetMacroHistory=nextHist;sdChanged=true;}
  }
  const stHeader=sd.stHeader as Record<string,any>|undefined;
  if(stHeader&&typeof stHeader==='object'&&stHeader.chat_metadata?.narrative_workbench){
   const emb=compactEmbeddedWorkbenchSessionMeta(stHeader.chat_metadata.narrative_workbench);
   if(emb.changed){
    nextSd.stHeader={...stHeader,chat_metadata:{...stHeader.chat_metadata,narrative_workbench:emb.next}};
    sdChanged=true;
   }
  }
  if(sdChanged){next={...next,sourceData:nextSd};changed=true;}
 }
 return {record:next,changed};
}

function compactSummaryRecord(summary:Summary):{record:Summary;changed:boolean}{
 let changed=false;
 let next=summary;
 const refs=compactSourceRefs(summary.sources);
 if(refs.changed){next={...next,sources:refs.next!};changed=true;}
 if(Array.isArray(summary.memorySources)&&summary.memorySources.length){
  let msChanged=false;
  const nextMs=summary.memorySources.map(ms=>{
   if(ms&&typeof ms.text==='string'&&ms.text.length>0&&hasVerifiedFingerprint(ms)){
    msChanged=true;
    return {...ms,text:''};
   }
   return ms;
  });
  if(msChanged){next={...next,memorySources:nextMs};changed=true;}
 }
 return {record:next,changed};
}

function compactMessageRecord(message:Message):{record:Message;changed:boolean}{
 let changed=false;
 let next=message;
 const aux=compactAuxMessage(message.auxiliary);
 if(aux.changed){next={...next,auxiliary:aux.next};changed=true;}
 if(message.auxiliaryBaseline){
  const st=compactAuxiliaryState(message.auxiliaryBaseline.state);
  if(st.changed){next={...next,auxiliaryBaseline:{...message.auxiliaryBaseline,state:st.next!}};changed=true;}
 }
 const mr=compactMacroReply(message.presetMacroReply);
 if(mr.changed){next={...next,presetMacroReply:mr.next};changed=true;}
 if(message.presetMacroBaseline){
  const st=compactMacroState(message.presetMacroBaseline.state,true);
  if(st.changed){next={...next,presetMacroBaseline:{...message.presetMacroBaseline,state:st.next!}};changed=true;}
 }
 const candidateIds=new Set<string>();
 const hadNativeCandidates=Array.isArray(next.replyCandidates)&&next.replyCandidates.length>0;
 const hasAttempts=Boolean(message.sourceData&&typeof message.sourceData==='object'&&Array.isArray((message.sourceData as Record<string,unknown>).replyAttempts)&&((message.sourceData as Record<string,unknown>).replyAttempts as unknown[]).length>0);
 const activeIdentity=(Array.isArray(next.replyCandidates)||hasAttempts)&&hasValidCandidate(next)?logicalIdentity(next):undefined;
 if(activeIdentity)candidateIds.add(activeIdentity.candidateId);
 if(Array.isArray(next.replyCandidates)){
  let cChanged=false;
  const nextCands:ReplyCandidate[]=[];
  for(const rawCand of next.replyCandidates){
   if(rawCand?.identity?.candidateId)candidateIds.add(rawCand.identity.candidateId);
   const r=compactCandidate(rawCand);
   if(r.changed)cChanged=true;
   const c=r.next;
   const speakerMatches=(c.speakerIdentityVersion===1?c.speakerName:next.speakerName)===next.speakerName;
   const isRedundantActive=Boolean(
    activeIdentity&&
    c?.identity?.candidateId===activeIdentity.candidateId&&
    c.contentVersion===activeIdentity.contentVersion&&
    c.text===next.text&&
    Boolean(c.incomplete)===Boolean(next.incomplete)&&
    speakerMatches&&
    (!c.auxiliary||!!next.auxiliary)&&
    (!c.auxiliaryBaseline||!!next.auxiliaryBaseline)&&
    (!c.presetMacroReply||!!next.presetMacroReply)&&
    (!c.presetMacroBaseline||!!next.presetMacroBaseline)&&
    (!c.psychologyReport||!!next.psychologyReport)
   );
   if(isRedundantActive){
    if(c.characterStateSnapshot&&!next.characterStateSnapshot){
     next={...next,characterStateSnapshot:c.characterStateSnapshot};
    }
    cChanged=true;
    continue;
   }
   nextCands.push(c);
  }
  if(cChanged||nextCands.length===0){
   next={...next,replyCandidates:nextCands.length?nextCands:undefined};
   changed=true;
  }
 }
 if(message.sourceData&&typeof message.sourceData==='object'){
  const sd=message.sourceData as Record<string,unknown>;
  let sdChanged=false;
  const nextSd:Record<string,unknown>={...sd};
  if(Array.isArray(sd.replyAttempts)&&sd.replyAttempts.length){
   let aChanged=false;
   const nextAttempts=(sd.replyAttempts as any[]).map(attempt=>{
    if(!attempt||typeof attempt!=='object')return attempt;
    const candId=attempt.replyIdentity?.candidateId;
    const duplicatedInCandidates=typeof candId==='string'&&candidateIds.has(candId)&&attempt.mode!=='continue';
    if(duplicatedInCandidates&&(attempt.auxiliary!==undefined||attempt.auxiliaryBaseline!==undefined||attempt.presetMacroReply!==undefined||attempt.presetMacroBaseline!==undefined)){
     aChanged=true;
     const cleaned={...attempt};
     delete cleaned.auxiliary;
     delete cleaned.auxiliaryBaseline;
     delete cleaned.presetMacroReply;
     delete cleaned.presetMacroBaseline;
     return cleaned;
    }
    let itemChanged=false;
    let item=attempt;
    const aAux=compactAuxMessage(attempt.auxiliary);
    if(aAux.changed){item={...item,auxiliary:aAux.next};itemChanged=true;}
    if(attempt.auxiliaryBaseline){
     const st=compactAuxiliaryState(attempt.auxiliaryBaseline.state);
     if(st.changed){item={...item,auxiliaryBaseline:{...attempt.auxiliaryBaseline,state:st.next!}};itemChanged=true;}
    }
    const aMr=compactMacroReply(attempt.presetMacroReply);
    if(aMr.changed){item={...item,presetMacroReply:aMr.next};itemChanged=true;}
    if(attempt.presetMacroBaseline){
     const st=compactMacroState(attempt.presetMacroBaseline.state,true);
     if(st.changed){item={...item,presetMacroBaseline:{...attempt.presetMacroBaseline,state:st.next!}};itemChanged=true;}
    }
    if(itemChanged)aChanged=true;
    return item;
   });
   if(aChanged){nextSd.replyAttempts=nextAttempts;sdChanged=true;}
  }
  const stRow=sd.st as Record<string,any>|undefined;
  if(stRow&&typeof stRow==='object'&&stRow.extra?.narrative_workbench){
   const hasNativeSnapshots=Boolean(next.auxiliary||next.auxiliaryBaseline||next.presetMacroReply||next.presetMacroBaseline||next.characterStateSnapshot||hadNativeCandidates||next.replyCandidates?.length);
   const emb=compactEmbeddedWorkbenchMessageMeta(stRow.extra.narrative_workbench,hasNativeSnapshots);
   if(emb.changed){
    nextSd.st={...stRow,extra:{...stRow.extra,narrative_workbench:emb.next}};
    sdChanged=true;
   }
  }
  if(Array.isArray(sd.nativeDeliveryReports)&&sd.nativeDeliveryReports.length>0){
   const keepVersions=new Set<string>();
   try{
    keepVersions.add(logicalIdentity(next).contentVersion);
   }catch{}
   for(const cand of next.replyCandidates??[]){
    if(typeof cand?.contentVersion==='string'&&cand.contentVersion)keepVersions.add(cand.contentVersion);
   }
   const seen=new Set<string>();
   const keptRev:unknown[]=[];
   const rawReports=sd.nativeDeliveryReports as Array<Record<string,unknown>|null|undefined>;
   for(let i=rawReports.length-1;i>=0;i--){
    const item=rawReports[i];
    const cv=item&&typeof item==='object'&&typeof item.contentVersion==='string'?item.contentVersion:'';
    if(!cv||!keepVersions.has(cv)||seen.has(cv))continue;
    seen.add(cv);
    keptRev.push(item);
   }
   const pruned=keptRev.reverse();
   if(pruned.length!==rawReports.length){
    if(pruned.length>0)nextSd.nativeDeliveryReports=pruned;
    else delete nextSd.nativeDeliveryReports;
    sdChanged=true;
   }
  }
  if(sdChanged){next={...next,sourceData:nextSd};changed=true;}
 }
 return {record:next,changed};
}

/**
 * v5 lossless storage compaction:
 * 1. Folds verified O(N) VariableSource[] arrays into a single O(1) chain-digest sentinel (~130 B).
 * 2. Strips redundant historical `applied[]` UUID arrays from `presetMacroReply`, `presetMacroBaseline`, and `presetMacroHistory`.
 * 3. Removes self-duplicated active candidate snapshots from `Message.replyCandidates` (synthesized on read via `replyCandidates()`).
 * 4. Folds `Summary.sources` / `SceneState.sources` full texts into SHA-256 `textHash` digests and strips redundant `Summary.memorySources[].text`.
 * 5. Removes duplicated state snapshots from `sourceData.replyAttempts` and `sourceData.st.extra.narrative_workbench`.
 * 6. Strips dead payloads & avatars from ALL soft-deleted sync tombstones (`deletedAt != null`) while preserving schema validity.
 * 7. Prunes superseded `sourceData.nativeDeliveryReports`, keeping only the latest receipt per active or retained candidate `contentVersion`.
 */
export function compactRecordSources<T extends RecordEntity>(record:T):{record:T;changed:boolean}{
 if(record.deletedAt)return compactDeletedTombstone(record);
 if(record.kind==='session')return compactSessionRecord(record) as {record:T;changed:boolean};
 if(record.kind==='message')return compactMessageRecord(record) as {record:T;changed:boolean};
 if(record.kind==='summary')return compactSummaryRecord(record) as {record:T;changed:boolean};
 return {record,changed:false};
}

export async function ensureStorageCompacted(repository:Repository):Promise<{ran:boolean;compactedRecords:number;savedBytes:number;compactedConflicts:number;compactedChanges:number}>{
 const currentVersion=Number((await repository.setting<number>(STORAGE_COMPACTION_META_KEY))??0);
 if(currentVersion>=STORAGE_COMPACTION_VERSION){
  return {ran:false,compactedRecords:0,savedBytes:0,compactedConflicts:0,compactedChanges:0};
 }
 const result=await repository.compactBloatedRecords();
 await repository.setSetting(STORAGE_COMPACTION_META_KEY,STORAGE_COMPACTION_VERSION,false,true);
 if(result.compactedRecords>0||result.compactedConflicts>0||result.compactedChanges>0){
  appendLog({
   level:'success',
   event:'storage.compact',
   message:`已完成本机数据无损瘦身(v${STORAGE_COMPACTION_VERSION})：优化 ${result.compactedRecords} 条资料、${result.compactedChanges} 条变更、${result.compactedConflicts} 条冲突归档，释放约 ${(result.savedBytes/1024/1024).toFixed(2)} MB`,
   meta:result,
  });
 }
 return {ran:true,...result};
}
