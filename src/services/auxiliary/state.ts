import {remapArc} from '../arc/state';
import {jsonEqual as equal} from '../../core/json-equality';
export {equal};
import {stateTranscript,stateSourceRecords,validateStateBase} from '../state-evidence';
import {assertStateReady,clearRecovery} from '../state-recovery';
import {validateMacroRecord,remapMacroRecord} from '../string-macro-contract';
import {CHAIN_DIGEST_CANDIDATE_ID,CHAIN_DIGEST_SOURCE_ID,candidateVariant,computeSourcesDigest,confirmCandidateIdentity,hasValidCandidate,isChainDigestSource,logicalIdentity,matchesLogicalIdentity,validateLogicalIdentity,validateReplyIdentity} from '../state-identity';
import {newId} from '../../core/id';
import {readTemplateSnapshot} from './read';
import {sessionMessages} from '../continuity';
import {stamp,type AuxiliaryGlobal,type Message,type RecordEntity,type Session} from '../../core/models';
import type {AuxiliaryState,AuxiliaryPlan,VariableSource,Variables} from '../../core/auxiliary';
import type {Repository} from '../../data/repository';
import {variableObject,checkProtected} from './variables';

export const globalVariableId='auxiliary-global-v1';
/** Host-only synchronous policy. Never serialized into an EJS job or checkpoint. */
export type VariablePolicy=(scope:'local'|'message'|'global',before:Readonly<Variables>,after:Readonly<Variables>)=>void;
export const variant=candidateVariant;
export const sourceOf=(m:Message):VariableSource=>({id:m.id,text:'',variant:variant(m),...logicalIdentity(m)});
export function chainDigestSourcesFromMessages(messages:readonly Message[]):VariableSource[]{
 if(!messages.length)return [];
 const items=messages.map(m=>({variant:variant(m),...logicalIdentity(m)}));
 return [{id:CHAIN_DIGEST_SOURCE_ID,text:'',variant:items.length,candidateId:CHAIN_DIGEST_CANDIDATE_ID,contentVersion:computeSourcesDigest(items)}];
}
export function chainDigestSourcesFromEntries(sources:readonly VariableSource[]):VariableSource[]|null{
 if(!sources.length)return [];
 if(sources.length===1&&isChainDigestSource(sources[0]))return [sources[0]];
 for(const s of sources){
  if(!s||typeof s.candidateId!=='string'||!s.candidateId.length||typeof s.contentVersion!=='string'||!/^sha256:[a-f0-9]{64}$/.test(s.contentVersion)||!Number.isSafeInteger(s.variant)||s.variant<0)return null;
 }
 return [{id:CHAIN_DIGEST_SOURCE_ID,text:'',variant:sources.length,candidateId:CHAIN_DIGEST_CANDIDATE_ID,contentVersion:computeSourcesDigest(sources)}];
}
export const anchorSourceOf=(m:Message):VariableSource=>({id:m.id,text:m.text,variant:variant(m),...logicalIdentity(m)});
export const sourceMatches=(s:VariableSource,m:Message)=>hasValidCandidate(m)&&s.id===m.id&&s.variant===variant(m)&&(s.contentVersion!==undefined?matchesLogicalIdentity(s,m):s.text===m.text);
export function validSources(sources:VariableSource[],records:readonly RecordEntity[],sessionId:string){
 if(!sources.length)return true;
 if(sources.length===1&&isChainDigestSource(sources[0])){
  const count=sources[0].variant;
  if(count===0)return true;
  const transcript=stateTranscript(records as RecordEntity[],sessionId);
  if(transcript.length<count)return false;
  const slice=transcript.slice(0,count);
  if(!slice.every(hasValidCandidate))return false;
  return computeSourcesDigest(slice.map(m=>({variant:variant(m),...logicalIdentity(m)})))===sources[0].contentVersion;
 }
 const byId=new Map<string,Message[]>();
 for(const r of stateSourceRecords(records,sessionId)){
  if(r.kind==='message'&&r.sessionId===sessionId&&!r.deletedAt&&!r.contextExcluded){
   const bucket=byId.get(r.id);
   if(bucket)bucket.push(r);
   else byId.set(r.id,[r]);
  }
 }
 return sources.every(s=>{
  const bucket=byId.get(s.id);
  return Boolean(bucket&&bucket.some(r=>sourceMatches(s,r)));
 });
}
export function sameSourceRange(sources:VariableSource[],messages:Message[]){
 if(sources.length===1&&isChainDigestSource(sources[0])){
  if(sources[0].variant!==messages.length)return false;
  if(!messages.every(hasValidCandidate))return false;
  return computeSourcesDigest(messages.map(m=>({variant:variant(m),...logicalIdentity(m)})))===sources[0].contentVersion;
 }
 return sources.length===messages.length&&sources.every((s,i)=>sourceMatches(s,messages[i]));
}
export function globalState(records:readonly RecordEntity[]){const r=records.find(r=>r.id===globalVariableId);if(r&&(r.kind!=='auxiliaryState'||r.deletedAt||r.archive))throw Error('全局辅助变量身份冲突，请从变量面板检查');return r as AuxiliaryGlobal|undefined;}
export function beginAuxiliary(session:Session,records:RecordEntity[],fallback:{local?:Variables;message?:Variables},regenerate?:Message):AuxiliaryPlan{
 assertStateReady(session);validateAuxiliaryRecord(session);
 const current=records.find(r=>r.id===session.id);if(current?.kind!=='session'||current.deletedAt||current.revision!==session.revision)throw Error('会话已变化，请刷新后重新预览或发送');
 const global=globalState(records);let globalBefore=variableObject(global?.variables??{});
 let before:AuxiliaryState=session.auxiliary?structuredClone(session.auxiliary):{version:1,local:variableObject(fallback.local??{}),message:variableObject(fallback.message??{}),sources:[]};
 if(regenerate){
  // Regenerate always rewinds to the pre-turn baseline rather than carrying over post-reply or manually anchored states.
  const old=regenerate.auxiliary;
  const transcript=stateTranscript(records,session.id);
  const targetIdx=transcript.findIndex(m=>m.id===regenerate.id);
  const earlier=targetIdx>=0?transcript.slice(0,targetIdx):transcript;
  const earlierAfter=[...earlier].reverse().find(m=>!!m.auxiliary?.after)?.auxiliary?.after;
  const siblingBefore=regenerate.replyCandidates?.find(c=>!!c.auxiliary?.before)?.auxiliary?.before;
  const priorBefore=old?.before??siblingBefore??earlierAfter;
  const transcriptWithoutTarget=transcript.filter(m=>m.id!==regenerate.id);
  const stripTarget=(src:VariableSource[])=>transcriptWithoutTarget.every(hasValidCandidate)
   ?chainDigestSourcesFromMessages(transcriptWithoutTarget)
   :src.filter(source=>source.id!==regenerate.id);
  if(priorBefore){
   before={...structuredClone(priorBefore),sources:stripTarget(priorBefore.sources)};
   if(old&&!equal(old.globalBefore,old.globalAfter)){
    if(!equal(globalBefore,old.globalAfter))throw Error('重生成涉及的全局变量已有其他更新，拒绝覆盖');
    globalBefore=structuredClone(old.globalBefore);
   }
  }else if(before.sources.length){
   before={...before,sources:before.sources.length===1&&isChainDigestSource(before.sources[0])?stripTarget(before.sources):before.sources.filter(source=>source.id!==regenerate.id)};
  }
 }
 if(!validSources(before.sources,records,session.id)){
  const transcript=stateTranscript(records,session.id);
  const activeTranscript=regenerate?transcript.filter(m=>m.id!==regenerate.id):transcript;
  const isEmptyAux=Object.keys(before.local).length===0&&Object.keys(before.message).length===0&&!before.psychology&&!session.psychology?.enabled&&!before.baselineId&&!(session.sourceData as any)?.auxiliaryBranchRecovery;
  if(isEmptyAux&&activeTranscript.every(hasValidCandidate)){
   before={...before,sources:chainDigestSourcesFromMessages(activeTranscript)};
  }else{
   throw Error('来源消息已编辑、删除、排除或切换候选，状态已暂停注入；请在辅助变量或心理面板核对并保存新基线');
  }
 }
 return {version:1,sessionId:session.id,sessionRevision:session.revision,globalRevision:global?.revision??null,before,after:structuredClone(before),globalBefore:variableObject(global?.variables??{}),globalInput:structuredClone(globalBefore),globalAfter:globalBefore,reset:!!regenerate&&!!session.auxiliary,operations:0};
}
function validateState(raw:AuxiliaryState){if(!raw||raw.version!==1||!Array.isArray(raw.sources)||raw.sources.length>50000||raw.sources.some(s=>!s||typeof s.id!=='string'||typeof s.text!=='string'||!Number.isSafeInteger(s.variant)||s.variant<0))throw Error('辅助变量来源格式无效');if(raw.baselineOwner!==undefined&&!['auxiliary','psychology'].includes(raw.baselineOwner))throw Error('人工基线归属无效');raw.sources.forEach(validateLogicalIdentity);variableObject(raw.local);variableObject(raw.message);}
export function validateAuxiliaryRecord(record:RecordEntity){
 validateMacroRecord(record);if(record.kind==='session'){validateStateBase(record);if(record.stateBase){if(record.stateBase.auxiliary)validateState(record.stateBase.auxiliary);if(record.stateBase.presetMacros)validateMacroRecord({...record,stateBase:undefined,presetMacros:record.stateBase.presetMacros});}}
 if(record.kind==='message'&&record.replyCandidates){if(!Array.isArray(record.replyCandidates)||record.replyCandidates.length>4096)throw Error('回复版本集合无效');if(new Set(record.replyCandidates.map(c=>c.identity?.candidateId)).size!==record.replyCandidates.length)throw Error('重复回复版本身份');for(const c of record.replyCandidates){if(!c||c.version!==1||typeof c.text!=='string'||typeof c.capturedAt!=='string'||!['complete','needs-recovery'].includes(c.availability))throw Error('回复版本快照无效');validateLogicalIdentity({candidateId:c.identity?.candidateId,contentVersion:c.contentVersion});validateReplyIdentity({...record,replyIdentity:c.identity});validateAuxiliaryRecord({...record,replyCandidates:undefined,...c,replyIdentity:c.identity} as Message);}}
 if(record.kind==='auxiliaryState')variableObject(record.variables);
 if(record.kind==='session'&&record.auxiliary)validateState(record.auxiliary);
 if(record.kind==='message'&&record.auxiliaryBaseline){const b=record.auxiliaryBaseline;validateState(b.state);if(!b.state.baselineId||typeof b.state.baselineId!=='string'||!b.anchor||typeof b.anchor.id!=='string'||typeof b.anchor.text!=='string'||!Number.isSafeInteger(b.anchor.variant)||b.anchor.variant<0)throw Error('人工变量基线格式无效');validateLogicalIdentity(b.anchor);}
 if(record.kind==='message'&&record.auxiliary){const a=record.auxiliary;if(a.version!==1||typeof a.generationId!=='string')throw Error('辅助消息快照格式无效');if(a.psychologyBoundary&&(typeof a.psychologyBoundary.prefix!=='string'||!Number.isSafeInteger(a.psychologyBoundary.variant)||a.psychologyBoundary.variant<0))throw Error('心理续写基线边界无效');validateState(a.before);validateState(a.after);variableObject(a.globalBefore);variableObject(a.globalAfter);}
}
/** Used inside the SAME Repository.command as the reply. Throws before any writes. */
export function commitAuxiliary(records:RecordEntity[],plan:AuxiliaryPlan|undefined,message:Message,generationId:string,mode='new',policy?:VariablePolicy):RecordEntity[]{
 if(!plan)return [message];
 if(plan.version!==1||plan.sessionId!==message.sessionId)throw Error('辅助变更目标不匹配');
 const session=records.find(r=>r.id===plan.sessionId),global=globalState(records);
 if(session?.kind!=='session'||session.deletedAt||session.revision!==plan.sessionRevision||(global?.revision??null)!==plan.globalRevision)throw Error('辅助变量版本已变化，回复与状态均未提交，草稿保留');
 validateState(plan.before);validateState(plan.after);
 const all=stateTranscript(records,session.id),target=mode==='regenerate'?all.find(m=>m.id===message.id):undefined;
 const fallback=readTemplateSnapshot(session,all,[]);
 const expected=beginAuxiliary(session,records,fallback.scopes??{},target);
 if(!equal(expected.globalInput,plan.globalInput)||!equal(expected.before,plan.before)||!equal(global?.variables??{},plan.globalBefore)||!sameSourceRange(plan.after.sources,all.filter(m=>m.id!==target?.id)))throw Error('辅助计划基线或消息范围已变化，草稿保留');
 
 if(!validSources(plan.before.sources,records,session.id)||!validSources(plan.after.sources,records,session.id))throw Error('生成期间辅助变量来源消息已变化，草稿保留');
 const validate=(scope:'local'|'message'|'global',before:Variables,after:Variables)=>{if(!policy){checkProtected(before,after);return;}const result:unknown=policy(scope,structuredClone(before),structuredClone(after));if(result&&typeof (result as any).then==='function')throw Error('领域变量策略必须同步完成校验');};
 validate('local',plan.before.local,plan.after.local);validate('message',plan.before.message,plan.after.message);validate('global',plan.globalBefore,plan.globalAfter);
 const after:AuxiliaryState={...structuredClone(plan.after),generationId,sources:chainDigestSourcesFromMessages([...all.filter(m=>m.id!==message.id),message])};
 const manualContinuation=mode==='continue'&&message.auxiliaryBaseline&&equal(message.auxiliaryBaseline.state,session.auxiliary);
 const input=mode==='continue'&&!manualContinuation?message.auxiliary?.before??plan.before:plan.before;
 const replyBefore=manualContinuation?{...input,sources:chainDigestSourcesFromMessages(all.filter(m=>m.id!==message.id))}:input;
 const result:RecordEntity[]=[{...message,auxiliaryBaseline:undefined,auxiliary:{version:1,before:structuredClone(replyBefore),after,globalBefore:structuredClone(mode==='continue'&&!manualContinuation?message.auxiliary?.globalBefore??plan.globalInput:plan.globalInput),globalAfter:structuredClone(plan.globalAfter),generationId}},{...session,auxiliary:after}];
 if(!equal(plan.globalBefore,plan.globalAfter))result.push({...global??stamp('auxiliaryState'),id:globalVariableId,kind:'auxiliaryState',variables:variableObject(plan.globalAfter)});
 return result;
}
/** Explicit manual baseline: keeps protected psychology values, guards all state revisions. */
export async function saveVariableBaseline(repository:Repository,session:Session,local:unknown,message:unknown,global:unknown,expectedGlobal:string|null,reason:string,expectedMessages?:{id:string;revision:string}[]){
 if(!reason.trim())throw Error('请填写修改原因');if(reason.length>2000)throw Error('修改原因超过2000字符');
 const l=variableObject(local),m=variableObject(message),g=variableObject(global);
 await repository.command(records=>{
  const current=records.find(r=>r.id===session.id),old=globalState(records);
  if(current?.kind!=='session'||current.deletedAt||current.revision!==session.revision||(old?.revision??null)!==expectedGlobal)throw Error('变量已在其他窗口变化，请重新打开面板');
  if(expectedMessages){const live=sessionMessages(records.filter((r):r is Message=>r.kind==='message'&&!r.contextExcluded),current.id).map(m=>({id:m.id,revision:m.revision}));if(!equal(live,expectedMessages))throw Error('确认期间消息已变化，请重新打开面板核对');}
  const fallback=readTemplateSnapshot(current,sessionMessages(records.filter((r):r is Message=>r.kind==='message'),current.id),[]);
  checkProtected(current.auxiliary?.local??fallback.scopes?.local??{},l);checkProtected(current.auxiliary?.message??fallback.scopes?.message??{},m);checkProtected(old?.variables??{},g);
  // Rebind to the confirmed transcript and anchor at its latest message, never at a future branch point.
  const originalMessages=sessionMessages(records.filter((r):r is Message=>r.kind==='message'&&!r.contextExcluded),current.id),messages=originalMessages.map(confirmCandidateIdentity),identityUpdates=messages.filter((m,i)=>m!==originalMessages[i]),anchor=messages.at(-1);
  const state:AuxiliaryState={...(current.auxiliary?.psychology?{psychology:structuredClone(current.auxiliary.psychology)}:{}),version:1,local:l,message:m,sources:chainDigestSourcesFromMessages(stateTranscript(records.map(r=>messages.find(m=>m.id===r.id)??r),current.id)),reason:reason.trim(),baselineId:newId(),baselineOwner:'auxiliary'};
  const history=Array.isArray((current.sourceData as any)?.auxiliaryHistory)?(current.sourceData as any).auxiliaryHistory:[];
  const updates:RecordEntity[]=[{...current,candidateRecovery:clearRecovery(current,'auxiliary'),auxiliary:state,sourceData:{...(current.sourceData as object??{}),auxiliaryHistory:boundVariableHistory([...history,{at:new Date().toISOString(),reason:reason.trim(),before:current.auxiliary,after:state,globalBefore:old?.variables??{},globalAfter:g}])}}];
  updates.push(...identityUpdates.filter(m=>m.id!==anchor?.id));
  if(anchor)updates.push({...anchor,auxiliaryBaseline:{state:structuredClone(state),anchor:anchorSourceOf(anchor)}});
  if(!equal(old?.variables??{},g))updates.push({...old??stamp('auxiliaryState'),id:globalVariableId,kind:'auxiliaryState',variables:g});return updates;
 });
}
/** Remap all native source identities for restore/import/branch. */
export function remapAuxiliary(record:RecordEntity,mapping:ReadonlyMap<string,string>,markMissing=true){
 if(record.kind==='session')remapArc(record,mapping,markMissing);
 remapMacroRecord(record,mapping);
 if(record.kind==='session'&&record.candidateRecovery)record.candidateRecovery.messageId=mapping.get(record.candidateRecovery.messageId)??'missing:'+record.candidateRecovery.messageId;
 if(record.kind==='message'){if(record.replyDependencyInvalidated)record.replyDependencyInvalidated.messageId=mapping.get(record.replyDependencyInvalidated.messageId)??'missing:'+record.replyDependencyInvalidated.messageId;for(const candidate of record.replyCandidates??[]){const temp={...record,...candidate,auxiliary:candidate.auxiliary,auxiliaryBaseline:candidate.auxiliaryBaseline,presetMacroReply:candidate.presetMacroReply,presetMacroBaseline:candidate.presetMacroBaseline,replyCandidates:undefined} as Message;remapAuxiliary(temp,mapping);candidate.auxiliary=temp.auxiliary;candidate.auxiliaryBaseline=temp.auxiliaryBaseline;candidate.presetMacroReply=temp.presetMacroReply;candidate.presetMacroBaseline=temp.presetMacroBaseline;}}
 const mappedIds=new Set(mapping.values()),mapId=(id:string)=>mapping.get(id)??(mappedIds.has(id)||id.startsWith('missing:')?id:'missing:'+id);
 const mapState=(state:AuxiliaryState|undefined)=>{if(state){state.sources=state.sources.map(s=>isChainDigestSource(s)?s:({...s,id:mapId(s.id)}));if(state.psychology){state.psychology.initialization=state.psychology.initialization.map(source=>({...source,sourceId:mapping.get(source.sourceId)??source.sourceId}));state.psychology.replayReports=state.psychology.replayReports?.map(item=>({...item,messageId:mapping.get(item.messageId)??'missing:'+item.messageId}));}}};
 if(record.kind==='session'){if(record.stateBase){const b=record.stateBase;b.source.sessionId=mapping.get(b.source.sessionId)??b.source.sessionId;if(b.source.atMessageId)b.source.atMessageId=mapping.get(b.source.atMessageId)??b.source.atMessageId;for(const m of b.evidence){const original=m.id;m.id=mapId(m.id);m.restoredFrom??=original;m.sessionId=mapping.get(m.sessionId)??m.sessionId;}mapState(b.auxiliary);if(b.presetMacros){const temp={...record,stateBase:undefined,presetMacros:b.presetMacros};remapMacroRecord(temp,mapping);b.presetMacros=temp.presetMacros;}}mapState(record.auxiliary);if(record.psychology){record.psychology.initialEntryIds=record.psychology.initialEntryIds.map(id=>mapping.get(id)??id);if(record.psychology.schemaConversion?.sources)record.psychology.schemaConversion.sources=record.psychology.schemaConversion.sources.map(source=>({...source,id:mapping.get(source.id)??source.id}));}}
 if(record.kind==='message'&&record.auxiliaryBaseline){mapState(record.auxiliaryBaseline.state);record.auxiliaryBaseline.anchor.id=mapId(record.auxiliaryBaseline.anchor.id);}
 if(record.kind==='message'&&record.auxiliary){mapState(record.auxiliary.before);mapState(record.auxiliary.after);}
}

export const variableHistoryLimits={entries:64,bytes:2*1024*1024} as const;
/** Bound UTF-8 history as a whole; oversized snapshots retain an explicit omission notice. */
export function boundVariableHistory(history:unknown[]):unknown[]{
 const result:unknown[]=[];let bytes=2;
 for(const original of history.slice(-variableHistoryLimits.entries).reverse()){
  let item=original,size=new TextEncoder().encode(JSON.stringify(item)??'null').length;
  if(size>variableHistoryLimits.bytes-2){const raw=original as any;item={at:typeof raw?.at==='string'?raw.at:undefined,reason:typeof raw?.reason==='string'?raw.reason.slice(0,2000):undefined,omittedSnapshots:true,originalBytes:size};size=new TextEncoder().encode(JSON.stringify(item)??'null').length;}
  if(bytes+size+1>variableHistoryLimits.bytes)break;result.unshift(item);bytes+=size+1;
 }return result;
}
