import {entityParentRefs} from '../core/entity-references';
import {mergeArcSyncRecords} from './arc/compatibility';
import type {RecordEntity} from '../core/models';
import type {AutoEvent} from './auto-sync-types';

export interface DependencyIssue {entityId:string;kind:string;parentId:string;parentKind:RecordEntity['kind'];reason:'missing'|'deleted'|'kind'}
export interface DependencyConflict {at:string;issues:DependencyIssue[];pending:AutoEvent[];expectedRevisions:Record<string,string>;recoveryRequested?:boolean}
export const dependencyConflictKey='autoSyncDependencyConflict';
export class SyncDependencyError extends Error {constructor(){super('同步存在父子关联冲突，资料已暂存，正式记录与本轮游标未提交');}}

// Shared parent fields; the existing sync-only main-session link and deletion policy remain unchanged.
export function syncParentRefs(record:RecordEntity):Array<[string,RecordEntity['kind']]>{return entityParentRefs(record,'sync');}
export function dependencyIssues(records:RecordEntity[]):DependencyIssue[]{const byId=new Map(records.map(record=>[record.id,record])),issues:DependencyIssue[]=[];for(const record of records)for(const [id,kind] of syncParentRefs(record)){const parent=byId.get(id);if(!parent||parent.kind!==kind||parent.deletedAt&&!(record.kind==='memory'&&kind==='character'||record.kind==='character'&&kind==='session'&&parent.kind==='session'&&parent.characterId===record.id&&parent.conversationType==='main'))issues.push({entityId:record.id,kind:record.kind,parentId:id,parentKind:kind,reason:!parent?'missing':parent.kind!==kind?'kind':'deleted'});}return issues;}
export function mergePending(staged:AutoEvent[],incoming:AutoEvent[]){const map=new Map<string,AutoEvent>();for(const event of [...staged,...incoming]){const old=map.get(event.change.entityId);if(!old||old.sequence<event.sequence)map.set(event.change.entityId,event);}return map;}
export function mergedSyncRecords(current:RecordEntity[],pending:Iterable<AutoEvent>){return mergeArcSyncRecords(current, Array.from(pending, event => event.change.record));}

// A user-triggered recovery creates ordinary local revisions. Nothing is resurrected silently.
export function dependencyRecovery(current:RecordEntity[],report:DependencyConflict):RecordEntity[]{
 const graph=mergedSyncRecords(current,report.pending),byId=new Map(graph.map(record=>[record.id,record])),local=new Map(current.map(record=>[record.id,record])),restored=new Map<string,RecordEntity>();
 const restore=(id:string,kind:RecordEntity['kind'])=>{if(restored.has(id))return;const candidate=byId.get(id),old=local.get(id);if(!candidate||candidate.kind!==kind)throw Error('缺少可恢复的父级资料，请先从有完整资料的设备或备份补齐');if((old?.revision)!==report.expectedRevisions[id])throw Error('父级资料已变化，请重新检查同步后再恢复');const value={...candidate,deletedAt:null,revision:old?.revision??candidate.revision} as RecordEntity;restored.set(id,value);for(const [parentId,parentKind] of syncParentRefs(value)){const parent=byId.get(parentId);if(!parent||parent.deletedAt||parent.kind!==parentKind)restore(parentId,parentKind);}};
 for(const issue of dependencyIssues(graph))restore(issue.parentId,issue.parentKind);
 if(!restored.size)throw Error('关联状态已变化，请先重新执行同步检查');
 const result=[...restored.values()],after=new Map(graph.map(record=>[record.id,record]));for(const value of result)after.set(value.id,value);if(dependencyIssues([...after.values()]).length)throw Error('父级资料未能完整恢复，未写入任何修改');return result;
}
