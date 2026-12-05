import {WorldBookIndex} from './world-book-index';
import {useMemo,useState} from 'react';
import {Modal} from './modal';
import {Icon} from './icon';
import {ConfirmButton} from './confirm-button';
import {DismissibleBanner} from './dismissible-notice';
import type {Character,RecordEntity,Session,WorldBook,WorldEntry} from './core/models';
import {duplicateName,stamp} from './core/models';
import type {Workspace} from './services/workspace';
import {deleteBook,exportWorldBookJson,isEmbeddedCardWorldBook,transferWorldEntry,updateWorldBookBinding} from './services/world-books';
import {mergeWorldBookIntoMainMemory} from './services/history-book';
import {parseWorld} from './services/world';
import {reorderArray,useDraggableOrder} from './use-draggable-order';

type BookCategory='all'|'character'|'system'|'imported'|'custom';

export function WorldLibrary({
 records,
 workspace,
 onChanged,
 onClose,
}: {
 records:RecordEntity[];
 workspace:Workspace;
 onChanged:()=>Promise<void>;
 onClose:()=>void;
}){
 const books=records.filter((r):r is WorldBook=>r.kind==='worldBook'&&!r.deletedAt);
 const entries=records.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt);
 const chars=records.filter((r):r is Character=>r.kind==='character'&&!r.deletedAt);
 const allSessions=useMemo(()=>records.filter((r):r is Session=>r.kind==='session'&&!r.deletedAt),[records]);
 const charLinkedBookIds=useMemo(()=>{
  const ids=new Set<string>();
  for(const c of chars){
   for(const id of c.worldBookIds??[])ids.add(id);
   for(const id of c.auxiliaryWorldBookIds??[])ids.add(id);
  }
  return ids;
 },[chars]);

 const [inspect,Inspect]=useState(false);
 const [selected,Select]=useState(books[0]?.id??'');
 const [viewMode,ViewMode]=useState<'books'|'detail'>('books');
 const [category,Category]=useState<BookCategory>('all');
 const [editingEntry,EditEntry]=useState<WorldEntry|null>(null);
 const [newBookModal,NewBookModal]=useState<WorldBook|null>(null);
 const [editingTitle,setEditingTitle]=useState(false);
 const [titleDraft,setTitleDraft]=useState('');
 const [editingBinding,setEditingBinding]=useState(false);
 const [bindingDraft,setBindingDraft]=useState<{binding:WorldBook['binding'];targetId:string}>({binding:'manual',targetId:''});
 const [transferModal,setTransferModal]=useState<{entry:WorldEntry;targetBookId:string;mode:'move'|'copy'}|null>(null);
 const [busy,B]=useState(false);
 const [status,S]=useState('');
 const [search,Q]=useState('');
 const [bookSearch,BookSearch]=useState('');
 const [pending,P]=useState<{title:string;entries:ReturnType<typeof parseWorld>}|null>(null);
 const [mergeOpen,setMergeOpen]=useState(false);
 const [mergeSessionId,setMergeSessionId]=useState('');
 const mainSessions=useMemo(()=>allSessions.filter(s=>s.conversationType==='main'),[allSessions]);

 const book=books.find(b=>b.id===selected);

 function classifyBook(b:WorldBook):Exclude<BookCategory,'all'>{
  if(b.historyForSessionId)return 'system';
  if(b.binding==='character'||charLinkedBookIds.has(b.id))return 'character';
  if(b.sourceData||b.sourceFingerprint)return 'imported';
  return 'custom';
 }

 function bindingSummary(b:WorldBook):string{
  if(b.binding==='character'){
   const actor=chars.find(c=>c.id===b.targetId);
   return `绑定人物：${actor?.name??'已删除人物'}`;
  }
  if(b.binding==='session'){
   const sess=allSessions.find(s=>s.id===b.targetId);
   return `绑定对话：${sess?.title??'已删除对话'}`;
  }
  const linkedChars=chars.filter(c=>c.worldBookIds?.includes(b.id)||c.auxiliaryWorldBookIds?.includes(b.id));
  if(linkedChars.length){
   const prefix=isEmbeddedCardWorldBook(b)?'人物卡内嵌关联':'关联人物';
   return `${prefix}：${linkedChars.map(c=>c.name).join('、')}（自动生效）`;
  }
  return '绑定范围：手动选择（需在会话中勾选生效）';
 }

 const filteredBooks=useMemo(()=>{
  const q=bookSearch.trim().toLowerCase();
  return books.filter(b=>{
   if(category!=='all'&&classifyBook(b)!==category)return false;
   if(q&&!b.title.toLowerCase().includes(q))return false;
   return true;
  });
 },[books,category,bookSearch,charLinkedBookIds]);

 const bookEntries=useMemo(()=>{
  if(!book)return [];
  const q=search.trim().toLowerCase();
  const list=entries.filter(e=>e.bookId===book.id&&(!q||(e.title+' '+e.content+' '+(e.keywords?.join(' ')??'')).toLowerCase().includes(q)));
  return [...list].sort((a,b)=>{
   if(a.enabled!==b.enabled)return a.enabled?-1:1;
   return (b.priority??0)-(a.priority??0);
  });
 },[book,entries,search]);

 const writableTargetBooks=useMemo(()=>books.filter(b=>!b.historyForSessionId),[books]);

 async function action(fn:()=>Promise<unknown>){
  B(true);
  try{await fn();await onChanged();return true;}
  catch(e){S(String(e));return false;}
  finally{B(false);}
 }

 async function duplicateBook(target:WorldBook){
  const titles=books.map(b=>b.title);
  const copyTitle=duplicateName(target.title,titles);
  const newBook:WorldBook={
   ...stamp('worldBook'),
   kind:'worldBook',
   title:copyTitle,
   enabled:target.enabled,
   binding:'manual',
  };
  const related=entries.filter(e=>e.bookId===target.id).map(e=>({
   ...stamp('worldEntry'),
   kind:'worldEntry' as const,
   bookId:newBook.id,
   title:e.title,
   content:e.content,
   category:e.category,
   enabled:e.enabled,
   mode:e.mode,
   keywords:e.keywords?[...e.keywords]:undefined,
   secondaryKeywords:e.secondaryKeywords?[...e.secondaryKeywords]:undefined,
   selectiveLogic:e.selectiveLogic,
   scanDepth:e.scanDepth,
   group:e.group,
   placement:e.placement,
   depth:e.depth,
   depthRole:e.depthRole,
   priority:e.priority,
   ...(e.importWarning!==undefined?{importWarning:e.importWarning}:{}),
   ...(e.simpleRulesConfirmed!==undefined?{simpleRulesConfirmed:e.simpleRulesConfirmed}:{}),
   ...(e.retrievalKeywords?.length?{retrievalKeywords:[...e.retrievalKeywords]}:{}),
   ...(e.sourceData!==undefined?{sourceData:structuredClone(e.sourceData)}:{}),
  }));
  await workspace.repository.putMany([newBook,...related]);
  Select(newBook.id);
  S(`已复制世界书「${copyTitle}」`);
 }

 function downloadJson(data:unknown,filename:string){
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json;charset=utf-8'}));
  const link=document.createElement('a');
  link.href=url;
  link.download=filename.replace(/[<>:"/\\|?*]/g,'_');
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
 }

 function exportTarget(){
  if(viewMode==='detail'&&book){
   const targetEntries=entries.filter(e=>e.bookId===book.id);
   downloadJson(exportWorldBookJson(book,targetEntries),`${book.title}.json`);
   S(`已导出世界书「${book.title}」（${targetEntries.length} 条）`);
   return;
  }
  const fallbackList=filteredBooks.length?filteredBooks:books;
  if(!fallbackList.length){S('暂无可导出的世界书');return;}
  downloadJson({
   exportedAt:new Date().toISOString(),
   books:fallbackList.map(b=>exportWorldBookJson(b,entries.filter(e=>e.bookId===b.id))),
  },'世界书合集.json');
  S(`已导出 ${fallbackList.length} 本世界书合集`);
 }

 function openDetail(b:WorldBook){
  Select(b.id);
  Q('');
  setEditingTitle(false);
  setEditingBinding(false);
  ViewMode('detail');
 }

 const {itemProps}=useDraggableOrder((from,to)=>{
  if(!book||from===to)return;
  const reordered=reorderArray(bookEntries,from,to);
  const base=reordered.length*10;
  const updates=reordered.map((entry,idx)=>({...entry,priority:base-idx*10}));
  void action(()=>workspace.repository.putMany(updates));
 });

 return (
  <>
   <Modal
    label="世界书"
    size="xl"
    onBack={viewMode==='detail'?()=>{setEditingTitle(false);setEditingBinding(false);ViewMode('books');}:undefined}
    onClose={()=>{if(!busy)onClose();}}
   >
    <div className="heading">
     <div>
      <small>{viewMode==='detail'&&book?`世界书详情 · ${book.title}`:'全部世界书'}</small>
      <h2>{viewMode==='detail'&&book?book.title:'世界书'}</h2>
     </div>
     <div className="world-header-actions">
      <button type="button" className="icon-action-btn" title="新建世界书" aria-label="新建世界书" disabled={busy} onClick={()=>NewBookModal({...stamp('worldBook'),kind:'worldBook',title:'新世界书',enabled:true,binding:'manual'})}>
       <Icon name="plus"/>
      </button>
      <label className="file-button icon-action-btn" title="导入世界书 JSON" aria-label="导入世界书 JSON">
       <Icon name="upload"/>
       <input hidden type="file" accept=".json" onChange={async e=>{
        const file=e.target.files?.[0];e.target.value='';if(!file)return;
        try{
         if(file.size>20*1024*1024)throw Error('文件超过20MB');
         const raw=JSON.parse(await file.text());
         P({title:raw.name||file.name.replace(/\.json$/i,''),entries:parseWorld(raw)});
        }catch(err){S(String(err));}
       }}/>
      </label>
      <button
       type="button"
       className="icon-action-btn"
       title={viewMode==='detail'&&book?`导出「${book.title}」`:'导出当前列表世界书合集'}
       aria-label={viewMode==='detail'&&book?'导出世界书':'导出当前列表世界书合集'}
       disabled={busy||(viewMode==='detail'?!book:!filteredBooks.length&&!books.length)}
       onClick={exportTarget}
      >
       <Icon name="download"/>
      </button>
      {viewMode==='detail'&&book&&(
       <>
        <button type="button" className="icon-action-btn" title="复制整本世界书" aria-label="复制世界书" disabled={busy} onClick={()=>void action(()=>duplicateBook(book))}>
         <Icon name="copy"/>
        </button>
        <ConfirmButton disabled={busy} iconOnly label="删除世界书" question={`删除「${book.title}」及内部条目？`} onConfirm={async()=>{const ok=await action(()=>deleteBook(workspace.repository,book));if(ok)ViewMode('books');return ok;}}/>
       </>
      )}
      <button type="button" className="icon-close-btn" disabled={busy} title="关闭" aria-label="关闭" onClick={onClose}>
       <Icon name="close"/>
      </button>
     </div>
    </div>

    {pending&&(
     <section className="inline-panel">
      <p>导入“{pending.title}”：{pending.entries.length} 条；含高级规则的条目保留原数据并停用。</p>
      <div className="inline-actions-row">
       <button type="button" className="btn-primary icon-action-btn" title="确认导入" aria-label="确认导入" disabled={busy} onClick={()=>void action(async()=>{
        const newBook:WorldBook={...stamp('worldBook'),kind:'worldBook',title:pending.title,enabled:true,binding:'manual',sourceData:{imported:true}};
        await workspace.repository.putMany([newBook,...pending.entries.map(e=>({...stamp('worldEntry'),...e,kind:'worldEntry' as const,category:'setting' as const,bookId:newBook.id}))]);
        Select(newBook.id);P(null);ViewMode('detail');
       })}><Icon name="check"/></button>
       <button type="button" className="icon-action-btn" title="取消导入" aria-label="取消导入" onClick={()=>P(null)}><Icon name="close"/></button>
      </div>
     </section>
    )}

    {viewMode==='books'?(
     <div className="world-books-overview">
      <div className="filter-pills" role="tablist" aria-label="世界书分类筛选">
       {([
        ['all','全部'],
        ['character','人物卡'],
        ['system','系统'],
        ['imported','导入'],
        ['custom','自定义'],
       ] as const).map(([key,label])=>(
        <button key={key} type="button" role="tab" aria-selected={category===key} className={category===key?'is-active':''} onClick={()=>Category(key)}>
         {label}
        </button>
       ))}
      </div>

      <input aria-label="搜索世界书" placeholder="搜索世界书名称…" value={bookSearch} onChange={e=>BookSearch(e.target.value)}/>

      {/* Hidden select preserved for accessibility/test compatibility */}
      <select hidden aria-label="世界书选择" value={selected} onChange={e=>Select(e.target.value)}>
       <option value="">选择世界书</option>
       {books.map(b=><option key={b.id} value={b.id}>{b.title}</option>)}
      </select>

      <div className="world-book-grid">
       {filteredBooks.map(b=>{
        const count=entries.filter(e=>e.bookId===b.id).length;
        const enabledCount=entries.filter(e=>e.bookId===b.id&&e.enabled).length;
        const kindLabel={character:'人物卡',system:'系统',imported:'导入',custom:'自定义'}[classifyBook(b)];
        return (
         <div
          key={b.id}
          role="button"
          tabIndex={0}
          className={'world-book-row'+(b.id===selected?' is-selected':'')+(b.enabled?'':' is-disabled-entry')}
          onClick={()=>openDetail(b)}
          onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();openDetail(b);}}}
         >
          <div className="world-book-row-main">
           <b>{b.title}</b>
           <small>{kindLabel} · {bindingSummary(b)} · 启用 {enabledCount}/{count} 条{b.enabled?'':' · 已停用'}</small>
          </div>
          <Icon name="chevronRight"/>
         </div>
        );
       })}
       {!filteredBooks.length&&<p className="empty-note">当前分类下暂无世界书。</p>}
      </div>
     </div>
    ):(
     book&&(
      <div className="world-book-detail">
       <div className="world-detail-meta">
        <div className="world-meta-row">
         <span className="world-meta-label">书名：</span>
         {editingTitle?(
          <div className="world-meta-editor">
           <input
            aria-label="世界书名称"
            disabled={busy}
            value={titleDraft}
            onChange={e=>setTitleDraft(e.target.value)}
            onKeyDown={e=>{
             if(e.key==='Enter'&&!busy&&titleDraft.trim()){
              e.preventDefault();
              void action(async()=>{await workspace.save({...book,title:titleDraft.trim()});setEditingTitle(false);S('书名已更新');});
             }else if(e.key==='Escape'&&!busy){
              e.preventDefault();
              setEditingTitle(false);
             }
            }}
           />
           <button
            type="button"
            className="icon-action-btn btn-primary"
            title="保存书名"
            aria-label="保存书名"
            disabled={busy||!titleDraft.trim()}
            onClick={()=>void action(async()=>{await workspace.save({...book,title:titleDraft.trim()});setEditingTitle(false);S('书名已更新');})}
           >
            <Icon name="check"/>
           </button>
           <button type="button" className="icon-action-btn" title="取消" aria-label="取消修改书名" disabled={busy} onClick={()=>setEditingTitle(false)}>
            <Icon name="close"/>
           </button>
          </div>
         ):(
          <div className="world-meta-value">
           <strong>{book.title}</strong>
           <button
            type="button"
            className="icon-action-btn"
            title="修改书名"
            aria-label="修改书名"
            disabled={busy}
            onClick={()=>{setTitleDraft(book.title);setEditingTitle(true);}}
           >
            <Icon name="edit"/>
           </button>
          </div>
         )}
        </div>

        <div className="world-meta-row">
         <span className="world-meta-label">绑定：</span>
         {editingBinding&&!book.historyForSessionId?(
          <div className="world-meta-editor">
           <select
            aria-label="绑定方式"
            disabled={busy}
            value={bindingDraft.binding}
            onChange={e=>setBindingDraft({binding:e.target.value as WorldBook['binding'],targetId:''})}
           >
            <option value="manual">手动在会话选择</option>
            <option value="character">绑定角色的所有会话</option>
            <option value="session">只绑定指定会话</option>
           </select>
           {bindingDraft.binding!=='manual'&&(
            <select
             aria-label="关联对象"
             disabled={busy}
             value={bindingDraft.targetId}
             onChange={e=>setBindingDraft(d=>({...d,targetId:e.target.value}))}
            >
             <option value="">请选择</option>
             {(bindingDraft.binding==='character'?chars:allSessions).map(item=>(
              <option key={item.id} value={item.id}>{item.kind==='character'?item.name:item.title}</option>
             ))}
            </select>
           )}
           <button
            type="button"
            className="icon-action-btn btn-primary"
            title="保存绑定"
            aria-label="保存绑定"
            disabled={busy||(bindingDraft.binding!=='manual'&&!bindingDraft.targetId)}
            onClick={()=>void action(async()=>{
             await updateWorldBookBinding(workspace.repository,book.id,bindingDraft.binding,bindingDraft.targetId);
             setEditingBinding(false);
             S('绑定对象已更新');
            })}
           >
            <Icon name="check"/>
           </button>
           <button type="button" className="icon-action-btn" title="取消" aria-label="取消修改绑定" disabled={busy} onClick={()=>setEditingBinding(false)}>
            <Icon name="close"/>
           </button>
          </div>
         ):(
          <div className="world-meta-value">
           <span>{bindingSummary(book)}{book.enabled?'':'（已停用）'}{book.historyForSessionId?'（只读系统书）':''}</span>
           {!book.historyForSessionId&&(
            <button
             type="button"
             className="icon-action-btn"
             title="修改绑定对象"
             aria-label="修改绑定对象"
             disabled={busy}
             onClick={()=>{setBindingDraft({binding:book.binding,targetId:book.targetId??''});setEditingBinding(true);}}
            >
             <Icon name="edit"/>
            </button>
           )}
          </div>
         )}
        </div>
       </div>

       <div className="library-toolbar">
        <button type="button" className="icon-action-btn" title={book.enabled?'停用整本世界书':'启用整本世界书'} aria-label={book.enabled?'停用世界书':'启用世界书'} disabled={busy} onClick={()=>void action(()=>workspace.save({...book,enabled:!book.enabled}))}>
         <Icon name={book.enabled?'eye-off':'check'}/>
        </button>
        <button type="button" className="icon-action-btn" title="本书索引与词典" aria-label="本书索引与词典" disabled={busy} onClick={()=>Inspect(true)}>
         <Icon name="list"/>
        </button>
        {!book.historyForSessionId&&(
         <button type="button" className="btn-primary icon-action-btn" title="新增条目" aria-label="新增条目" disabled={busy} onClick={()=>EditEntry({...stamp('worldEntry'),kind:'worldEntry',bookId:book.id,title:'新条目',content:'',category:'setting',enabled:true,mode:'keyword',keywords:[]})}>
          <Icon name="plus"/>
         </button>
        )}
        <button type="button" className="icon-action-btn" title="导出本书 JSON" aria-label="导出本书 JSON" disabled={busy} onClick={exportTarget}>
         <Icon name="download"/>
        </button>
        {!book.historyForSessionId&&mainSessions.length>0&&(
         <button type="button" className="icon-action-btn" title="并入主线检索记忆池" aria-label="并入主线检索记忆池" disabled={busy} onClick={()=>{setMergeSessionId(prev=>mainSessions.some(s=>s.id===prev)?prev:mainSessions[0].id);setMergeOpen(v=>!v);}}>
          <Icon name="layers"/>
         </button>
        )}
       </div>

       {mergeOpen&&!book.historyForSessionId&&mainSessions.length>0&&(
        <section className="inline-panel">
         <p className="hint">将本书中的有效记忆条目自动脱敏并作为「隐藏备选（0 常驻 Token）」并入指定主线的检索总结池，与按楼层总结享有同等 BM25 检索地位（自动跳过空容器和外部变量占位）。</p>
         <div className="inline-actions-row">
          <select value={mergeSessionId} disabled={busy} onChange={e=>setMergeSessionId(e.target.value)}>
           {mainSessions.map(s=>{
            const actor=chars.find(c=>c.id===s.characterId);
            return <option key={s.id} value={s.id}>{actor?`${actor.name} · `:''}{s.title}</option>;
           })}
          </select>
          <button
           type="button"
           className="btn-primary icon-action-btn"
           title="确认并入"
           aria-label="确认并入"
           disabled={busy||!mergeSessionId}
           onClick={()=>void action(async()=>{
            const res=await mergeWorldBookIntoMainMemory(workspace.repository,book.id,mergeSessionId);
            setMergeOpen(false);
            S(`已将 ${res.mergedCount} 条早期记忆并入「${res.bookTitle}」检索池（跳过 ${res.skippedCount} 条空壳/占位条目）。`);
           })}
          >
           <Icon name="check"/>
          </button>
          <button type="button" className="icon-action-btn" title="取消" aria-label="取消" disabled={busy} onClick={()=>setMergeOpen(false)}><Icon name="close"/></button>
         </div>
        </section>
       )}

       <input aria-label="搜索世界书条目" placeholder="搜索条目名称、正文或关键词…" value={search} onChange={e=>Q(e.target.value)}/>
       <p className="hint">已开启条目排在前面，未开启条目排在后面；支持拖拽 ⋮⋮ 调整优先级，点击条目进入编辑区。</p>

       <div className="compact-world-list">
        {bookEntries.map((entry,index)=>(
         <div className={'compact-world-row'+(entry.enabled?'':' is-disabled-entry')} key={entry.id} {...itemProps(index,busy)}>
          <span className="drag-handle" aria-hidden="true" title="拖拽调整优先级"><Icon name="drag"/></span>
          <input
           type="checkbox"
           aria-label={'启用条目 '+entry.title}
           checked={entry.enabled}
           disabled={busy}
           onChange={()=>void action(()=>workspace.save({...entry,enabled:!entry.enabled}))}
          />
          <button type="button" className="world-row-open" title={entry.content} onClick={()=>EditEntry(entry)}>
           <b>{entry.title}</b>
           <span>{entry.content.replace(/\s+/g,' ').slice(0,80)||'空内容'}</span>
           <small>{entry.keywords?.join('、')||'无关键词'} · 优先级 {entry.priority??0} · {entry.category==='memory'?'剧情记忆':'设定'}</small>
          </button>
          <button
           type="button"
           className="icon-action-btn"
           title={book.historyForSessionId?'复制到其它世界书':'移动或复制到其它世界书'}
           aria-label={book.historyForSessionId?`复制「${entry.title}」`:`移动或复制「${entry.title}」`}
           disabled={busy||writableTargetBooks.length===0}
           onClick={()=>{
            const fallbackTarget=writableTargetBooks.find(b=>b.id!==book.id)?.id??writableTargetBooks[0]?.id??'';
            const forceCopy=Boolean(book.historyForSessionId)||fallbackTarget===book.id;
            setTransferModal({entry,targetBookId:fallbackTarget,mode:forceCopy?'copy':'move'});
           }}
          >
           <Icon name="transfer"/>
          </button>
          <ConfirmButton disabled={busy} iconOnly question={'删除“'+entry.title+'”？'} onConfirm={()=>action(()=>workspace.removeRecord(entry))}/>
         </div>
        ))}
        {!bookEntries.length&&<p className="empty-note">当前世界书暂无匹配条目。</p>}
       </div>
      </div>
     )
    )}

    <DismissibleBanner kind="status" message={status} onDismiss={()=>S('')}/>
   </Modal>

   {inspect&&book&&<WorldBookIndex book={book} repository={workspace.repository} onClose={()=>Inspect(false)}/>}

   {transferModal&&(()=>{
    const sourceReadonly=Boolean(books.find(b=>b.id===transferModal.entry.bookId)?.historyForSessionId);
    const activeMode=sourceReadonly?'copy':transferModal.mode;
    const candidates=activeMode==='move'
     ?writableTargetBooks.filter(b=>b.id!==transferModal.entry.bookId)
     :writableTargetBooks;
    return (
     <Modal label="移动或复制条目" size="default" onClose={()=>{if(!busy)setTransferModal(null);}}>
      <div className="heading">
       <h2>移动 / 复制条目：{transferModal.entry.title}</h2>
       <button type="button" className="icon-close-btn" disabled={busy} aria-label="关闭" title="关闭" onClick={()=>setTransferModal(null)}><Icon name="close"/></button>
      </div>
      {sourceReadonly&&<p className="hint">历史记忆世界书为只读系统书，仅支持复制到其它世界书。</p>}
      <div style={{display:'flex',gap:12,marginBottom:10}}>
       <label className="checkbox-row">
        <input
         type="radio"
         name="entry-transfer-mode"
         disabled={sourceReadonly}
         checked={activeMode==='move'}
         onChange={()=>{
          const firstValid=writableTargetBooks.find(b=>b.id!==transferModal.entry.bookId)?.id??'';
          setTransferModal(m=>m?{...m,mode:'move',targetBookId:m.targetBookId!==m.entry.bookId?m.targetBookId:firstValid}:m);
         }}
        />
        <span>移动到目标世界书</span>
       </label>
       <label className="checkbox-row">
        <input
         type="radio"
         name="entry-transfer-mode"
         checked={activeMode==='copy'}
         onChange={()=>setTransferModal(m=>m?{...m,mode:'copy',targetBookId:m.targetBookId||writableTargetBooks[0]?.id||''}:m)}
        />
        <span>复制到目标世界书</span>
       </label>
      </div>
      <label>目标世界书
       <select
        aria-label="选择目标世界书"
        disabled={busy||!candidates.length}
        value={candidates.some(b=>b.id===transferModal.targetBookId)?transferModal.targetBookId:(candidates[0]?.id??'')}
        onChange={e=>setTransferModal(m=>m?{...m,targetBookId:e.target.value}:m)}
       >
        {!candidates.length&&<option value="">暂无其它可写入世界书</option>}
        {candidates.map(b=><option key={b.id} value={b.id}>{b.title}</option>)}
       </select>
      </label>
      <div className="dialog-actions">
       <button
        type="button"
        className="btn-primary icon-action-btn"
        title="确认执行"
        aria-label="确认移动或复制"
        disabled={busy||!candidates.length}
        onClick={()=>{
         const chosenId=candidates.some(b=>b.id===transferModal.targetBookId)?transferModal.targetBookId:(candidates[0]?.id??'');
         if(!chosenId)return;
         void action(async()=>{
          await transferWorldEntry(workspace.repository,transferModal.entry.id,chosenId,activeMode);
          const targetName=candidates.find(b=>b.id===chosenId)?.title??'';
          S(activeMode==='move'?`已将「${transferModal.entry.title}」移动至「${targetName}」`:`已将「${transferModal.entry.title}」复制至「${targetName}」`);
          setTransferModal(null);
         });
        }}
       >
        <Icon name="check"/>
       </button>
       <button type="button" className="icon-action-btn" title="取消" aria-label="取消" disabled={busy} onClick={()=>setTransferModal(null)}><Icon name="close"/></button>
      </div>
     </Modal>
    );
   })()}

   {(newBookModal||editingEntry)&&(
    <BookEditor
     key={(newBookModal??editingEntry)!.id}
     item={(newBookModal??editingEntry)!}
     records={records}
     busy={busy}
     close={()=>{NewBookModal(null);EditEntry(null);}}
     save={value=>action(async()=>{
      await workspace.save(value);
      if(value.kind==='worldBook'){Select(value.id);ViewMode('detail');}
      NewBookModal(null);EditEntry(null);
     })}
    />
   )}
  </>
 );
}

function BookEditor({
 item,
 records,
 busy,
 close,
 save,
}: {
 item:WorldBook|WorldEntry;
 records:RecordEntity[];
 busy:boolean;
 close:()=>void;
 save:(value:WorldBook|WorldEntry)=>Promise<boolean>;
}){
 const [draft,D]=useState(item);
 function exit(){if(JSON.stringify(item)===JSON.stringify(draft)||confirm('修改尚未保存，确定关闭？'))close();}
 return (
  <Modal label="编辑世界书资料" size="wide" onBack={exit} onClose={()=>{if(!busy)exit();}}>
   <div className="heading">
    <h2>{draft.kind==='worldBook'?'新建世界书':'编辑世界书条目'}</h2>
    <button type="button" className="icon-close-btn" disabled={busy} aria-label="关闭" onClick={exit}><Icon name="close"/></button>
   </div>
   <label>名称<input value={draft.title} onChange={e=>D({...draft,title:e.target.value})}/></label>
   <label className="checkbox-row"><input type="checkbox" checked={draft.enabled} onChange={e=>D({...draft,enabled:e.target.checked})}/>启用</label>

   {draft.kind==='worldBook'?(
    <>
     <label>绑定方式
      <select value={draft.binding} onChange={e=>D({...draft,binding:e.target.value as WorldBook['binding'],targetId:undefined})}>
       <option value="manual">手动在会话选择</option>
       <option value="character">绑定角色的所有会话</option>
       <option value="session">只绑定指定会话</option>
      </select>
     </label>
     {draft.binding!=='manual'&&(
      <label>关联对象
       <select value={draft.targetId??''} onChange={e=>D({...draft,targetId:e.target.value})}>
        <option value="">请选择</option>
        {records.filter(r=>!r.deletedAt&&r.kind===(draft.binding==='character'?'character':'session')).map(r=>(
         <option key={r.id} value={r.id}>{r.kind==='character'?r.name:r.kind==='session'?r.title:''}</option>
        ))}
       </select>
      </label>
     )}
    </>
   ):(
    <>
     <div className="appearance-grid">
      <label>分类
       <select value={draft.category} onChange={e=>D({...draft,category:e.target.value as WorldEntry['category']})}>
        <option value="setting">设定</option>
        <option value="memory">剧情记忆</option>
       </select>
      </label>
      <label>调用方式
       <select value={draft.mode??'keyword'} onChange={e=>D({...draft,mode:e.target.value as WorldEntry['mode']})}>
        <option value="always">固定加入</option>
        <option value="keyword">关键词</option>
        <option value="semantic">语义检索</option>
       </select>
      </label>
      <label>触发关键词（逗号分隔）
       <input value={draft.keywords?.join('，')??''} onChange={e=>D({...draft,keywords:e.target.value.split(/[,，]/)})}/>
      </label>
      <label>优先保留程度（Order）
       <input type="number" value={draft.priority??0} onChange={e=>D({...draft,priority:Number(e.target.value)})}/>
      </label>
      <label>次级关键词（逗号分隔，可选）
       <input placeholder="留空表示仅需主关键词" value={draft.secondaryKeywords?.join('，')??''} onChange={e=>D({...draft,secondaryKeywords:e.target.value.trim()?e.target.value.split(/[,，]/):undefined})}/>
      </label>
      <label>次级关键词逻辑
       <select value={draft.selectiveLogic??0} onChange={e=>D({...draft,selectiveLogic:Number(e.target.value) as 0|1|2|3})}>
        <option value={0}>与任一（AND ANY：主词+任一次级词同时命中）</option>
        <option value={2}>非任一（NOT ANY：命中任一次级词则排除）</option>
        <option value={3}>与全部（AND ALL：主词+全部次级词同时命中）</option>
        <option value={1}>非全部（NOT ALL：次级词全部命中时排除）</option>
       </select>
      </label>
      <label>独立扫描深度（Scan Depth，往回看几条消息）
       <input type="number" min={1} max={100} placeholder="默认 6" value={draft.scanDepth??''} onChange={e=>D({...draft,scanDepth:e.target.value.trim()?Math.max(1,Math.min(100,Number(e.target.value))):undefined})}/>
      </label>
      <label>互斥组（Inclusion Group，同组只取最高 Order 的 1 条）
       <input placeholder="例如 Intimacy_Play（留空不互斥）" value={draft.group??''} onChange={e=>D({...draft,group:e.target.value.trim()||undefined})}/>
      </label>
      <label>插入位置
       <select value={draft.placement??'before'} onChange={e=>D({...draft,placement:e.target.value as WorldEntry['placement'],depth:e.target.value==='depth'?(draft.depth??1):undefined})}>
        <option value="before">前置世界书（Before Char）</option>
        <option value="after">后置世界书（After Char）</option>
        <option value="depth">按深度插入聊天记录（@D）</option>
       </select>
      </label>
      {draft.placement==='depth'&&(
       <label>插入深度（@D，0=最末尾，1=倒数第1条前…）
        <input type="number" min={0} max={100} value={draft.depth??1} onChange={e=>D({...draft,depth:Math.max(0,Number(e.target.value)||0)})}/>
       </label>
      )}
     </div>
     <label>条目正文内容
      <textarea rows={14} value={draft.content} onChange={e=>D({...draft,content:e.target.value})}/>
     </label>
     {draft.importWarning&&(
      <>
       <p role="alert">导入兼容限制：{draft.importWarning}。可编辑正文；高级规则尚未支持，此条仍不会自动调用。</p>
       <label className="checkbox-row"><input type="checkbox" checked={false} onChange={()=>D({...draft,importWarning:undefined,enabled:true,simpleRulesConfirmed:true})}/>确认改用上方简单调用规则（保留原始导入数据）</label>
      </>
     )}
    </>
   )}

   <div className="dialog-actions">
    <button type="button" className="btn-primary icon-action-btn" title="保存" aria-label="保存" disabled={busy||!draft.title.trim()||(draft.kind==='worldBook'&&draft.binding!=='manual'&&!draft.targetId)} onClick={()=>void save(draft)}>
     <Icon name="check"/>
    </button>
    <button type="button" className="icon-action-btn" title="取消" aria-label="取消" disabled={busy} onClick={exit}><Icon name="close"/></button>
   </div>
  </Modal>
 );
}
