import {candidateVariant,hasValidCandidate} from '../state-identity';
import type {Message,Session,WorldEntry,WorldBook} from '../../core/models';
import type {AuxiliarySnapshot as TemplateSnapshot,VariableValue as TemplateValue} from '../../core/auxiliary';

const record=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
/** Read the original ST message snapshot through the existing import container.
 * No state store, migration, or automatic MVU update is introduced here.
 */
export function readTemplateSnapshot(session:Session,messages:readonly Message[],world:readonly WorldEntry[],books:readonly WorldBook[]=[]):TemplateSnapshot {
 if(session.auxiliary){
  const state=session.auxiliary,source=[...state.sources].reverse().map(s=>[...(session.stateBase?.evidence??[]),...messages].find(m=>m.id===s.id&&m.sessionId===session.id&&!m.deletedAt)).find(Boolean);
  return {scopes:{local:structuredClone(state.local),message:structuredClone(state.message)},message:source?{id:source.id,revision:source.revision,variant:source.replyIdentity?.variant??candidateVariant(source)}:undefined,world:world.filter(e=>e.enabled&&!e.importWarning).map(e=>({id:e.id,name:e.title,content:e.content,bookId:e.bookId,bookName:books.find(b=>b.id===e.bookId)?.title}))};
 }
 const header=(session.sourceData as {stHeader?:{chat_metadata?:{variables?:unknown}}}|undefined)?.stHeader;
 const local=header?.chat_metadata?.variables;
 let message:TemplateSnapshot['message'],variables:Record<string,TemplateValue>={};
 for(const item of [...messages].reverse()){
  const epoch=(session.sourceData as {psychologyExperimentClearedAt?:string}|undefined)?.psychologyExperimentClearedAt;if(epoch&&(item.sourceData as {psychologyClearEpoch?:string}|undefined)?.psychologyClearEpoch!==epoch)continue;
  if(item.sessionId!==session.id||item.deletedAt||item.contextExcluded)continue;
  const row=(item.sourceData as {st?:{variables?:unknown;swipe_id?:unknown}}|undefined)?.st;
  if(!row||row.variables===undefined)continue;
  const variant=row.swipe_id===undefined?0:row.swipe_id;
  if(!Number.isSafeInteger(variant)||(variant as number)<0)throw Error('ST消息候选编号无效，无法读取模板状态：'+item.id);
  const value=Array.isArray(row.variables)?row.variables[variant as number]:row.variables;
  if(value===undefined)continue;
  if(!record(value))throw Error('ST消息变量不是对象：'+item.id);
  variables=structuredClone(value) as Record<string,TemplateValue>;
  message={id:item.id,revision:item.revision,variant:variant as number};break;
 }
 return {scopes:{local:record(local)?structuredClone(local) as Record<string,TemplateValue>:{},message:variables},message,
  world:world.filter(e=>e.enabled&&!e.importWarning).map(e=>({id:e.id,name:e.title,content:e.content,bookId:e.bookId,bookName:books.find(b=>b.id===e.bookId)?.title}))};
}
