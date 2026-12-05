import {logicalIdentity} from './state-identity';
import type {StateCommitGuard} from '../core/state-identity';
import type {MacroChanges} from './preset-macro-state';
import {newId} from '../core/id';
import type {Message} from '../core/models';
export interface GenerationCheckpoint {nativeDelivery?:import('../core/preset-adapters').NativeDeliveryReceipt;sessionId:string;generationId:string;ownerId:string;text:string;model?:string;updatedAt:string;mode:'new'|'continue'|'regenerate';state:'active'|'draft';source?:StateCommitGuard;target?:Message;memoryPlan?:import('../core/memory').MemoryPlan;macroChanges?:MacroChanges;auxiliaryPlan?:import('../core/auxiliary').AuxiliaryPlan;speakerCharacterId?:string;speakerName?:string;groupBatchId?:string}
const prefix='narrative-workbench-generation:',ownerId=newId(),leasePrefix='narrative-workbench-generation-owner:',leaseMs=15000;
const taskKey=(checkpoint:GenerationCheckpoint)=>prefix+checkpoint.sessionId+':'+checkpoint.generationId;
export function createGenerationCheckpoint(sessionId:string,model:string,source?:Message,target?:Message,mode?:'continue'|'regenerate',speaker?:{speakerCharacterId?:string;speakerName?:string;groupBatchId?:string}):GenerationCheckpoint{return {sessionId,generationId:newId(),ownerId,text:'',model,updatedAt:new Date().toISOString(),mode:mode??'new',state:'active',source:source?{id:source.id,revision:source.revision,logical:logicalIdentity(source)}:undefined,target,...(speaker?.speakerCharacterId?{speakerCharacterId:speaker.speakerCharacterId}:{}),...(speaker?.speakerName?{speakerName:speaker.speakerName}:{}),...(speaker?.groupBatchId?{groupBatchId:speaker.groupBatchId}:{})};}
export function heartbeatGeneration(){try{localStorage.setItem(leasePrefix+ownerId,String(Date.now()));return true;}catch{return false;}}
export function releaseGenerationOwner(){try{localStorage.removeItem(leasePrefix+ownerId);}catch{}}
export function isGenerationActive(checkpoint:GenerationCheckpoint){try{return checkpoint.state==='active'&&Date.now()-Number(localStorage.getItem(leasePrefix+checkpoint.ownerId)??0)<leaseMs;}catch{return false;}}
export function saveGenerationCheckpoint(checkpoint:GenerationCheckpoint){try{localStorage.setItem(taskKey(checkpoint),JSON.stringify(checkpoint));return true;}catch{return false;}}
export function loadGenerationCheckpoints(sessionId:string):GenerationCheckpoint[]{const values:GenerationCheckpoint[]=[];for(let index=0;index<localStorage.length;index++){const storageKey=localStorage.key(index);if(!storageKey||!(storageKey.startsWith(prefix+sessionId+':')||storageKey===prefix+sessionId))continue;try{const value=JSON.parse(localStorage.getItem(storageKey)??'null');if(value?.sessionId!==sessionId||typeof value.text!=='string'||!value.text&&value.state!=='active'&&!(typeof value.nativeDelivery?.rawArguments==='string'&&value.nativeDelivery.rawArguments.length<=2000000))continue;if(storageKey===prefix+sessionId)values.push({...value,generationId:'legacy',ownerId:'legacy',mode:'new',state:'draft'});else if(typeof value.generationId==='string'&&typeof value.ownerId==='string'&&typeof value.updatedAt==='string'&&['new','continue','regenerate'].includes(value.mode)&&['active','draft'].includes(value.state))values.push(value);}catch{}}return values.sort((left,right)=>String(right.updatedAt).localeCompare(String(left.updatedAt)));}
export function clearGenerationCheckpoint(checkpoint:GenerationCheckpoint){localStorage.removeItem(checkpoint.generationId==='legacy'?prefix+checkpoint.sessionId:taskKey(checkpoint));}
export function startCheckpointWriter(checkpoint:GenerationCheckpoint,onFailure:()=>void){let timer:ReturnType<typeof setTimeout>|undefined,failed=false;function flush(){if(timer)clearTimeout(timer);timer=undefined;checkpoint.updatedAt=new Date().toISOString();if(!saveGenerationCheckpoint(checkpoint)&&!failed){failed=true;onFailure();}}return {update(text:string){checkpoint.text=text;if(!timer)timer=setTimeout(flush,500);},flush,stop(){if(timer)clearTimeout(timer);timer=undefined;},draft(){checkpoint.state='draft';flush();}};}

export interface GenerationInterruptionOutcome {
 kind:'user-cancelled'|'error';
 statusText:string;
 errorMessage?:string;
 toastTip?:string;
}

export function classifyGenerationInterruption(input:{
 userCancelled:boolean;
 receivedText:string;
 persisted:boolean;
 away:boolean;
 sessionTitle:string;
 errorMessage:string;
 isGroup?:boolean;
}):GenerationInterruptionOutcome{
 const saveFailedAfterPartial=Boolean(input.receivedText.trim()&&!input.persisted);
 if(input.userCancelled&&!saveFailedAfterPartial){
  const stoppedAway=`已停止「${input.sessionTitle}」的后台生成`;
  return {
   kind:'user-cancelled',
   statusText:input.away?stoppedAway:(input.isGroup?'已停止本轮回复':'请求已停止'),
   toastTip:input.away?stoppedAway:undefined,
  };
 }
 return {
  kind:'error',
  statusText:'请求未完成，未自动重试',
  errorMessage:input.away?`「${input.sessionTitle}」：${input.errorMessage}`:input.errorMessage,
 };
}

