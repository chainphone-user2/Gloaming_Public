import {stateTranscript} from './state-evidence';
import {clearRecovery} from './state-recovery';
import {hasValidCandidate,confirmCandidateIdentity,isChainDigestSource} from './state-identity';
import {newId} from '../core/id';
import {validateStringMacros} from './string-macro-contract';
import type {Repository} from '../data/repository';
import {stamp,type RecordEntity,type Message} from '../core/models';
import type {StringMacroState} from '../core/string-macros';
import type {MacroVariables} from './preset-macros';
import {globalState,globalVariableId,validSources,chainDigestSourcesFromMessages,sameSourceRange,anchorSourceOf} from './auxiliary/state';
import {sessionMessages} from './continuity';
export type SavedVariables=StringMacroState;
export interface MacroSnapshot {key:string;revision:string|undefined;value:SavedVariables;input?:SavedVariables;sources?:import('../core/auxiliary').VariableSource[];storage?:{id:string;legacy?:{key:string;revision:string|undefined}}}
export interface MacroChanges {local:MacroSnapshot;global:MacroSnapshot;nextLocal:MacroVariables;nextGlobal:MacroVariables}
export interface MacroFrame {signature:string;seed:string;now:number;memorySearch?:{readKey:string;semantic:{items:import('./rag').IndexSource[];warnings:string[]};rerankCache:[string,{index:number;relevance_score:number}[]][]}}
const blank=():SavedVariables=>({variables:{},applied:[]});
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const stripMacroApplied=(s:SavedVariables):SavedVariables=>({...structuredClone(s),applied:[]});
function owner(records:RecordEntity[],scope:string){const project=scope.startsWith('writing:');return records.find(r=>r.id===(project?scope.slice(8):scope)&&r.kind===(project?'project':'session')&&!r.deletedAt);}
export async function loadMacroState(repository:Repository,sessionId:string,generationType='normal',allowRecovery=false,recordFrame?:RecordEntity[]){
 const records=recordFrame??await repository.list(),localOwner=owner(records,sessionId),global=globalState(records);
 if(!allowRecovery&&localOwner?.kind==='session'&&(localOwner.sourceData as any)?.presetMacroRecovery)throw Error('分支ST宏状态待恢复，请核对局部宏基线');
 const read=async(key:string,record:typeof localOwner,recordId?:string):Promise<MacroSnapshot>=>{
  const saved=record&&'presetMacros'in record?record.presetMacros:undefined;
  if(saved){validateStringMacros(saved);return {key,revision:record!.revision,value:structuredClone(saved),storage:{id:record!.id}};}
  const state=await repository.settingState<SavedVariables>(key),value=state.value??blank();validateStringMacros(value);
  return {key,revision:recordId?record?.revision:state.revision,value:structuredClone(value),storage:recordId?{id:recordId,legacy:{key,revision:state.revision}}:undefined};
 };
 const [local,shared]=await Promise.all([read('presetMacroLocal:'+sessionId,localOwner,localOwner?.id),read('presetMacroGlobal',global,globalVariableId)]);
 const messages=localOwner?.kind==='session'?sessionMessages(records.filter((r):r is Message=>r.kind==='message'&&!r.contextExcluded),sessionId):[];
 if(localOwner?.kind==='session'){const transcript=stateTranscript(records,sessionId);if(transcript.every(hasValidCandidate))local.sources=chainDigestSourcesFromMessages(transcript);}
 const target=generationType==='regenerate'&&messages.at(-1)?.role==='assistant'?messages.at(-1):undefined,snapshot=target?.presetMacroReply;
 if(target){
  const transcript=localOwner?.kind==='session'?stateTranscript(records,sessionId):[];
  const targetIdx=transcript.findIndex(m=>m.id===target.id);
  const earlier=targetIdx>=0?transcript.slice(0,targetIdx):transcript;
  const earlierAfter=[...earlier].reverse().find(m=>!!m.presetMacroReply?.after)?.presetMacroReply?.after;
  const siblingBefore=target.replyCandidates?.find(c=>!!c.presetMacroReply?.before)?.presetMacroReply?.before;
  const preTurnMacro=snapshot?.before??siblingBefore??earlierAfter;
  if(preTurnMacro){
   const transcriptWithoutTarget=transcript.filter(m=>m.id!==target.id);
   local.input={...structuredClone(preTurnMacro),sources:transcriptWithoutTarget.every(hasValidCandidate)?chainDigestSourcesFromMessages(transcriptWithoutTarget):preTurnMacro.sources};
   if(snapshot&&!equal(snapshot.globalBefore.variables,snapshot.globalAfter.variables)){
    if(!equal(shared.value.variables,snapshot.globalAfter.variables)||shared.value.baselineId!==snapshot.globalAfter.baselineId)throw Error('重生成涉及的全局宏已在其他会话变化，拒绝回滚');
    shared.input=structuredClone({...snapshot.globalBefore,applied:shared.value.applied});
   }
  }
 }
 const source=local.input??local.value;
 if(!allowRecovery&&localOwner?.kind==='session'&&source.sources&&!validSources(source.sources,records,sessionId)){
  if(Object.keys(source.variables).length===0){
   source.sources=undefined;
   if(local.value===source||!local.input)local.value.sources=undefined;
  }else{
   throw Error('预设宏来源消息已变化，请核对ST宏基线后再发送');
  }
 }
 return {local,global:shared};
}
export function macroMeta(changes:MacroChanges|undefined){
 const guards:{key:string;revision:string|undefined}[]=[],writes:Record<string,unknown>={};
 if(changes)for(const s of [changes.local,changes.global])if(s.storage?.legacy)guards.push(s.storage.legacy);else if(!s.storage)guards.push({key:s.key,revision:s.revision});
 return {guards,writes};
}
/** Compose with reply/auxiliary writes inside Repository.command; all guards use pre-transaction records. */
export function macroWrites(records:RecordEntity[],changes:MacroChanges|undefined,generationId:string,updates:RecordEntity[]=[],meta=macroMeta(changes),message?:Message,mode='new'):RecordEntity[]{
 if(!changes)return updates;
 const snapshots=[changes.local,changes.global],applied=snapshots.map(s=>{const r=s.storage?records.find(r=>r.id===s.storage!.id):undefined;return r&&'presetMacros'in r?r.presetMacros?.applied.includes(generationId):s.value.applied.includes(generationId);});
 if(applied.every(Boolean))return updates;
 if(changes.local.sources){const scope=changes.local.key.slice('presetMacroLocal:'.length),messages=stateTranscript(records,scope);if(!validSources(changes.local.sources,records,scope)||!sameSourceRange(changes.local.sources,messages))throw Error('预设宏来源消息在生成期间变化，回复与状态均未提交');}
 if(changes.local.storage&&records.some(r=>r.kind==='session'&&r.id===changes.local.storage!.id)&&records.some(r=>r.kind==='message'&&r.sessionId===changes.local.storage!.id&&!r.deletedAt&&!r.contextExcluded&&!hasValidCandidate(r)))throw Error('宏来源消息候选编号无效，回复与状态未提交');
 const result=new Map(updates.map(r=>[r.id,r]));
 for(const [index,[snapshot,next]] of ([[changes.local,changes.nextLocal],[changes.global,changes.nextGlobal]] as const).entries()){
  validateStringMacros(snapshot.value);validateStringMacros({variables:next,applied:[]});
  if(applied[index])throw Error('宏状态仅部分提交，需核对恢复；拒绝重复应用');
  const original=snapshot.storage?records.find(r=>r.id===snapshot.storage!.id):undefined;
  if(snapshot.storage&&(original?.revision!==snapshot.revision||original?.deletedAt))throw Error('预设宏变量已在其它请求中变化，本次回复与状态未提交');
  const nextState:SavedVariables={baselineId:snapshot.value.baselineId,reason:snapshot.value.reason,variables:{...next},applied:[...snapshot.value.applied.filter(id=>id!==generationId),generationId].slice(-128)};
  if(index===0&&message){const scope=snapshot.key.slice('presetMacroLocal:'.length),transcript=stateTranscript(records,scope);nextState.sources=chainDigestSourcesFromMessages([...transcript.filter(m=>m.id!==message.id),message]);}
  else if(index===0&&snapshot.value.sources)nextState.sources=structuredClone(snapshot.value.sources);
  if(!snapshot.storage){meta.writes[snapshot.key]=nextState;continue;}
  let target=result.get(snapshot.storage.id)??original;
  if(!target&&index===1)target={...stamp('auxiliaryState'),id:globalVariableId,kind:'auxiliaryState',variables:{}};
  if(!target||!['session','project','auxiliaryState'].includes(target.kind))throw Error('宏状态归属不存在');
  result.set(target.id,{...target,presetMacros:nextState} as RecordEntity);
 }
 if(message){const target=result.get(message.id)??message;if(target.kind!=='message')throw Error('宏消息身份冲突');
  const manual=!!changes.local.value.baselineId&&changes.local.value.baselineId!==message.presetMacroReply?.after.baselineId;
  const prior=mode==='regenerate'?(changes.local.input??changes.local.value):mode==='continue'&&!manual?message.presetMacroReply?.before??changes.local.input??changes.local.value:changes.local.input??changes.local.value;
  const priorSources=prior.sources?(prior.sources.length===1&&isChainDigestSource(prior.sources[0])?(()=>{const tr=stateTranscript(records,message.sessionId),idx=tr.findIndex(m=>m.id===message.id);return idx>=0&&prior.sources![0].variant>idx?chainDigestSourcesFromMessages(tr.slice(0,prior.sources![0].variant).filter(m=>m.id!==message.id)):structuredClone(prior.sources);})():prior.sources.filter(s=>s.id!==message.id)):undefined;
  const before={...prior,sources:priorSources};
  const globalBefore=mode==='regenerate'?(changes.global.input??changes.global.value):mode==='continue'&&!manual?message.presetMacroReply?.globalBefore??changes.global.input??changes.global.value:changes.global.input??changes.global.value;
  const localResult=changes.local.storage?result.get(changes.local.storage.id):undefined,globalResult=result.get(globalVariableId);
  const after=localResult&&'presetMacros'in localResult?localResult.presetMacros:meta.writes[changes.local.key] as SavedVariables;
  const globalAfter=globalResult&&'presetMacros'in globalResult?globalResult.presetMacros:meta.writes[changes.global.key] as SavedVariables;
  if(!after||!globalAfter)throw Error('宏状态提交计划不完整');
  result.set(message.id,{...target,presetMacroReply:{version:1,generationId,before:stripMacroApplied(before),after:stripMacroApplied(after),globalBefore:stripMacroApplied(globalBefore),globalAfter:stripMacroApplied(globalAfter)}});
 }
 return [...result.values()];
}
export async function commitMacroChanges(repository:Repository,changes:MacroChanges|undefined,generationId:string){
 if(!changes)return;const meta=macroMeta(changes);
 // Compatibility callers may replay after the atomic reply commit. Do not recheck obsolete legacy guards in that case.
 const current=await loadMacroState(repository,changes.local.key.slice('presetMacroLocal:'.length));
 if(current.local.value.applied.includes(generationId)&&current.global.value.applied.includes(generationId))return;
 await repository.command(records=>macroWrites(records,changes,generationId,[],meta),meta);
}

/** Read-only export projection includes unmigrated legacy meta without mutating the user's database. */
export async function exportMacroRecords(repository:Repository,records:RecordEntity[]){
 const output=structuredClone(records);
 for(const r of output)if((r.kind==='session'||r.kind==='project')&&!r.presetMacros){const value=await repository.setting<SavedVariables>('presetMacroLocal:'+(r.kind==='project'?'writing:':'')+r.id);if(value){validateStringMacros(value);r.presetMacros=structuredClone(value);}}
 let global=output.find(r=>r.id===globalVariableId&&r.kind==='auxiliaryState');
 if(!global||!('presetMacros'in global)||!global.presetMacros){const value=await repository.setting<SavedVariables>('presetMacroGlobal');if(value){validateStringMacros(value);if(!global){global={...stamp('auxiliaryState'),id:globalVariableId,kind:'auxiliaryState',variables:{}};output.push(global);}if(global.kind==='auxiliaryState')global.presetMacros=structuredClone(value);}}
 return output;
}

export async function saveStringMacroBaseline(repository:Repository,scope:string,snapshot:{local:MacroSnapshot;global:MacroSnapshot},local:Record<string,string>,global:Record<string,string>,reason:string){
 if(!reason.trim()||reason.length>2000)throw Error('请填写有效的宏基线修改原因（最多2000字符）');
 const changes:MacroChanges={...snapshot,nextLocal:local,nextGlobal:global},meta=macroMeta(changes),id=newId();
 await repository.command(records=>{
  const current=owner(records,scope);if(current?.kind!=='session')throw Error('宏基线目标会话不存在');
  const originalMessages=sessionMessages(records.filter((r):r is Message=>r.kind==='message'&&!r.contextExcluded),scope),messages=originalMessages.map(confirmCandidateIdentity),identityUpdates=messages.filter((m,i)=>m!==originalMessages[i]),normalized=new Map(records.map(r=>[r.id,r]));identityUpdates.forEach(m=>normalized.set(m.id,m));
  const writes=macroWrites([...normalized.values()],changes,'manual:'+id,identityUpdates,meta),target=writes.find(r=>r.id===current.id);
  if(target?.kind!=='session'||!target.presetMacros)throw Error('宏基线计划无效');
  target.candidateRecovery=clearRecovery(current,'macros');
  target.presetMacros={...target.presetMacros,sources:chainDigestSourcesFromMessages(stateTranscript([...normalized.values()],scope)),baselineId:id,reason:reason.trim()};
  const history=Array.isArray((current.sourceData as any)?.presetMacroHistory)?(current.sourceData as any).presetMacroHistory:[];
  target.sourceData={...(current.sourceData as object??{}),presetMacroRecovery:undefined,presetMacroHistory:[...history,{id,at:new Date().toISOString(),reason:reason.trim(),before:current.presetMacros?stripMacroApplied(current.presetMacros):undefined,after:stripMacroApplied(target.presetMacros)}].slice(-32)};
  const anchor=messages.at(-1);if(anchor){const index=writes.findIndex(r=>r.id===anchor.id),updated={...anchor,presetMacroBaseline:{state:stripMacroApplied(target.presetMacros),anchor:anchorSourceOf(anchor)}};if(index>=0)writes[index]=updated;else writes.push(updated);}
  return writes;
 },meta);
}
