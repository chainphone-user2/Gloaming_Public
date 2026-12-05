import {reviewSelectedIndexBuild} from './services/index-build-selection';
import {runWithManualIndexLock} from './services/summary-index';
import {useEffect,useMemo,useRef,useState} from 'react';
import {Modal} from './modal';
import type {RecordEntity,WorldBook,WorldEntry} from './core/models';
import type {Repository} from './data/repository';
import {indexSources} from './services/index-sources';
import {buildIndex,IndexBudgetReached,defaultRag,expandIndexSources,retrieve,matchesEmbedding,sameSource,vectorSourceSignature,type VectorIndexDraftSummary,type VectorIndex,type RagConfig,type IndexSource,type VectorItem} from './services/rag';
export function WorldBookIndex({book,repository,onClose}:{book:WorldBook;repository:Repository;onClose:()=>void}){
 const [records,Records]=useState<RecordEntity[]>([]),[index,Index]=useState<VectorIndex>(),[draft,Draft]=useState<VectorIndexDraftSummary>(),[config,Config]=useState(defaultRag);
 const [busy,Busy]=useState(false),[operation,Operation]=useState<'refresh'|'index'|'test'>('refresh'),[status,Status]=useState(''),[query,Query]=useState(''),[results,Results]=useState<string[]>([]);
 const alive=useRef(true),sequence=useRef(0),draftSequence=useRef(0),abort=useRef<AbortController|null>(null),actionLock=useRef(false);
 async function load(){const id=++sequence.current,draftId=++draftSequence.current;const [rows,stored,cfg,pending]=await Promise.all([repository.list(),repository.setting<VectorIndex>('vectorIndex'),repository.setting<RagConfig>('ragConfig'),repository.setting<VectorIndexDraftSummary>('vectorIndexDraft')]);if(alive.current&&id===sequence.current){Records(rows);Index(stored);Config(cfg??defaultRag);if(draftId===draftSequence.current)Draft(pending);}}
 useEffect(()=>{
  alive.current=true;let live=true,timer:ReturnType<typeof setTimeout>|undefined;
  const fail=(e:unknown)=>{if(live)Status(String(e));};
  const update=()=>{void load().catch(fail);};
  const progress=()=>{if(timer)return;timer=setTimeout(()=>{timer=undefined;const id=++draftSequence.current;void repository.setting<VectorIndexDraftSummary>('vectorIndexDraft').then(value=>{if(live&&id===draftSequence.current)Draft(value);}).catch(fail);},150);};
  update();const off=repository.onChange(update),offProgress=repository.onIndexProgress(progress);
  return()=>{live=false;alive.current=false;sequence.current++;draftSequence.current++;if(timer)clearTimeout(timer);off();offProgress();abort.current?.abort();};
 },[book.id,repository]);
 const liveBook=records.find((r):r is WorldBook=>r.kind==='worldBook'&&r.id===book.id&&!r.deletedAt)??book;
 const entries=useMemo(()=>records.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&r.bookId===book.id),[records,book.id]);
 const currentBySource=useMemo(()=>{const map=new Map<string,IndexSource[]>();for(const source of expandIndexSources(indexSources(records))){const id=source.sourceId??source.id;const rows=map.get(id)??[];rows.push(source);map.set(id,rows);}return map;},[records]);
 const signatures=useMemo(()=>{const map=new Map<string,string>();for(const rows of currentBySource.values())for(const source of rows)map.set(source.id,vectorSourceSignature(source));return map;},[currentBySource]);
 const storedBySource=useMemo(()=>{const map=new Map<string,VectorItem[]>();for(const item of index?.items??[]){const id=item.sourceId??item.id,rows=map.get(id)??[];rows.push(item);map.set(id,rows);}return map;},[index]);
 const draftById=useMemo(()=>new Map((draft?.items??[]).map(item=>[item.id,item])),[draft]);
 const modelMatches=!!index&&matchesEmbedding(index,config),draftMatches=!!draft&&matchesEmbedding(draft,config);
 const expectedDimension=useMemo(()=>modelMatches?index?.items.find(item=>Array.isArray(item.vector)&&item.vector.length)?.vector.length:undefined,[index,modelMatches]);
 async function action(kind:typeof operation,fn:(signal:AbortSignal)=>Promise<void>){if(actionLock.current)return;actionLock.current=true;Operation(kind);Busy(true);const controller=new AbortController();abort.current=controller;try{await fn(controller.signal);await load();}catch(e){if(alive.current)Status(e instanceof IndexBudgetReached?e.message:String(e));}finally{actionLock.current=false;abort.current=null;if(alive.current)Busy(false);}}
 async function latest(){const [rows,cfg]=await Promise.all([repository.list(),repository.setting<RagConfig>('ragConfig')]);const currentBook=rows.find((r):r is WorldBook=>r.kind==='worldBook'&&r.id===book.id&&!r.deletedAt);if(!currentBook?.enabled)throw Error('世界书已停用或删除，请刷新后重试。');return {rows,config:cfg??defaultRag,entries:rows.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&r.bookId===book.id)};}
 return <Modal label="世界书索引与词典" onClose={()=>{if(!busy)onClose();}}>
  <div className="heading"><h2>{liveBook.title} · 索引与词典</h2><button disabled={busy} onClick={onClose}>关闭</button></div>
  <p className="hint">绑定决定会话可用范围；固定与关键词条目也可建立向量，但不会因此额外注入。已保存进度可继续，全部完成后才发布为正式索引。</p>
  <p>本书{liveBook.enabled?'启用':'停用'} · 语义检索{config.enabled?'开启':'关闭'} · 当前模型{config.model} · 存储模型{index?.model??'未建立'}{index&&!modelMatches?' · 模型已变化':''}</p>
  <button disabled={busy} onClick={()=>void action('refresh',async()=>load())}>刷新索引状态</button>
  <button disabled={busy||!liveBook.enabled} onClick={()=>void action('index',async signal=>{await runWithManualIndexLock(repository,async()=>{const fresh=await latest(),ids=new Set(fresh.entries.map(e=>e.id)),sources=indexSources(fresh.rows);if(!expandIndexSources(sources).some(s=>ids.has(s.sourceId??s.id))){Status('本书当前没有可建立向量的启用条目');return;}const options=await reviewSelectedIndexBuild(repository,fresh.config,sources,[...ids],signal);if(!options){Status('本次未建立向量索引。');return;}await buildIndex(repository,fresh.config,sources,signal,[...ids],p=>{if(alive.current)Status(`已保存 ${p.completed}/${p.total} 段；复用 ${p.reused}，新生成 ${p.generated}；本次请求 ${p.requests}/${options.maxRequests}`);},options);if(alive.current)Status('本书向量索引已更新');});})}>建立/更新本书向量索引</button>
  {busy&&operation!=='refresh'&&<button onClick={()=>abort.current?.abort()}>{operation==='test'?'停止测试':'停止索引'}</button>}
  <label>在本书内测试语义检索<input value={query} onChange={e=>Query(e.target.value)}/></label>
  <button disabled={busy||!liveBook.enabled||!query.trim()} onClick={()=>void action('test',async signal=>{const fresh=await latest(),ids=new Set(fresh.entries.map(e=>e.id));const found=await retrieve(repository,{...fresh.config,enabled:true},query,indexSources(fresh.rows).filter(s=>ids.has(s.sourceId??s.id)),signal);if(alive.current){Results(found.items.map(s=>s.text));Status(found.warnings.join('；')||'检索命中'+found.items.length+'段；测试不改变聊天检索开关或绑定。');}})}>测试本书检索</button>
  {results.map((result,i)=><p className="card-text" key={i}>{result}</p>)}
  {entries.map(entry=>{
   const current=currentBySource.get(entry.id)??[],stored=storedBySource.get(entry.id)??[],storedById=new Map(stored.map(s=>[s.id,s]));
   const fresh=modelMatches&&current.length>0&&current.length===stored.length&&current.every(s=>{const item=storedById.get(s.id);return !!item&&sameSource(item,s);});
   const progress=draftMatches?current.filter(s=>{const item=storedById.get(s.id),ref=draftById.get(s.id);return !(modelMatches&&item&&sameSource(item,s))&&!!ref&&ref.dimensions>0&&(expectedDimension===undefined||ref.dimensions===expectedDimension)&&ref.signature===signatures.get(s.id);}).length:0;
   const state=!liveBook.enabled?'停用':entry.importWarning?'规则待处理':!current.length?(!entry.enabled?'停用':'来源未纳入索引'):fresh?'已索引':progress?'已保存进度':stored.length?(modelMatches?'索引待更新':'模型已变化'):'未建向量';
   return <details key={entry.id}><summary>{entry.title} · {state} · {!entry.enabled&&current.length?'历史召回条目':entry.mode??'keyword'}</summary><p>来源楼层：{entry.historyRange?`${entry.historyRange.from}—${entry.historyRange.to}`:'普通世界书条目'} · 向量{stored.length}段 · 已保存进度{progress}段</p><p>检索词：{(entry.retrievalKeywords??entry.keywords)?.join('、')||'无显式词'}</p><dl>{entry.memoryDictionary?.map(item=><div key={item.term}><dt>{item.term}</dt><dd>{item.description}</dd></div>)}</dl><p className="card-text">{entry.content}</p></details>;
  })}
  <p role="status">{status}</p><p className="hint">实际进入聊天的内容，以该会话Prompt预览为准；全局共享向量缓存不改变会话权限。</p>
 </Modal>;
}
