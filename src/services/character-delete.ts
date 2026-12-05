import {sessionCascade} from './session-cascade';
import type {Repository} from '../data/repository';
import type {Character,Session,RecordEntity,WorldBook} from '../core/models';
import {loadLibraryEditor,removePreset,type PresetLibrary} from './preset';
import {USER_CORE_TEMPLATES_KEY} from './psychology/core-adapter';
import type {CoreTemplate} from '../psychology-core';

export interface CharacterDeleteWorldBookItem {
 id:string;
 title:string;
 binding:WorldBook['binding'];
 entryCount:number;
 sharedBy:string[];
}

export interface CharacterDeletePresetItem {
 id:string;
 name:string;
 sharedBy:string[];
 isOnlyPreset:boolean;
}

export interface CharacterDeleteCoreTemplateItem {
 id:string;
 name:string;
 sharedBy:string[];
}

export interface CharacterDeleteImpact {
 sessions:Session[];
 messages:number;
 books:number;
 sessionItems:Array<{id:string;title:string;messageCount:number;hasPsychology:boolean}>;
 worldBooks:CharacterDeleteWorldBookItem[];
 preset:CharacterDeletePresetItem|null;
 coreTemplate:CharacterDeleteCoreTemplateItem|null;
 hasDefaultPsychology:boolean;
}

export interface CharacterDeleteOptions {
 replacementId?:string|null;
 deleteSessionIds?:string[];
 deleteWorldBookIds?:string[];
 deletePresetId?:string|null;
 deleteCoreTemplateId?:string|null;
}

export function characterImpact(
 records:RecordEntity[],
 id:string,
 extras?:{presetLibrary?:PresetLibrary|null;coreTemplates?:CoreTemplate[]},
):CharacterDeleteImpact {
 const activeChars=records.filter((r):r is Character=>r.kind==='character'&&!r.deletedAt);
 const target=activeChars.find(c=>c.id===id);
 const otherChars=activeChars.filter(c=>c.id!==id);
 const sessions=records.filter((r):r is Session=>r.kind==='session'&&!r.deletedAt&&r.characterId===id);
 const ids=new Set(sessions.map(s=>s.id));
 const activeMessages=records.filter(r=>r.kind==='message'&&!r.deletedAt&&ids.has(r.sessionId));
 const msgCountBySession=new Map<string,number>();
 for(const m of activeMessages){
  if(m.kind==='message')msgCountBySession.set(m.sessionId,(msgCountBySession.get(m.sessionId)??0)+1);
 }
 const sessionItems=sessions.map(s=>({
  id:s.id,
  title:s.title,
  messageCount:msgCountBySession.get(s.id)??0,
  hasPsychology:Boolean(s.characterStateConfig?.enabled||s.psychology?.enabled),
 }));

 const linkedBookIds=new Set<string>([
  ...(target?.worldBookIds??[]),
  ...(target?.auxiliaryWorldBookIds??[]),
 ]);
 const activeEntries=records.filter(r=>r.kind==='worldEntry'&&!r.deletedAt);
 const entryCountByBook=new Map<string,number>();
 for(const e of activeEntries){
  if(e.kind==='worldEntry'&&e.bookId)entryCountByBook.set(e.bookId,(entryCountByBook.get(e.bookId)??0)+1);
 }

 const matchedBooks=records.filter(
  (r):r is WorldBook=>
   r.kind==='worldBook'&&
   !r.deletedAt&&
   !r.historyForSessionId&&
   (r.binding==='character'&&r.targetId===id||
    r.binding==='session'&&ids.has(r.targetId??'')||
    linkedBookIds.has(r.id)),
 );
 const worldBooks:CharacterDeleteWorldBookItem[]=matchedBooks.map(book=>{
  const sharedBy=otherChars
   .filter(c=>
    (book.binding==='character'&&book.targetId===c.id)||
    (c.worldBookIds??[]).includes(book.id)||
    (c.auxiliaryWorldBookIds??[]).includes(book.id),
   )
   .map(c=>c.name);
  return {
   id:book.id,
   title:book.title,
   binding:book.binding,
   entryCount:entryCountByBook.get(book.id)??0,
   sharedBy,
  };
 });

 let preset:CharacterDeletePresetItem|null=null;
 if(target?.presetId&&extras?.presetLibrary){
  const found=extras.presetLibrary.items.find(item=>item.id===target.presetId);
  if(found){
   const sharedBy=otherChars.filter(c=>c.presetId===found.id).map(c=>c.name);
   preset={
    id:found.id,
    name:found.preset.name,
    sharedBy,
    isOnlyPreset:extras.presetLibrary.items.length<=1,
   };
  }
 }

 let coreTemplate:CharacterDeleteCoreTemplateItem|null=null;
 if(target?.defaultCoreTemplateId&&extras?.coreTemplates){
  const found=extras.coreTemplates.find(t=>t.id===target.defaultCoreTemplateId);
  if(found){
   const sharedBy=otherChars.filter(c=>c.defaultCoreTemplateId===found.id).map(c=>c.name);
   coreTemplate={id:found.id,name:found.name,sharedBy};
  }
 }

 return {
  sessions,
  messages:activeMessages.length,
  books:worldBooks.length,
  sessionItems,
  worldBooks,
  preset,
  coreTemplate,
  hasDefaultPsychology:Boolean(target?.defaultCoreConfig),
 };
}

export async function deleteCharacter(
 repository:Repository,
 character:Character,
 replacementOrOptions:string|null|CharacterDeleteOptions,
){
 const opts:CharacterDeleteOptions=
  replacementOrOptions&&typeof replacementOrOptions==='object'
   ?replacementOrOptions
   :{replacementId:replacementOrOptions};
 const replacementId=opts.replacementId??null;
 const deleteBookIds=new Set(opts.deleteWorldBookIds??[]);

 const guards:{key:string;revision:string|undefined;message?:string}[]=[];
 const settingWrites:Record<string,unknown>={};
 let clearPresetId:string|null=null;
 let clearCoreTemplateId:string|null=null;

 if(opts.deletePresetId){
  const {library,snapshot}=await loadLibraryEditor(repository);
  const exists=library.items.some(i=>i.id===opts.deletePresetId);
  if(exists){
   if(library.items.length<=1){
    throw Error('预设库至少需要保留一份预设，无法删除唯一预设。');
   }
   settingWrites.presetLibrary=removePreset(library,opts.deletePresetId);
   for(const guard of snapshot.guards){
    guards.push({
     ...guard,
     message:'预设库已在其他窗口更新，人物卡删除已取消，请刷新后重试。',
    });
   }
   clearPresetId=opts.deletePresetId;
  }else{
   // Preset already absent from library: guard against concurrent re-creation and still clean dangling refs.
   const libGuard=snapshot.guards.find(g=>g.key==='presetLibrary');
   if(libGuard){
    guards.push({
     ...libGuard,
     message:'预设库已在其他窗口更新，人物卡删除已取消，请刷新后重试。',
    });
   }
   clearPresetId=opts.deletePresetId;
  }
 }

 if(opts.deleteCoreTemplateId){
  const state=await repository.settingState<CoreTemplate[]>(USER_CORE_TEMPLATES_KEY);
  guards.push({
   key:USER_CORE_TEMPLATES_KEY,
   revision:state.revision,
   message:'心境模板库已在其他窗口更新，人物卡删除已取消，请刷新后重试。',
  });
  if(Array.isArray(state.value)&&state.value.some(t=>t.id===opts.deleteCoreTemplateId)){
   settingWrites[USER_CORE_TEMPLATES_KEY]=state.value.filter(t=>t.id!==opts.deleteCoreTemplateId);
  }
  clearCoreTemplateId=opts.deleteCoreTemplateId;
 }

 await repository.command(records=>{
  const time=new Date().toISOString();
  const impact=characterImpact(records,character.id);
  const allSessionIds=new Set(impact.sessions.map(s=>s.id));
  const deleteSessionIds=opts.deleteSessionIds!==undefined
   ?new Set(opts.deleteSessionIds.filter(id=>allSessionIds.has(id)))
   :(!replacementId?allSessionIds:new Set<string>());
  const transferSessionIds=new Set([...allSessionIds].filter(id=>!deleteSessionIds.has(id)));

  const replacement=records.find(r=>r.id===replacementId&&r.kind==='character'&&!r.deletedAt);
  if(transferSessionIds.size>0&&(!replacement||replacementId===character.id)){
   throw Error('保留的对话需要指定另一位有效人物承接');
  }
  if(replacementId&&(!replacement||replacementId===character.id)){
   throw Error('承接对话的人物已不存在');
  }

  const updates:RecordEntity[]=[
   {...character,deletedAt:time},
   ...(deleteSessionIds.size?sessionCascade(records,deleteSessionIds,time):[]),
  ];
  const updatedIds=new Set(updates.map(u=>u.id));

  for(const record of records){
   if(record.deletedAt||updatedIds.has(record.id))continue;
   if(replacementId&&record.kind==='session'&&transferSessionIds.has(record.id)){
    updates.push({...record,characterId:replacementId});
    continue;
   }
   if(record.kind==='worldBook'&&deleteBookIds.has(record.id)){
    updates.push({...record,deletedAt:time});
    continue;
   }
   if(record.kind==='worldEntry'&&record.bookId&&deleteBookIds.has(record.bookId)){
    updates.push({...record,deletedAt:time});
    continue;
   }
   if(record.kind==='worldBook'&&record.binding==='character'&&record.targetId===character.id){
    updates.push({...record,binding:'manual',targetId:undefined});
    continue;
   }
   if(record.kind==='character'&&record.id!==character.id){
    let changed=false;
    let nextChar:Character=record;
    if(deleteBookIds.size){
     const nextMain=(record.worldBookIds??[]).filter(id=>!deleteBookIds.has(id));
     const nextAux=(record.auxiliaryWorldBookIds??[]).filter(id=>!deleteBookIds.has(id));
     if(nextMain.length!==(record.worldBookIds??[]).length||nextAux.length!==(record.auxiliaryWorldBookIds??[]).length){
      nextChar={...nextChar,worldBookIds:nextMain,auxiliaryWorldBookIds:nextAux};
      changed=true;
     }
    }
    if(clearPresetId&&nextChar.presetId===clearPresetId){
     nextChar={...nextChar,presetId:null};
     changed=true;
    }
    if(clearCoreTemplateId&&nextChar.defaultCoreTemplateId===clearCoreTemplateId){
     nextChar={...nextChar,defaultCoreTemplateId:null};
     changed=true;
    }
    if(changed){
     updates.push(nextChar);
    }
   }
  }
  return updates;
 },{guards,writes:settingWrites});
}
