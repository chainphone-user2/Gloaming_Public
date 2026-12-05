import {markSpecialMemory,memorySpeaker} from './special-memory';
import {sessionCascade} from './session-cascade';
import {rollbackCoreStateOnDeleteMany} from './psychology/core-adapter';
import type {RecordEntity,Session} from '../core/models';
import type {Repository} from '../data/repository';
export interface MessageBaseline {id:string;revision:string}
export async function batchMessages(repository:Repository,sessionId:string,expected:readonly MessageBaseline[],operation:'delete'|'mark'){
 if(!expected.length)throw Error('请先选择消息');
 await repository.command(records=>{
  const session=records.find(record=>record.id===sessionId);
  if(session?.kind!=='session'||session.deletedAt)throw Error('会话已删除，操作已撤销');
  const next:RecordEntity[]=expected.map(baseline=>{
   const current=records.find(record=>record.id===baseline.id);
   if(current?.kind!=='message'||current.deletedAt||current.sessionId!==sessionId||current.revision!==baseline.revision)throw Error('选中的消息已变化，整批操作已撤销，请重新选择');
   return operation==='delete'?{...current,deletedAt:new Date().toISOString()}:markSpecialMemory(current,memorySpeaker(current,records));
  });
  if(operation==='delete'){
   const rolledBackSession=rollbackCoreStateOnDeleteMany(records,sessionId,expected.map(b=>b.id));
   if(rolledBackSession)next.push(rolledBackSession);
  }
  return next;
 });
}
export async function deleteSession(repository:Repository,session:Session){
 await repository.command(records=>{
  const current=records.find(record=>record.id===session.id);
  if(current?.kind!=='session'||current.deletedAt||current.revision!==session.revision)throw Error('会话已变化，请刷新后重试');
  const time=new Date().toISOString();
  return sessionCascade(records,new Set([session.id]),time);
 });
}
