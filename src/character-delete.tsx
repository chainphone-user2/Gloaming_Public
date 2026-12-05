import {useEffect,useMemo,useRef,useState} from 'react';
import type {Character,RecordEntity} from './core/models';
import type {Repository} from './data/repository';
import {characterImpact,deleteCharacter} from './services/character-delete';
import {loadLibrary,type PresetLibrary} from './services/preset';
import type {CoreTemplate} from './psychology-core';
import {Modal} from './modal';
import {Icon} from './icon';

export function CharacterDeleteModal({
 character,
 records,
 repository,
 onClose,
 onDeleted,
}:{
 character:Character;
 records:RecordEntity[];
 repository:Repository;
 onClose:()=>void;
 onDeleted:()=>Promise<void>|void;
}){
 const [presetLibrary,setPresetLibrary]=useState<PresetLibrary|null>(null);
 const [coreTemplates,setCoreTemplates]=useState<CoreTemplate[]>([]);
 const [loaded,setLoaded]=useState(false);
 const defaultsAppliedForRef=useRef<string|null>(null);

 useEffect(()=>{
  let live=true;
  setLoaded(false);
  defaultsAppliedForRef.current=null;
  void Promise.all([
   loadLibrary(repository).catch(()=>null),
   repository.setting<CoreTemplate[]>('userCoreTemplates').catch(()=>[]),
  ]).then(([lib,tpls])=>{
   if(!live)return;
   setPresetLibrary(lib);
   setCoreTemplates(Array.isArray(tpls)?tpls:[]);
   setLoaded(true);
  });
  return()=>{live=false;};
 },[repository,character.id]);

 const impact=useMemo(
  ()=>characterImpact(records,character.id,{presetLibrary,coreTemplates}),
  [records,character.id,presetLibrary,coreTemplates],
 );

 const [selectedSessionIds,setSelectedSessionIds]=useState<Set<string>>(
  ()=>new Set(impact.sessionItems.map(s=>s.id)),
 );
 const [selectedBookIds,setSelectedBookIds]=useState<Set<string>>(
  ()=>new Set(impact.worldBooks.filter(b=>b.sharedBy.length===0).map(b=>b.id)),
 );
 const [deletePreset,setDeletePreset]=useState(false);
 const [deleteTemplate,setDeleteTemplate]=useState(false);
 const [replacementId,setReplacementId]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');

 useEffect(()=>{
  if(!loaded)return;
  if(defaultsAppliedForRef.current===character.id)return;
  defaultsAppliedForRef.current=character.id;
  setDeletePreset(Boolean(impact.preset&&!impact.preset.isOnlyPreset&&impact.preset.sharedBy.length===0));
  setDeleteTemplate(Boolean(impact.coreTemplate&&impact.coreTemplate.sharedBy.length===0));
 },[loaded,character.id,impact.preset,impact.coreTemplate]);

 const otherCharacters=useMemo(
  ()=>records.filter((r):r is Character=>r.kind==='character'&&!r.deletedAt&&r.id!==character.id),
  [records,character.id],
 );

 const remainingSessionsCount=impact.sessionItems.filter(s=>!selectedSessionIds.has(s.id)).length;
 const needsReplacement=remainingSessionsCount>0;

 function toggleSet(setter:React.Dispatch<React.SetStateAction<Set<string>>>,id:string){
  setter(prev=>{
   const next=new Set(prev);
   if(next.has(id))next.delete(id);
   else next.add(id);
   return next;
  });
 }

 async function confirmDelete(){
  if(busy)return;
  setBusy(true);
  setError('');
  try{
   await deleteCharacter(repository,character,{
    replacementId:needsReplacement?replacementId||null:null,
    deleteSessionIds:[...selectedSessionIds],
    deleteWorldBookIds:[...selectedBookIds],
    deletePresetId:deletePreset&&impact.preset?impact.preset.id:null,
    deleteCoreTemplateId:deleteTemplate&&impact.coreTemplate?impact.coreTemplate.id:null,
   });
   await onDeleted();
  }catch(e){
   setError(e instanceof Error?e.message:String(e));
  }finally{
   setBusy(false);
  }
 }

 const hasAssociatedResources=
  impact.sessionItems.length>0||
  impact.worldBooks.length>0||
  Boolean(impact.preset)||
  Boolean(impact.coreTemplate)||
  impact.hasDefaultPsychology;

 return (
  <Modal label={`删除人物卡「${character.name}」`} onClose={()=>{if(!busy)onClose();}}>
   <div className="heading">
    <h2>删除人物卡「{character.name}」</h2>
    <button type="button" className="icon-close-btn" disabled={busy} aria-label="关闭" onClick={onClose}>
     <Icon name="close"/>
    </button>
   </div>

   <p className="hint">
    {hasAssociatedResources
     ?'检测到以下与该人物卡关联的资源，请勾选需要一并删除的项目；未勾选的世界书与预设会自动解除绑定并保留。'
     :'该人物卡当前无关联会话、世界书或专属预设，确认后将直接删除人物卡。'}
   </p>

   {impact.sessionItems.length>0&&(
    <fieldset className="delete-cascade-group">
     <legend>
      关联会话（{selectedSessionIds.size}/{impact.sessionItems.length} 已选删除，共 {impact.messages} 条消息）
     </legend>
     <div className="delete-cascade-list">
      {impact.sessionItems.map(item=>(
       <label key={item.id} className="world-choice">
        <input
         type="checkbox"
         disabled={busy}
         checked={selectedSessionIds.has(item.id)}
         onChange={()=>toggleSet(setSelectedSessionIds,item.id)}
        />
        <span>
         {item.title}
         <small className="hint">
          {' '}（{item.messageCount} 条消息{item.hasPsychology?' · 含会话心理状态':''}）
         </small>
        </span>
       </label>
      ))}
     </div>
     {needsReplacement&&(
      <label style={{marginTop:8,display:'block'}}>
       未勾选删除的 {remainingSessionsCount} 个会话将转交给：
       <select disabled={busy} value={replacementId} onChange={e=>setReplacementId(e.target.value)}>
        <option value="">请选择承接人物卡</option>
        {otherCharacters.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}
       </select>
      </label>
     )}
    </fieldset>
   )}

   {impact.worldBooks.length>0&&(
    <fieldset className="delete-cascade-group">
     <legend>绑定世界书（{selectedBookIds.size}/{impact.worldBooks.length} 已选删除）</legend>
     <div className="delete-cascade-list">
      {impact.worldBooks.map(book=>(
       <label key={book.id} className="world-choice">
        <input
         type="checkbox"
         disabled={busy}
         checked={selectedBookIds.has(book.id)}
         onChange={()=>toggleSet(setSelectedBookIds,book.id)}
        />
        <span>
         {book.title}
         <small className="hint">
          {' '}（{book.entryCount} 条目{book.sharedBy.length?` · 被「${book.sharedBy.join('、')}」共用`:' · 仅本角色绑定'}）
         </small>
        </span>
       </label>
      ))}
     </div>
    </fieldset>
   )}

   {impact.preset&&(
    <fieldset className="delete-cascade-group">
     <legend>绑定预设</legend>
     <label className="world-choice">
      <input
       type="checkbox"
       disabled={busy||impact.preset.isOnlyPreset}
       checked={deletePreset&&!impact.preset.isOnlyPreset}
       onChange={e=>setDeletePreset(e.target.checked)}
      />
      <span>
       {impact.preset.name}
       <small className="hint">
        {impact.preset.isOnlyPreset
         ?'（预设库仅剩此 1 份预设，不可删除，将自动解绑保留）'
         :impact.preset.sharedBy.length
          ?`（被「${impact.preset.sharedBy.join('、')}」共用）`
          :'（仅本角色绑定）'}
       </small>
      </span>
     </label>
    </fieldset>
   )}

   {(impact.hasDefaultPsychology||impact.coreTemplate)&&(
    <fieldset className="delete-cascade-group">
     <legend>心理矩阵</legend>
     {impact.hasDefaultPsychology&&(
      <p className="hint" style={{margin:'4px 0'}}>
       · 该人物卡内嵌的默认心理矩阵将随人物卡一并移除。
      </p>
     )}
     {impact.coreTemplate&&(
      <label className="world-choice">
       <input
        type="checkbox"
        disabled={busy}
        checked={deleteTemplate}
        onChange={e=>setDeleteTemplate(e.target.checked)}
       />
       <span>
        心理矩阵模板「{impact.coreTemplate.name}」
        <small className="hint">
         {impact.coreTemplate.sharedBy.length
          ?`（被「${impact.coreTemplate.sharedBy.join('、')}」共用）`
          :'（仅本角色绑定）'}
        </small>
       </span>
      </label>
     )}
    </fieldset>
   )}

   {error&&<p role="alert" className="error">{error}</p>}

   <div className="dialog-actions">
    <button
     type="button"
     className="confirm-no"
     disabled={busy||(needsReplacement&&!replacementId)}
     onClick={()=>void confirmDelete()}
    >
     {busy?'正在删除…':'确认删除'}
    </button>
    <button type="button" disabled={busy} onClick={onClose}>取消</button>
   </div>
  </Modal>
 );
}

export function CharacterDelete({character,records,repository,onChanged}:{character:Character;records:RecordEntity[];repository:Repository;onChanged:()=>Promise<void>}){
 const [open,O]=useState(false);
 return (
  <span className="character-delete">
   <button type="button" onClick={()=>O(true)}>删除人物</button>
   {open&&(
    <CharacterDeleteModal
     character={character}
     records={records}
     repository={repository}
     onClose={()=>O(false)}
     onDeleted={async()=>{O(false);await onChanged();}}
    />
   )}
  </span>
 );
}
