import {registerSettingsRestoreSecrets} from './settings-restore-state';
import type {Repository} from '../data/repository';
import type {RecordEntity} from '../core/models';
import type {GuideTag} from '../core/guide';
import type {PreferenceTag} from '../core/prompt-reconcile';
import type {CoreTemplate} from '../psychology-core';
import {fallbackSha256} from './chunk-transfer';
import {validatedSettings} from './snapshot';
import {type ModelProfile} from './model-profiles';
import type {PresetLibrary} from './preset';
import {DEFAULT_CHARACTER_DRAFT_TEMPLATE} from '../core/workshop';
import type {WorkshopCharacterDraftState,WorkshopLibraryItem,WorkshopNoteItem,WorkshopNotebook} from './workshop-store';

export interface SettingsRestoreMappingReport {
 profiles:Map<string,string>;
 presets:Map<string,string>;
 guideTags?:Map<string,string>;
 preferenceTags?:Map<string,string>;
 coreTemplates?:Map<string,string>;
 workshopItems?:Map<string,string>;
 workshopNotes?:Map<string,string>;
 workshopDraft?:{action:'copy'|'reuse'|'skip';reason:string};
}

export async function prepareSettingsRestore(repository:Repository,input:Record<string,unknown>,records:RecordEntity[],identityMap?:ReadonlyMap<string,string>,mappingReport?:SettingsRestoreMappingReport){
 const incoming=validatedSettings(input),restored=(incoming.modelProfiles??[]) as ModelProfile[];if(!restored.length&&incoming.modelConfig)restored.push({id:'root-config',name:'原备份连接',config:incoming.modelConfig as ModelProfile['config']});
 const savedProfiles=await repository.setting<ModelProfile[]>('modelProfiles'),existingProfiles=[...(savedProfiles??[])],settings:Record<string,unknown>={},profileMap=new Map<string,string>(),mergedProfiles=[...existingProfiles];
 const identity=(kind:string,id:string,value:unknown)=>'backup-'+kind+':'+fallbackSha256(new TextEncoder().encode(JSON.stringify([id,value])).buffer as ArrayBuffer);
 if(!savedProfiles&&restored.length){const local=await repository.setting<ModelProfile['config']>('modelConfig');if(local){const id=identity('local-profile','current',local),key=await repository.setting<string>('modelKey',true);mergedProfiles.push({id,name:'原有连接',config:local});if(!await repository.setting('activeModelProfile'))settings.activeModelProfile=id;registerSettingsRestoreSecrets(settings,{repository,guards:[{key:'modelKey',value:key}],writes:{['profile:'+id]:key??''}});}}
 const profileConfigSig=(cfg:unknown)=>{try{return JSON.stringify(validatedSettings({modelConfig:cfg}).modelConfig);}catch{return JSON.stringify(cfg);}};
 for(const profile of restored){
  const targetSig=profileConfigSig(profile.config);
  const sameExisting=mergedProfiles.find(p=>p.id===profile.id&&profileConfigSig(p.config)===targetSig);
  if(sameExisting){profileMap.set(profile.id,sameExisting.id);continue;}
  let id=identity('profile',profile.id,profile.config),turns=0;
  while(mergedProfiles.some(p=>p.id===id&&profileConfigSig(p.config)!==targetSig)){if(++turns>100)throw Error('恢复连接身份冲突过多，请先整理连接库');id=identity('profile',id,mergedProfiles.find(p=>p.id===id));}
  profileMap.set(profile.id,id);
  if(!mergedProfiles.some(p=>p.id===id))mergedProfiles.push({...profile,id,name:profile.name+'（恢复）'});
 }
 if(mappingReport)for(const [source,target] of profileMap)mappingReport.profiles.set(source,target);
 const mapped=new Set(profileMap.values()),mapProfile=(id:string|undefined)=>id?(profileMap.get(id)??(mapped.has(id)?id:undefined)):undefined;

 // Idempotent, conflict-safe merge for global custom Director Guide tags
 const guideTagMap=new Map<string,string>();
 if(incoming.userGuideTags!==undefined){
  const savedTags=await repository.setting<GuideTag[]>('userGuideTags');
  const existingTags=Array.isArray(savedTags)?savedTags:[];
  const mergedTags=[...existingTags];
  const tagSignature=(t:Pick<GuideTag,'label'|'instruction'|'templateId'>)=>JSON.stringify([t.label.trim(),t.instruction.trim(),t.templateId??'']);
  for(const tag of incoming.userGuideTags as GuideTag[]){
   const sig=tagSignature(tag);
   const sameId=mergedTags.find(item=>item.id===tag.id);
   if(sameId&&tagSignature(sameId)===sig){guideTagMap.set(tag.id,sameId.id);continue;}
   const sameContent=mergedTags.find(item=>tagSignature(item)===sig);
   if(sameContent){guideTagMap.set(tag.id,sameContent.id);continue;}
   if(!sameId){mergedTags.push({...tag});guideTagMap.set(tag.id,tag.id);continue;}
   let id=identity('guide-tag',tag.id,sig),turns=0;
   while(mergedTags.some(item=>item.id===id&&tagSignature(item)!==sig)){if(++turns>100)throw Error('恢复导演便签冲突过多，请先整理便签库');id=identity('guide-tag',id,mergedTags.find(item=>item.id===id));}
   if(!mergedTags.some(item=>item.id===id))mergedTags.push({...tag,id});
   guideTagMap.set(tag.id,id);
  }
  if(mappingReport?.guideTags)for(const [source,target] of guideTagMap)mappingReport.guideTags.set(source,target);
  if(mergedTags.length!==existingTags.length||JSON.stringify(mergedTags)!==JSON.stringify(existingTags))settings.userGuideTags=mergedTags;
 }

 // Idempotent, conflict-safe merge for global custom Preference tags
 const prefTagMap=new Map<string,string>();
 if(incoming.userPreferenceTags!==undefined){
  const savedPrefs=await repository.setting<PreferenceTag[]>('userPreferenceTags');
  const existingPrefs=Array.isArray(savedPrefs)?savedPrefs:[];
  const mergedPrefs=[...existingPrefs];
  const prefSignature=(t:Pick<PreferenceTag,'label'|'instruction'>)=>JSON.stringify([t.label.trim(),t.instruction.trim()]);
  for(const tag of incoming.userPreferenceTags as PreferenceTag[]){
   const sig=prefSignature(tag);
   const sameId=mergedPrefs.find(item=>item.id===tag.id);
   if(sameId&&prefSignature(sameId)===sig){prefTagMap.set(tag.id,sameId.id);continue;}
   const sameContent=mergedPrefs.find(item=>prefSignature(item)===sig);
   if(sameContent){prefTagMap.set(tag.id,sameContent.id);continue;}
   if(!sameId){mergedPrefs.push({...tag});prefTagMap.set(tag.id,tag.id);continue;}
   let id=identity('pref-tag',tag.id,sig),turns=0;
   while(mergedPrefs.some(item=>item.id===id&&prefSignature(item)!==sig)){if(++turns>100)throw Error('恢复风格偏好标签冲突过多，请先整理标签库');id=identity('pref-tag',id,mergedPrefs.find(item=>item.id===id));}
   if(!mergedPrefs.some(item=>item.id===id))mergedPrefs.push({...tag,id});
   prefTagMap.set(tag.id,id);
  }
  if(mappingReport?.preferenceTags)for(const [source,target] of prefTagMap)mappingReport.preferenceTags.set(source,target);
  if(mergedPrefs.length!==existingPrefs.length||JSON.stringify(mergedPrefs)!==JSON.stringify(existingPrefs))settings.userPreferenceTags=mergedPrefs;
 }

 // Idempotent, conflict-safe merge for global custom Character Mind (Core) templates
 const coreTemplateMap=new Map<string,string>();
 if(incoming.userCoreTemplates!==undefined){
  const savedTemplates=await repository.setting<CoreTemplate[]>('userCoreTemplates');
  const existingTemplates=Array.isArray(savedTemplates)?savedTemplates:[];
  const mergedTemplates=[...existingTemplates];
  const tplSignature=(t:Pick<CoreTemplate,'name'|'description'|'mode'|'fields'|'flags'|'rules'|'maxActiveDirectives'|'profile'>)=>JSON.stringify([t.name.trim(),t.description,t.mode,t.fields,t.flags??[],t.rules,t.maxActiveDirectives??null,t.profile]);
  for(const tpl of incoming.userCoreTemplates as CoreTemplate[]){
   const sig=tplSignature(tpl);
   const sameId=mergedTemplates.find(item=>item.id===tpl.id);
   if(sameId&&tplSignature(sameId)===sig){coreTemplateMap.set(tpl.id,sameId.id);continue;}
   const sameContent=mergedTemplates.find(item=>tplSignature(item)===sig);
   if(sameContent){coreTemplateMap.set(tpl.id,sameContent.id);continue;}
   if(!sameId){mergedTemplates.push(structuredClone(tpl));coreTemplateMap.set(tpl.id,tpl.id);continue;}
   const restoredName=tpl.name.endsWith('（恢复）')?tpl.name:tpl.name+'（恢复）';
   const restoredSig=tplSignature({...tpl,name:restoredName});
   let id=identity('core-template',tpl.id,sig),turns=0;
   while(mergedTemplates.some(item=>item.id===id&&tplSignature(item)!==sig&&tplSignature(item)!==restoredSig)){if(++turns>100)throw Error('恢复角色心境模板冲突过多，请先整理模板库');id=identity('core-template',id,mergedTemplates.find(item=>item.id===id));}
   if(!mergedTemplates.some(item=>item.id===id))mergedTemplates.push({...structuredClone(tpl),id,name:restoredName});
   coreTemplateMap.set(tpl.id,id);
  }
  if(mappingReport?.coreTemplates)for(const [source,target] of coreTemplateMap)mappingReport.coreTemplates.set(source,target);
  if(mergedTemplates.length!==existingTemplates.length||JSON.stringify(mergedTemplates)!==JSON.stringify(existingTemplates))settings.userCoreTemplates=mergedTemplates;
 }

 const worldIdentities=new Map((await repository.list()).concat(records).filter(r=>r.kind==='worldEntry'&&!r.deletedAt).flatMap(r=>[[r.id,r.id],...(r.restoredFrom?[[r.restoredFrom,r.id]]:[])] as [string,string][]));
 const remapPreset=(preset:import('./preset').PromptPreset)=>({...preset,templateSources:preset.templateSources?.map(source=>source.startsWith('world:')?'world:'+(identityMap?.get(source.slice(6))??worldIdentities.get(source.slice(6))??source.slice(6)):source)});
 const presetMap=new Map<string,string>();
 const library=incoming.presetLibrary as PresetLibrary|undefined,existing=await repository.setting<PresetLibrary>('presetLibrary');
 if(library){
  const items=[...(existing?.items??[])];
  for(const item of library.items){
   const preset=remapPreset(item.preset);
   const sameExisting=items.find(p=>p.id===item.id&&JSON.stringify(p.preset)===JSON.stringify(preset));
   if(sameExisting){presetMap.set(item.id,sameExisting.id);continue;}
   let id=identity('preset',item.id,preset),turns=0;
   while(items.some(p=>p.id===id&&JSON.stringify(p.preset)!==JSON.stringify(preset))){if(++turns>100)throw Error('恢复预设身份冲突过多，请先整理预设库');id=identity('preset',id,items.find(p=>p.id===id));}
   presetMap.set(item.id,id);
   if(!items.some(p=>p.id===id))items.push({id,preset});
  }
  if(mappingReport)for(const [source,target] of presetMap)mappingReport.presets.set(source,target);
  settings.presetLibrary={activeId:existing?.activeId??presetMap.get(library.activeId)??items[0]?.id,items};
 }

 for(const record of records){
  if(record.kind==='character'){
   if(typeof record.modelProfileId==='string'&&profileMap.has(record.modelProfileId)){
    record.modelProfileId=profileMap.get(record.modelProfileId)!;
   }
   if(typeof record.presetId==='string'&&presetMap.has(record.presetId)){
    record.presetId=presetMap.get(record.presetId)!;
   }
   if(typeof record.defaultCoreTemplateId==='string'&&coreTemplateMap.has(record.defaultCoreTemplateId)){
    record.defaultCoreTemplateId=coreTemplateMap.get(record.defaultCoreTemplateId)!;
   }
  }
  if(record.kind==='session'){
   record.memoryProfileId=mapProfile(record.memoryProfileId);
   record.summaryProfileId=mapProfile(record.summaryProfileId);
   record.sceneProfileId=mapProfile(record.sceneProfileId);
   if(record.arc)record.arc.profileId=mapProfile(record.arc.profileId);
   if(record.guideState&&guideTagMap.size){
    record.guideState={...record.guideState,activeTagIds:[...new Set(record.guideState.activeTagIds.map(id=>guideTagMap.get(id)??id))]};
   }
   if(record.temporaryPreset&&(guideTagMap.size||prefTagMap.size)){
    record.temporaryPreset={...record.temporaryPreset,selectedPreferenceIds:[...new Set(record.temporaryPreset.selectedPreferenceIds.map(id=>guideTagMap.get(id)??prefTagMap.get(id)??id))]};
   }
  }
  if(record.kind==='project'&&record.assistantConfig){
   record.assistantConfig.profileId=mapProfile(record.assistantConfig.profileId);
   record.assistantConfig.analysisProfileId=mapProfile(record.assistantConfig.analysisProfileId);
  }
 }
 if(restored.length&&(mergedProfiles.length!==existingProfiles.length||JSON.stringify(mergedProfiles)!==JSON.stringify(existingProfiles)))settings.modelProfiles=mergedProfiles;
 for(const field of ['ragConfig','memoryRetrievalPolicy','preset','promptPreset','uiSettings','writingSettings'])if(incoming[field]!==undefined)settings[field]=field==='promptPreset'?remapPreset(incoming[field] as import('./preset').PromptPreset):incoming[field];
 if(incoming.writingModelConfig!==undefined){const wm=incoming.writingModelConfig as {profileId?:string;analysisProfileId?:string};settings.writingModelConfig={version:1,profileId:profileMap.get(wm.profileId??''),analysisProfileId:profileMap.get(wm.analysisProfileId??'')};}
 if(incoming.globalRoleProfiles!==undefined){
  const existingGlobal=await repository.setting<Record<string,string>>('globalRoleProfiles');
  const g=incoming.globalRoleProfiles as Record<string,string|undefined>,remapped:Record<string,string>={...(existingGlobal&&typeof existingGlobal==='object'&&!Array.isArray(existingGlobal)?existingGlobal:{})};
  for(const k of ['assistantProfileId','storyProfileId','memoryProfileId','summaryProfileId','sceneProfileId','arcProfileId']){
   if(g[k]!==undefined){const target=mapProfile(g[k]);if(target)remapped[k]=target;}
  }
  settings.globalRoleProfiles=remapped;
 }

 // Idempotent, conflict-safe merge for Workshop Library items
 if(incoming.workshopLibrary!==undefined){
  const savedItems=await repository.setting<WorkshopLibraryItem[]>('workshopLibrary');
  const existingItems=Array.isArray(savedItems)?savedItems:[];
  const mergedItems=[...existingItems];
  const itemSig=(item:Pick<WorkshopLibraryItem,'kind'|'name'|'description'|'payloadJson'>)=>JSON.stringify([item.kind,item.name.trim(),(item.description??'').trim(),item.payloadJson]);
  for(const item of incoming.workshopLibrary as WorkshopLibraryItem[]){
   const sig=itemSig(item);
   const sameId=mergedItems.find(x=>x.id===item.id);
   if(sameId&&itemSig(sameId)===sig){mappingReport?.workshopItems?.set(item.id,sameId.id);continue;}
   const sameContent=mergedItems.find(x=>itemSig(x)===sig);
   if(sameContent){mappingReport?.workshopItems?.set(item.id,sameContent.id);continue;}
   if(!sameId){mergedItems.push(structuredClone(item));mappingReport?.workshopItems?.set(item.id,item.id);continue;}
   const restoredName=item.name.endsWith('（恢复）')?item.name:item.name+'（恢复）';
   const restoredSig=itemSig({...item,name:restoredName});
   let id=identity('workshop-item',item.id,sig),turns=0;
   while(mergedItems.some(x=>x.id===id&&itemSig(x)!==sig&&itemSig(x)!==restoredSig)){if(++turns>100)throw Error('恢复工坊资料冲突过多，请先整理工坊资料库');id=identity('workshop-item',id,mergedItems.find(x=>x.id===id));}
   if(!mergedItems.some(x=>x.id===id)){
    mergedItems.push({...structuredClone(item),id,name:restoredName});
   }
   mappingReport?.workshopItems?.set(item.id,id);
  }
  if(mergedItems.length!==existingItems.length||JSON.stringify(mergedItems)!==JSON.stringify(existingItems)){
   settings.workshopLibrary=mergedItems;
  }
 }

 // Idempotent, conflict-safe merge for Workshop Notebook (v2 scratchpad)
 if(incoming.workshopScratchpad!==undefined){
  const incomingNb=incoming.workshopScratchpad as WorkshopNotebook;
  const savedRaw=await repository.setting<unknown>('workshopScratchpad');
  const existingNotes:WorkshopNoteItem[]=savedRaw&&typeof savedRaw==='object'&&!Array.isArray(savedRaw)&&(savedRaw as any).version===2&&Array.isArray((savedRaw as any).notes)
   ?(savedRaw as WorkshopNotebook).notes
   :savedRaw&&typeof savedRaw==='object'&&!Array.isArray(savedRaw)&&typeof (savedRaw as any).content==='string'
    ?[{id:'default-note',title:'标签 1',content:(savedRaw as any).content,createdAt:(savedRaw as any).updatedAt??'',updatedAt:(savedRaw as any).updatedAt??''}]
    :typeof savedRaw==='string'&&savedRaw.length>0
     ?[{id:'default-note',title:'标签 1',content:savedRaw,createdAt:'',updatedAt:''}]
     :[];
  const existingActiveId=savedRaw&&typeof savedRaw==='object'&&!Array.isArray(savedRaw)&&typeof (savedRaw as any).activeNoteId==='string'?(savedRaw as any).activeNoteId:existingNotes[0]?.id;
  const isEmptyDefault=(n:WorkshopNoteItem)=>!n.content.trim()&&/^标签 \d+$/.test(n.title.trim());
  const mergedNotes=existingNotes.filter(n=>!isEmptyDefault(n)||existingNotes.every(isEmptyDefault));
  const noteSig=(n:Pick<WorkshopNoteItem,'title'|'content'>)=>JSON.stringify([n.title.trim(),n.content]);
  let replacedBlank=false;
  for(const note of incomingNb.notes??[]){
   if(isEmptyDefault(note)&&mergedNotes.some(n=>!isEmptyDefault(n)))continue;
   const sig=noteSig(note);
   const sameId=mergedNotes.find(x=>x.id===note.id);
   if(sameId&&noteSig(sameId)===sig){mappingReport?.workshopNotes?.set(note.id,sameId.id);continue;}
   const sameContent=mergedNotes.find(x=>noteSig(x)===sig);
   if(sameContent){mappingReport?.workshopNotes?.set(note.id,sameContent.id);continue;}
   if(!replacedBlank&&!isEmptyDefault(note)&&mergedNotes.length===1&&isEmptyDefault(mergedNotes[0])){
    mergedNotes.splice(0,1,structuredClone(note));
    replacedBlank=true;
    mappingReport?.workshopNotes?.set(note.id,note.id);
    continue;
   }
   if(!sameId){mergedNotes.push(structuredClone(note));mappingReport?.workshopNotes?.set(note.id,note.id);continue;}
   const restoredTitle=note.title.endsWith('（恢复）')?note.title:note.title+'（恢复）';
   const restoredNoteSig=noteSig({...note,title:restoredTitle});
   let id=identity('workshop-note',note.id,sig),turns=0;
   while(mergedNotes.some(x=>x.id===id&&noteSig(x)!==sig&&noteSig(x)!==restoredNoteSig)){if(++turns>100)throw Error('恢复工坊标签冲突过多，请先整理标签薄');id=identity('workshop-note',id,mergedNotes.find(x=>x.id===id));}
   if(!mergedNotes.some(x=>x.id===id)){
    mergedNotes.push({...structuredClone(note),id,title:restoredTitle});
   }
   mappingReport?.workshopNotes?.set(note.id,id);
  }
  if(mergedNotes.length){
   const nextActive=existingActiveId&&mergedNotes.some(n=>n.id===existingActiveId)?existingActiveId:(mergedNotes.some(n=>n.id===incomingNb.activeNoteId)?incomingNb.activeNoteId:mergedNotes[0].id);
   const nextNb:WorkshopNotebook={version:2,activeNoteId:nextActive,notes:mergedNotes};
   if(JSON.stringify(nextNb)!==JSON.stringify(savedRaw)){
    settings.workshopScratchpad=nextNb;
   }
  }
 }

 // Safe restore for Workshop Character Draft (never clobber non-empty customized local draft)
 if(incoming.workshopCharacterDraft!==undefined&&incoming.workshopCharacterDraft!==null){
  const draft=incoming.workshopCharacterDraft as WorkshopCharacterDraftState;
  const incomingTrim=draft.content.trim();
  const templateTrim=DEFAULT_CHARACTER_DRAFT_TEMPLATE.trim();
  if(incomingTrim&&incomingTrim!==templateTrim){
   const localDraft=await repository.setting<WorkshopCharacterDraftState|null>('workshopCharacterDraft');
   const localTrim=localDraft?.content?.trim()??'';
   const localIsBlank=!localTrim||localTrim===templateTrim;
   if(localIsBlank){
    settings.workshopCharacterDraft=structuredClone(draft);
    if(mappingReport)mappingReport.workshopDraft={action:'copy',reason:'本机无自定义人物草稿，将恢复备份中的工坊人物草稿'};
   }else if(localTrim===incomingTrim){
    if(mappingReport)mappingReport.workshopDraft={action:'reuse',reason:'本机已有相同内容的工坊人物草稿，直接复用'};
   }else{
    if(mappingReport)mappingReport.workshopDraft={action:'skip',reason:'本机已有自定义工坊人物草稿，为避免覆盖已跳过恢复'};
   }
  }
 }

 return settings;
}
