import {useEffect,useMemo,useState} from 'react';
import type {Message,Character} from './core/models';
import type {NativeDisplayKind} from './core/preset-adapters';
import type {PromptPreset} from './services/preset';
import {effectiveAdapters} from './services/auxiliary/adapters';
import {regexApplies} from './services/auxiliary/regex/engine';
import {runRegexJob,type RegexItem} from './services/auxiliary/regex';
import {messageViews} from './services/message-views';
import {expandDisplayMacros} from './services/macros';

export function useNativeRegexDisplay(messages:Message[],actor:Character|undefined,preset:PromptPreset|null,psychology:boolean,user:string,depths?:ReadonlyMap<string,number>){
 const input=useMemo(()=>{
  try{
   const charName=actor?.name??'Assistant';
   const adapters=effectiveAdapters(preset??undefined,actor);
   if(!adapters.rules.length)return {rules:[] as typeof adapters.rules,items:[] as RegexItem[],names:{char:charName,user}};
   const items:RegexItem[]=messages.filter(m=>m.role==='user'||m.role==='assistant').map((m,index,array)=>({
    id:m.id,
    text:expandDisplayMacros(messageViews(m,psychology?{psychology:{enabled:true}}:undefined).display,charName,user),
    placement:m.role==='assistant'?2:1,
    stage:'display',
    depth:depths?.get(m.id)??(array.length-index-1),
   }));
   return {rules:adapters.rules,items,names:{char:charName,user}};
  }catch(e){
   return {rules:[],items:[],names:{char:'',user},error:String(e)};
  }
 },[messages,actor,preset,psychology,user,depths]);
 const [result,R]=useState<{key:typeof input;items:Map<string,string>;error?:string}|null>(null);
 useEffect(()=>{
  const controller=new AbortController();
  if(input.error||!input.rules.length){R(null);return;}
  void(async()=>{
   try{
    const items=new Map<string,string>();
    for(let i=0;i<input.items.length;i+=200){
     const value=await runRegexJob({...input,items:input.items.slice(i,i+200)},controller.signal);
     for(const item of value.items)items.set(item.id,item.text);
    }
    if(!controller.signal.aborted)R({key:input,items});
   }catch(e){
    if(!controller.signal.aborted)R({key:input,items:new Map(),error:String(e)});
   }
  })();
  return()=>controller.abort();
 },[input]);
 const current=result?.key===input?result:null;
 const allowed=useMemo(()=>!input.rules.length?emptyAllowedMap:new Map(input.items.map(item=>[item.id,current?.error?[]:input.rules.filter(r=>r.nativeDisplay&&regexApplies(r,item)).map(r=>r.nativeDisplay!)])),[input,current?.error]);
 return {
  error:input.error??current?.error,
  text:(message:Message)=>current?.items.get(message.id),
  kinds:(message:Message):NativeDisplayKind[]=>allowed.get(message.id)??emptyKinds,
 };
}

const emptyKinds:NativeDisplayKind[]=[];
const emptyAllowedMap=new Map<string,NativeDisplayKind[]>();
