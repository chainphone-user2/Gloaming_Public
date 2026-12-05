import type {RecordEntity,Session,MemoryRecord} from '../../core/models';
import type {Repository} from '../../data/repository';
import {makeMemory} from './records';
import {messageSources} from './frame';
export interface MigrationDecision {sourceId:string;state:'ready'|'review-required';reason:string;value?:MemoryRecord}
/** Inspection only. Unknown/promoted/theatre-to-canon legacy records are never adopted silently. */
export function planLegacyMemory(records:RecordEntity[],session:Session,legacy:unknown[]):MigrationDecision[]{return legacy.map((raw:any)=>{
 const reject=(reason:string):MigrationDecision=>({sourceId:typeof raw?.id==='string'?raw.id:'unknown',state:'review-required',reason});
 if(!raw||raw.kind!=='memory'||typeof raw.id!=='string'||typeof raw.text!=='string')return reject('旧记录形态不完整');
 if(!session.conversationType||raw.sourceConversationId!==session.id||raw.characterId!==session.characterId)return reject('需要明确类型及同人物、同来源会话');
 if(raw.status==='promoted'||session.conversationType==='theatre'&&raw.scope!=='theatre_branch'||session.conversationType==='main'&&!['main_conversation','character_canon'].includes(raw.scope))return reject('旧提升或归属不一致，需要人工决定');
 const sources=messageSources(records),ids=raw.sourceMessageIds??raw.sourceSnapshots?.map((s:any)=>s.id);if(!Array.isArray(ids)||!ids.length||ids.some(id=>typeof id!=='string'))return reject('缺少可验证来源，不能猜测历史生效位置');
 if(!Array.isArray(raw.sourceSnapshots)||ids.some(id=>!raw.sourceSnapshots.some((p:any)=>p.id===id&&sources.some(s=>s.id===id&&s.sessionId===session.id&&s.text===p.text&&s.role===p.role))))return reject('旧来源快照缺失或原文变化');
 try{const value=makeMemory(records,session,{text:raw.text,sourceIds:ids,recallMode:raw.recallMode==='verbatim'?'verbatim':'summary',status:'candidate',idempotencyKey:'legacy:'+raw.id});value.restoredFrom=raw.id;return {sourceId:raw.id,state:'ready',reason:'仅转为待审核候选；原旧记录不修改',value};}catch(e){return reject(String(e));}
 });}
export async function applyLegacyMemoryPlan(repository:Repository,expected:Session,legacy:unknown[]){await repository.command(records=>{const s=records.find((r):r is Session=>r.kind==='session'&&r.id===expected.id&&!r.deletedAt);if(!s||s.revision!==expected.revision)throw Error('迁移准备期间会话已变化');const plan=planLegacyMemory(records,s,legacy);if(plan.some(p=>p.state!=='ready'))throw Error('迁移含待人工审查项，整批未写入');return plan.flatMap(p=>p.value&&!records.some(r=>r.kind==='memory'&&r.idempotencyKey===p.value!.idempotencyKey)?[p.value]:[]);});}
