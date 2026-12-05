import {stamp,type RecordEntity,type Message,type Session} from '../core/models';
import type {ReplyCandidate} from '../core/reply-candidates';
import type {Repository} from '../data/repository';
import {candidateVariant,logicalIdentity} from './state-identity';
import {globalState,globalVariableId,equal,validSources,chainDigestSourcesFromMessages,validateAuxiliaryRecord} from './auxiliary/state';
import {readTemplateSnapshot} from './auxiliary/read';
import {stateTranscript} from './state-evidence';
import {validatePsychologyRecord} from './psychology/validation';
import {readSessionCore} from './psychology/core-adapter';
import {normalizeCoreState} from '../psychology-core';
import {sessionMessages} from './continuity';

export function captureReplyCandidate(message:Message,session:Session,records:RecordEntity[]):ReplyCandidate{
 const identity=message.replyIdentity??{version:1 as const,candidateId:logicalIdentity(message).candidateId,variant:candidateVariant(message)};
 const aux=message.auxiliaryBaseline?.state??message.auxiliary?.after,macros=message.presetMacroBaseline?.state??message.presetMacroReply?.after;
 const complete=(!session.auxiliary||!!aux)&&(!session.presetMacros||!!macros)&&(!session.psychology?.enabled||!!aux?.psychology)&&(!session.characterStateConfig?.enabled||!!message.characterStateSnapshot)&&(!aux||validSources(aux.sources,records,session.id))&&(!macros?.sources||validSources(macros.sources,records,session.id))&&!((message.sourceData as any)?.st?.variables&&!aux&&!macros);
 return structuredClone({version:1,identity,speakerIdentityVersion:1,speakerName:message.speakerName,contentVersion:logicalIdentity({...message,replyIdentity:identity}).contentVersion,text:message.text,incomplete:message.incomplete,capturedAt:new Date().toISOString(),availability:complete?'complete':'needs-recovery',auxiliary:message.auxiliary,auxiliaryBaseline:message.auxiliaryBaseline,psychologyReport:message.psychologyReport,characterStateSnapshot:message.characterStateSnapshot,presetMacroReply:message.presetMacroReply,presetMacroBaseline:message.presetMacroBaseline});
}

export function replyCandidates(message:Message,session:Session,records:RecordEntity[]):ReplyCandidate[]{
 const active=captureReplyCandidate(message,session,records);
 const pool=new Map((message.replyCandidates??[]).map(c=>[c.identity.candidateId,structuredClone(c)])),raw=(message.sourceData as any)?.st;
 const activeSwipeId=typeof raw?.swipe_id==='number'&&Number.isSafeInteger(raw.swipe_id)&&raw.swipe_id>=0?raw.swipe_id:undefined;
 for(const [i,text] of (Array.isArray(raw?.swipes)?raw.swipes:[]).entries()){
  if(typeof text!=='string')continue;
  if(i===activeSwipeId&&(text===active.text||raw.swipes.length===1))continue;
  if(active.identity.variant===i||[...pool.values()].some(c=>c.identity.variant===i))continue;
  const identity={version:1 as const,candidateId:'st:'+i,variant:i};pool.set(identity.candidateId,{version:1,identity,text,speakerIdentityVersion:1,speakerName:message.speakerName,contentVersion:logicalIdentity({...message,text,replyIdentity:identity}).contentVersion,capturedAt:message.updatedAt,availability:'needs-recovery'});
 }
 const attempts=(message.sourceData as any)?.replyAttempts;
 if(Array.isArray(attempts))for(const [i,a] of attempts.entries())if(typeof a?.text==='string'&&a.mode!=='continue'){
  const identity=a.replyIdentity??{version:1,candidateId:'legacy:'+(a.revision??i),variant:Math.max(-1,active.identity.variant,...[...pool.values()].map(c=>c.identity.variant))+1};
  if(!pool.has(identity.candidateId)){const candidate:ReplyCandidate={version:1,identity,text:a.text,speakerIdentityVersion:1,speakerName:message.speakerName,contentVersion:logicalIdentity({...message,text:a.text,replyIdentity:identity}).contentVersion,capturedAt:a.at??message.updatedAt,availability:'needs-recovery',incomplete:a.incomplete,auxiliary:a.auxiliary,auxiliaryBaseline:a.auxiliaryBaseline,psychologyReport:a.psychologyReport,presetMacroReply:a.presetMacroReply,presetMacroBaseline:a.presetMacroBaseline};pool.set(identity.candidateId,candidate);}
 }
 pool.set(active.identity.candidateId,active);
 if(pool.size>4096)throw Error('回复版本超过4096个，请先导出保留原始资料');
 // Stable ordering by variant so prev/next swipe buttons never jump or oscillate.
 return [...pool.values()].sort((a,b)=>(a.identity.variant-b.identity.variant)||a.capturedAt.localeCompare(b.capturedAt)||a.identity.candidateId.localeCompare(b.identity.candidateId));
}

export function projectReplyCandidate(message:Message,target:ReplyCandidate):Message{
 const selected:Message={...message,text:target.text,speakerName:target.speakerIdentityVersion===1?target.speakerName:message.speakerName,incomplete:target.incomplete,replyIdentity:structuredClone(target.identity),auxiliary:structuredClone(target.auxiliary),auxiliaryBaseline:structuredClone(target.auxiliaryBaseline),psychologyReport:structuredClone(target.psychologyReport),characterStateSnapshot:structuredClone(target.characterStateSnapshot),presetMacroReply:structuredClone(target.presetMacroReply),presetMacroBaseline:structuredClone(target.presetMacroBaseline),replyCandidates:message.replyCandidates};
 if(target.version!==1||logicalIdentity(selected).contentVersion!==target.contentVersion)throw Error('回复版本正文与指纹不一致，未切换');
 validateAuxiliaryRecord(selected);validatePsychologyRecord(selected);
 const raw=(message.sourceData as any)?.st;if(raw&&typeof raw==='object'){const st=structuredClone(raw);st.swipe_id=target.identity.variant;if(Array.isArray(st.swipes))st.swipes[target.identity.variant]=target.text;selected.sourceData={...(message.sourceData as object),st};}
 return selected;
}

function pinnedCandidateIdsByMessage(records:readonly RecordEntity[]):Map<string,Set<string>>{
 const pinned=new Map<string,Set<string>>();
 const add=(messageId?:string,candidateId?:string)=>{
  if(!messageId||!candidateId)return;
  let set=pinned.get(messageId);
  if(!set){set=new Set<string>();pinned.set(messageId,set);}
  set.add(candidateId);
 };
 for(const r of records){
  if(r.deletedAt)continue;
  if(r.kind==='session'){
   const snap=r.memorySnapshot;
   if(snap){
    add(snap.base?.atMessageId,snap.base?.candidateId);
    for(const m of snap.memories){
     for(const s of m.sourceSnapshots)add(s.id,s.candidateId);
     for(const s of m.extraction?.inputs??[])add(s.id,s.candidateId);
     for(const s of m.sourceReview?.sources??[])add(s.id,s.candidateId);
    }
    for(const e of snap.episodes??[])for(const s of e.sources)add(s.id,s.candidateId);
   }
   for(const e of r.stateBase?.evidence??[])add(e.id,e.replyIdentity?.candidateId);
  }else if(r.kind==='memory'){
   for(const s of r.sourceSnapshots)add(s.id,s.candidateId);
   for(const s of r.extraction?.inputs??[])add(s.id,s.candidateId);
   for(const s of r.sourceReview?.sources??[])add(s.id,s.candidateId);
  }else if(r.kind==='summary'){
   for(const s of r.memorySources??[])add(s.id,s.candidateId);
  }
 }
 return pinned;
}

/**
 * Prunes discarded alternate candidates from older assistant floors once a new floor is created,
 * keeping the active chosen text, frozen replyIdentity, its state snapshots, and any candidate still
 * pinned by a theatre snapshot / memory / summary record intact.
 */
export function pruneOldFloorCandidates(records:readonly RecordEntity[],sessionId:string,keepAssistantId?:string):Message[]{
 const pruned:Message[]=[];
 const pinnedByMsg=pinnedCandidateIdsByMessage(records);
 const session=records.find((r):r is Session=>r.kind==='session'&&r.id===sessionId&&!r.deletedAt);
 for(const r of records){
  if(r.kind!=='message'||r.sessionId!==sessionId||r.deletedAt||r.role!=='assistant'||r.id===keepAssistantId)continue;
  // Materialize replyIdentity before trimming st.swipes so logicalIdentity/validSources remain byte-identical.
  const identity=r.replyIdentity??{version:1 as const,candidateId:logicalIdentity(r).candidateId,variant:candidateVariant(r)};
  const keepIds=pinnedByMsg.get(r.id);
  const candidatePool=keepIds&&session?replyCandidates(r,session,records as RecordEntity[]):(r.replyCandidates??[]);
  const retained=keepIds?candidatePool.filter(c=>c.identity.candidateId!==identity.candidateId&&keepIds.has(c.identity.candidateId)):[];
  const src=(r.sourceData&&typeof r.sourceData==='object'&&!Array.isArray(r.sourceData))?r.sourceData as Record<string,unknown>:undefined;
  const origCandidates=r.replyCandidates??[];
  const hasPrunableCandidates=origCandidates.length>retained.length||retained.some(c=>!origCandidates.some(o=>o.identity.candidateId===c.identity.candidateId));
  const hasAttempts=Array.isArray(src?.replyAttempts)&&src.replyAttempts.length>0;
  const st=src?.st&&typeof src.st==='object'&&!Array.isArray(src.st)?src.st as Record<string,unknown>:undefined;
  const hasMultiSwipes=Array.isArray(st?.swipes)&&st.swipes.length>1;
  if(!hasPrunableCandidates&&!hasAttempts&&!hasMultiSwipes)continue;

  let nextSourceData=src?structuredClone(src):undefined;
  if(nextSourceData){
   delete nextSourceData.replyAttempts;
   if(hasMultiSwipes&&nextSourceData.st&&typeof nextSourceData.st==='object'){
    const nextSt=nextSourceData.st as Record<string,unknown>;
    const oldSwipeId=typeof nextSt.swipe_id==='number'&&Number.isSafeInteger(nextSt.swipe_id)&&nextSt.swipe_id>=0?nextSt.swipe_id:0;
    if(Array.isArray(nextSt.variables)){
     if(nextSt.variables[oldSwipeId]!==undefined)nextSt.variables=[nextSt.variables[oldSwipeId]];
     else delete nextSt.variables;
    }
    nextSt.swipes=[r.text];
    nextSt.swipe_id=0;
   }
  }
  pruned.push({
   ...r,
   replyIdentity:identity,
   replyCandidates:retained.length?retained:undefined,
   ...(nextSourceData!==undefined?{sourceData:nextSourceData}:{}),
  });
 }
 return pruned;
}

/** No model call, EJS evaluation or state replay occurs here. Snapshots are selected atomically. */
export async function selectReplyCandidate(repository:Repository,base:Session,message:Message,candidateId:string){
 await repository.command(records=>{
  const session=records.find(r=>r.id===base.id),current=records.find(r=>r.id===message.id);
  if(session?.kind!=='session'||session.deletedAt||session.revision!==base.revision||current?.kind!=='message'||current.deletedAt||current.sessionId!==session.id||current.revision!==message.revision)throw Error('会话或回复已变化，请重新打开版本列表');
  if((session.branchState??'active')!=='active')throw Error('已结束或归档的对话不能切换回复版本');
  const choices=replyCandidates(current,session,records),active=captureReplyCandidate(current,session,records),target=choices.find(c=>c.identity.candidateId===candidateId);
  if(!target)throw Error('回复版本不存在');if(active.identity.candidateId===candidateId)return [];
  const selected=projectReplyCandidate(current,target);const retained=choices.filter(c=>c.identity.candidateId!==target.identity.candidateId);selected.replyCandidates=retained.length?retained:undefined;
  const messages=sessionMessages(records.filter((r):r is Message=>r.kind==='message'&&!r.contextExcluded),session.id),index=messages.findIndex(m=>m.id===current.id),later=messages.slice(index+1),at=new Date().toISOString();
  const next:Session={...session},updates:RecordEntity[]=[selected,next],global=globalState(records);let globalNext=global?structuredClone(global):undefined;
  if(session.characterStateConfig?.enabled&&later.length===0){
   const {config}=readSessionCore(session,records);
   if(target.characterStateSnapshot?.after){
    next.characterState=normalizeCoreState(target.characterStateSnapshot.after,config);
   }else{
    const earlierSnap=[...messages.slice(0,Math.max(0,index))].reverse().find(m=>!!m.characterStateSnapshot?.after);
    if(earlierSnap?.characterStateSnapshot?.after)next.characterState=normalizeCoreState(earlierSnap.characterStateSnapshot.after,config);
    else if(current.characterStateSnapshot?.before)next.characterState=normalizeCoreState(current.characterStateSnapshot.before,config);
   }
  }
  const aux=target.auxiliaryBaseline?.state??target.auxiliary?.after;
  const macros=target.presetMacroBaseline?.state??target.presetMacroReply?.after;
  const projected=records.map(r=>r.id===selected.id?selected:r);
  const transcriptSources=chainDigestSourcesFromMessages(stateTranscript(projected,session.id));
  const hasAuxDomain=Boolean(session.auxiliary||active.auxiliary||target.auxiliary||target.auxiliaryBaseline||(current.sourceData as any)?.st?.variables);
  const hasMacrosDomain=Boolean(session.presetMacros||active.presetMacroReply||target.presetMacroReply||target.presetMacroBaseline);

  if(target.auxiliary&&active.auxiliary&&!equal(target.auxiliary.globalAfter,active.auxiliary.globalAfter)){
   if(equal(global?.variables??{},active.auxiliary.globalAfter)){
    globalNext??={...stamp('auxiliaryState'),id:globalVariableId,kind:'auxiliaryState',variables:{}};
    globalNext.variables=structuredClone(target.auxiliary.globalAfter);
   }
  }
  const sameMacroValue=(
   a?:{variables:Record<string,string>;baselineId?:string},
   b?:{variables:Record<string,string>;baselineId?:string},
  )=>equal(a?.variables??{},b?.variables??{})&&a?.baselineId===b?.baselineId;
  if(target.presetMacroReply&&active.presetMacroReply&&!sameMacroValue(target.presetMacroReply.globalAfter,active.presetMacroReply.globalAfter)){
   if(sameMacroValue(global?.presetMacros,active.presetMacroReply.globalAfter)){
    globalNext??={...stamp('auxiliaryState'),id:globalVariableId,kind:'auxiliaryState',variables:{}};
    globalNext.presetMacros={...structuredClone(target.presetMacroReply.globalAfter),applied:[...(global?.presetMacros?.applied??[])]};
   }
  }

  const historical=later.length>0;

  if(!historical){
   if(aux){
    next.auxiliary={...structuredClone(aux),sources:transcriptSources};
   }else if(hasAuxDomain){
    const projectedMessages=messages.map(m=>m.id===selected.id?selected:m);
    const fallback=readTemplateSnapshot({...next,auxiliary:undefined},projectedMessages,[]);
    const earlierAux=[...messages.slice(0,Math.max(0,index))].reverse().find(m=>!!m.auxiliary?.after)?.auxiliary?.after;
    const baseAux=current.auxiliary?.before??earlierAux??session.auxiliary;
    const stLocal=Object.keys(fallback.scopes?.local??{}).length>0?fallback.scopes!.local:undefined;
    const stMessage=fallback.message||Object.keys(fallback.scopes?.message??{}).length>0?fallback.scopes!.message:undefined;
    if(stLocal||stMessage||baseAux){
     next.auxiliary={
      version:1,
      local:structuredClone(stLocal??baseAux?.local??{}),
      message:structuredClone(stMessage??baseAux?.message??{}),
      ...(baseAux?.psychology?{psychology:structuredClone(baseAux.psychology)}:{}),
      sources:transcriptSources,
     };
    }
   }
   if(macros){
    next.presetMacros={...structuredClone(macros),sources:transcriptSources,applied:[...(session.presetMacros?.applied??[])]};
   }else if(hasMacrosDomain){
    const earlierMacro=[...messages.slice(0,Math.max(0,index))].reverse().find(m=>!!m.presetMacroReply?.after)?.presetMacroReply?.after;
    const fallbackMacro=current.presetMacroReply?.before??earlierMacro??session.presetMacros;
    if(fallbackMacro){
     next.presetMacros={...structuredClone(fallbackMacro),sources:transcriptSources,applied:[...(session.presetMacros?.applied??[])]};
    }
   }
  }else{
   if(next.auxiliary)next.auxiliary={...next.auxiliary,sources:transcriptSources};
   if(next.presetMacros)next.presetMacros={...next.presetMacros,sources:transcriptSources};
   for(const row of later)updates.push({...row,replyDependencyInvalidated:{messageId:current.id,candidateId,at}});
  }

  next.candidateRecovery=undefined;

  if(globalNext&&!equal(globalNext,global))updates.push(globalNext);
  return updates;
 },{idleSessions:[base.id]});
}
