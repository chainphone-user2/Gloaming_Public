import {visitSelectionReferences} from '../core/entity-references';
import {memoryReferences} from './memory/transfer';
import type {Snapshot} from './snapshot';import type {RecordEntity,Session} from '../core/models';
import {filterVectorBundleForRecords} from './vector-transfer';
import {hasSessionArcData,hasSessionGuideData} from './director-arc-validation';
export const backupParts=[
 {id:'character',label:'人物卡与头像'},
 {id:'persona',label:'用户人设'},
 {id:'world',label:'世界书和条目'},
 {id:'presets',label:'预设库'},
 {id:'workshop',label:'工坊资料（人物卡/世界书/心理矩阵/风格包）'},
 {id:'workshopNotes',label:'工坊标签薄与草稿'},
 {id:'guide',label:'导演小纸条与指引'},
 {id:'chat',label:'对话记录'},
 {id:'summary',label:'总结'},
 {id:'memory',label:'原生记忆与特别记忆'},
 {id:'scene',label:'场景状态与上版差异'},
 {id:'arc',label:'角色心境与成长（长期目标）'},
 {id:'models',label:'模型连接与检索配置（不含Key）'},
 {id:'writing',label:'写作项目与正文'},
 {id:'history',label:'写作历史'},
 {id:'settings',label:'外观与其他普通设置（不含Key）'},
] as const;
export type BackupPart=typeof backupParts[number]['id'];export const defaultBackupParts:BackupPart[]=backupParts.map(p=>p.id);
export interface BackupSelection {snapshot:Snapshot;dependencies:number;counts:Record<string,number>}

const PRESET_SETTING_KEYS=['presetLibrary','promptPreset','preset'] as const;
const WORKSHOP_LIBRARY_SETTING_KEYS=['workshopLibrary'] as const;
const WORKSHOP_NOTES_SETTING_KEYS=['workshopScratchpad','workshopCharacterDraft'] as const;
const GUIDE_SETTING_KEYS=['userGuideTags','userPreferenceTags'] as const;
const ARC_SETTING_KEYS=['userCoreTemplates'] as const;
const MODEL_SETTING_KEYS=['modelConfig','modelProfiles','activeModelProfile','globalRoleProfiles','ragConfig','memoryRetrievalPolicy'] as const;
const DEDICATED_SETTING_KEYS=new Set<string>([
 ...PRESET_SETTING_KEYS,
 ...WORKSHOP_LIBRARY_SETTING_KEYS,
 ...WORKSHOP_NOTES_SETTING_KEYS,
 ...GUIDE_SETTING_KEYS,
 ...ARC_SETTING_KEYS,
 ...MODEL_SETTING_KEYS,
]);

function selectBackupSettings(snapshot:Snapshot,has:ReadonlySet<BackupPart>,selected:ReadonlyMap<string,RecordEntity>):Record<string,unknown>|undefined{
 if(!snapshot.settings)return undefined;
 const out:Record<string,unknown>={};
 const copyKeys=(keys:readonly string[])=>{
  for(const key of keys){
   if(snapshot.settings![key]!==undefined)out[key]=structuredClone(snapshot.settings![key]);
  }
 };
 if(has.has('settings')){
  for(const [key,value] of Object.entries(snapshot.settings)){
   if(!DEDICATED_SETTING_KEYS.has(key)&&value!==undefined){
    out[key]=structuredClone(value);
   }
  }
 }
 if(has.has('presets'))copyKeys(PRESET_SETTING_KEYS);
 if(has.has('workshop'))copyKeys(WORKSHOP_LIBRARY_SETTING_KEYS);
 if(has.has('workshopNotes'))copyKeys(WORKSHOP_NOTES_SETTING_KEYS);
 if(has.has('guide'))copyKeys(GUIDE_SETTING_KEYS);
 if(has.has('models'))copyKeys(MODEL_SETTING_KEYS);
 if(has.has('arc')){
  copyKeys(ARC_SETTING_KEYS);
  if(!has.has('models')){
   const referencedProfileIds=new Set<string>();
   for(const record of selected.values()){
    if(record.kind==='session'&&record.arc?.profileId)referencedProfileIds.add(record.arc.profileId);
   }
   const globalRoles=snapshot.settings.globalRoleProfiles as Record<string,unknown>|undefined;
   const globalArcProfileId=typeof globalRoles?.arcProfileId==='string'&&globalRoles.arcProfileId?globalRoles.arcProfileId:undefined;
   if(globalArcProfileId)referencedProfileIds.add(globalArcProfileId);
   if(referencedProfileIds.size&&Array.isArray(snapshot.settings.modelProfiles)){
    const matched=(snapshot.settings.modelProfiles as Array<{id?:unknown}>).filter(p=>typeof p?.id==='string'&&referencedProfileIds.has(p.id));
    if(matched.length){
     out.modelProfiles=structuredClone(matched);
     if(globalArcProfileId&&matched.some(p=>p.id===globalArcProfileId))out.globalRoleProfiles={arcProfileId:globalArcProfileId};
    }
   }
  }
 }
 return Object.keys(out).length?out:undefined;
}
export function selectBackup(snapshot:Snapshot,parts:readonly BackupPart[]):BackupSelection{
 const has=new Set(parts),selected=new Map<string,RecordEntity>(),all=new Map(snapshot.records.filter(r=>!r.deletedAt).map(r=>[r.id,r]));let dependencies=0;
 const availableProfileIds=new Set(Array.isArray(snapshot.settings?.modelProfiles)?(snapshot.settings!.modelProfiles as Array<{id?:unknown}>).map(p=>typeof p?.id==='string'?p.id:'').filter(Boolean):[]);
 const keepProfileRefs=has.has('models')||has.has('settings');
 const base=snapshot.records.filter(r=>!r.deletedAt&&(r.kind==='memory'&&has.has('memory')||r.kind==='auxiliaryState'&&has.has('settings')||r.kind==='character'&&has.has('character')||r.kind==='persona'&&has.has('persona')||['worldBook','worldEntry'].includes(r.kind)&&has.has('world')||r.kind==='session'&&(has.has('chat')||has.has('scene')&&!!r.sceneState||has.has('guide')&&hasSessionGuideData(r)||has.has('arc')&&hasSessionArcData(r))||r.kind==='message'&&(has.has('chat')||has.has('memory')&&r.specialMemory)||r.kind==='summary'&&has.has('summary')||['project','chapter','writingNote','writingAssistantMessage','writingAssistantMemory'].includes(r.kind)&&has.has('writing')));
 const baseIds=new Set(base.map(record=>record.id));
 const storySessionIds=new Set(base.filter((r):r is import('../core/models').Project=>r.kind==='project'&&typeof r.storybook?.sessionId==='string').map(r=>r.storybook!.sessionId as string));
 let refs:(string|null|undefined)[]=[];const collect=(id:string|null|undefined)=>{if(id)refs.push(id);};
 function include(record:RecordEntity){
  if(selected.has(record.id))return;
  const pending=[record];
  while(pending.length){const source=pending.pop()!;if(selected.has(source.id))continue;const copy=structuredClone(source);selected.set(copy.id,copy);if(!baseIds.has(copy.id))dependencies++;
   if(copy.kind==='character'){if(!has.has('world')){copy.worldBookIds=[];copy.auxiliaryWorldBookIds=[];if(copy.sourceData&&typeof copy.sourceData==='object'){const raw=copy.sourceData as any;delete raw.character_book;if(raw.data)delete raw.data.character_book;}}if(!has.has('chat')&&!has.has('memory')&&!((has.has('guide')||has.has('arc'))&&copy.mainSessionId&&baseIds.has(copy.mainSessionId))&&(!copy.mainSessionId||!storySessionIds.has(copy.mainSessionId)))copy.mainSessionId=undefined;if(!has.has('persona'))copy.personaId=undefined;}
   if(copy.kind==='session'){
    if(!has.has('guide')){delete copy.guideState;delete copy.openingGuide;delete copy.temporaryPreset;}
    if(!has.has('arc')){delete copy.arc;delete copy.characterStateConfig;delete copy.characterState;}
    if(copy.arc&&!keepProfileRefs&&copy.arc.profileId&&!availableProfileIds.has(copy.arc.profileId)&&!copy.arc.profileId.startsWith('backup-profile:'))copy.arc.profileId=undefined;
    if(!has.has('memory')&&copy.memorySnapshot)copy.memorySnapshot={...copy.memorySnapshot,state:'needs-recovery',memories:[],episodes:[]};
    if(!has.has('scene')){copy.sceneState=undefined;const raw=(copy.sourceData as any)?.stHeader?.chat_metadata?.narrative_workbench;if(raw)delete raw.sceneState;}
    if(!has.has('world')){copy.worldIds=[];copy.worldBookIds=[];copy.historyBookId=undefined;}
    if(!keepProfileRefs){copy.memoryProfileId=undefined;copy.summaryProfileId=undefined;copy.sceneProfileId=undefined;}
    if(!has.has('chat'))copy.sourceData=undefined;
   }
   if(copy.kind==='message'){
    if(!has.has('memory')){copy.specialMemory=false;copy.memoryText=undefined;copy.specialMemorySnapshot=undefined;const raw=(copy.sourceData as any)?.st?.extra?.narrative_workbench;if(raw){delete raw.specialMemory;delete raw.memoryText;delete raw.specialMemorySnapshot;}}
    if(!has.has('arc')){delete copy.characterStateSnapshot;if(copy.replyCandidates)for(const c of copy.replyCandidates)delete c.characterStateSnapshot;}
   }
   if(copy.kind==='project'&&copy.assistantConfig){if(!keepProfileRefs){copy.assistantConfig.profileId=undefined;copy.assistantConfig.analysisProfileId=undefined;}if(!has.has('character'))copy.assistantConfig.characterId=undefined;}
   refs=has.has('memory')?memoryReferences(copy):copy.kind==='character'&&has.has('chat')?[copy.mainSessionId]:[];
   visitSelectionReferences(copy,collect,has);
   // Reverse push preserves the legacy depth-first encounter order without recursive stack growth.
   for(let i=refs.length-1;i>=0;i--){const id=refs[i];if(id&&!selected.has(id)&&all.has(id))pending.push(all.get(id)!);}
  }
 }
 function add(id:string|null|undefined){if(id&&all.has(id))include(all.get(id)!);}
 base.forEach(r=>include(r));if(has.has('history'))for(const history of snapshot.history)add(history.chapterId);
 const records=[...selected.values(),...snapshot.records.filter(record=>!!record.deletedAt&&!selected.has(record.id))],counts:Record<string,number>={};for(const record of records)if(!record.deletedAt)counts[record.kind]=(counts[record.kind]??0)+1;
 const isFullSelection=defaultBackupParts.every(part=>has.has(part));
 const vectorIndexBackup=snapshot.vectorIndexBackup?filterVectorBundleForRecords(snapshot.vectorIndexBackup,records):undefined;
 const settings=selectBackupSettings(snapshot,has,selected);
 return {snapshot:{...snapshot,records,history:has.has('history')?snapshot.history.filter(h=>selected.has(h.chapterId)):[],settings,selection:{parts:[...parts],dependencies},syncBaseline:isFullSelection?snapshot.syncBaseline:undefined,...(vectorIndexBackup?{vectorIndexBackup}:{vectorIndexBackup:undefined})} as Snapshot,dependencies,counts};
}
export type {Session};
