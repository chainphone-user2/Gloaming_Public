import type {GenerationParameterLayer} from '../../core/generation-parameters';
import {lifecycleUpdate} from '../session-lifecycle';
import {cancelMemoryExtraction} from './extraction';
import {buildConversationBase,type BaseNode} from '../conversation-base';
import {loadMacroState} from '../preset-macro-state';
import {frozenMemory} from './freeze';
export {frozenMemory} from './freeze';
import {freezeEpisodes} from './episodes';
import {stamp,type RecordEntity,type Session,type Character,type Message,type MemorySnapshot} from '../../core/models';
import type {Repository} from '../../data/repository';
import {sessionMessages} from '../continuity';
import {messageSources,memoryGraph,projectMemory,readableMemory} from './frame';
import {eligibleAtCutoff,recoveryRequired} from './policy';
import {hasUnresolvedPsychologyRecovery} from '../psychology/runtime';
import {createInitialState,normalizeCoreConfig} from '../../psychology-core';
import {createDefaultEnabledArc} from '../arc/state';

export interface ConversationOptions extends BaseNode {generationParameters?:GenerationParameterLayer;type:'main'|'theatre';baseSessionId?:string;atMessageId?:string;replaceMain?:boolean}
export async function createConversation(repository:Repository,characterId:string,title:string,background:string,options:ConversationOptions):Promise<Session>{
 if(!title.trim())throw Error('请填写会话名称');
 let archivedId:string|undefined;
 const id=stamp('session').id,deviceId=await repository.deviceId(),macroBase=options.type==='theatre'&&options.baseSessionId?await loadMacroState(repository,options.baseSessionId,'normal',true):undefined;
 const legacyGuards=macroBase?.local.storage?.legacy?[macroBase.local.storage.legacy]:[];
 await repository.command(records=>{
  const c=records.find((r):r is Character=>r.kind==='character'&&r.id===characterId&&!r.deletedAt);if(!c)throw Error('人物不存在');
  const defaultAutoSummary=options.type==='main'||options.type==='theatre'&&!!options.baseSessionId&&!options.emptyNode;
  const inheritedCore=c.cardRole!=='bard'&&c.defaultCoreConfig?normalizeCoreConfig(c.defaultCoreConfig):undefined;
  const session:Session={...stamp('session'),id,kind:'session',characterId,title,background,generationParameters:options.generationParameters,conversationType:options.type,branchState:'active',autoSummary:defaultAutoSummary,summaryEvery:20,autoMemory:false,...(c.cardRole!=='bard'?{arc:createDefaultEnabledArc(deviceId)}:{}),...(inheritedCore?{characterStateConfig:inheritedCore,characterState:createInitialState(inheritedCore)}:{})};
  if(options.type==='main'){
   const previous=records.find((r):r is Session=>r.kind==='session'&&r.id===c.mainSessionId);
   if(previous&&!previous.deletedAt&&!options.replaceMain)throw Error('人物已有主线，请继续主线；建立替代主线需明确确认');
   const epoch=c.mainSessionId?(c.mainlineEpoch??0)+1:0;
   session.mainlineEpoch=epoch;if(previous&&!previous.deletedAt)archivedId=previous.id;return [{...c,mainSessionId:id,mainlineEpoch:epoch,memoryPolicyVersion:2},...(previous&&!previous.deletedAt&&previous.branchState!=='archived'?[lifecycleUpdate(previous,'archive','archived','明确建立替代主线，归档原主线')]:[]),session];
  }
  session.memoryReadMode='snapshot';
  if(options.baseSessionId){const base=records.find((r):r is Session=>r.kind==='session'&&r.id===options.baseSessionId&&!r.deletedAt);if(!base||base.characterId!==characterId||!base.conversationType)throw Error('底本不可用或尚未分类');if(macroBase?.local.storage&&base.revision!==macroBase.local.revision)throw Error('选择的底本在创建期间已变化');return buildConversationBase(records,base,session,options,'evidence',macroBase?.local.value).records;}
  else session.memorySnapshot={version:2,state:'ready',capturedAt:Date.now(),memories:[]};
  return [session];
 },{guards:legacyGuards});if(archivedId)cancelMemoryExtraction(archivedId);return (await repository.list()).find((r):r is Session=>r.kind==='session'&&r.id===id)!;
}
/** Explicit legacy classification; never called automatically by import or normal chat. */
export async function classifyConversation(repository:Repository,expected:Session,type:'main'|'theatre'){
 await repository.command(records=>{const s=records.find((r):r is Session=>r.kind==='session'&&r.id===expected.id&&!r.deletedAt);if(!s||s.revision!==expected.revision||s.conversationType)throw Error('会话已变化或已经分类');const c=records.find((r):r is Character=>r.kind==='character'&&r.id===s.characterId&&!r.deletedAt);if(!c)throw Error('人物不存在');
  if((s.branchState??'active')!=='active')throw Error('请先通过会话生命周期重新开启，再明确分类');
  const next:Session={...s,conversationType:type,branchState:'active' as const,summaryEvery:s.summaryEvery??20};
  if(type==='main'){if(c.mainSessionId||s.branchOf)throw Error('已有主线或此会话是剧情分支，不可直接设为主线');next.mainlineEpoch=0;const enableNow=s.autoSummary??true;next.autoSummary=enableNow;if(!s.autoSummary&&enableNow){const last=sessionMessages(records.filter((r):r is Message=>r.kind==='message'),s.id).at(-1);if(last)next.autoSummaryStartAfter={messageId:last.id,timestamp:last.createdAt??last.updatedAt};}return [{...c,mainSessionId:s.id,mainlineEpoch:0,memoryPolicyVersion:2},next];}
  next.autoSummary=false;next.memoryReadMode='snapshot';next.memorySnapshot={version:2,state:'ready',capturedAt:Date.now(),memories:[]};return [next];
 });
}
