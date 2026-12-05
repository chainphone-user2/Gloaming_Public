import type {RecordEntity} from '../core/models';
export function sessionCascade(records:RecordEntity[],sessionIds:Set<string>,time:string):RecordEntity[]{
 return records.flatMap<RecordEntity>(record=>{
  if(record.deletedAt)return [];
  if(record.kind==='session'&&sessionIds.has(record.id)||(record.kind==='message'||record.kind==='summary'||record.kind==='worldEntry')&&!!record.sessionId&&sessionIds.has(record.sessionId))return [{...record,deletedAt:time}];
  if(record.kind==='worldBook'&&record.binding==='session'&&sessionIds.has(record.targetId??''))return [{...record,binding:'manual',targetId:undefined}];
  return [];
 });
}
