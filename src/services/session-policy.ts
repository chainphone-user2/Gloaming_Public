import type {Session,RecordEntity} from '../core/models';
import {assertStateReady} from './state-recovery';
export function assertLifecycleActive(session:Session){
 if(session.deletedAt)throw Error('会话已删除');if((session.branchState??'active')!=='active')throw Error('会话已结束或归档，请先重新开启；草稿保留');
}
export function assertSessionWritable(session:Session){
 assertLifecycleActive(session);assertStateReady(session);
 if(session.psychology?.enabled&&(session.sourceData as any)?.auxiliaryBranchRecovery&&!session.auxiliary?.psychology?.initialized)throw Error('分支心理状态待人工恢复，请先核对基线');
}
const metadata=new Set(['id','kind','revision','parentRevision','updatedAt','deletedAt','title','favorite','pinned','branchState','lifecycle']);
/** Closed conversations accept title/favorite metadata, lifecycle and explicit whole-session deletion only. */
export function validateClosedSessionWrites(before:RecordEntity[],after:RecordEntity[],values:RecordEntity[]){
 for(const value of values){
  if(value.kind==='session'){
   const old=before.find((r):r is Session=>r.kind==='session'&&r.id===value.id);
   if(!old||value.deletedAt||(value.branchState??'active')==='active')continue;
   for(const key of new Set([...Object.keys(old),...Object.keys(value)]))if(!metadata.has(key)&&JSON.stringify((old as any)[key])!==JSON.stringify((value as any)[key]))throw Error('已结束或归档的会话业务资料只读，请先重新开启');
  }
  const ownerId=value.kind==='message'||value.kind==='summary'?value.sessionId:value.kind==='worldEntry'?value.sessionId: value.kind==='worldBook'&&value.binding==='session'?value.targetId:undefined;
  const book=value.kind==='worldEntry'&&value.bookId?after.find(r=>r.kind==='worldBook'&&r.id===value.bookId):undefined;
  const id=ownerId??(book?.kind==='worldBook'&&book.binding==='session'?book.targetId:undefined);if(!id)continue;
  const owner=after.find((r):r is Session=>r.kind==='session'&&r.id===id),initialImport=!before.some(r=>r.id===id)&&!before.some(r=>r.id===value.id)&&values.some(r=>r.kind==='session'&&r.id===id);if(initialImport)continue;if(owner&&!owner.deletedAt&&(owner.branchState??'active')!=='active')throw Error('已结束或归档的会话及专属资料只读，请先重新开启');
 }
}
