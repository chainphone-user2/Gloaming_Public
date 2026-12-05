import {ModelAssignmentLink} from './model-assignment-link';
import {IndexInspector} from './index-inspector';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Modal} from './modal';
import type {Repository} from './data/repository';
import type {Session} from './core/models';
import {defaultRag,buildIndex,previewIndexBuild,IndexBudgetReached,type RagConfig,type IndexBuildPreview} from './services/rag';
import {indexSources} from './services/index-sources';
import {INDEX_BUILD_PREFERENCES,defaultIndexBuildSelection,indexBuildSelection,saveIndexBuildSelection,selectedIndexSourceIds,type IndexBuildSelection} from './services/index-build-selection';
import {runWithExclusiveManualIndexLock} from './services/summary-index';
export function RagPanel({repository,onClose}:{repository:Repository;onClose:()=>void}){
 const [inspectorBusy,InspectorBusy]=useState(false),[config,C]=useState(defaultRag),[busy,B]=useState(false),[status,S]=useState(''),[dirty,D]=useState(false),[ready,R]=useState(false);
 const [selection,Selection]=useState<IndexBuildSelection>(defaultIndexBuildSelection),[sessions,Sessions]=useState<Session[]>([]),[plan,Plan]=useState<IndexBuildPreview>(),[previewBusy,PreviewBusy]=useState(false);
 const [budgetInput,BudgetInput]=useState(String(defaultIndexBuildSelection.maxRequests)),[characterNames,CharacterNames]=useState<Map<string,string>>(new Map());
 const abort=useRef<AbortController|null>(null),dirtyRef=useRef(false),alive=useRef(true),actionLock=useRef(false),previewSequence=useRef(0);dirtyRef.current=dirty;
 useEffect(()=>{
  let live=true,sequence=0,loadedPref=false;alive.current=true;
  const load=(initial:boolean)=>{const id=++sequence;void Promise.all([repository.setting<RagConfig>('ragConfig'),repository.list(),repository.setting<IndexBuildSelection>(INDEX_BUILD_PREFERENCES)]).then(([c,rows,pref])=>{
   if(!live||id!==sequence)return;const latest=c??defaultRag;
   if(initial||!dirtyRef.current)C(latest);else C(prev=>({...prev,embedUrl:latest.embedUrl,embedFormat:latest.embedFormat,model:latest.model,rerankUrl:latest.rerankUrl,rerankModel:latest.rerankModel,embedRevision:latest.embedRevision}));
   Sessions(rows.filter((r):r is Session=>r.kind==='session'&&!r.deletedAt));CharacterNames(new Map(rows.flatMap(r=>r.kind==='character'&&!r.deletedAt?[[r.id,r.name] as const]:[])));
   if(!loadedPref){const stored=indexBuildSelection(pref);Selection(stored);BudgetInput(String(stored.maxRequests));loadedPref=true;}R(true);
  }).catch(e=>{if(live)S(String(e));});};
  load(true);const off=repository.onChange(()=>load(false));
  return()=>{live=false;alive.current=false;previewSequence.current++;off();abort.current?.abort();};
 },[repository]);
 const invalidatePlan=useCallback(()=>{previewSequence.current++;Plan(undefined);},[]);
 useEffect(()=>{const off=repository.onChange(invalidatePlan),offProgress=repository.onIndexProgress(invalidatePlan);return()=>{off();offProgress();};},[repository,invalidatePlan]);
 const childBusy=useCallback((value:boolean)=>{InspectorBusy(value);if(value)invalidatePlan();},[invalidatePlan]);
 const anyBusy=busy||inspectorBusy||previewBusy;
 const validBudget=Number.isSafeInteger(selection.maxRequests)&&selection.maxRequests>=1&&selection.maxRequests<=3000;
 function changeSelection(next:IndexBuildSelection){Selection(next);invalidatePlan();}
 function close(){if(anyBusy||actionLock.current)return;if(!dirty||confirm('检索配置未保存，确定关闭？'))onClose();}
 async function preview(){if(actionLock.current||anyBusy)return;actionLock.current=true;PreviewBusy(true);invalidatePlan();
  try{await saveIndexBuildSelection(repository,selection);const generation=previewSequence.current;
   const [latest,rows]=await Promise.all([repository.setting<RagConfig>('ragConfig'),repository.list()]),sources=indexSources(rows),ids=selectedIndexSourceIds(rows,sources,selection);
   if(ids?.length===0)throw Error('所选范围没有可索引内容，请选择其他范围。');
   const result=await previewIndexBuild(repository,latest??defaultRag,sources,ids,{maxRequests:selection.maxRequests,replaceIncompatibleIndex:true});
   if(!result.total)throw Error('所选范围没有可索引内容，请选择其他范围。');
   if(alive.current&&generation===previewSequence.current){Plan(result);S('预览完成，尚未调用Embedding。请核对范围、请求量和预算后再建立。');}
  }catch(e){if(alive.current)S(String(e));}finally{actionLock.current=false;if(alive.current)PreviewBusy(false);}
 }
 async function build(){if(actionLock.current||anyBusy||!plan)return;const reviewed=plan;actionLock.current=true;B(true);const controller=new AbortController();abort.current=controller;
  try{await runWithExclusiveManualIndexLock(repository,async()=>{
   const [latest,rows]=await Promise.all([repository.setting<RagConfig>('ragConfig'),repository.list()]);controller.signal.throwIfAborted();const sources=indexSources(rows),ids=selectedIndexSourceIds(rows,sources,selection);
   const built=await buildIndex(repository,latest??defaultRag,sources,controller.signal,ids,p=>{if(alive.current)S(`进度：已保存 ${p.completed}/${p.total} 段（复用 ${p.reused}，新生成 ${p.generated}）；本次请求 ${p.requests}/${selection.maxRequests}`);},{maxRequests:selection.maxRequests,expectedPreview:reviewed.signature,replaceIncompatibleIndex:true});
   if(alive.current)S('所选范围索引完成；正式存储共'+built.items.length+'段。');
  });}catch(e){if(alive.current)S(e instanceof IndexBudgetReached?e.message:String(e));}finally{abort.current=null;actionLock.current=false;if(alive.current){B(false);invalidatePlan();}}
 }
 async function clearVectors(){if(actionLock.current||anyBusy)return;
  if(!confirm('确认清空当前设备的本地向量索引与未完成构建草稿？不会删除任何故事正文、图片、模型配置或自定义检索词，后续如需语义检索可随时重建。'))return;
  actionLock.current=true;B(true);
  try{const res=await repository.clearLocalVectorStorage();invalidatePlan();
   if(alive.current){
    S(res.clearedKeys===0?'当前设备没有可清理的本地向量或构建草稿。':`已清空本机向量缓存：正式索引 ${res.clearedPublished} 段、构建草稿 ${res.clearedDraftItems} 段${res.clearedWritingCaches?`、写作向量缓存 ${res.clearedWritingCaches} 份`:''}（释放约 ${(res.freedBytes/1024/1024).toFixed(2)} MB）。故事资料与检索配置均已保留。`);
   }
  }catch(e){if(alive.current)S(String(e));}finally{actionLock.current=false;if(alive.current)B(false);}
 }
 return <Modal label="本地检索" onClose={close}>
  <div className="heading"><h2>本地索引与重排</h2><button disabled={anyBusy} onClick={close}>关闭</button></div>
  <p className="hint">向量保存在当前设备。远程Embedding会发送所选文本并消耗服务额度；BM25等本地文字召回不需要Embedding。</p>
  <label><input type="checkbox" disabled={!ready||anyBusy} checked={config.enabled} onChange={e=>{C({...config,enabled:e.target.checked});D(true);invalidatePlan();}}/>启用语义检索</label>
  <label><input type="checkbox" disabled={!ready||anyBusy} checked={config.rerank} onChange={e=>{C({...config,rerank:e.target.checked});D(true);invalidatePlan();}}/>使用重排</label>
  <ModelAssignmentLink repository={repository} purpose="retrieval"/>
  <p style={{overflowWrap:'anywhere'}}>Embedding：{config.model} · {config.embedUrl}<br/>Rerank：{config.rerankModel||'服务默认模型'} · {config.rerankUrl}</p>
  <label>最多召回条数<input disabled={!ready||anyBusy} type="number" min={1} max={12} value={config.topK} onChange={e=>{C({...config,topK:Number(e.target.value)});D(true);invalidatePlan();}}/></label>
  <button disabled={!ready||anyBusy||!Number.isInteger(config.topK)||config.topK<1||config.topK>12} onClick={async()=>{if(actionLock.current)return;actionLock.current=true;B(true);try{const current=await repository.settingState<RagConfig>('ragConfig'),next={...(current.value??defaultRag),enabled:config.enabled,rerank:config.rerank,topK:config.topK};await repository.settingsBatch({ragConfig:next},{},[{key:'ragConfig',revision:current.revision}]);if(alive.current){C(next);D(false);S('配置已保存。');}}catch(e){if(alive.current)S(String(e));}finally{actionLock.current=false;if(alive.current)B(false);}}}>保存配置</button>
  <fieldset disabled={!ready||anyBusy}>
   <legend>建立索引的范围与预算</legend>
   <label>索引范围<select aria-label="索引范围" value={selection.mode} onChange={e=>changeSelection({...selection,mode:e.target.value as IndexBuildSelection['mode']})}>
    <option value="knowledge">总结、记忆与世界书（默认）</option><option value="sessions">总结、记忆与世界书＋指定会话原文</option><option value="all">全部有效来源（含全部聊天原文）</option>
   </select></label>
   {selection.mode==='sessions'&&<div className="index-list" aria-label="选择索引会话">{sessions.map(s=><label key={s.id}><input type="checkbox" checked={selection.sessionIds.includes(s.id)} onChange={e=>changeSelection({...selection,sessionIds:e.target.checked?[...selection.sessionIds,s.id]:selection.sessionIds.filter(id=>id!==s.id)})}/>{characterNames.get(s.characterId)??'角色不可用'} · {s.title}{s.conversationType==='theatre'?' · 小剧场':s.conversationType==='main'?' · 主线':''}</label>)}</div>}
   {selection.mode==='all'&&<p className="hint">此范围包含所有符合条件的聊天原文；不同记录中的相同正文仍可能分别请求。首次全量建立可能大量消耗额度。</p>}
   <label>本次最多Embedding请求数<input aria-label="本次请求预算" type="number" min={1} max={3000} value={budgetInput} onChange={e=>{BudgetInput(e.target.value);changeSelection({...selection,maxRequests:e.target.value===''?NaN:Number(e.target.value)});}}/></label>
   <p className="hint">默认每次最多50次。预算按本次构建尝试的请求计数，不是账户余额或每日总额；聊天查询、重排和其他任务另计。达到预算会保留进度并停止，继续前需重新预览。</p>
   <button disabled={!validBudget||dirty} onClick={()=>void preview()}>预览范围与请求量</button>
  </fieldset>
  {plan&&<section className="inline-panel" aria-label="索引请求预览"><p>所选范围 {plan.total} 段 · 可复用 {plan.reused} 段 · 需新生成 {plan.missing} 段</p><p>完成所选范围预计 {plan.estimatedRequests} 次新增请求 · 本次最多 {plan.requestsThisRun} 次（预算 {plan.maxRequests} 次）</p><p className="hint">估算按当前接口分批方式计算，不含查询、重排、失败后的再次手动尝试或服务端计费差异。仅所选范围全部完成后才发布；已有其他范围的兼容索引和进度保留。</p>{plan.replacesModel&&<p className="hint">当前正式索引属于其他模型；本次所选范围完成后将替换旧模型的正式索引。其他模型进度不保证复用。</p>}</section>}
  <button disabled={!ready||anyBusy||dirty||!plan} onClick={()=>void build()}>建立／更新索引</button>
  <button type="button" disabled={!ready||anyBusy} onClick={()=>void clearVectors()}>清空本机向量与草稿</button>
  {busy&&<button onClick={()=>abort.current?.abort()}>停止索引</button>}
  <p role="status">{status}</p>
  <IndexInspector repository={repository} refresh={busy||previewBusy?'building':'idle'} onBusyChange={childBusy} requestBudget={selection.maxRequests}/>
  <p className="hint">下方显示全库覆盖情况，可能大于本次所选范围。切换范围不删除已有向量或进度，也不改变聊天召回权限。已发布正式向量仅留本机，不会随云同步上传；如需离线搬迁可在「资料导出与恢复」按需手动勾选本地文件备份，未完成草稿与 API Key 仅留本机。</p>
 </Modal>;
}
