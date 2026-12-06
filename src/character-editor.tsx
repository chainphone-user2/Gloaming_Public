import {PresetAdaptersEditor} from './preset-adapters-editor';
import {CharacterPresetOverrideEditor} from './character-preset-override-editor';
import {GenerationParameterEditor} from './generation-parameter-editor';
import {Icon} from './icon';
import type {Workspace} from './services/workspace';
import {useEffect,useRef,useState} from 'react';
import {getDisplayMediaUrl} from './services/blob-store';
import {Modal} from './modal';
import type {Character,RecordEntity,WorldBook,Persona} from './core/models';
import {cardDraft,emptyCard,mergeCardFileIntoExistingDraft,readCardFile,type CardDraft} from './services/character-card';
import {loadLibrary,type PresetLibrary} from './services/preset';
import {profiles,type ModelProfile} from './services/model-profiles';

export function CharacterEditor({
 character,
 deleteLocked,
 importMode,
 onClose,
 onSave,
 records,
 workspace,
 initialFile,
}:{
 records:RecordEntity[];
 workspace:Workspace;
 onChanged?:()=>Promise<void>;
 onDeleted?:()=>void;
 deleteLocked?:boolean;
 initialFile?:File;
 character?:Character;
 importMode?:boolean;
 onClose:()=>void;
 onSave:(draft:CardDraft)=>Promise<void>;
}){
 const [tool,Tool]=useState<'persona'|'role'|'auxiliary'|'preset'|'model'|null>(null);
 const [draft,D]=useState<CardDraft>(()=>character?cardDraft(character):{...emptyCard});
 const [dirty,Dirty]=useState(false);
 const [busy,B]=useState(false);
 const [error,E]=useState('');
 const [source,Source]=useState('');
 const [preview,P]=useState(false);
 const [tab,Tab]=useState<'profile'|'dialogue'|'notes'>('profile');
 const [presetItems,setPresetItems]=useState<PresetLibrary['items']>([]);
 const [modelItems,setModelItems]=useState<ModelProfile[]>([]);
 const image=useRef<HTMLInputElement>(null);
 const file=useRef<HTMLInputElement>(null);
 const lock=useRef(false);

 useEffect(()=>{if(initialFile)void read(initialFile);},[initialFile]);
 useEffect(()=>{
  let live=true;
  void Promise.all([
   loadLibrary(workspace.repository).then(lib=>lib.items).catch(()=>[] as PresetLibrary['items']),
   profiles(workspace.repository).catch(()=>[] as ModelProfile[]),
  ]).then(([pItems,mItems])=>{
   if(!live)return;
   setPresetItems(pItems);
   setModelItems(mItems);
  });
  return()=>{live=false;};
 },[workspace.repository]);

 function close(){if(busy)return;if(!dirty||confirm('人物卡尚未保存，确定放弃修改？'))onClose();}
 function change<K extends keyof CardDraft>(key:K,value:CardDraft[K]){D({...draft,[key]:value});Dirty(true);}
 async function read(f?:File){if(!f||lock.current)return;if(dirty&&!confirm('读取文件会替换当前未保存的表单，继续吗？'))return;lock.current=true;B(true);E('');try{const loaded=await readCardFile(f);D(prev=>character?mergeCardFileIntoExistingDraft(prev,loaded):loaded);Dirty(true);Source(f.name);P(false);}catch(e){E(e instanceof Error?e.message:'文件读取失败');}finally{lock.current=false;B(false);}}
 async function avatar(f?:File){if(!f)return;if(f.size>5*1024*1024||!['image/png','image/jpeg','image/webp'].includes(f.type)){E('头像请选择 5 MB 以内的 PNG/JPEG/WebP。');return;}B(true);try{const data=await new Promise<string>((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result));r.onerror=()=>reject(Error('头像读取失败'));r.readAsDataURL(f);});change('avatar',data);}catch(e){E(String(e));}finally{B(false);}}
 async function save(){if(lock.current)return;lock.current=true;B(true);E('');try{await onSave(draft);Dirty(false);onClose();}catch(e){E(e instanceof Error?e.message:'保存失败，修改仍保留');}finally{lock.current=false;B(false);}}

 const isDirector=draft.cardRole==='director';
 const fields=[
  ['description',isDirector?'主角与全员设定':'人物描述',isDirector?'男女主及关键配角的外貌、身份、经历与核心关系（无需用 {{user}} 替代主角）':'外貌、身份、经历和核心设定'],
  ['personality',isDirector?'角色性格与博弈张力':'性格',isDirector?'双主角的说话习惯、动机反差与心理博弈底色':'说话习惯、动机与性格'],
  ['scenario',isDirector?'故事背景与主线':'默认背景',isDirector?'长期不变的世界观、舞台设定与主线前提；单局开局走向可在会话背景里补充':'此人物长期不变的关系与世界观背景；单局初始设定请用小剧场背景'],
  ['exampleDialogue',isDirector?'导演指令与演出示例':'对话示例',isDirector?'可用 [导演指令] 搭配第三人称双主角演出片段，帮助模型把握文风与调度节奏':'帮助模型了解语气，不作为真实聊天历史'],
 ] as const;

 const boundPresetName=presetItems.find(p=>p.id===draft.presetId)?.preset.name;
 const boundModelName=modelItems.find(m=>m.id===draft.modelProfileId)?.name;

 return (
  <Modal label={character?'编辑人物卡':importMode?'导入人物卡':'新建人物卡'} onClose={close}>
   <div className="heading">
    <h2>
     {character?'编辑人物卡':importMode?'导入人物卡':'新建人物卡'}
     {draft.cardRole==='bard'&&<span className="status-tag" style={{marginLeft:8}}>游吟诗人</span>}
     {draft.cardRole==='director'&&<span className="status-tag" style={{marginLeft:8}}>导演卡</span>}
    </h2>
    <button type="button" className="icon-close-btn" disabled={busy} aria-label="关闭" onClick={close}><Icon name="close"/></button>
   </div>
   {(character||importMode)&&<>
    <input ref={file} type="file" accept=".json,.png,application/json,image/png" hidden onChange={e=>{void read(e.target.files?.[0]);e.target.value='';}}/>
    <button type="button" disabled={busy} onClick={()=>file.current?.click()}>
     <Icon name="upload"/> {character?'从 JSON / PNG 载入覆盖表单':'选择 PNG / JSON 人物卡'}
    </button>
    {source&&(
     <p className="hint" role="status">
      {character
       ?`已从「${source}」载入设定到当前表单，原有聊天记录与世界书/预设/模型绑定将完整保留；请核对后点击「保存修改」生效，取消则不作任何更改。`
       :`已读取：${source}，请检查后保存。`}
     </p>
    )}
   </>}
   {error&&<p role="alert" className="error">{error}</p>}
   {character&&deleteLocked&&<p role="status" className="hint">该人物卡所在对话正在后台生成，生成完成或停止前暂不可删除此人物卡。</p>}
   {character?.importNotes?.map((note,index)=><p className="hint" key={index}>{note}</p>)}

   <div className="card-toolbar">
    <input hidden type="file" accept="image/png,image/jpeg,image/webp" ref={image} onChange={event=>{void avatar(event.target.files?.[0]);event.target.value='';}}/>
    <button type="button" className="avatar-picker" disabled={busy} aria-label="更换人物头像" title="更换头像" onClick={()=>image.current?.click()}>
     {getDisplayMediaUrl(draft.avatar)?<img src={getDisplayMediaUrl(draft.avatar)} alt="人物头像"/>:<span aria-hidden="true">＋</span>}
    </button>
    <div className="card-icon-actions">
     <button type="button" disabled={busy} title="绑定用户设定" aria-label="绑定用户设定" aria-pressed={!!draft.personaId} onClick={()=>Tool(tool==='persona'?null:'persona')}>
      <Icon name="mask"/>
     </button>
     <button type="button" disabled={busy} title="绑定角色世界书" aria-label="绑定角色世界书" aria-pressed={!!draft.worldBookIds?.length} onClick={()=>Tool(tool==='role'?null:'role')}>
      <Icon name="book"/>
     </button>
     <button type="button" disabled={busy} title="绑定辅助世界书" aria-label="绑定辅助世界书" aria-pressed={!!draft.auxiliaryWorldBookIds?.length} onClick={()=>Tool(tool==='auxiliary'?null:'auxiliary')}>
      <Icon name="world"/>
     </button>
     <button type="button" disabled={busy} title={boundPresetName?`绑定预设：${boundPresetName}`:'绑定预设'} aria-label="绑定预设" aria-pressed={!!draft.presetId} onClick={()=>Tool(tool==='preset'?null:'preset')}>
      <Icon name="preset"/>
     </button>
     <button type="button" disabled={busy} title={boundModelName?`绑定模型：${boundModelName}`:'绑定模型'} aria-label="绑定模型" aria-pressed={!!draft.modelProfileId} onClick={()=>Tool(tool==='model'?null:'model')}>
      <Icon name="api"/>
     </button>
    </div>
   </div>

   {tool==='persona'&&(
    <label>
     人物卡默认用户设定
     <select disabled={busy} value={draft.personaId??''} onChange={event=>change('personaId',event.target.value||null)}>
      <option value="">不绑定</option>
      {records.filter((record):record is Persona=>record.kind==='persona'&&!record.deletedAt).map(persona=><option key={persona.id} value={persona.id}>{persona.name}</option>)}
     </select>
     <small>会话可单独覆盖；未设会话绑定时使用此默认人设。</small>
    </label>
   )}

   {(tool==='role'||tool==='auxiliary')&&(
    <fieldset>
     <legend>{tool==='role'?'角色世界书':'辅助世界书'}</legend>
     {records.filter((record):record is WorldBook=>record.kind==='worldBook'&&!record.deletedAt&&!record.historyForSessionId&&(record.binding==='manual'||record.binding==='character'&&record.targetId===character?.id)).map(book=>{
      const field=tool==='role'?'worldBookIds':'auxiliaryWorldBookIds';
      const selected=draft[field]??[];
      const automatic=book.binding==='character';
      return (
       <label className="world-choice" key={book.id}>
        <input type="checkbox" disabled={busy||automatic} checked={automatic||selected.includes(book.id)} onChange={event=>change(field,event.target.checked?[...selected,book.id]:selected.filter(id=>id!==book.id))}/>
        <span>{book.title}{automatic?'（自动绑定，在世界书管理中修改）':''}</span>
       </label>
      );
     })}
    </fieldset>
   )}

   {tool==='preset'&&(
    <label>
     人物卡绑定预设
     <select disabled={busy} value={draft.presetId??''} onChange={event=>change('presetId',event.target.value||null)}>
      <option value="">跟随全局当前预设</option>
      {presetItems.map(item=><option key={item.id} value={item.id}>{item.preset.name}</option>)}
     </select>
     <small>绑定后，该人物卡的对话生成与预览将优先使用此预设，不受全局切换影响。</small>
    </label>
   )}

   {tool==='model'&&(
    <label>
     人物卡绑定模型连接
     <select disabled={busy} value={draft.modelProfileId??''} onChange={event=>change('modelProfileId',event.target.value||null)}>
      <option value="">跟随全局当前模型</option>
      {modelItems.map(item=><option key={item.id} value={item.id}>{item.name}（{item.config.model}）</option>)}
     </select>
     <small>绑定后，该人物卡的对话将优先使用所选模型连接（若连接未填 Key 或已删除则自动回退全局默认）。</small>
    </label>
   )}

   <label>人物名称（必填）<input disabled={busy} value={draft.name} onChange={e=>change('name',e.target.value)} maxLength={200}/></label>
   <button type="button" onClick={()=>P(!preview)}>{preview?'返回编辑':'预览资料'}</button>
   <div className="editor-tabs" role="tablist" aria-label="人物资料分类">
    {([['profile','人物设定'],['dialogue','对话示例'],['notes','标签']] as const).map(([value,label])=>(
     <button type="button" role="tab" aria-selected={tab===value} key={value} onClick={()=>Tab(value)}>{label}</button>
    ))}
   </div>
   {preview?(
    <div>
     {fields.filter(([key])=>tab==='profile'?['description','personality','scenario'].includes(key):tab==='dialogue'?key==='exampleDialogue':false).map(([key,label])=>(
      <section key={key}><h3>{label}</h3><p className="card-text">{draft[key]||'（未填写）'}</p></section>
     ))}
     <p>标签：{draft.tags.join('、')||'无'}</p>
    </div>
   ):(
    <>
     {fields.filter(([key])=>tab==='profile'?['description','personality','scenario'].includes(key):tab==='dialogue'?key==='exampleDialogue':false).map(([key,label,hint])=>(
      <label key={key}>{label}<textarea disabled={busy} rows={key==='description'?6:4} value={draft[key]} onChange={e=>change(key,e.target.value)} placeholder={hint}/><small>{hint}</small></label>
     ))}
     {tab==='notes'&&(
      <>
       <label>标签（用逗号分隔）<input disabled={busy} value={draft.tags.join(',')} onChange={e=>change('tags',e.target.value.split(/[,，]/).map(t=>t.trim()))}/></label>
       <label>
        人物卡类型
        <select
         disabled={busy}
         value={draft.cardRole??'standard'}
         onChange={e=>change('cardRole',e.target.value==='bard'?'bard':e.target.value==='director'?'director':'standard')}
        >
         <option value="standard">标准人物卡（1v1 角色扮演）</option>
         <option value="director">导演卡（第三方 · 男女主/群像全剧情）</option>
         <option value="bard">游吟诗人（作家叙事卡）</option>
        </select>
        <small>
         {draft.cardRole==='director'
          ?'导演卡由你充当场外导演/读者，AI 以第三人称同时演绎男女主与全员，并完整保留心理状态机、成长弧光与条件覆层；建议搭配「导演卡底座」预设使用。'
          :draft.cardRole==='bard'
           ?'游吟诗人卡专为群聊/叙事旁白设计，默认关闭独立心理状态机。'
           :'标准 1v1 扮演卡，支持心理状态机、成长弧光与专属预设。'}
        </small>
       </label>
      </>
     )}
    </>
   )}
   <details className="card-compat-fold">
    <summary className="hint" style={{cursor:'pointer',margin:'8px 0'}}>兼容性选项（正则 / 预设覆盖 / 独立参数）</summary>
    <PresetAdaptersEditor label="人物" value={draft.adapters} source={draft.sourceData} disabled={busy} onChange={adapters=>change('adapters',adapters)}/>
    <CharacterPresetOverrideEditor value={draft.presetOverrides} onChange={value=>change('presetOverrides',value)} sourceData={draft.sourceData} name={draft.name} repository={workspace.repository} disabled={busy}/>
    <GenerationParameterEditor label="人物" value={draft.generationParameters} disabled={busy} onChange={value=>change('generationParameters',value)}/>
   </details>
   <div className="dialog-actions">
    <button type="button" className="btn-primary" disabled={busy||!draft.name.trim()} onClick={()=>void save()}>{busy?'处理中…':character?'保存修改':'保存人物卡'}</button>
    <button type="button" disabled={busy} onClick={close}>取消</button>
   </div>
  </Modal>
 );
}
