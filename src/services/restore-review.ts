import type {RecordEntity,ChapterHistory,Session} from '../core/models';import type {Repository} from '../data/repository';
import type {GuideTag} from '../core/guide';
import {DEFAULT_PREFERENCE_TAGS,type PreferenceTag} from '../core/prompt-reconcile';
import type {CoreTemplate} from '../psychology-core';
import {restoreCopies,type Snapshot} from './snapshot';import {prepareSettingsRestore,type SettingsRestoreMappingReport} from './settings-restore';import {memoryReferences} from './memory/transfer';import {validateMemoryState} from './memory/validation';import {fingerprint} from './psychology/data';import {bookOrigin} from './memory/book-provenance';
import {defaultRag,type RagConfig,type VectorIndex,type VectorIndexDraft} from './rag';
import {planVectorMerge,type VectorMergeStats} from './vector-transfer';
export interface RestoreDiagnostic {id:string;level:'blocked'|'review'|'info';message:string}
export interface RestoreVectorPreview extends VectorMergeStats {sourceModel:string;targetModel:string;willWrite:boolean}
export interface RestoreReview {version:1;sourceFingerprint:string;mapping:{sourceId:string;targetId?:string;kind:string;action:'copy'|'reuse'|'skip';name:string}[];diagnostics:RestoreDiagnostic[];counts:{copy:number;reuse:number;skip:number};settingsCounts?:{copy:number;reuse:number;skip:number};canApply:boolean;vectorPreview?:RestoreVectorPreview}
interface PrivateReview {repository:Repository;snapshot:Snapshot;current:RecordEntity[];history:ChapterHistory[];copies:ReturnType<typeof restoreCopies>;settingsGuards:{key:string;revision:string|undefined}[];settings:Record<string,unknown>;settingsCounts:{copy:number;reuse:number;skip:number};vectorStats?:VectorMergeStats}
const privateReviews=new WeakMap<RestoreReview,PrivateReview>();
const settingsKeys=['modelConfig','modelProfiles','activeModelProfile','globalRoleProfiles','promptPreset','presetLibrary','preset','ragConfig','memoryRetrievalPolicy','uiSettings','writingSettings','writingModelConfig','userGuideTags','userPreferenceTags','userCoreTemplates','workshopLibrary','workshopScratchpad','workshopCharacterDraft'];
function alignRestoredSettingsIds(records:RecordEntity[],current:RecordEntity[],maps:{profiles:ReadonlyMap<string,string>;presets:ReadonlyMap<string,string>;coreTemplates:ReadonlyMap<string,string>;guideTags:ReadonlyMap<string,string>;preferenceTags:ReadonlyMap<string,string>}){
 if(!maps.profiles.size&&!maps.presets.size&&!maps.coreTemplates.size&&!maps.guideTags.size&&!maps.preferenceTags.size)return;
 const findMatches=(record:RecordEntity)=>current.filter(item=>item.kind===record.kind&&!item.deletedAt&&(item.id===record.id||item.restoredFrom===(record.restoredFrom??record.id)));
 const alignField=(value:string|undefined,existingValues:(string|undefined)[],map:ReadonlyMap<string,string>)=>{if(!value)return value;const mapped=map.get(value);if(!mapped)return value;return existingValues.includes(mapped)&&!existingValues.includes(value)?mapped:value;};
 const alignIdList=(values:string[],existingLists:(string[]|undefined)[],map:ReadonlyMap<string,string>)=>{
  if(!values.length||!map.size)return values;
  const remapped=[...new Set(values.map(id=>map.get(id)??id))];
  const remappedJson=JSON.stringify(remapped),origJson=JSON.stringify(values);
  if(remappedJson===origJson)return values;
  const matchesRemapped=existingLists.some(list=>list&&JSON.stringify(list)===remappedJson);
  const matchesOrig=existingLists.some(list=>list&&JSON.stringify(list)===origJson);
  return matchesRemapped&&!matchesOrig?remapped:values;
 };
 for(const record of records){
  const matches=findMatches(record);if(!matches.length)continue;
  if(record.kind==='character'){
   const cMatches=matches.filter((m):m is Extract<RecordEntity,{kind:'character'}>=>m.kind==='character');
   if(typeof record.modelProfileId==='string'){
    record.modelProfileId=alignField(record.modelProfileId,cMatches.map(m=>m.modelProfileId??undefined),maps.profiles);
   }
   if(typeof record.presetId==='string'){
    record.presetId=alignField(record.presetId,cMatches.map(m=>m.presetId??undefined),maps.presets);
   }
   if(typeof record.defaultCoreTemplateId==='string'){
    record.defaultCoreTemplateId=alignField(record.defaultCoreTemplateId,cMatches.map(m=>m.defaultCoreTemplateId??undefined),maps.coreTemplates);
   }
  }
  if(record.kind==='session'){
   const sMatches=matches.filter((m):m is Session=>m.kind==='session');
   record.memoryProfileId=alignField(record.memoryProfileId,sMatches.map(m=>m.memoryProfileId),maps.profiles);
   record.summaryProfileId=alignField(record.summaryProfileId,sMatches.map(m=>m.summaryProfileId),maps.profiles);
   record.sceneProfileId=alignField(record.sceneProfileId,sMatches.map(m=>m.sceneProfileId),maps.profiles);
   if(record.arc?.profileId){
    record.arc.profileId=alignField(record.arc.profileId,sMatches.map(m=>m.arc?.profileId),maps.profiles);
   }
   if(record.guideState?.activeTagIds?.length){
    record.guideState={...record.guideState,activeTagIds:alignIdList(record.guideState.activeTagIds,sMatches.map(m=>m.guideState?.activeTagIds),maps.guideTags)};
   }
   if(record.temporaryPreset?.selectedPreferenceIds?.length){
    const combinedPrefMap=new Map<string,string>([...maps.preferenceTags,...maps.guideTags]);
    record.temporaryPreset={...record.temporaryPreset,selectedPreferenceIds:alignIdList(record.temporaryPreset.selectedPreferenceIds,sMatches.map(m=>m.temporaryPreset?.selectedPreferenceIds),combinedPrefMap)};
   }
  }
  if(record.kind==='project'&&record.assistantConfig){
   const pMatches=matches.filter((m):m is Extract<RecordEntity,{kind:'project'}>=>m.kind==='project');
   record.assistantConfig.profileId=alignField(record.assistantConfig.profileId,pMatches.map(m=>m.assistantConfig?.profileId),maps.profiles);
   record.assistantConfig.analysisProfileId=alignField(record.assistantConfig.analysisProfileId,pMatches.map(m=>m.assistantConfig?.analysisProfileId),maps.profiles);
  }
 }
}
export async function inspectRestore(repository:Repository,input:Snapshot,options:{includeVectorIndex?:boolean}={}):Promise<RestoreReview>{
 const includeVectorIndex=options.includeVectorIndex??Boolean(input.vectorIndexBackup);
 const sourceFingerprint=fingerprint(JSON.stringify(input)),snapshot=structuredClone(input),current=await repository.list(),history=await repository.history(),settingsGuards:{key:string;revision:string|undefined}[]=[];
 const guardKeySet=new Set<string>();
 const addGuard=async(key:string)=>{if(guardKeySet.has(key))return;guardKeySet.add(key);const state=await repository.settingState(key);settingsGuards.push({key,revision:state.revision});};
 if(snapshot.settings)for(const key of settingsKeys)await addGuard(key);
 const preSettingMap:SettingsRestoreMappingReport={profiles:new Map<string,string>(),presets:new Map<string,string>(),guideTags:new Map<string,string>(),preferenceTags:new Map<string,string>(),coreTemplates:new Map<string,string>(),workshopItems:new Map<string,string>(),workshopNotes:new Map<string,string>()};
 if(snapshot.settings)await prepareSettingsRestore(repository,snapshot.settings,[],undefined,preSettingMap);
 alignRestoredSettingsIds(snapshot.records,current,{profiles:preSettingMap.profiles,presets:preSettingMap.presets,coreTemplates:preSettingMap.coreTemplates!,guideTags:preSettingMap.guideTags!,preferenceTags:preSettingMap.preferenceTags!});
 const copies=restoreCopies(snapshot,current,history),diagnostics:RestoreDiagnostic[]=[],incoming=new Set(snapshot.records.filter(r=>!r.deletedAt).map(r=>r.id)),created=new Set(copies.records.map(r=>r.id));
 const [localGuideTags,localPrefTags]=await Promise.all([
  repository.setting<GuideTag[]>('userGuideTags'),
  repository.setting<PreferenceTag[]>('userPreferenceTags'),
 ]);
 const availableGuideTagIds=new Set<string>([
  ...(Array.isArray(localGuideTags)?localGuideTags.map(t=>t.id):[]),
  ...preSettingMap.guideTags!.keys(),
  ...preSettingMap.guideTags!.values(),
 ]);
 const availablePrefTagIds=new Set<string>([
  ...DEFAULT_PREFERENCE_TAGS.map(t=>t.id),
  ...availableGuideTagIds,
  ...(Array.isArray(localPrefTags)?localPrefTags.map(t=>t.id):[]),
  ...preSettingMap.preferenceTags!.keys(),
  ...preSettingMap.preferenceTags!.values(),
 ]);
 for(const record of snapshot.records.filter(r=>!r.deletedAt)){
  const stateRefs:string[]=[],embedded=new Set(record.kind==='session'?record.stateBase?.evidence.map(m=>m.id)??[]:[]),states=record.kind==='session'?[record.auxiliary,record.stateBase?.auxiliary]:record.kind==='message'?[record.auxiliary?.before,record.auxiliary?.after,record.auxiliaryBaseline?.state]:[];
  for(const state of states)if(state){stateRefs.push(...state.sources.map(s=>s.id));for(const s of state.psychology?.initialization??[])if(!['config','provided-state'].includes(s.sourceId))stateRefs.push(s.sourceId);}
  if((record.kind==='session'||record.kind==='project')&&record.presetMacros)stateRefs.push(...(record.presetMacros.sources??[]).map(s=>s.id));
  if(record.kind==='session'){
   stateRefs.push(...record.psychology?.initialEntryIds??[]);
   if(record.arc){
    for(const event of record.arc.events){
     for(const source of event.sources)stateRefs.push(source.messageId);
     if(event.promotedWorldEntryId)stateRefs.push(event.promotedWorldEntryId);
    }
   }
   if(record.guideState?.activeTagIds?.length){
    const missingGuideTags=record.guideState.activeTagIds.filter(id=>!availableGuideTagIds.has(id));
    if(missingGuideTags.length){
     diagnostics.push({id:record.id,level:'review',message:'导演纸条引用了未包含在备份或本机中的自定义便签 ID（已保留原 ID，恢复后可在导演面板补建或取消勾选）：'+missingGuideTags.join('、')});
    }
   }
   if(record.temporaryPreset?.selectedPreferenceIds?.length){
    const missingPrefTags=record.temporaryPreset.selectedPreferenceIds.filter(id=>!availablePrefTagIds.has(id));
    if(missingPrefTags.length){
     diagnostics.push({id:record.id,level:'info',message:'临时调和预设引用了未包含在备份或本机中的自定义偏好标签 ID（已保留调和正文与原 ID）：'+missingPrefTags.join('、')});
    }
   }
  }
  for(const id of new Set([...memoryReferences(record),...stateRefs.filter(id=>!embedded.has(id))]))if(!incoming.has(id))diagnostics.push({id:record.id,level:'review',message:'关联来源未包含在所选范围，不能自动采信或绑定同名资料：'+id});
  if(record.kind==='session'&&!record.conversationType)diagnostics.push({id:record.id,level:'review',message:'旧会话未明确主线/小剧场；恢复只保留旧身份，不自动升级为主线'});
  if(record.kind==='session'&&record.psychology?.initialSchema&&!record.psychology.schemaConversion)diagnostics.push({id:record.id,level:'review',message:'结构资料仅保留，未审核转换；不自动执行MVU schema或脚本'});
  const name='title'in record?record.title:'name'in record?record.name:'';if(name&&current.some(r=>r.kind===record.kind&&r.id!==record.id&&!r.deletedAt&&('title'in r?r.title:'name'in r?r.name:'')===name))diagnostics.push({id:record.id,level:'review',message:'同名异ID，保持不同身份，复制时另名，不按名称合并'});
 }
 const settingMap:SettingsRestoreMappingReport={profiles:new Map<string,string>(),presets:new Map<string,string>(),guideTags:new Map<string,string>(),preferenceTags:new Map<string,string>(),coreTemplates:new Map<string,string>(),workshopItems:new Map<string,string>(),workshopNotes:new Map<string,string>()},settings=snapshot.settings?await prepareSettingsRestore(repository,snapshot.settings,copies.records,copies.identityMap,settingMap):{};if(!snapshot.settings&&copies.records.length)await prepareSettingsRestore(repository,{},copies.records);
 const after=[...current,...copies.records];try{validateMemoryState(after);}catch(e){diagnostics.push({id:'graph',level:'blocked',message:'恢复后的身份或权限结构无效：'+String(e)});}
 for(const r of copies.records)if(r.kind==='session'&&(r.memorySnapshot?.state==='needs-recovery'||r.candidateRecovery||(r.sourceData as any)?.auxiliaryBranchRecovery&&!r.auxiliary?.psychology?.initialized))diagnostics.push({id:r.id,level:'review',message:'恢复后仍需人工恢复状态/底本；复制成功不代表可立即发送'});
 const owners=new Map<string,string[]>();for(const r of after)if(r.kind==='worldBook'&&!r.deletedAt){const o=bookOrigin(r);if(o){const key=JSON.stringify([o.scope,o.ownerId]);owners.set(key,[...(owners.get(key)??[]),r.id]);}}for(const ids of owners.values())if(ids.length>1)diagnostics.push({id:ids.join(','),level:'review',message:'同归属存在多本原生导出书，保留全部原件；需要后续选择映射，不自动覆盖'});
 let vectorPreview:RestoreVectorPreview|undefined;
 let vectorStats:VectorMergeStats|undefined;
 if(includeVectorIndex&&snapshot.vectorIndexBackup){
  await addGuard('vectorIndex');
  await addGuard('ragConfig');
  const [localIndexState,localRagState,draftState]=await Promise.all([
   repository.settingState<VectorIndex>('vectorIndex'),
   repository.settingState<RagConfig>('ragConfig'),
   repository.indexProgressState<VectorIndexDraft>(),
  ]);
  const effectiveRag=(settings.ragConfig as RagConfig|undefined)??localRagState.value??defaultRag;
  const draftItemCount=draftState.value?.items?.length??0;
  const plan=planVectorMerge(after,localIndexState.value,snapshot.vectorIndexBackup,effectiveRag,{
   identityMap:copies.identityMap,
   hasDraft:draftItemCount>0,
   draftItemCount,
  });
  vectorStats=plan.stats;
  vectorPreview={...plan.stats,sourceModel:plan.sourceModel,targetModel:plan.targetModel,willWrite:plan.willWrite};
  if(plan.willWrite&&plan.nextIndex){
   settings.vectorIndex=plan.nextIndex;
   diagnostics.push({id:'vectorIndex',level:'info',message:`已发布向量索引可原子激活 ${plan.stats.imported} 段（保留本机已有 ${plan.stats.reusedLocal} 段）；不含 API Key，搜索时仍需生成查询向量。`});
  }
  if(plan.stats.skippedIncompatibleModel>0){
   diagnostics.push({id:'vectorIndex',level:'review',message:`备份向量属于模型 ${plan.sourceModel}，与目标模型 ${plan.targetModel} 或接口不兼容，已跳过 ${plan.stats.skippedIncompatibleModel} 段，绝不混入检索。`});
  }
  if(plan.stats.skippedIncompatibleDimension>0){
   diagnostics.push({id:'vectorIndex',level:'review',message:`备份中有 ${plan.stats.skippedIncompatibleDimension} 段向量维度与本机索引不一致，已跳过。`});
  }
  if(plan.stats.skippedMissingOrModifiedSource>0){
   diagnostics.push({id:'vectorIndex',level:'info',message:`备份中有 ${plan.stats.skippedMissingOrModifiedSource} 段向量对应来源缺失或正文已改（例如冲突改名），已自动跳过。`});
  }
  if(plan.stats.preservedLocalDraft){
   diagnostics.push({id:'vectorIndexDraft',level:'info',message:`本机未完成的索引草稿进度（${plan.stats.draftItemCount} 段）将完整保留，不会被备份恢复覆盖。`});
  }
 }
 const mapping:RestoreReview['mapping']=snapshot.records.filter(r=>!r.deletedAt).map(r=>{const targetId=copies.identityMap.get(r.id);return {sourceId:r.id,targetId,kind:r.kind,action:!targetId?'skip' as const:created.has(targetId)?'copy' as const:'reuse' as const,name:'title'in r?r.title:'name'in r?r.name:r.kind};});
 const [oldProfiles,oldPresets,oldCoreTemplates,oldWorkshopItems,oldWorkshopNb]=await Promise.all([
  repository.setting<{id:string}[]>('modelProfiles'),
  repository.setting<{items:{id:string}[]}>('presetLibrary'),
  repository.setting<CoreTemplate[]>('userCoreTemplates'),
  repository.setting<{id:string;name:string}[]>('workshopLibrary'),
  repository.setting<{notes?:{id:string;title:string}[]}>('workshopScratchpad'),
 ]);
 const settingsMapping:RestoreReview['mapping']=[];
 for(const [sourceId,targetId] of settingMap.profiles){settingsMapping.push({sourceId,targetId,kind:'modelProfile',action:oldProfiles?.some(p=>p.id===targetId)?'reuse':'copy',name:'恢复连接（不含Key）'});}
 for(const [sourceId,targetId] of settingMap.presets){settingsMapping.push({sourceId,targetId,kind:'preset',action:oldPresets?.items.some(p=>p.id===targetId)?'reuse':'copy',name:'恢复预设'});}
 for(const [sourceId,targetId] of settingMap.guideTags!){const tag=(settings.userGuideTags as GuideTag[]|undefined)?.find(t=>t.id===targetId)??(Array.isArray(localGuideTags)?localGuideTags.find(t=>t.id===targetId):undefined);settingsMapping.push({sourceId,targetId,kind:'guideTag',action:Array.isArray(localGuideTags)&&localGuideTags.some(t=>t.id===targetId)?'reuse':'copy',name:tag?`导演便签 · ${tag.label}`:'导演便签'});}
 for(const [sourceId,targetId] of settingMap.preferenceTags!){const tag=(settings.userPreferenceTags as PreferenceTag[]|undefined)?.find(t=>t.id===targetId)??(Array.isArray(localPrefTags)?localPrefTags.find(t=>t.id===targetId):undefined);settingsMapping.push({sourceId,targetId,kind:'preferenceTag',action:Array.isArray(localPrefTags)&&localPrefTags.some(t=>t.id===targetId)?'reuse':'copy',name:tag?`风格偏好 · ${tag.label}`:'风格偏好'});}
 for(const [sourceId,targetId] of settingMap.coreTemplates!){const tpl=(settings.userCoreTemplates as CoreTemplate[]|undefined)?.find(t=>t.id===targetId)??(Array.isArray(oldCoreTemplates)?oldCoreTemplates.find(t=>t.id===targetId):undefined);settingsMapping.push({sourceId,targetId,kind:'coreTemplate',action:Array.isArray(oldCoreTemplates)&&oldCoreTemplates.some(t=>t.id===targetId)?'reuse':'copy',name:tpl?`角色心境模板 · ${tpl.name}`:'角色心境模板'});}
 for(const [sourceId,targetId] of settingMap.workshopItems!){const item=(settings.workshopLibrary as {id:string;name:string}[]|undefined)?.find(x=>x.id===targetId)??(Array.isArray(oldWorkshopItems)?oldWorkshopItems.find(x=>x.id===targetId):undefined);settingsMapping.push({sourceId,targetId,kind:'workshopItem',action:Array.isArray(oldWorkshopItems)&&oldWorkshopItems.some(x=>x.id===targetId)?'reuse':'copy',name:item?`工坊资料 · ${item.name}`:'工坊资料'});}
 const oldNotes=Array.isArray(oldWorkshopNb?.notes)?oldWorkshopNb!.notes:[];
 const nextNotes=Array.isArray((settings.workshopScratchpad as {notes?:{id:string;title:string}[]}|undefined)?.notes)?(settings.workshopScratchpad as {notes:{id:string;title:string}[]}).notes:[];
 for(const [sourceId,targetId] of settingMap.workshopNotes!){const note=nextNotes.find(x=>x.id===targetId)??oldNotes.find(x=>x.id===targetId);settingsMapping.push({sourceId,targetId,kind:'workshopNote',action:oldNotes.some(x=>x.id===targetId)?'reuse':'copy',name:note?`工坊标签 · ${note.title}`:'工坊标签'});}
 if(settingMap.workshopDraft){
  settingsMapping.push({sourceId:'workshopCharacterDraft',targetId:settingMap.workshopDraft.action==='skip'?undefined:'workshopCharacterDraft',kind:'workshopDraft',action:settingMap.workshopDraft.action,name:'工坊人物草稿'});
  diagnostics.push({id:'workshopCharacterDraft',level:settingMap.workshopDraft.action==='skip'?'review':'info',message:settingMap.workshopDraft.reason});
 }
 mapping.push(...settingsMapping);
 const settingsCounts={
  copy:settingsMapping.filter(m=>m.action==='copy').length,
  reuse:settingsMapping.filter(m=>m.action==='reuse').length,
  skip:settingsMapping.filter(m=>m.action==='skip').length,
 };
 const review:RestoreReview={version:1,sourceFingerprint,mapping,diagnostics,counts:{copy:copies.records.length,reuse:copies.identical,skip:copies.skipped},settingsCounts,canApply:!diagnostics.some(d=>d.level==='blocked'),...(vectorPreview?{vectorPreview}:{})};
 privateReviews.set(review,{repository,snapshot,current,history,copies,settingsGuards,settings,settingsCounts,vectorStats});return review;
}
export async function applyRestoreReview(repository:Repository,review:RestoreReview,confirmed:boolean){const prepared=privateReviews.get(review);if(!prepared||prepared.repository!==repository||!confirmed)throw Error('请重新检查恢复映射并明确确认');if(!review.canApply)throw Error('恢复含阻断项，未写入');
 const {current,history,settingsGuards,settingsCounts,vectorStats}=prepared,copies=structuredClone(prepared.copies),records=copies.records,settings=prepared.settings;
 const baseline=prepared.snapshot.mirror&&!prepared.snapshot.selection?prepared.snapshot.syncBaseline:undefined;
 await repository.restoreBatch(records,copies.history,settings,current,{settings:settingsGuards,history},baseline);privateReviews.delete(review);return {created:records.length,reused:copies.identical,skipped:copies.skipped,settingsCreated:settingsCounts.copy,settingsReused:settingsCounts.reuse,settingsSkipped:settingsCounts.skip,...(vectorStats?{vectorRestore:vectorStats}:{})};
}

