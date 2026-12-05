import {useState} from 'react';
import type {RecordEntity} from './core/models';

export function useRecordDraft<T extends RecordEntity,Key extends keyof T>(record:T,fields:readonly Key[]){
 const pick=(value:T)=>Object.fromEntries(fields.map(field=>[field,value[field]])) as Pick<T,Key>;
 const equal=(left:Pick<T,Key>,right:Pick<T,Key>)=>fields.every(field=>left[field]===right[field]);
 const [stored,setStored]=useState(()=>({base:record,values:pick(record),observed:record.revision,conflict:false,pending:undefined as Pick<T,Key>|undefined,replacePending:false}));
 let state=stored;
 if(record.revision!==stored.observed){
  const incoming=pick(record),clean=equal(stored.values,pick(stored.base)),trackedUnchanged=equal(incoming,pick(stored.base)),acknowledged=equal(incoming,stored.values)||!!stored.pending&&equal(incoming,stored.pending);
  const nextValues=clean||acknowledged&&stored.replacePending?incoming:stored.values;
  state=clean||acknowledged||trackedUnchanged?{base:record,values:nextValues,observed:record.revision,conflict:false,pending:trackedUnchanged&&!clean&&!acknowledged?stored.pending:undefined,replacePending:trackedUnchanged&&!clean&&!acknowledged?stored.replacePending:false}:{...stored,observed:record.revision,conflict:true};
  setStored(state);
 }
 function edit(key:Key,value:T[Key]){setStored(current=>({...current,values:{...current.values,[key]:value}}));}
 async function save(action:(value:T)=>Promise<boolean>,values?:Pick<T,Key>){
  if(state.conflict)return false;
  const replace=values!==undefined,target=values??state.values;
  const submitted={...state.base,...target};setStored(current=>({...current,pending:target,replacePending:replace}));
  const ok=await action(submitted);
  if(!ok)setStored(current=>({...current,pending:undefined,replacePending:false}));
  return ok;
 }
 return {base:state.base,values:state.values,changed:!equal(state.values,pick(state.base)),conflict:state.conflict,edit,save};
}
