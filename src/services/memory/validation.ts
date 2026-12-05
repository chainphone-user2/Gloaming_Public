import {assertGroupConfig} from '../../core/group';
import {validateArc} from '../arc/state';
import {validateSpecialMemory} from '../special-memory';
import {validatePresetAdapters,validateDeliveryReceipt} from '../../core/preset-adapters';
import {validateCharacterPresetOverrides} from '../../core/preset-overrides';
import {validateGenerationParameterLayer} from '../../core/generation-parameters';
import {validateMemoryBookOrigin} from './book-provenance';
import {validateClosedSessionWrites} from '../session-policy';
import {validateStateBase} from '../state-evidence';
import {validateMacroRecord} from '../string-macro-contract';
import {validateLogicalIdentity,validateReplyIdentity} from '../state-identity';
import type {RecordEntity,MemoryRecord} from '../../core/models';
import {validateMemoryGraph,memoryGraph,projectMemory,messageSources} from './frame';
import {pinnedRecords} from './pinned';
import {canWrite,canRecall} from './policy';
const fail=(name:string):never=>{throw Error('记忆资料校验失败：'+name);};
const integer=(v:unknown,min=0)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min;
function position(v:any){if(!v||typeof v.sessionId!=='string'||!integer(v.storySequence)||v.mainlineEpoch!==undefined&&!integer(v.mainlineEpoch))fail('来源位置');}
function source(v:any,full:boolean){position(v);validateLogicalIdentity(v);if(typeof v.id!=='string'||typeof v.revision!=='string'||!integer(v.variant))fail('来源版本');if(full){if(typeof v.text!=='string'||!['user','assistant','system'].includes(v.role)||v.speakerName!==undefined&&v.speakerName!==null&&typeof v.speakerName!=='string')fail('来源正文');}else if(typeof v.contentKey!=='string'||!/^\w{64}$/.test(v.contentKey))fail('来源指纹');}
function memory(m:any,depth=0){
 if(depth>2)fail('嵌套过深');if(!m||m.kind!=='memory'||m.memoryVersion!==2||!['character_canon','theatre_branch'].includes(m.scope)||!['candidate','committed','rejected','archived'].includes(m.status)||!['summary','verbatim'].includes(m.recallMode))fail('记录类型');
 for(const k of ['id','revision','updatedAt','characterId','ownerId','sourceConversationId','text'])if(typeof m[k]!=='string')fail(k);
 if(!m.text.trim()||!Array.isArray(m.sourceSnapshots))fail('正文或来源');m.sourceSnapshots.forEach((s:any)=>source(s,true));
 if(new Set(m.sourceSnapshots.map((s:any)=>s.id)).size!==m.sourceSnapshots.length)fail('重复来源');
 if(!m.sourceSnapshots.length&&!m.effectiveAt)fail('无来源记录必须有明确有效位置');
 if(m.effectiveAt){position(m.effectiveAt);if(!m.sourceSnapshots.length&&(typeof m.manualReason!=='string'||!m.manualReason.trim()))fail('人工原因');}
 if(m.recallMode==='verbatim'&&!m.sourceSnapshots.length)fail('原文来源为空');
 if(m.extraction){if(m.extraction.version!==2||!['manual','auto'].includes(m.extraction.trigger)||typeof m.extraction.batchId!=='string'||typeof m.extraction.model!=='string'||!Array.isArray(m.extraction.inputs)||!m.extraction.inputs.length)fail('提炼');m.extraction.inputs.forEach((s:any)=>{source(s,false);if(s.sessionId!==m.sourceConversationId)fail('批量提炼限单一来源会话');});}
 if(m.sourceSnapshots.some((s:any)=>s.sessionId!==m.sourceConversationId))fail('来源会话');
 if(m.sourceReview){if(typeof m.sourceReview.reviewedAt!=='string'||!Array.isArray(m.sourceReview.sources))fail('复核');m.sourceReview.sources.forEach((s:any)=>source(s,false));}
 if(m.migration){const v=m.migration;if(v.version!==1||!['verified-sources','manual-draft'].includes(v.decision)||['sourceFingerprint','sourceId','reason','choiceFingerprint'].some(k=>typeof v[k]!=='string'||!v[k]))fail('迁移审核来源');if(v.sourceScope!==undefined&&typeof v.sourceScope!=='string'||v.originalConversationId!==undefined&&typeof v.originalConversationId!=='string')fail('迁移原归属');}
 if(m.extractionInputs!==undefined||m.reviewedSources!==undefined)fail('禁止持久化展开投影');
 if(m.audit){if(depth||!Array.isArray(m.audit)||m.audit.length>500)fail('审计');for(const a of m.audit){if(!a||typeof a.id!=='string'||typeof a.at!=='string'||typeof a.action!=='string'||typeof a.actorSessionId!=='string')fail('审计身份');if(a.before)memory(a.before,depth+1);memory(a.after,depth+1);}}
}
export function validateMemoryRecord(record:RecordEntity){
 const r=record as any;validateMacroRecord(record);validateMemoryBookOrigin(record);
 if(record.kind==='message'){validateReplyIdentity(record);validateSpecialMemory(record);}if(record.kind==='session'){validateStateBase(record);validateArc(record.arc);if(record.arc?.events.some(event=>event.sources.some(source=>source.characterId!==record.characterId||source.sessionId!==record.id)))fail('成长证据归属');}
 if(r.kind==='memory')memory(r);
 if((r.kind==='character'||r.kind==='session')&&r.generationParameters!==undefined)validateGenerationParameterLayer(r.generationParameters);
 if(r.kind==='message'&&(r.sourceData as any)?.nativeDeliveryReports!==undefined){const reports=(r.sourceData as any).nativeDeliveryReports;if(r.role!=='assistant'||!Array.isArray(reports)||reports.length>64||JSON.stringify(reports).length>8000000)fail('正文传输记录');for(const row of reports){validateDeliveryReceipt(row);if(typeof row.contentVersion!=='string'||typeof row.generationId!=='string')fail('正文传输来源');}}
 if(r.kind==='character'&&r.adapters!==undefined)validatePresetAdapters(r.adapters);
 if(r.kind==='character'&&r.presetOverrides!==undefined)validateCharacterPresetOverrides(r.presetOverrides);
 if(r.kind==='character'){if(r.mainSessionId!==undefined&&typeof r.mainSessionId!=='string'||r.mainlineEpoch!==undefined&&!integer(r.mainlineEpoch))fail('人物主线');}
 if(r.kind==='message'&&(r.storySequence!==undefined&&!integer(r.storySequence,1)||r.memoryVariant!==undefined&&!integer(r.memoryVariant)))fail('消息位置');
 if(r.kind==='summary'&&r.memorySources!==undefined){if(!Array.isArray(r.memorySources)||!r.memorySources.length)fail('摘要来源版本');r.memorySources.forEach((s:any)=>source(s,true));}
 if(r.kind==='summary'&&r.summaryRole!==undefined&&!['segment','overview'].includes(r.summaryRole))fail('摘要角色');
 if(r.kind!=='session')return;
 if(r.isGroup||r.groupConfig!==undefined)assertGroupConfig(r.groupConfig);
 if(r.lifecycle){if(r.lifecycle.version!==1||!Array.isArray(r.lifecycle.transitions)||r.lifecycle.transitions.length>128||r.lifecycle.transitions.some((t:any)=>!t||typeof t.id!=='string'||typeof t.reason!=='string'||typeof t.at!=='string'||typeof t.sourceRevision!=='string'||!['end','archive','reopen'].includes(t.action)||!['active','ended','archived'].includes(t.from)||!['active','ended','archived'].includes(t.to)))fail('生命周期审计');}
 if(r.conversationType!==undefined&&!['main','theatre'].includes(r.conversationType))fail('会话类型');
 if(r.branchState!==undefined&&!['active','ended','archived'].includes(r.branchState))fail('会话生命周期');
 if(r.conversationType==='main'&&(r.branchOf||r.branchAt||r.memoryReadMode!==undefined||r.memorySnapshot!==undefined||!integer(r.mainlineEpoch)))fail('主线残留剧场字段');
 if(r.memoryReadMode!==undefined&&r.memoryReadMode!=='snapshot')fail('禁止实时底本');
 if(r.autoMemory!==undefined&&typeof r.autoMemory!=='boolean'||r.memoryEvery!==undefined&&(!integer(r.memoryEvery,1)||r.memoryEvery>500))fail('自动提炼设置');
 for(const k of ['summaryLength','overviewLength'])if(r[k]!==undefined){const value=r[k];if(!value||!['short','standard','detailed','custom'].includes(value.mode)||value.characters!==undefined&&(!integer(value.characters,80)||value.characters>12000)||value.mode==='custom'&&!integer(value.characters,80))fail(k);}
 if(r.conversationType==='theatre'&&(!r.memorySnapshot||r.memoryReadMode!=='snapshot'||r.mainlineEpoch!==undefined))fail('剧场底本');
 if(r.memorySnapshot){const s=r.memorySnapshot;if(s.version!==2||!['ready','needs-recovery'].includes(s.state)||!Number.isFinite(s.capturedAt)||!Array.isArray(s.memories))fail('底本结构');if(s.base){position(s.base);validateLogicalIdentity(s.base);if(typeof s.base.sessionRevision!=='string'||s.base.storySequence>0&&typeof s.base.atMessageId!=='string')fail('底本截止点');}if(!s.base&&s.memories.length)fail('空底本');for(const m of s.memories)memory(m);if(s.episodes!==undefined){if(!Array.isArray(s.episodes)||!s.base&&s.episodes.length)fail('经历底本');for(const e of s.episodes){if(!e||typeof e.id!=='string'||typeof e.revision!=='string'||typeof e.sessionId!=='string'||typeof e.text!=='string'||!['message','summary'].includes(e.type)||!Array.isArray(e.sources)||!e.sources.length)fail('经历快照');e.sources.forEach((p:any)=>{source(p,true);if(p.sessionId!==e.sessionId)fail('经历来源会话');});}}}
}
function validateMemoryRecordsOnly(records:RecordEntity[]){const byId=new Map(records.map(r=>[r.id,r]));for(const r of records){validateMemoryRecord(r);if(r.kind==='memory'){const origin=byId.get(r.sourceConversationId),actor=byId.get(r.characterId);if(actor?.kind!=='character')fail('记忆人物不存在');if(r.scope==='character_canon'&&r.ownerId!==r.characterId||r.scope==='theatre_branch'&&r.ownerId!==r.sourceConversationId)fail('记忆归属');if(origin&&(origin.kind!=='session'||origin.characterId!==r.characterId||r.scope==='character_canon'&&origin.conversationType!=='main'||r.scope==='theatre_branch'&&origin.conversationType!=='theatre'))fail('记忆来源类型');}}}
export function validateMemoryState(records:RecordEntity[]){validateMemoryRecordsOnly(records);if(records.some(r=>r.kind==='memory'||r.kind==='session'&&r.conversationType))validateMemoryGraph(records);}
/** Local memory edits use the host origin, not model-supplied owner fields. Imports validate the graph separately. */
export function validateMemoryChanges(before:RecordEntity[],after:RecordEntity[],values:RecordEntity[]){
 validateClosedSessionWrites(before,after,values);validateMemoryRecordsOnly(after);const hasMemoryOrTypedSession=after.some(r=>r.kind==='memory'||r.kind==='session'&&r.conversationType),needsGraph=hasMemoryOrTypedSession||values.some(r=>r.kind==='memory'&&!r.deletedAt),sources=needsGraph?messageSources(after):[],sourceMap=needsGraph?new Map(sources.map(s=>[s.id,s])):undefined,graph=needsGraph?memoryGraph(after,undefined,sources):undefined,afterById=new Map(after.map(r=>[r.id,r])),beforeById=new Map(before.map(r=>[r.id,r]));if(graph&&hasMemoryOrTypedSession)validateMemoryGraph(after,graph);
 for(const r of values)if((r.kind==='message'||r.kind==='summary')&&!r.deletedAt){const s=afterById.get(r.sessionId);if(s?.kind==='session'&&s.conversationType&&(s.branchState??'active')!=='active')fail('已结束或归档的会话只读');}
 for(const s of values)if(s.kind==='session'&&s.memorySnapshot?.state==='ready'){const old=beforeById.get(s.id);if(old?.kind!=='session'||JSON.stringify(old.memorySnapshot)!==JSON.stringify(s.memorySnapshot)){const scoped=pinnedRecords(after,s.id),sessionSources=messageSources(scoped),sessionSourceMap=new Map(sessionSources.map(p=>[p.id,p])),sessionGraph=memoryGraph(scoped,undefined,sessionSources);for(const m of s.memorySnapshot.memories)if(!canRecall(sessionGraph,s.id,projectMemory(m,sessionSources,sessionSourceMap)).allowed)fail('新底本包含越权或超出截止点的记忆');}}
 for(const m of values)if(m.kind==='memory'&&!m.deletedAt){const writer=graph!.sessions.find(s=>s.id===(m.audit?.at(-1)?.actorSessionId??m.sourceConversationId));if(!writer||writer.deleted||writer.branchState!=='active'||writer.psychologyPending)fail('会话只读或心理状态待恢复');const old=beforeById.get(m.id);if(old?.kind==='memory'&&(m.status==='archived'||m.status==='rejected')&&old.ownerId===m.ownerId&&old.characterId===m.characterId)continue;const decision=canWrite(graph!,m.audit?.at(-1)?.actorSessionId??m.sourceConversationId,projectMemory(m,sources,sourceMap));if(!decision.allowed)fail(decision.reason);}
}
