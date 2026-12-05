import type {Repository} from '../data/repository';
import type {Message,RecordEntity} from '../core/models';

export async function saveRetrievalKeywords(repository:Repository,baseline:RecordEntity[],sourceId:string,keywords:string[],floors?:{from:number;to:number}){
 const source=baseline.find(record=>record.id===sourceId&&!record.deletedAt);
 if(!source)throw Error('来源已不存在，请重新选择条目。');
 const messages=source.kind==='message'?baseline.filter((record):record is Message=>record.kind==='message'&&record.sessionId===source.sessionId&&!record.deletedAt).sort((left,right)=>(left.createdAt??left.updatedAt).localeCompare(right.createdAt??right.updatedAt)):[];
 if(floors&&(!Number.isInteger(floors.from)||!Number.isInteger(floors.to)||floors.from<1||floors.to<floors.from||floors.to>messages.length))throw Error('楼层范围无效');
 const targets=floors?messages.slice(floors.from-1,floors.to):[source];
 await repository.command(current=>{
  const unchanged=(record:RecordEntity)=>current.some(candidate=>candidate.id===record.id&&!candidate.deletedAt&&candidate.revision===record.revision);
  if(!unchanged(source)||targets.some(record=>!unchanged(record)))throw Error('来源已在另一个窗口变化，草稿保留，请重新选择条目后再编辑。');
  if(floors){
   const currentMessages=current.filter((record):record is Message=>record.kind==='message'&&record.sessionId===(source as Message).sessionId&&!record.deletedAt).sort((left,right)=>(left.createdAt??left.updatedAt).localeCompare(right.createdAt??right.updatedAt));
   if(currentMessages.length!==messages.length||currentMessages.some((record,index)=>record.id!==messages[index].id))throw Error('会话楼层已变化，草稿保留，请重新选择条目和楼层。');
  }
  return targets.map(record=>({...record,retrievalKeywords:keywords}));
 });
 return targets.map(record=>record.id);
}
