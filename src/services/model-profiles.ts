import {validateCompletionConnection} from '../core/completion-templates';
import {pickGenerationParameters} from '../core/generation-parameters';
import type {Repository} from '../data/repository';
import type {Session} from '../core/models';
import {newId} from '../core/id';
import {normalizeBase,type ModelConfig} from './provider';
export interface ModelProfile {id:string;name:string;config:ModelConfig}
export async function profiles(repository:Repository):Promise<ModelProfile[]>{
 const state=await repository.settingsSnapshot(['modelProfiles','modelConfig','activeModelProfile'],['modelKey']);const saved=state.values.modelProfiles as ModelProfile[]|undefined;if(saved)return saved;
 const config=state.values.modelConfig as ModelConfig|undefined;if(!config)return [];
 const profile={id:newId(),name:'原有连接',config},key=state.secrets.modelKey as string|undefined;
 await repository.settingsBatch({modelProfiles:[profile],activeModelProfile:profile.id},{['profile:'+profile.id]:key??''},state.guards,state.secretGuards);return [profile];
}
export async function loadProfileEditor(repository:Repository){await profiles(repository);for(let i=0;i<3;i++){const known=await repository.setting<ModelProfile[]>('modelProfiles')??[],snapshot=await repository.settingsSnapshot(['modelProfiles','modelConfig','activeModelProfile','globalRoleProfiles','writingModelConfig'],['modelKey',...known.map(p=>'profile:'+p.id)]),items=(snapshot.values.modelProfiles??[]) as ModelProfile[];if(items.every(p=>known.some(k=>k.id===p.id)))return {items,snapshot};}throw Error('连接配置持续变化，请稍后重新读取');}
type EditorSnapshot=Awaited<ReturnType<Repository['settingsSnapshot']>>;
export async function saveProfile(repository:Repository,profile:ModelProfile,key:string,activate=true,expected?:EditorSnapshot){
 if(profile.config.geminiTransport!==undefined&&!['workbench','direct'].includes(profile.config.geminiTransport))throw Error('Gemini访问方式无效');
 validateCompletionConnection(profile.config);pickGenerationParameters(profile.config);const clean={...profile,name:profile.name.trim()||profile.config.model||'未命名连接',config:{...profile.config,baseUrl:normalizeBase(profile.config),model:profile.config.model.trim()}};
 const all=(expected?.values.modelProfiles??await profiles(repository)) as ModelProfile[];const ordinary:Record<string,unknown>={modelProfiles:[...all.filter(p=>p.id!==clean.id),clean]};
 if(activate)Object.assign(ordinary,{activeModelProfile:clean.id,modelConfig:clean.config});
 await repository.settingsBatch(ordinary,{['profile:'+clean.id]:key.trim(),...(activate?{modelKey:key.trim()}:{})},expected?.guards,expected?.secretGuards);return clean;
}
export async function activateProfile(repository:Repository,id:string,expected?:EditorSnapshot){const profile=((expected?.values.modelProfiles??await profiles(repository)) as ModelProfile[]).find(p=>p.id===id);if(!profile)throw Error('连接配置不存在');validateCompletionConnection(profile.config);pickGenerationParameters(profile.config);const key=expected?expected.secrets['profile:'+id]??'':await repository.setting<string>('profile:'+id,true)??'';await repository.settingsBatch({activeModelProfile:id,modelConfig:profile.config},{modelKey:key},expected?.guards,expected?.secretGuards);return profile;}
export async function deleteProfile(repository:Repository,id:string,expected:EditorSnapshot){
 const all=(expected.values.modelProfiles??[]) as ModelProfile[],remaining=all.filter(p=>p.id!==id);
 if(remaining.length===all.length)throw Error('连接已不存在，请重新读取');
 const active=expected.values.activeModelProfile===id,next=remaining[0];
 const ordinary:Record<string,unknown>={modelProfiles:remaining,...(active?{activeModelProfile:next?.id??null,modelConfig:next?.config??null}:{})};
 const currentGlobal=(expected.values.globalRoleProfiles??{}) as GlobalRoleProfiles;
 if(currentGlobal.assistantProfileId===id||currentGlobal.storyProfileId===id||currentGlobal.memoryProfileId===id||currentGlobal.summaryProfileId===id||currentGlobal.sceneProfileId===id||currentGlobal.arcProfileId===id){
  const nextGlobal:GlobalRoleProfiles={...currentGlobal,...(currentGlobal.assistantProfileId===id?{assistantProfileId:undefined}:{}),...(currentGlobal.storyProfileId===id?{storyProfileId:undefined}:{}),...(currentGlobal.memoryProfileId===id?{memoryProfileId:undefined}:{}),...(currentGlobal.summaryProfileId===id?{summaryProfileId:undefined}:{}),...(currentGlobal.sceneProfileId===id?{sceneProfileId:undefined}:{}),...(currentGlobal.arcProfileId===id?{arcProfileId:undefined}:{})};
  ordinary.globalRoleProfiles={...(nextGlobal.assistantProfileId?{assistantProfileId:nextGlobal.assistantProfileId}:{}),...(nextGlobal.storyProfileId?{storyProfileId:nextGlobal.storyProfileId}:{}),...(nextGlobal.memoryProfileId?{memoryProfileId:nextGlobal.memoryProfileId}:{}),...(nextGlobal.summaryProfileId?{summaryProfileId:nextGlobal.summaryProfileId}:{}),...(nextGlobal.sceneProfileId?{sceneProfileId:nextGlobal.sceneProfileId}:{}),...(nextGlobal.arcProfileId?{arcProfileId:nextGlobal.arcProfileId}:{})};
 }
 const writingCfg=expected.values.writingModelConfig as {profileId?:string;analysisProfileId?:string}|undefined;
 if(writingCfg&&(writingCfg.profileId===id||writingCfg.analysisProfileId===id)){
  ordinary.writingModelConfig={...writingCfg,...(writingCfg.profileId===id?{profileId:undefined}:{}),...(writingCfg.analysisProfileId===id?{analysisProfileId:undefined}:{})};
 }
 await repository.settingsBatch(ordinary,{['profile:'+id]:'',...(active?{modelKey:next?expected.secrets['profile:'+next.id]??'':''}:{})},expected.guards,expected.secretGuards);
}
export interface GlobalRoleProfiles {assistantProfileId?:string;storyProfileId?:string;memoryProfileId?:string;summaryProfileId?:string;sceneProfileId?:string;arcProfileId?:string}
export const GLOBAL_ROLE_PROFILES_KEY='globalRoleProfiles';
export async function loadGlobalRoleProfiles(repository:Repository):Promise<GlobalRoleProfiles>{
 const raw=await repository.setting<GlobalRoleProfiles>(GLOBAL_ROLE_PROFILES_KEY);
 if(!raw||typeof raw!=='object')return {};
 return {
  ...(typeof raw.assistantProfileId==='string'&&raw.assistantProfileId?{assistantProfileId:raw.assistantProfileId}:{}),
  ...(typeof raw.storyProfileId==='string'?{storyProfileId:raw.storyProfileId}:{}),
  ...(typeof raw.memoryProfileId==='string'?{memoryProfileId:raw.memoryProfileId}:{}),
  ...(typeof raw.summaryProfileId==='string'&&raw.summaryProfileId?{summaryProfileId:raw.summaryProfileId}:{}),
  ...(typeof raw.sceneProfileId==='string'&&raw.sceneProfileId?{sceneProfileId:raw.sceneProfileId}:{}),
  ...(typeof raw.arcProfileId==='string'&&raw.arcProfileId?{arcProfileId:raw.arcProfileId}:{}),
 };
}
export async function saveGlobalRoleProfiles(repository:Repository,patch:Partial<GlobalRoleProfiles>):Promise<GlobalRoleProfiles>{
 const current=await loadGlobalRoleProfiles(repository);
 const next:GlobalRoleProfiles={...current,...patch};
 const clean:GlobalRoleProfiles={
  ...(next.assistantProfileId?{assistantProfileId:next.assistantProfileId}:{}),
  ...(next.storyProfileId?{storyProfileId:next.storyProfileId}:{}),
  ...(next.memoryProfileId?{memoryProfileId:next.memoryProfileId}:{}),
  ...(next.summaryProfileId?{summaryProfileId:next.summaryProfileId}:{}),
  ...(next.sceneProfileId?{sceneProfileId:next.sceneProfileId}:{}),
  ...(next.arcProfileId?{arcProfileId:next.arcProfileId}:{}),
 };
 await repository.setSetting(GLOBAL_ROLE_PROFILES_KEY,clean);
 return clean;
}
export async function modelFor(repository:Repository,session:Session,purpose:'summary'|'memory'|'scene'|'arc',fallback?:{config:ModelConfig;key:string}){
 const globalRoles=await loadGlobalRoleProfiles(repository);
 const id=purpose==='summary'?globalRoles.summaryProfileId:purpose==='memory'?(globalRoles.memoryProfileId||globalRoles.summaryProfileId):purpose==='scene'?globalRoles.sceneProfileId:(globalRoles.arcProfileId||globalRoles.summaryProfileId);
 let config:ModelConfig|undefined,key:string|undefined;
 if(id){const profile=(await profiles(repository)).find(p=>p.id===id);if(!profile)throw Error('独立模型连接已不存在，请重新选择');config=profile.config;key=await repository.setting<string>('profile:'+id,true);}else{config=fallback?.config??await repository.setting<ModelConfig>('modelConfig');key=fallback?.key??await repository.setting<string>('modelKey',true);}
 if(!config||!key?.trim())throw Error('请先保存所选连接的模型与Key');return {config:{...config,stream:false},key};
}
export async function loadModelForCharacter(repository:Repository,actor?:{modelProfileId?:string|null}){
 const targetProfileId=actor?.modelProfileId?.trim()||'';
 const secretKeys=targetProfileId?['modelKey','profile:'+targetProfileId]:['modelKey'];
 const snapshot=await repository.settingsSnapshot(['modelConfig','modelProfiles','activeModelProfile'],secretKeys);
 const allProfiles=(snapshot.values.modelProfiles??[]) as ModelProfile[];
 let fallbackReason:'missing_key'|'missing_profile'|'missing_model'|undefined;
 let boundProfileName:string|undefined;
 if(targetProfileId){
  const matched=allProfiles.find(p=>p.id===targetProfileId);
  if(matched){
   boundProfileName=matched.name;
   const boundKey=(snapshot.secrets['profile:'+targetProfileId] as string|undefined)?.trim();
   if(boundKey&&matched.config.model.trim()){
    return {
     config:matched.config,
     key:boundKey,
     profileId:matched.id,
     profileName:matched.name,
     isCharacterBound:true,
     fallbackMissing:false,
     snapshot,
    };
   }
   fallbackReason=!boundKey?'missing_key':'missing_model';
  }else{
   fallbackReason='missing_profile';
  }
 }
 const globalConfig=snapshot.values.modelConfig as ModelConfig|undefined;
 const globalKey=snapshot.secrets.modelKey as string|undefined;
 const activeId=snapshot.values.activeModelProfile as string|undefined;
 const activeProfile=allProfiles.find(p=>p.id===activeId);
 return {
  config:globalConfig,
  key:globalKey,
  profileId:activeProfile?.id,
  profileName:activeProfile?.name,
  isCharacterBound:false,
  fallbackMissing:Boolean(targetProfileId),
  ...(fallbackReason?{fallbackReason}:{}),
  ...(boundProfileName?{boundProfileName}:{}),
  snapshot,
 };
}
