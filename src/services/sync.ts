import {compactRecordSources} from './storage-compaction';
import {mergeArcSyncRecords} from './arc/compatibility';
import type {Change,RecordEntity} from '../core/models';
import {parseSnapshot,type Snapshot} from './snapshot';

export interface SyncChange extends Change {sequence:number;record:RecordEntity}
export interface SyncPackage {format:'narrative-workbench-sync';version:1;sourceDeviceId:string;createdAt:string;scope:{parts:string[]};fromSequence:number;toSequence:number;changes:SyncChange[];acknowledgements?:Record<string,number>}
export interface SyncConflict {entityId:string;kind:string;localRevision:string|null;remoteRevision:string;remoteParentRevision:string|null;reason:'revision'|'delete'|'invalid'}
export interface SyncResult {sourceDeviceId:string;received:number;applied:number;identical:number;deletePending:number;conflicts:SyncConflict[];skipped:number;nextCursor:number;blockedAt?:number}
export interface SyncPlan {pkg:SyncPackage;result:SyncResult;applied:SyncChange[];blocked?:SyncChange}

const kinds=['character','session','message','project','chapter','writingNote','writingAssistantMessage','writingAssistantMemory','persona','worldBook','worldEntry','summary','auxiliaryState','memory'];

export function buildSyncPackage(sourceDeviceId:string,changes:Change[],fromSequence=0,parts:string[]=[],acknowledgements:Record<string,number>={},prunedThroughSequence=0):SyncPackage{
 if(prunedThroughSequence>0&&fromSequence<prunedThroughSequence){
  throw Error(`早于序号 ${prunedThroughSequence} 的历史变更已裁剪，无法从序号 ${fromSequence} 生成增量同步包；请先使用完整备份/镜像同步初始化目标设备。`);
 }
 const selected=changes.filter(change=>change.deviceId===sourceDeviceId&&Number.isInteger(change.sequence)&&(change.sequence??0)>fromSequence).sort((a,b)=>(a.sequence??0)-(b.sequence??0));
 if(selected.some(change=>!change.record))throw Error('存在没有记录快照的旧变更，请先使用完整备份同步一次。');
 const syncChanges=selected.map(change=>({...change,sequence:change.sequence!,record:change.record!}));
 return {format:'narrative-workbench-sync',version:1,sourceDeviceId,createdAt:new Date().toISOString(),scope:{parts:[...parts]},fromSequence,toSequence:syncChanges.at(-1)?.sequence??fromSequence,changes:syncChanges,acknowledgements:{...acknowledgements}};
}

export function parseSyncPackage(raw:unknown):SyncPackage{
 const value=raw as Partial<SyncPackage>;
 const rawFrom=value?.fromSequence,rawTo=value?.toSequence;
 if(!value||value.format!=='narrative-workbench-sync'||value.version!==1||typeof value.sourceDeviceId!=='string'||!value.sourceDeviceId||typeof value.createdAt!=='string'||typeof rawFrom!=='number'||!Number.isInteger(rawFrom)||rawFrom<0||typeof rawTo!=='number'||!Number.isInteger(rawTo)||rawTo<rawFrom||!Array.isArray(value.changes)||!value.scope||!Array.isArray(value.scope.parts))throw Error('不是受支持的同步资料包。');
 const sourceDeviceId=value.sourceDeviceId as string,fromSequence=rawFrom as number,toSequence=rawTo as number;
 let previous=fromSequence;
 const changes:SyncChange[]=value.changes.map(rawChange=>{
  const change=rawChange as Partial<SyncChange>;
  const sequence=change.sequence as number,record=change.record;
  if(!Number.isInteger(sequence)||sequence<=previous||sequence>toSequence||change.deviceId!==sourceDeviceId||typeof change.id!=='string'||typeof change.entityId!=='string'||typeof change.revision!=='string'||(change.parentRevision!==null&&typeof change.parentRevision!=='string')||typeof change.changedAt!=='string'||!['put','delete'].includes(change.operation??'')||!record||!kinds.includes(record.kind))throw Error('同步变更序号、来源或记录格式无效。');
  const compacted=parseSnapshot({format:'narrative-workbench-snapshot',version:1,records:[record],history:[]} satisfies Snapshot,{allowBlobUris:true}).records[0];
  previous=sequence;
  return {...change,sequence,record:record.deletedAt?record:compacted} as SyncChange;
 });
 if(changes.length&&changes.at(-1)!.sequence!==toSequence)throw Error('同步包末尾游标不一致。');
 const acknowledgements=value.acknowledgements===undefined?{}:value.acknowledgements;
 if(!acknowledgements||typeof acknowledgements!=='object'||Array.isArray(acknowledgements)||Object.entries(acknowledgements).some(([device,sequence])=>!device||!Number.isInteger(sequence)||sequence<0))throw Error('同步回执格式无效。');
 return {format:'narrative-workbench-sync',version:1,sourceDeviceId,createdAt:value.createdAt as string,scope:{parts:(value.scope.parts as unknown[]).map(String)},fromSequence,toSequence,changes,acknowledgements:{...acknowledgements}};
}

export function planSync(pkg:SyncPackage,current:RecordEntity[],appliedThrough=0):SyncPlan{
 if(pkg.sourceDeviceId.length===0)throw Error('同步来源设备无效');
 if(pkg.fromSequence>appliedThrough)throw Error(`同步包起点序号（${pkg.fromSequence}）高于本机已同步游标（${appliedThrough}），存在缺失历史，请先使用完整备份初始化。`);
 const working=new Map(current.map(record=>[record.id,structuredClone(record)]));
 const result:SyncResult={sourceDeviceId:pkg.sourceDeviceId,received:0,applied:0,identical:0,deletePending:0,conflicts:[],skipped:0,nextCursor:appliedThrough};
 const applied:SyncChange[]=[];let blocked:SyncChange|undefined;let expectedNext=appliedThrough+1;
 for(const change of pkg.changes){
  if(change.sequence<=appliedThrough){result.skipped++;continue;}
  if(change.sequence!==expectedNext)throw Error(`同步包存在缺失的变更序号（期望 ${expectedNext}，实际 ${change.sequence}），已拒绝应用；请先使用完整备份初始化。`);
  expectedNext=change.sequence+1;
  result.received++;
  const local=working.get(change.entityId),remote=change.record;
  if(!remote||remote.id!==change.entityId||remote.revision!==change.revision){result.conflicts.push({entityId:change.entityId,kind:remote?.kind??'unknown',localRevision:local?.revision??null,remoteRevision:change.revision,remoteParentRevision:change.parentRevision,reason:'invalid'});blocked=change;result.blockedAt=change.sequence;break;}
  if(local?.revision===remote.revision&&stablePayload(local)===stablePayload(remote)){result.identical++;result.nextCursor=change.sequence;continue;}
  if(local&&local.revision!==change.parentRevision&&local.revision!==remote.revision){result.conflicts.push({entityId:change.entityId,kind:remote.kind,localRevision:local.revision,remoteRevision:change.revision,remoteParentRevision:change.parentRevision,reason:change.operation==='delete'?'delete':'revision'});}
  result.applied++;working.set(change.entityId,remote);applied.push(change);result.nextCursor=change.sequence;
 }
 mergeArcSyncRecords(current,applied.map(change=>change.record));
 return {pkg,result,applied,blocked};
}

function stablePayload(record:RecordEntity){
 const copy=structuredClone(compactRecordSources(record).record) as any;for(const key of ['id','revision','parentRevision','updatedAt','restoredFrom'])delete copy[key];
 const sorted=(value:any):any=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,sorted(value[key])])):value;
 return JSON.stringify(sorted(copy));
}
