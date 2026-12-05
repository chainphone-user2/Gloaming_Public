import {GenerationParameterFields} from './generation-parameter-editor';
import {generationParameterKeys,type GenerationParameters} from './core/generation-parameters';
import {RetrievalModelSettings} from './retrieval-model-settings';
import {useEffect,useRef,useState} from 'react';
import {Modal} from './modal';
import {Icon} from './icon';
import {DismissibleBanner,FloatingToast} from './dismissible-notice';
import {SelectMenu} from './select-menu';
import {ConfirmButton} from './confirm-button';
import type {Repository} from './data/repository';
import {newId} from './core/id';
import {defaultConfig,listModels,generate,type ModelConfig} from './services/provider';
import {saveProfile,loadProfileEditor,deleteProfile,type GlobalRoleProfiles,type ModelProfile} from './services/model-profiles';

export function ModelSettings({
 repository,
 onClose,
 onSaved,
 inline=false, initialAssignment=false, focusPurpose,
}: {
 repository:Repository;
 onClose:()=>void;
 onSaved:()=>void;
 inline?:boolean; initialAssignment?:boolean; focusPurpose?:string;
}){
 const baseline=useRef<Awaited<ReturnType<typeof loadProfileEditor>>|undefined>(undefined);
 const [tab,Tab]=useState<'api'|'account'>('api');
 const [items,I]=useState<ModelProfile[]>([]);
 const [id,Id]=useState(newId());
 const [name,N]=useState('新连接');
 const [config,C]=useState(defaultConfig);
 const [key,K]=useState('');
 const [show,Show]=useState(false);
 const [busy,B]=useState(true);
 const [dirty,D]=useState(false);
 const [status,S]=useState('');
 const [models,M]=useState<string[]>([]);
 const [testBusy,TestBusy]=useState(false);
 const [testAbort,TestAbort]=useState<AbortController|null>(null);
 const [testPopup,TestPopup]=useState<{kind:'success'|'error';text:string}|null>(null);
 const [accountNotice,AccountNotice]=useState('');
 const [summaryProfileDraft,SummaryProfileDraft]=useState('');
 const [sceneProfileDraft,SceneProfileDraft]=useState('');
 const [arcProfileDraft,ArcProfileDraft]=useState('');
 const [assistantProfileDraft,AssistantProfileDraft]=useState('');
 const [mainId,MainId]=useState(''),[memoryId,MemoryId]=useState('');
 const [rolesDirty,RolesDirty]=useState(false);
 const [retrievalDirty,RetrievalDirty]=useState(false);
 const controllerRef=useRef<AbortController|null>(null);

 useEffect(()=>()=>controllerRef.current?.abort(),[]);

 async function reload(selectedId?:string){
  const state=await loadProfileEditor(repository);
  baseline.current=state;
  I(state.items);
  const p=state.items.find(p=>p.id===(selectedId??state.snapshot.values.activeModelProfile))??state.items[0];
  if(p){Id(p.id);N(p.name);C(p.config);K(state.snapshot.secrets['profile:'+p.id]??'');}
  else{Id(newId());N('新连接');C(defaultConfig);K('');}
  D(false);M([]);
  const globalRoles=(state.snapshot.values.globalRoleProfiles??{}) as GlobalRoleProfiles;
  const legacyWriting=(state.snapshot.values.writingModelConfig??{}) as {profileId?:string};
  MainId(String(state.snapshot.values.activeModelProfile??''));MemoryId(globalRoles.memoryProfileId??'');
  SummaryProfileDraft(globalRoles.summaryProfileId??'');
  SceneProfileDraft(globalRoles.sceneProfileId??'');
  ArcProfileDraft(globalRoles.arcProfileId??'');
  AssistantProfileDraft(globalRoles.assistantProfileId||legacyWriting.profileId||globalRoles.storyProfileId||'');
  RolesDirty(false);
 }

 async function select(p:ModelProfile){Id(p.id);N(p.name);C(p.config);K(baseline.current?.snapshot.secrets['profile:'+p.id]??'');Show(false);M([]);D(false);}
 useEffect(()=>{void reload().catch(e=>S(String(e))).finally(()=>B(false));},[repository]);

 function close(){if(!busy&&!testBusy&&(!(dirty||rolesDirty||retrievalDirty)||confirm('连接、分配或检索模型草稿未保存，确定关闭？')))onClose();}

 async function saveAssignments(){
  const snapshot=baseline.current?.snapshot;
  if(!snapshot)throw Error('配置尚未读取');
  if(initialAssignment&&!inline&&retrievalDirty&&!confirm('检索模型草稿尚未保存，确定放弃并返回？'))return;
  const main=items.find(p=>p.id===mainId);
  const roles:GlobalRoleProfiles={
   ...(summaryProfileDraft?{summaryProfileId:summaryProfileDraft}:{}),
   ...(memoryId?{memoryProfileId:memoryId}:{}),
   ...(sceneProfileDraft?{sceneProfileId:sceneProfileDraft}:{}),
   ...(arcProfileDraft?{arcProfileId:arcProfileDraft}:{}),
   ...(assistantProfileDraft?{assistantProfileId:assistantProfileDraft}:{}),
  };
  await repository.settingsBatch(
   {
    globalRoleProfiles:roles,
    writingModelConfig:{version:1},
    ...(main?{activeModelProfile:main.id,modelConfig:main.config}:{}),
   },
   main?{modelKey:snapshot.secrets['profile:'+main.id]??''}:{},
   snapshot.guards,
   snapshot.secretGuards,
  );
  await reload(id);S('模型分配已保存');onSaved();if(initialAssignment&&!inline)onClose();
 }
 async function testMessage(){
  if(!key.trim()||!config.model.trim()){const text=!key.trim()?'请填写本机 API Key；恢复备份不会恢复真实 Key。':'请填写或选择模型。';S(text);TestPopup({kind:'error',text});return;}
  const controller=new AbortController();TestAbort(controller);controllerRef.current=controller;TestBusy(true);TestPopup(null);S('正在发送测试信息…');
  try{
   const reply=await generate({...config,stream:false},key,'你是连接测试助手。只返回一句“连接测试成功”。',[{role:'user',text:'请回复连接测试成功。'}],AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]));
   controller.signal.throwIfAborted();
   const msg='测试成功：'+reply.slice(0,120);
   S(msg);
   TestPopup({kind:'success',text:msg});
  }catch(e){
   const msg=controller.signal.aborted?'测试已停止。':e instanceof Error?e.message:'测试失败';
   S(msg);
   TestPopup({kind:'error',text:'测试失败：'+msg});
  }
  finally{TestAbort(null);controllerRef.current=null;TestBusy(false);}
 }

 async function action(fn:()=>Promise<void>){B(true);try{await fn();}catch(e){const msg=e instanceof Error?e.message:'操作失败';S(msg);TestPopup({kind:'error',text:msg});}finally{B(false);}}

 const focusRef=useRef<HTMLDivElement>(null);
 const initiallyFocused=useRef(false);
 useEffect(()=>{if(!busy&&focusPurpose&&!initiallyFocused.current){initiallyFocused.current=true;const field=focusRef.current?.querySelector<HTMLElement>('[data-purpose="'+focusPurpose+'"]');field?.focus();field?.scrollIntoView({block:'center'});}},[busy,focusPurpose]);
 const activeProfile=items.find(p=>p.id===baseline.current?.snapshot.values.activeModelProfile);
 const currentModelLabel=activeProfile?.config.model||config.model||'未配置';

 const body=(
  <div className="model-settings-body">
   <div className="heading">
    <div>
     <small>对话模型中心 · 当前主聊天：{currentModelLabel}</small>
     <h2>模型管理</h2>
    </div>
    {!inline&&(
     <button type="button" className="icon-close-btn" disabled={busy||testBusy} aria-label="关闭" onClick={close}>
      <Icon name="close"/>
     </button>
    )}
   </div>

   <div className="segmented-tabs" role="tablist" aria-label="模型接入方式">
    <button type="button" role="tab" aria-selected={tab==='api'} onClick={()=>Tab('api')}>API</button>
    <button type="button" role="tab" aria-selected={tab==='account'} onClick={()=>Tab('account')}>账号登录</button>
   </div>

   {tab==='api'&&(
    <div className="model-api-pane">
     <details open={!initialAssignment} className="summary-fold-section">
      <summary className="summary-fold-title">添加模型（{items.length} 个档案）</summary>
      <div className="summary-fold-body">




      <div className="select-row-with-action">
       <SelectMenu
        label="保存的连接"
        value={items.some(p=>p.id===id)?id:''}
        disabled={busy}
        placeholder="新连接草稿"
        options={items.map(p=>({value:p.id,label:p.name,meta:p.config.model,badge:p.id===activeProfile?.id?'当前':undefined}))}
        onChange={val=>{
         const p=items.find(item=>item.id===val);
         if(p&&(!dirty||confirm('放弃未保存的连接草稿？')))void action(()=>select(p));
        }}
       />
       <button
        type="button"
        disabled={busy}
        onClick={()=>{
         if(dirty&&!confirm('放弃未保存的连接草稿？'))return;
         Id(newId());N('新连接');C(defaultConfig);K('');M([]);D(false);
        }}
       >
        <Icon name="plus"/> 新连接
       </button>
       <button type="button" aria-label="复制模型连接" title="复制模型连接" disabled={busy||!items.some(p=>p.id===id)} onClick={()=>{Id(newId());N(name+' 副本');C(structuredClone(config));Show(false);D(true);}}><Icon name="copy"/></button>
      </div>

      {/* Hidden native select preserved for accessibility/test compatibility */}
      <select
       aria-label="保存的连接"
       hidden
       disabled={busy}
       value={items.some(p=>p.id===id)?id:''}
       onChange={e=>{
        const p=items.find(p=>p.id===e.target.value);
        if(p&&(!dirty||confirm('放弃未保存的连接草稿？')))void action(()=>select(p));
       }}
      >
       <option value="" disabled>新连接草稿</option>
       {items.map(p=><option key={p.id} value={p.id}>{p.name} · {p.config.model}</option>)}
      </select>

      <label>连接名称<input disabled={busy} value={name} onChange={e=>{N(e.target.value);D(true);}}/></label>
      <label>服务类型
       <select
        disabled={busy}
        value={config.kind}
        onChange={e=>{
         const kind=e.target.value as ModelConfig['kind'];
         C({...config,kind,apiMode:kind==='gemini'?'chat':config.apiMode,baseUrl:kind==='gemini'?'https://generativelanguage.googleapis.com/v1beta':'https://api.openai.com/v1',model:''});
         K('');M([]);D(true);
        }}
       >
        <option value="openai">OpenAI兼容</option>
        <option value="gemini">Gemini官方</option>
       </select>
      </label>

      {config.kind==='openai'&&(
       <label>OpenAI接口模式
        <select aria-label="OpenAI接口模式" disabled={busy||testBusy} value={config.apiMode??'chat'} onChange={e=>{C({...config,apiMode:e.target.value as 'chat'|'text'});D(true);}}>
         <option value="chat">聊天补全 /chat/completions</option>
         <option value="text">文本补全 /completions</option>
        </select>
        <span className="hint">文本补全须使用接受 prompt 的后端；Context/Instruct 模板在预设管理中编辑。</span>
       </label>
      )}

      <label>接口地址<input disabled={busy} value={config.baseUrl} onChange={e=>{C({...config,baseUrl:e.target.value});D(true);}}/></label>

      {config.kind==='gemini'&&(
       <label>Gemini 访问方式
        <select disabled={busy||testBusy} value={config.geminiTransport??'workbench'} onChange={event=>{C({...config,geminiTransport:event.target.value as 'workbench'|'direct'});D(true);}}>
         <option value="workbench">通过电脑工作台（兼容原配置）</option>
         <option value="direct">手机直连 API（需要网络及跨域支持）</option>
        </select>
       </label>
      )}

      <label>API Key
       <div className="input-with-btn">
        <input autoComplete="off" type={show?'text':'password'} disabled={busy} value={key} onChange={e=>{K(e.target.value);D(true);}}/>
        <button type="button" onClick={()=>Show(!show)}>{show?'隐藏':'显示'}</button>
       </div>
      </label>

      <div className="inline-actions-row">
       <button type="button" disabled={busy||testBusy||!key.trim()} onClick={()=>void action(async()=>{const fetched=await listModels(config,key,AbortSignal.timeout(30000));M(fetched);const msg=`已读取 ${fetched.length} 个模型`;S(msg);TestPopup({kind:'success',text:msg});})}>
        <Icon name="refresh"/> 获取模型列表
       </button>
      </div>

      <label>模型
       <input aria-label="模型" disabled={busy} value={config.model} placeholder="手动输入或从下方菜单选择" onChange={e=>{C({...config,model:e.target.value});D(true);}}/>
      </label>
      {models.length>0&&(
       <div className="model-fetched-select">
        <SelectMenu
         label="已获取的模型列表"
         value={models.includes(config.model)?config.model:''}
         placeholder={`选择已获取的模型（共 ${models.length} 个）`}
         disabled={busy}
         searchable
         options={models.map(m=>({value:m,label:m,badge:m===config.model?'当前':undefined}))}
         onChange={val=>{C({...config,model:val});D(true);}}
        />
       </div>
      )}

      {(['temperature','topP','maxTokens','contextTokens'] as const).map(field=>(
       <label key={field}>
        {field==='temperature'?'温度':field==='topP'?'Top P':field==='contextTokens'?'上下文窗口Token':'最大输出Token'}（留空使用服务默认）
        <input disabled={busy} type="number" step={field==='maxTokens'||field==='contextTokens'?1:0.1} value={config[field]??''} onChange={e=>{C({...config,[field]:e.target.value===''?undefined:Number(e.target.value)});D(true);}}/>
       </label>
      ))}

      <label>思考 / 推理强度（总结提速推荐选“关闭”或“极低”）
       <select
        aria-label="连接参数 reasoningEffort"
        disabled={busy||testBusy}
        value={config.reasoningEffort??''}
        onChange={e=>{C({...config,reasoningEffort:e.target.value===''?undefined:e.target.value as ModelConfig['reasoningEffort']});D(true);}}
       >
        <option value="">服务默认</option>
        <option value="none">关闭（none，最快）</option>
        <option value="minimal">极低（minimal）</option>
        <option value="low">低（low）</option>
        <option value="medium">中（medium）</option>
        <option value="high">高（high）</option>
        <option value="xhigh">极高（xhigh / Extra High）</option>
       </select>
      </label>

      <details>
       <summary>其它生成默认参数</summary>
       <GenerationParameterFields
        prefix="连接参数"
        fields={['topK','presencePenalty','frequencyPenalty','seed','stop']}
        disabled={busy||testBusy}
        value={Object.fromEntries(generationParameterKeys.filter(k=>config[k]!==undefined).map(k=>[k,config[k]])) as GenerationParameters}
        onChange={values=>{const next={...config};for(const field of generationParameterKeys)delete next[field];C({...next,...values});D(true);}}
       />
      </details>

      <label className="checkbox-row">
       <input disabled={busy} type="checkbox" checked={config.stream!==false} onChange={e=>{C({...config,stream:e.target.checked});D(true);}}/>
       逐字显示
      </label>

      <div className="dialog-actions model-settings-actions">
       <button type="button" disabled={busy||testBusy} onClick={()=>void testMessage()}>发送测试信息</button>
       {testBusy&&<button type="button" onClick={()=>testAbort?.abort()}>停止测试</button>}
       <button
        type="button"
        className="btn-primary"
        disabled={busy||rolesDirty||testBusy||!config.model.trim()}
        onClick={()=>void action(async()=>{
         if(!baseline.current)throw Error('配置尚未读取');
         const shouldActivate=!activeProfile||id===activeProfile.id;
         const p=await saveProfile(repository,{id,name,config},key,shouldActivate,baseline.current.snapshot);
         await reload(p.id);S(shouldActivate?'模型档案已保存并设为主聊天模型':'模型档案已保存');onSaved();
        })}
       >
        <Icon name="check"/> 保存模型
       </button>
       <ConfirmButton
        disabled={busy||rolesDirty||testBusy||!items.some(p=>p.id===id)}
        question="删除此连接和保存的Key？"
        onConfirm={()=>action(async()=>{
         if(!baseline.current)throw Error('配置尚未读取');
         await deleteProfile(repository,id,baseline.current.snapshot);
         await reload();S('连接已删除');TestPopup({kind:'success',text:'连接已删除'});onSaved();
        })}
       />
       <button
        type="button"
        disabled={busy||testBusy}
        onClick={()=>{
         if((dirty||rolesDirty)&&!confirm('放弃未保存的连接或分配草稿并重新读取？'))return;
         void action(async()=>{await reload(id);S('已重新读取连接配置');TestPopup({kind:'success',text:'已重新读取连接配置'});});
        }}
       >
        重新读取连接配置
       </button>
      </div>
      </div>
     </details>

     <details open={initialAssignment} className="summary-fold-section">
      <summary className="summary-fold-title">模型分配</summary><div ref={focusRef} className="summary-fold-body">
      {([
        ['主聊天', mainId, MainId,'请选择'],
        ['楼层总结与属性校准',summaryProfileDraft,SummaryProfileDraft,'跟随主聊天'],
        ['记忆提炼',memoryId,MemoryId,'跟随总结'],
        ['场景状态',sceneProfileDraft,SceneProfileDraft,'跟随主聊天'],
        ['人物弧光',arcProfileDraft,ArcProfileDraft,'跟随总结'],
        ['剧场工坊助手',assistantProfileDraft,AssistantProfileDraft,'跟随主聊天'],
      ] as const).map(([label,value,setValue,fallback],index)=><label key={label}>{label}<select aria-label={label} data-purpose={['main','summary','memory','scene','arc','assistant'][index]} disabled={busy||dirty} value={value} onChange={e=>{setValue(e.target.value);RolesDirty(true);}}>
        <option value="" disabled={label==='主聊天'}>{fallback}</option>{items.map(p=><option key={p.id} value={p.id}>{p.name} · {p.config.model}</option>)}</select></label>)}
      <div className="dialog-actions model-settings-actions">
       <button type="button" className="btn-primary" disabled={busy||dirty} onClick={()=>void action(saveAssignments)}>{initialAssignment&&!inline?'保存并返回':'保存模型分配'}</button>
       {initialAssignment&&!inline&&<button type="button" disabled={busy||testBusy} onClick={close}>取消并返回</button>}
      </div>
      <h3 tabIndex={-1} data-purpose="retrieval">检索与重排</h3><RetrievalModelSettings repository={repository} inline onDirtyChange={RetrievalDirty}/>
      </div>
     </details>
    </div>
   )}

   {tab==='account'&&(
    <div className="model-account-pane">


     <section className="module-group-card">
      <div className="module-group-head">
       <strong>对话模块</strong>
       <span className="status-tag is-planned">开发中</span>
      </div>
      <div className="account-slot-row">
       <div>
        <b>对话模型 · 账号登录</b>
        <small>ChatGPT / Claude / Gemini 官方账号会话接入槽位 · 未登录</small>
       </div>
       <button type="button" className="btn-planned" aria-disabled="true" onClick={()=>AccountNotice('对话模型账号登录接口尚在开发中，当前请使用 API 选项卡配置连接。')}>
        <Icon name="user"/> 账号登录（开发中）
       </button>
      </div>
      <div className="account-slot-row">
       <div>
        <b>状态与总结模型 · 账号登录</b>
        <small>用于后台总结、记忆提炼与场景状态更新 · 未登录</small>
       </div>
       <button type="button" className="btn-planned" aria-disabled="true" onClick={()=>AccountNotice('状态与总结模型账号登录接口尚在开发中，当前请在对话/记忆设置中使用 API Profile。')}>
        <Icon name="user"/> 账号登录（开发中）
       </button>
      </div>
     </section>

     <DismissibleBanner kind="status" message={accountNotice} onDismiss={()=>AccountNotice('')}/>
    </div>
   )}

   <DismissibleBanner kind="status" message={status} onDismiss={()=>S('')}/>
   {testPopup&&(
    <FloatingToast
     kind={testPopup.kind==='error'?'error':'status'}
     message={testPopup.text}
     onDismiss={()=>TestPopup(null)}
     leadingIcon={<Icon name={testPopup.kind==='error'?'close':'check'}/>}
    />
   )}
  </div>
 );

 return inline?body:<Modal label="模型连接" onClose={close}>{body}</Modal>;
}
