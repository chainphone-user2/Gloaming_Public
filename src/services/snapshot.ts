import {compactRecordSources} from './storage-compaction';
import {isBlobUri,resolveBlobToDataUrl} from './blob-store';
const identityFields=['characterId','projectId','sessionId','personaId','bookId','targetId','branchOf','branchAt','historyBookId','historyForSessionId','historySessionId'];
const identityLists=['supersedes','worldBookIds','auxiliaryWorldBookIds','worldIds','summaryIds'];
import {visitSelectionReferences} from '../core/entity-references';
import {validateCompletionConnection,validateCompletionTemplates} from '../core/completion-templates';
import {pickGenerationParameters} from '../core/generation-parameters';
import {validateMemoryRetrievalPolicy} from '../core/memory-retrieval';
import {validatePreset} from './st-preset';
import {extendEvidenceMapping} from './state-evidence';
import {exportMacroRecords} from './preset-macro-state';
import {validateMemoryRecord} from './memory/validation';
import {remapMemory,memoryReferences} from './memory/transfer';
import {validatePsychologyRecord} from './psychology/validation';
import {validateAuxiliaryRecord,remapAuxiliary} from './auxiliary/state';
import {validateRetrievalConfig} from './retrieval-connection';
import {selectBackup,type BackupPart} from './backup-selection';
import {parsePreset} from './preset';import {normalizeBase,type ModelConfig} from './provider';
import {newId} from '../core/id';import {duplicateName,type RecordEntity,type ChapterHistory} from '../core/models';import type {Repository} from '../data/repository';
import type {RagConfig,VectorIndex} from './rag';
import {buildPublishedVectorBundle,filterVectorBundleForRecords,validatePublishedVectorBundle,type PublishedVectorBundle} from './vector-transfer';
import {validateMessageCharacterStateSnapshot,validateSessionCharacterState,validateSessionGuideFields,validateUserCoreTemplates,validateUserGuideTags,validateUserPreferenceTags} from './director-arc-validation';
export interface SnapshotSyncBaseline {sourceDeviceId:string;sequence:number}
export interface Snapshot {format:'narrative-workbench-snapshot';version:1;records:RecordEntity[];history:ChapterHistory[];settings?:Record<string,unknown>;selection?:{parts:string[];dependencies:number};mirror?:boolean;syncBaseline?:SnapshotSyncBaseline;vectorIndexBackup?:PublishedVectorBundle}
export interface SnapshotPreflight {bytes:number;activeRecords:number;history:number;byKind:Record<string,number>;warnings:string[];vectorItems:number}
export function preflightSnapshot(snapshot:Snapshot):SnapshotPreflight {const json=JSON.stringify(snapshot),bytes=new TextEncoder().encode(json).byteLength,byKind:Record<string,number>={};let longest=0;for(const record of snapshot.records){if(record.deletedAt)continue;byKind[record.kind]=(byKind[record.kind]??0)+1;if(record.kind==='message')longest=Math.max(longest,record.text.length);}const warnings:string[]=[];if(bytes>25*1024*1024)warnings.push('文件超过25MB，导入前请保留原文件并确认浏览器可用空间。');if(snapshot.records.filter(record=>!record.deletedAt).length>10000)warnings.push('活跃资料超过10000条，建议按范围分批导出。');if(longest>200000)warnings.push('存在超过200000字的单条消息，预览、导入和模型上下文可能较慢。');return {bytes,activeRecords:snapshot.records.filter(record=>!record.deletedAt).length,history:snapshot.history.length,byKind,warnings,vectorItems:snapshot.vectorIndexBackup?.items.length??0};}
function cleanConfig(raw:any):ModelConfig {if(!raw||!['gemini','openai'].includes(raw.kind)||typeof raw.model!=='string')throw Error('备份模型配置无效');const config:ModelConfig={kind:raw.kind,baseUrl:raw.baseUrl,model:raw.model,stream:raw.stream!==false};if(raw.geminiTransport!==undefined){if(!['direct','workbench'].includes(raw.geminiTransport))throw Error('Gemini访问方式无效');config.geminiTransport=raw.geminiTransport;}validateCompletionConnection(raw);if(raw.apiMode!==undefined)config.apiMode=raw.apiMode;if(raw.completionTemplates!==undefined)config.completionTemplates=validateCompletionTemplates(raw.completionTemplates);config.baseUrl=normalizeBase(config);for(const field of ['temperature','topP','maxTokens','contextTokens'] as const)if(raw[field]!==undefined){if(!Number.isFinite(raw[field])||raw[field]<0)throw Error('备份生成参数无效');config[field]=raw[field];}const extra=Object.fromEntries(['topK','seed','presencePenalty','frequencyPenalty','stop','reasoningEffort'].filter(key=>raw[key]!==undefined).map(key=>[key,raw[key]]));Object.assign(config,pickGenerationParameters(extra));return config;}
function restoredPreset(raw:unknown){if(raw&&typeof raw==='object'&&(raw as any).version===1&&Array.isArray((raw as any).blocks)){validatePreset(raw as import('./preset').PromptPreset);return structuredClone(raw) as import('./preset').PromptPreset;}return parsePreset(raw);}
function validateWorkshopLibrarySetting(raw:unknown){
 if(!Array.isArray(raw)||raw.length>500)throw Error('工坊资料库格式无效');
 const validKinds=new Set(['character','worldbook','psychology','preset']);
 const seen=new Set<string>();
 const out:Array<Record<string,unknown>>=[];
 for(const item of raw){
  if(!item||typeof item!=='object'||Array.isArray(item))throw Error('工坊资料条目格式无效');
  const rec=item as Record<string,unknown>;
  if(typeof rec.id!=='string'||!rec.id.trim()||rec.id.length>512||seen.has(rec.id))throw Error('工坊资料身份无效或重复');
  if(typeof rec.kind!=='string'||!validKinds.has(rec.kind))throw Error('工坊资料类型无效');
  if(typeof rec.name!=='string'||!rec.name.trim()||rec.name.length>256)throw Error('工坊资料名称无效');
  if(typeof rec.payloadJson!=='string'||!rec.payloadJson.trim()||rec.payloadJson.length>2_000_000)throw Error('工坊资料内容无效或超出容量上限');
  if(rec.description!==undefined&&(typeof rec.description!=='string'||rec.description.length>4000))throw Error('工坊资料说明无效');
  if(rec.summary!==undefined&&(typeof rec.summary!=='string'||rec.summary.length>1000))throw Error('工坊资料摘要无效');
  seen.add(rec.id);
  out.push({
   id:rec.id.trim(),
   kind:rec.kind,
   name:rec.name.trim(),
   ...(typeof rec.description==='string'&&rec.description.trim()?{description:rec.description.trim()}:{}),
   summary:typeof rec.summary==='string'&&rec.summary.trim()?rec.summary.trim():rec.name.trim(),
   payloadJson:rec.payloadJson,
   createdAt:typeof rec.createdAt==='string'?rec.createdAt:'',
   updatedAt:typeof rec.updatedAt==='string'?rec.updatedAt:'',
  });
 }
 return out;
}
function validateWorkshopScratchpadSetting(raw:unknown){
 if(typeof raw==='string'){
  if(raw.length>500_000)throw Error('工坊标签内容超出容量上限');
  return {version:2 as const,activeNoteId:'default-note',notes:[{id:'default-note',title:'标签 1',content:raw,createdAt:'',updatedAt:''}]};
 }
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('工坊标签薄格式无效');
 const obj=raw as Record<string,unknown>;
 if(obj.version===2&&Array.isArray(obj.notes)){
  if(obj.notes.length>500)throw Error('工坊标签薄条目过多');
  const seen=new Set<string>();
  const notes:Array<{id:string;title:string;content:string;createdAt:string;updatedAt:string}>=[];
  for(const entry of obj.notes){
   if(!entry||typeof entry!=='object'||Array.isArray(entry))throw Error('工坊标签条目无效');
   const n=entry as Record<string,unknown>;
   if(typeof n.id!=='string'||!n.id.trim()||n.id.length>512||seen.has(n.id))throw Error('工坊标签身份无效或重复');
   if(typeof n.title!=='string'||n.title.length>256)throw Error('工坊标签标题无效');
   if(typeof n.content!=='string'||n.content.length>500_000)throw Error('工坊标签内容无效或超出容量上限');
   seen.add(n.id);
   notes.push({
    id:n.id.trim(),
    title:n.title.trim()||`标签 ${notes.length+1}`,
    content:n.content,
    createdAt:typeof n.createdAt==='string'?n.createdAt:'',
    updatedAt:typeof n.updatedAt==='string'?n.updatedAt:'',
   });
  }
  const activeNoteId=typeof obj.activeNoteId==='string'&&notes.some(n=>n.id===obj.activeNoteId)?obj.activeNoteId:(notes[0]?.id??'default-note');
  return {version:2 as const,activeNoteId,notes};
 }
 if(typeof obj.content==='string'){
  if(obj.content.length>500_000)throw Error('工坊标签内容超出容量上限');
  const updatedAt=typeof obj.updatedAt==='string'?obj.updatedAt:'';
  return {version:2 as const,activeNoteId:'default-note',notes:[{id:'default-note',title:'标签 1',content:obj.content,createdAt:updatedAt,updatedAt}]};
 }
 throw Error('工坊标签薄格式无效');
}
function validateWorkshopCharacterDraftSetting(raw:unknown){
 if(raw===null)return null;
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('工坊人物草稿格式无效');
 const obj=raw as Record<string,unknown>;
 if(typeof obj.content!=='string'||obj.content.length>500_000)throw Error('工坊人物草稿内容无效或超出容量上限');
 return {
  version:1 as const,
  content:obj.content,
  finalized:Boolean(obj.finalized),
  updatedAt:typeof obj.updatedAt==='string'?obj.updatedAt:'',
 };
}
export function validatedSettings(raw:Record<string,unknown>){const result:Record<string,unknown>={};if(raw.memoryRetrievalPolicy!==undefined)result.memoryRetrievalPolicy=validateMemoryRetrievalPolicy(raw.memoryRetrievalPolicy);if(raw.modelConfig)result.modelConfig=cleanConfig(raw.modelConfig);if(raw.modelProfiles!==undefined){if(!Array.isArray(raw.modelProfiles))throw Error('连接库无效');result.modelProfiles=raw.modelProfiles.map(p=>{if(typeof p?.id!=='string'||typeof p.name!=='string')throw Error('连接身份无效');return {id:p.id,name:p.name,config:cleanConfig(p.config)};});}if(typeof raw.activeModelProfile==='string')result.activeModelProfile=raw.activeModelProfile;if(typeof raw.preset==='string')result.preset=raw.preset;if(raw.promptPreset)result.promptPreset=restoredPreset(raw.promptPreset);if(raw.presetLibrary){const lib=raw.presetLibrary as any;if(!Array.isArray(lib.items)||!lib.items.some((p:any)=>p.id===lib.activeId))throw Error('预设库无效');result.presetLibrary={activeId:lib.activeId,items:lib.items.map((p:any)=>({id:String(p.id),preset:restoredPreset(p.preset)}))};}if(raw.uiSettings){const value=raw.uiSettings as any;if(!['grayscale','sage','sand','night','custom'].includes(value.theme)||!Number.isInteger(value.fontSize)||value.fontSize<13||value.fontSize>24||value.background!==undefined&&(typeof value.background!=='string'||!/^data:image\/(png|jpeg|webp);base64,/.test(value.background)||value.background.length>8*1024*1024))throw Error('外观设置无效');result.uiSettings={...value,theme:value.theme,fontSize:value.fontSize,background:value.background};}if(raw.ragConfig){const c=raw.ragConfig as any;if(typeof c.embedUrl!=='string'||typeof c.rerankUrl!=='string'||typeof c.model!=='string'||!Number.isInteger(c.topK)||c.topK<1||c.topK>12)throw Error('检索配置无效');result.ragConfig=validateRetrievalConfig(c);}if(raw.writingSettings!==undefined&&raw.writingSettings&&typeof raw.writingSettings==='object'&&!Array.isArray(raw.writingSettings))result.writingSettings=structuredClone(raw.writingSettings);if(raw.writingModelConfig!==undefined&&raw.writingModelConfig&&typeof raw.writingModelConfig==='object'&&!Array.isArray(raw.writingModelConfig))result.writingModelConfig=structuredClone(raw.writingModelConfig);if(raw.globalRoleProfiles!==undefined&&raw.globalRoleProfiles&&typeof raw.globalRoleProfiles==='object'&&!Array.isArray(raw.globalRoleProfiles)){const g=raw.globalRoleProfiles as Record<string,unknown>,clean:Record<string,string>={};for(const k of ['assistantProfileId','storyProfileId','memoryProfileId','summaryProfileId','sceneProfileId','arcProfileId'])if(typeof g[k]==='string'&&g[k])clean[k]=g[k] as string;result.globalRoleProfiles=clean;}if(raw.userGuideTags!==undefined)result.userGuideTags=validateUserGuideTags(raw.userGuideTags);if(raw.userPreferenceTags!==undefined)result.userPreferenceTags=validateUserPreferenceTags(raw.userPreferenceTags);if(raw.userCoreTemplates!==undefined)result.userCoreTemplates=validateUserCoreTemplates(raw.userCoreTemplates);if(raw.workshopLibrary!==undefined)result.workshopLibrary=validateWorkshopLibrarySetting(raw.workshopLibrary);if(raw.workshopScratchpad!==undefined)result.workshopScratchpad=validateWorkshopScratchpadSetting(raw.workshopScratchpad);if(raw.workshopCharacterDraft!==undefined)result.workshopCharacterDraft=validateWorkshopCharacterDraftSetting(raw.workshopCharacterDraft);return result;}
export function selectSnapshot(snapshot:Snapshot,kinds:string[]){
 const byId=new Map(snapshot.records.map(r=>[r.id,r])),selected=new Set(snapshot.records.filter(r=>kinds.includes(r.kind)).map(r=>r.id)),pending=[...selected];
 const add=(id:string|null|undefined)=>{if(id&&!selected.has(id)&&byId.has(id)){selected.add(id);pending.push(id);}};
 for(let at=0;at<pending.length;at++){const record=byId.get(pending[at])!;memoryReferences(record).forEach(add);visitSelectionReferences(record,add);}
 const filteredRecords=snapshot.records.filter(r=>selected.has(r.id));
 return {...snapshot,records:filteredRecords,history:snapshot.history.filter(h=>selected.has(h.chapterId)),syncBaseline:undefined,...(snapshot.vectorIndexBackup?{vectorIndexBackup:filterVectorBundleForRecords(snapshot.vectorIndexBackup,filteredRecords)}:{})};
}
async function inlineBlobMedia(repository:Repository,record:RecordEntity):Promise<RecordEntity>{
 if(record.deletedAt)return record;
 if((record.kind==='character'||record.kind==='persona')&&isBlobUri(record.avatar)){
  const dataUrl=await resolveBlobToDataUrl(repository,record.avatar);
  if(!dataUrl)throw Error(`导出失败：外置图片字节缺失（${record.kind}/${record.id}），请重新上传头像后再导出完整备份。`);
  return {...record,avatar:dataUrl};
 }
 if(record.kind==='session'&&isBlobUri(record.userAvatar)){
  const dataUrl=await resolveBlobToDataUrl(repository,record.userAvatar);
  if(!dataUrl)throw Error(`导出失败：会话头像外置图片字节缺失（${record.id}），请重新绑定人设后再导出完整备份。`);
  return {...record,userAvatar:dataUrl};
 }
 return record;
}
export async function exportSnapshot(repository:Repository,options:{includeVectorIndex?:boolean}={}):Promise<Snapshot>{
 const baseSettingKeys=['modelConfig','modelProfiles','activeModelProfile','globalRoleProfiles','preset','promptPreset','presetLibrary','ragConfig','memoryRetrievalPolicy','uiSettings','writingSettings','writingModelConfig','userGuideTags','userPreferenceTags','userCoreTemplates','workshopLibrary','workshopScratchpad','workshopCharacterDraft'] as const;
 const settingKeys=options.includeVectorIndex?[...baseSettingKeys,'vectorIndex'] as const:baseSettingKeys;
 const atomic=await repository.readAtomicSnapshotData(settingKeys);
 const publishedVectorIndex=options.includeVectorIndex?(atomic.settings.vectorIndex as VectorIndex|undefined):undefined;
 const settings={...atomic.settings};
 delete settings.vectorIndex;
 if(settings.uiSettings&&typeof settings.uiSettings==='object'){
  const ui=settings.uiSettings as Record<string,unknown>;
  if(isBlobUri(ui.background)){
   const dataUrl=await resolveBlobToDataUrl(repository,ui.background);
   if(!dataUrl)throw Error('导出失败：外观背景图外置图片字节缺失，请重新上传背景图后再导出完整备份。');
   settings.uiSettings={...ui,background:dataUrl};
  }
 }
 const rawRecords=(await exportMacroRecords(repository,atomic.records)).map(r=>compactRecordSources(r).record);
 const records=await Promise.all(rawRecords.map(record=>inlineBlobMedia(repository,record)));
 const syncBaseline:SnapshotSyncBaseline={sourceDeviceId:atomic.deviceId,sequence:atomic.syncSequence};
 const vectorIndexBackup=options.includeVectorIndex?buildPublishedVectorBundle(records,publishedVectorIndex,settings.ragConfig as RagConfig|undefined)??undefined:undefined;
 return {format:'narrative-workbench-snapshot',version:1,records,history:atomic.history.map(h=>({...h,chapter:h.chapter})),settings,syncBaseline,...(vectorIndexBackup?{vectorIndexBackup}:{})};
}
export function parseSnapshot(raw:unknown,options:{allowBlobUris?:boolean}={}):Snapshot{
 const p=raw as Snapshot;if(!p||p.format!=='narrative-workbench-snapshot'||p.version!==1||!Array.isArray(p.records)||p.records.length>50000)throw Error('不是受支持的本机资料文件，或超过50000条。');
 p.records=p.records.map(r=>compactRecordSources(r).record);p.history=(p.history??[]).map(h=>({...h,chapter:h.chapter}));
 const ids=new Set<string>();for(const r of p.records){if(!r||typeof r.id!=='string'||ids.has(r.id)||typeof r.revision!=='string'||typeof r.updatedAt!=='string'||!['character','session','message','project','chapter','writingNote','writingAssistantMessage','writingAssistantMemory','persona','worldBook','worldEntry','summary','auxiliaryState','memory'].includes(r.kind))throw Error('资料身份或类型校验失败。');ids.add(r.id);const data=r as any;if(!options.allowBlobUris&&(((r.kind==='character'||r.kind==='persona')&&isBlobUri(data.avatar))||(r.kind==='session'&&isBlobUri(data.userAvatar))))throw Error('备份包含未内联的外置图片引用，无法安全恢复：'+r.kind+'/'+r.id);for(const field of ['worldIds','worldBookIds','auxiliaryWorldBookIds','supersedes'])if(data[field]!==undefined&&(!Array.isArray(data[field])||data[field].some((id:unknown)=>typeof id!=='string')))throw Error('关联身份格式无效：'+field);if(r.retrievalKeywords!==undefined&&(!Array.isArray(r.retrievalKeywords)||r.retrievalKeywords.some(k=>typeof k!=='string')))throw Error('检索词格式无效');if(r.kind==='worldBook'&&(!['manual','character','session'].includes(r.binding)||typeof r.enabled!=='boolean'))throw Error('世界书属性无效');
 validateMemoryRecord(r);validateAuxiliaryRecord(r);validatePsychologyRecord(r); const strings=r.kind==='memory'?['characterId','ownerId','sourceConversationId','text']:r.kind==='auxiliaryState'?[]:r.kind==='character'?['name','description']:r.kind==='session'?['characterId','title','background']:r.kind==='message'?['sessionId','role','text']:r.kind==='project'?['title','outline']:r.kind==='chapter'?['projectId','title','body','outline','scene','foreshadow','notes']:r.kind==='writingNote'?['title','content','color']:r.kind==='writingAssistantMessage'?['projectId','role','text','createdAt']:r.kind==='writingAssistantMemory'?['projectId','category','title','content']:r.kind==='persona'?['name','description']:r.kind==='worldBook'?['title','binding']:r.kind==='worldEntry'?['title','content','category']:['sessionId','text','model'];for(const key of strings)if(typeof (r as any)[key]!=='string')throw Error('资料字段不完整：'+r.kind+'/'+key);
 if(r.kind==='message'){if(!['user','assistant','system'].includes(r.role))throw Error('无效消息身份。');validateMessageCharacterStateSnapshot(r);}if(r.kind==='summary'&&(!Array.isArray(r.sources)||r.sources.some(s=>!s||typeof s.id!=='string'||typeof s.text!=='string'||s.textHash!==undefined&&(typeof s.textHash!=='string'||!/^sha256:[a-f0-9]{64}$/.test(s.textHash)))))throw Error('总结来源格式无效。');if(r.kind==='session'){validateSessionGuideFields(r);validateSessionCharacterState(r);if(r.worldIds!==undefined&&(!Array.isArray(r.worldIds)||r.worldIds.some(id=>typeof id!=='string')))throw Error('会话世界书关联格式无效。');if(r.sceneState&&(!Array.isArray(r.sceneState.sources)||typeof r.sceneState.text!=='string'||r.sceneState.sources.some(s=>!s||typeof s.id!=='string'||typeof s.text!=='string'||s.textHash!==undefined&&(typeof s.textHash!=='string'||!/^sha256:[a-f0-9]{64}$/.test(s.textHash)))))throw Error('场景来源格式无效。');if(r.autoSummaryStartAfter!==undefined&&(!r.autoSummaryStartAfter||typeof r.autoSummaryStartAfter.messageId!=='string'||typeof r.autoSummaryStartAfter.timestamp!=='string'))throw Error('自动总结起点格式无效。');}if(r.kind==='worldEntry'){if(r.keywords!==undefined&&(!Array.isArray(r.keywords)||r.keywords.some(k=>typeof k!=='string')))throw Error('世界书触发词格式无效。');if(r.memoryEvidence!==undefined&&(!Array.isArray(r.memoryEvidence)||r.memoryEvidence.some(e=>!e||typeof e.characterId!=='string'||!e.characterId||typeof e.sessionId!=='string'||!e.sessionId||typeof e.messageId!=='string'||!e.messageId||typeof e.candidateId!=='string'||!e.candidateId||typeof e.contentVersion!=='string'||!/^sha256:[a-f0-9]{64}$/.test(e.contentVersion)||!Number.isSafeInteger(e.storySequence)||e.storySequence<0)))throw Error('世界书来源引用格式无效。');}}
 if(p.history!==undefined&&!Array.isArray(p.history))throw Error('历史格式无效。');for(const h of p.history??[])if(!h||!h.chapter||h.chapter.kind!=='chapter'||typeof h.chapter.body!=='string'||typeof h.chapter.title!=='string'||typeof h.savedAt!=='string'||typeof h.id!=='string'||typeof h.chapterId!=='string'||typeof h.chapter.projectId!=='string')throw Error('历史内容格式无效。');
 if(p.syncBaseline!==undefined){if(!p.syncBaseline||typeof p.syncBaseline.sourceDeviceId!=='string'||!p.syncBaseline.sourceDeviceId||!Number.isInteger(p.syncBaseline.sequence)||p.syncBaseline.sequence<0)throw Error('备份同步基线格式无效。');}
 const vectorIndexBackup=p.vectorIndexBackup!==undefined?validatePublishedVectorBundle(p.vectorIndexBackup):undefined;
 return {...p,history:p.history??[],settings:validatedSettings(p.settings??{}),mirror:undefined,...(vectorIndexBackup?{vectorIndexBackup}:{vectorIndexBackup:undefined})};
}
function stablePayload(record:RecordEntity){
 const copy=structuredClone(compactRecordSources(record).record) as any;for(const key of ['id','revision','parentRevision','updatedAt','deletedAt','restoredFrom'])delete copy[key];
 if(record.kind==='auxiliaryState')delete copy.archive;
 if(record.restoredFrom)for(const key of ['name','title'])if(typeof copy[key]==='string')copy[key]=copy[key].replace(/（恢复）(?:_\(\d+\))?$/,'');
 const sorted=(value:any):any=>Array.isArray(value)?value.map(sorted):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().filter(key=>value[key]!==undefined).map(key=>[key,sorted(value[key])])):value;
 return JSON.stringify(sorted(copy));
}
export function restoreCopies(snapshot:Snapshot,current:RecordEntity[],currentHistory:ChapterHistory[]=[]){
 const live=snapshot.records.filter(record=>!record.deletedAt),existing=(snapshot.selection?selectBackup({...snapshot,records:current},snapshot.selection.parts as BackupPart[]).snapshot.records:current).filter(record=>!record.deletedAt);
 if(snapshot.mirror)return {records:snapshot.records.map(record=>({...structuredClone(record),__mirror:true} as unknown as RecordEntity)),history:snapshot.history,skipped:0,identical:0,identityMap:new Map(snapshot.records.map(record=>[record.id,record.id]))};
 const valid=new Set(live.map(record=>record.id));
 function canonical(record:RecordEntity,pool:RecordEntity[]){
  const copy=structuredClone(record) as any,identity=(id:string)=>pool.find(item=>item.id===id)?.restoredFrom??id;
  const evMap=extendEvidenceMapping(pool,new Map(pool.map(item=>[item.id,item.restoredFrom??item.id])));
  const resolveEvidenceId=(id:string)=>{const raw=id.startsWith('missing:')?id.slice(8):id;return evMap.get(raw)??identity(raw);};
  for(const key of identityFields)if(copy[key])copy[key]=identity(copy[key]);
  for(const key of identityLists)if(copy[key])copy[key]=copy[key].map(identity);
  if(copy.historySourceChecks)copy.historySourceChecks=copy.historySourceChecks.map((source:any)=>({...source,id:resolveEvidenceId(source.id)}));
  if(copy.historySources)copy.historySources=copy.historySources.map((source:any)=>({...source,id:resolveEvidenceId(source.id)}));
  if(copy.memoryEvidence)copy.memoryEvidence=copy.memoryEvidence.map((source:any)=>({...source,characterId:resolveEvidenceId(source.characterId),sessionId:resolveEvidenceId(source.sessionId),messageId:resolveEvidenceId(source.messageId)}));
  if(copy.sources)copy.sources=copy.sources.map((source:any)=>({...source,id:identity(source.id)}));
  if(copy.sceneState)copy.sceneState.sources=copy.sceneState.sources.map((source:any)=>({...source,id:identity(source.id)}));
  if(copy.autoSummaryStartAfter){const raw=copy.autoSummaryStartAfter.messageId;copy.autoSummaryStartAfter={...copy.autoSummaryStartAfter,messageId:identity(raw.startsWith('missing:')?raw.slice(8):raw)};}
  remapAuxiliary(copy,evMap,false);remapMemory(copy,new Map(pool.map(item=>[item.id,identity(item.id)])),false);return stablePayload(copy);
 }
 let changed=true;while(changed){changed=false;for(const record of live)if(valid.has(record.id)){const parent=record.kind==='memory'?record.characterId:record.kind==='session'?record.characterId:record.kind==='chapter'||record.kind==='writingAssistantMessage'||record.kind==='writingAssistantMemory'?record.projectId:record.kind==='writingNote'?record.projectId:record.kind==='message'||record.kind==='summary'?record.sessionId:record.kind==='worldEntry'?record.bookId:record.kind==='worldBook'&&record.binding!=='manual'?record.targetId:undefined;if(parent&&!valid.has(parent)){valid.delete(record.id);changed=true;}}}
 const candidates=new Map<string,RecordEntity[]>();for(const record of live)if(valid.has(record.id))candidates.set(record.id,existing.filter(item=>item.kind===record.kind&&(item.id===record.id||item.restoredFrom===(record.restoredFrom??record.id))));
 function references(record:RecordEntity){const copy=record as any,result=new Map<string,string>();for(const key of identityFields)if(copy[key])result.set(key,copy[key]);for(const key of identityLists)for(const [index,id] of (copy[key]??[]).entries())result.set(key+':'+index,id);for(const key of ['sources','historySources','historySourceChecks'])for(const [index,source] of (copy[key]??[]).entries())result.set(key+':'+index,source.id);for(const [index,source] of (copy.memoryEvidence??[]).entries()){result.set('memoryEvidence:char:'+index,source.characterId);result.set('memoryEvidence:session:'+index,source.sessionId);result.set('memoryEvidence:msg:'+index,source.messageId);}for(const [index,source] of (copy.sceneState?.sources??[]).entries())result.set('scene:'+index,source.id);if(copy.autoSummaryStartAfter)result.set('autoSummaryStartAfter',copy.autoSummaryStartAfter.messageId);if(copy.kind==='session'&&copy.arc){for(const [ei,event] of (copy.arc.events??[]).entries()){if(event.atMessageId)result.set('arc:at:'+ei,event.atMessageId);if(event.promotedWorldEntryId)result.set('arc:promoted:'+ei,event.promotedWorldEntryId);for(const [si,source] of (event.sources??[]).entries()){result.set(`arc:src:${ei}:${si}:char`,source.characterId);result.set(`arc:src:${ei}:${si}:session`,source.sessionId);result.set(`arc:src:${ei}:${si}:msg`,source.messageId);}}for(const [pi,item] of (copy.arc.processed??[]).entries())result.set('arc:processed:'+pi,item.messageId);for(const [hi,item] of (copy.arc.history?.remaining??[]).entries())result.set('arc:history:'+hi,item.messageId);}memoryReferences(record).forEach((id,index)=>result.set('memory:'+index,id));return result;}
 for(const record of live)candidates.set(record.id,(candidates.get(record.id)??[]).filter(item=>canonical(item,existing)===canonical(record,live)));
 changed=true;while(changed){changed=false;for(const record of live){const options=candidates.get(record.id)??[],sourceReferences=references(record);const compatible=options.filter(option=>{const targetReferences=references(option);return [...sourceReferences].every(([path,id])=>!valid.has(id)||(candidates.get(id)??[]).some(target=>target.id===targetReferences.get(path)));});if(compatible.length!==options.length){candidates.set(record.id,compatible);changed=true;}}}
 const mapping=new Map<string,string>(),reused=new Map<string,RecordEntity>();for(const record of live){if(!valid.has(record.id))continue;const candidate=candidates.get(record.id)?.find(item=>canonical(item,existing)===canonical(record,live));mapping.set(record.id,candidate?.id??newId());if(candidate)reused.set(record.id,candidate);}
 function remap(record:RecordEntity){
  extendEvidenceMapping(live.filter(item=>valid.has(item.id)),mapping);
  const copy=structuredClone(record) as any;
  remapAuxiliary(copy,mapping);
  if(copy.kind==='auxiliaryState')copy.archive=true;
  for(const key of identityFields)if(copy[key])copy[key]=valid.has(copy[key])?mapping.get(copy[key]):undefined;
  for(const key of identityLists)if(copy[key])copy[key]=copy[key].filter((id:string)=>valid.has(id)).map((id:string)=>mapping.get(id));
  const mapRef=(id:string)=>mapping.get(id)??(id.startsWith('missing:')?id:'missing:'+id);
  const sources=(items:any[])=>items.map(source=>({...source,id:valid.has(source.id)?mapping.get(source.id):'missing:'+source.id}));
  if(copy.sources)copy.sources=sources(copy.sources);
  if(copy.sceneState)copy.sceneState.sources=sources(copy.sceneState.sources);
  if(copy.autoSummaryStartAfter){const raw=copy.autoSummaryStartAfter.messageId;copy.autoSummaryStartAfter={...copy.autoSummaryStartAfter,messageId:valid.has(raw)?mapping.get(raw):raw.startsWith('missing:')?raw:'missing:'+raw};}
  if(copy.historySources)copy.historySources=copy.historySources.map((source:any)=>({...source,id:mapRef(source.id)}));
  if(copy.historySourceChecks)copy.historySourceChecks=copy.historySourceChecks.map((source:any)=>({...source,id:mapRef(source.id)}));
  if(copy.memoryEvidence)copy.memoryEvidence=copy.memoryEvidence.map((source:any)=>({...source,characterId:mapRef(source.characterId),sessionId:mapRef(source.sessionId),messageId:mapRef(source.messageId)}));
  remapMemory(copy,mapping);return copy as RecordEntity;
 }
 changed=true;while(changed){changed=false;for(const record of live)if(valid.has(record.id)&&reused.has(record.id)){const copy=remap(record),match=candidates.get(record.id)?.find(item=>stablePayload(item)===stablePayload(copy));if(match){mapping.set(record.id,match.id);reused.set(record.id,match);}else{reused.delete(record.id);mapping.set(record.id,newId());changed=true;}}}
 const names=new Map<string,string[]>();for(const record of existing){const name='name'in record?record.name:'title'in record?record.title:undefined;if(name)names.set(record.kind,[...(names.get(record.kind)??[]),name]);}
 const records=live.filter(record=>valid.has(record.id)&&!reused.has(record.id)).map(record=>{const copy=remap(record) as any;copy.id=mapping.get(record.id);copy.restoredFrom=record.restoredFrom??record.id;copy.revision=newId();copy.parentRevision=null;copy.updatedAt=new Date().toISOString();copy.deletedAt=null;for(const key of ['name','title'])if(typeof copy[key]==='string'){copy[key]=duplicateName(copy[key].replace(/（恢复）(?:_\(\d+\))?$/,'')+'（恢复）',names.get(record.kind)??[]);names.set(record.kind,[...(names.get(record.kind)??[]),copy[key]]);}return copy as RecordEntity;});
 const history:ChapterHistory[]=[];for(const item of snapshot.history){if(!valid.has(item.chapterId))continue;const chapterId=mapping.get(item.chapterId)!,chapter={...item.chapter,id:chapterId,projectId:mapping.get(item.chapter.projectId)??item.chapter.projectId};if([...currentHistory,...history].some(old=>old.chapterId===chapterId&&old.chapter.body===chapter.body&&old.chapter.title.replace(/（恢复）(?:_\(\d+\))?$/,'')===chapter.title.replace(/（恢复）(?:_\(\d+\))?$/,'')))continue;history.push({...item,id:newId(),chapterId,chapter});}
 return {records,history,skipped:live.length-valid.size,identical:reused.size,identityMap:mapping};
}
