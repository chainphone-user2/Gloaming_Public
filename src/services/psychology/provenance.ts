import type {AuxiliaryState} from '../../core/auxiliary';
import type {Session,RecordEntity,Message} from '../../core/models';
import {sourceOf,validSources} from '../auxiliary/state';
import {stateSourceRecords,stateTranscript} from '../state-evidence';
import {fingerprint,validateConfig,isInitialization} from './data';
import {candidateVariant,isChainDigestSource} from '../state-identity';

export const psychologyProvenanceLimit=6000;
const hostFrames=new WeakSet<object>();
export const isHostPsychologyProvenance=(value:unknown)=>!!value&&typeof value==='object'&&hostFrames.has(value);
function freezeFrame<T>(value:T):T{if(value&&typeof value==='object'){for(const child of Object.values(value))freezeFrame(child);Object.freeze(value);}return value;}
/** Same immutable request read-frame as templates. Never reads current time or runs source strings. */
export function psychologyProvenance(state:AuxiliaryState,session:Session,records:RecordEntity[]){
 const config=validateConfig(session.psychology),metadata=state.psychology;if(!metadata?.initialized)throw Error('心理状态尚未初始化，未注入来源');
 if(!validSources(state.sources,records,session.id))throw Error('心理来源已缺失或变化，未注入状态；请核对基线');
 const pool=stateSourceRecords(records,session.id),messages=state.sources.length===1&&isChainDigestSource(state.sources[0])?stateTranscript(records,session.id).slice(0,state.sources[0].variant).map(m=>({source:sourceOf(m),message:m})):state.sources.map(s=>({source:s,message:pool.find((r):r is Message=>r.kind==='message'&&r.id===s.id)}));
 const initialization=metadata.initialization.map(s=>{
  const live=records.find(r=>r.id===s.sourceId&&!r.deletedAt),retained=typeof s.content==='string'&&fingerprint(s.content)===s.fingerprint;
  const configMatch=s.sourceId==='config'&&fingerprint(JSON.stringify(config.initial))===s.fingerprint;
  return {type:s.sourceType??(s.sourceId==='config'?'config':'legacy-unknown'),id:s.sourceId,name:(isInitialization(s.name)?s.name.slice(s.name.indexOf(']')+1).trim():s.name).slice(0,80),revision:s.revision??null,fingerprint:s.fingerprint,availability:retained?'retained-snapshot':configMatch?'matching-config':live?.kind==='worldEntry'&&fingerprint(live.content)===s.fingerprint?'matching-source':'original-snapshot-unavailable'};
 });
 const dependencies=messages.map(({source,message})=>({id:source.id,candidateId:source.candidateId??null,contentVersion:source.contentVersion??null,variant:source.variant,revision:message?.revision??null,recordedOriginId:typeof (message?.sourceData as any)?.memoryOriginId==='string'?(message!.sourceData as any).memoryOriginId:null,storage:records.some(r=>r.id===source.id)?'record':'frozen-evidence'}));
 const reports=messages.flatMap(({source,message})=>{const r=message?.psychologyReport;if(!r)return [];const current=r.bodyFingerprint===fingerprint(message!.text)&&r.variant===candidateVariant(message!);const counts={accepted:0,proposed:0,rejected:0};for(const c of r.changes)counts[c.status]++;
  return [{messageId:source.id,candidateId:source.candidateId??null,contentVersion:source.contentVersion??null,generationId:r.generationId,ruleVersion:r.ruleVersion,ruleFingerprint:r.ruleFingerprint??null,status:current?r.status:'expired',counts:current?counts:null,nature:'原始规则判定；拒绝、待审和失效项不是当前确认事实'}];});
 const manual=state.baselineId?{id:state.baselineId,owner:state.baselineOwner??'legacy-unknown',reason:(state.reason??'').slice(0,240),nature:state.baselineOwner==='psychology'?'心理面板明确确认的人工基线':state.baselineOwner==='auxiliary'?'辅助变量基线；心理值仅沿用，不表示心理人工确认':'旧人工基线，未记录领域归属'}:null;
 const known=initialization.some(s=>s.availability!=='original-snapshot-unavailable')||reports.some(r=>r.status!=='expired')||manual?.owner==='psychology';
 if(!known)throw Error('心理初始化原始来源不可核验，未注入状态；请确认人工基线或重新初始化');
 const frozenBase=session.stateBase?{source:{sessionId:session.stateBase.source.sessionId,revision:session.stateBase.source.revision,atMessageId:session.stateBase.source.atMessageId,candidateId:session.stateBase.source.candidateId,contentVersion:session.stateBase.source.contentVersion},capturedAt:session.stateBase.capturedAt,captureState:session.stateBase.state}:null;
 const allFingerprint=fingerprint(JSON.stringify({frozenBase,initialization,dependencies,reports,manual}));
 let count=8;
 while(count>=0){const result={version:1,sessionId:session.id,frozenBase,stateFingerprint:fingerprint(JSON.stringify(state.message.stat_data)),nature:manual?.owner==='psychology'?'心理人工基线及其后规则校验状态':'宿主规则校验状态；不表示心理人工逐项确认',currentRule:{version:config.ruleVersion,fingerprint:fingerprint(JSON.stringify(config))},stateRule:{version:metadata.ruleVersion,fingerprint:metadata.ruleFingerprint??null},initialization:initialization.slice(0,count),dependencySources:dependencies.slice(-count||dependencies.length),evaluations:reports.slice(-Math.min(count,4)||reports.length),manual,proposals:{count:metadata.proposals.length,nature:'待人工审核，不属于当前确认状态',items:metadata.proposals.slice(0,Math.min(count,4)).map(p=>({id:p.id,path:p.operation.path}))},omitted:{initialization:Math.max(0,initialization.length-count),dependencies:Math.max(0,dependencies.length-count),evaluations:Math.max(0,reports.length-Math.min(count,4)),proposals:Math.max(0,metadata.proposals.length-Math.min(count,4))},allSourcesFingerprint:allFingerprint};
  const text=JSON.stringify(result);if(text.length<=psychologyProvenanceLimit){freezeFrame(result);hostFrames.add(result);return result;}count--;
 }
 throw Error('心理来源标识超过6000字符预算，未截断或伪造来源，请缩小来源标识');
}
export type PsychologyProvenance=ReturnType<typeof psychologyProvenance>;
