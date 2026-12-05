import {createPortal} from 'react-dom';
import {logicalIdentity} from './services/state-identity';
import {memo,useMemo,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {NativeWaveContent} from './native-wave-content';
import type {NativeDisplayKind} from './core/preset-adapters';
import {messageViews} from './services/message-views';
import {expandDisplayMacros} from './services/macros';
import {ConfirmButton} from './confirm-button';
import {DismissibleBanner} from './dismissible-notice';
import {getDisplayMediaUrl} from './services/blob-store';
import {Icon} from './icon';
import type {Message} from './core/models';
import type {ReplyValidationIssue} from './core/modular-preset';
import {Modal} from './modal';

export interface MessageItemProps {
 displayText?:string;
 displayKinds?:NativeDisplayKind[];
 onChoose?:(text:string)=>void;
 avatar?:string;
 selected?:boolean;
 onSelect?:()=>void;
 message:Message;
 index:number;
 name:string;
 charName?:string;
 userName?:string;
 busy:boolean;
 save:(text:string)=>Promise<boolean>;
 remove:()=>Promise<boolean>;
 onMemory?:()=>Promise<boolean>;
 onBranch?:()=>void;
 onVersions?:()=>void;
 onRegenerate?:()=>void;
 onContinue?:()=>void;
 swipe?:{index:number;total:number;activeId?:string;prev:()=>void;next:()=>void};
 readOnly?:boolean;
 liteMode?:boolean;
 psychologyEnabled?:boolean;
 validationIssues?:ReplyValidationIssue[];
}

function MessageItemInner({
 displayText,
 displayKinds,
 onChoose,
 message,
 index,
 name,
 charName,
 userName,
 busy,
 save,
 remove,
 onMemory,
 onBranch,
 onVersions,
 onRegenerate,
 onContinue,
 swipe,
 readOnly=false,
 liteMode=false,
 psychologyEnabled=false,
 validationIssues,
 avatar,
 selected,
 onSelect,
}: MessageItemProps){
 const [editing,E]=useState(false),[text,T]=useState(message.text),[copy,C]=useState(false),[menu,M]=useState(false),[history,History]=useState(false),[plannedNotice,PlannedNotice]=useState(''),[validationDismissed,DismissValidation]=useState(false),[validationExpanded,ExpandValidation]=useState(false);
 const stored=(message.sourceData as {replyAttempts?:{text:string;at:string;incomplete?:boolean}[]}|undefined)?.replyAttempts;
 const attempts=Array.isArray(stored)?stored:[];
 const root=useRef<HTMLDivElement>(null),moreBtnRef=useRef<HTMLButtonElement>(null),menuPanel=useRef<HTMLDivElement>(null),editAreaRef=useRef<HTMLTextAreaElement>(null),inlineEditorRef=useRef<HTMLDivElement>(null);
 const [manualCopy,ManualCopy]=useState(false);
 const [menuPosition,MenuPosition]=useState({left:12,top:12,maxHeight:360});
 useLayoutEffect(()=>{
  if(!menu)return;
  const compute=()=>{
   const anchor=moreBtnRef.current??root.current;
   const rect=anchor?.getBoundingClientRect();
   if(!rect)return;
   const vv=window.visualViewport;
   const vw=vv?.width??window.innerWidth;
   const vh=vv?.height??window.innerHeight;
   const vTop=vv?.offsetTop??0;
   const margin=12;
   const available=Math.max(120,Math.floor(vh-margin*2));
   const measuredHeight=menuPanel.current?.scrollHeight||menuPanel.current?.getBoundingClientRect().height||340;
   const height=Math.min(measuredHeight,available);
   const spaceBelow=vTop+vh-rect.bottom-margin-4;
   const spaceAbove=rect.top-vTop-margin-4;
   let top:number;
   let maxHeight=available;
   if(spaceBelow>=height||spaceBelow>=spaceAbove){
    top=Math.max(vTop+margin,Math.min(rect.bottom+4,vTop+vh-height-margin));
    maxHeight=Math.min(available,Math.max(140,Math.floor(vTop+vh-top-margin)));
   }else{
    top=Math.max(vTop+margin,rect.top-height-4);
    maxHeight=Math.min(available,Math.max(140,Math.floor(rect.top-top-4)));
   }
   const menuWidth=Math.min(220,vw-margin*2);
   const left=Math.max(margin,Math.min(rect.left,vw-menuWidth-margin));
   MenuPosition({left,top,maxHeight});
  };
  compute();
  const raf=requestAnimationFrame(compute);
  function scroll(event:Event){if(!menuPanel.current?.contains(event.target as Node))M(false);}
  window.addEventListener('scroll',scroll,true);
  window.addEventListener('resize',compute);
  window.visualViewport?.addEventListener('resize',compute);
  return()=>{
   cancelAnimationFrame(raf);
   window.removeEventListener('scroll',scroll,true);
   window.removeEventListener('resize',compute);
   window.visualViewport?.removeEventListener('resize',compute);
  };
 },[menu]);

 useEffect(()=>{
  if(!menu)return;
  function outside(e:PointerEvent){if(!root.current?.contains(e.target as Node)&&!menuPanel.current?.contains(e.target as Node))M(false);}
  function key(e:KeyboardEvent){if(e.key==='Escape')M(false);}
  document.addEventListener('pointerdown',outside);
  document.addEventListener('keydown',key);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);};
 },[menu]);

 useEffect(()=>{
  if(!editing)return;
  const el=editAreaRef.current;
  if(!el)return;
  el.focus();
  el.setSelectionRange(el.value.length,el.value.length);
  const keepVisible=()=>{
   const container=inlineEditorRef.current??el;
   container.scrollIntoView({block:'center',inline:'nearest',behavior:'auto'});
  };
  const raf=requestAnimationFrame(keepVisible);
  const timer=window.setTimeout(keepVisible,280);
  const vv=window.visualViewport;
  vv?.addEventListener('resize',keepVisible);
  return()=>{
   cancelAnimationFrame(raf);
   window.clearTimeout(timer);
   vv?.removeEventListener('resize',keepVisible);
  };
 },[editing]);

 useEffect(()=>{if(readOnly&&editing)E(false);},[readOnly,editing]);
 useEffect(()=>{
  if(!editing)return;
  const el=editAreaRef.current;
  if(!el)return;
  const vh=window.visualViewport?.height??window.innerHeight;
  el.style.height='auto';
  el.style.height=Math.max(110,Math.min(el.scrollHeight+4,Math.round(vh*0.45)))+'px';
 },[editing,text]);

 const delivery=useMemo(()=>{
  const reports=(message.sourceData as any)?.nativeDeliveryReports;
  if(!Array.isArray(reports))return undefined;
  try{
   const version=logicalIdentity(message).contentVersion;
   return reports.find(r=>r?.contentVersion===version&&typeof r.rawArguments==='string'&&r.rawArguments.length<=2000000);
  }catch{return undefined;}
 },[message]);

 const views=useMemo(()=>messageViews(message,psychologyEnabled?{psychology:{enabled:true}}:undefined),[message,psychologyEnabled]);
 const baseDisplay=useMemo(()=>expandDisplayMacros(views.display,charName??name,userName??'User'),[views.display,charName,name,userName]);
 const renderedText=displayText!==undefined?expandDisplayMacros(displayText,charName??name,userName??'User'):baseDisplay;
 const isLong=message.role==='assistant'&&renderedText.length>=160;
 useEffect(()=>{DismissValidation(false);ExpandValidation(false);},[message.id,renderedText]);

 function close(){if(text===message.text||confirm('消息修改尚未保存，确定放弃？'))E(false);}
 async function clipboard(){
  let ok=false;
  try{if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(message.text);ok=true;}}catch{}
  if(!ok){const previous=document.activeElement as HTMLElement|null,node=document.createElement('textarea');node.value=message.text;node.readOnly=true;node.style.cssText='position:fixed;left:-9999px;top:0';document.body.append(node);node.select();try{ok=document.execCommand('copy');}catch{}finally{node.remove();previous?.focus({preventScroll:true});}}
  if(ok){C(true);setTimeout(()=>C(false),1800);}else ManualCopy(true);
 }

 return (
  <article
   className={[menu?'message-menu-open':'',editing?'message-editing':''].filter(Boolean).join(' ')||undefined}
   data-role={message.role}
   data-length={isLong?'long':'short'}
   data-floor={index+1}
   data-message-id={message.id}
  >
   <div className="message-side-col" ref={root}>
    <div className="message-identity">
     {onSelect&&<input type="checkbox" aria-label={'选择第 '+(index+1)+' 楼'} checked={!!selected} onChange={onSelect}/>}
     <button
      type="button"
      className="message-avatar-btn"
      aria-label="点击头像打开消息操作"
      title="消息操作"
      aria-expanded={menu}
      onClick={()=>M(!menu)}
     >
      {getDisplayMediaUrl(avatar)?<img className="message-avatar" src={getDisplayMediaUrl(avatar)} alt=""/>:<span className="message-avatar">{name.slice(0,1)}</span>}
     </button>
    </div>

    <div className="message-actions" aria-label="消息操作">
     <button ref={moreBtnRef} type="button" className="message-more" aria-label="消息操作" title="更多操作" aria-expanded={menu} onClick={()=>M(!menu)}>
      <Icon name="more"/>
     </button>

     {menu&&createPortal(
      <div ref={menuPanel} className="message-menu message-menu-portal" role="menu" aria-label="消息操作菜单" style={menuPosition}>
       {message.role==='assistant'&&onMemory&&<button type="button" role="menuitem" disabled={busy||readOnly} onClick={()=>{M(false);void onMemory();}}><Icon name="star"/> {message.specialMemory?'取消特别记忆':'标记特别记忆'}</button>}
       <button type="button" role="menuitem" onClick={()=>{M(false);void clipboard();}}><Icon name="copy"/> {copy?'已复制':'复制'}</button>
       <button type="button" role="menuitem" disabled={busy||readOnly} onClick={()=>{M(false);T(message.text);E(true);}}><Icon name="edit"/> 编辑</button>
       {onRegenerate&&<button type="button" role="menuitem" disabled={busy||readOnly} onClick={()=>{M(false);onRegenerate();}}><Icon name="refresh"/> 重新生成</button>}
       {onContinue&&<button type="button" role="menuitem" disabled={busy||readOnly} onClick={()=>{M(false);onContinue();}}><Icon name="continue"/> 继续生成</button>}
       {onBranch&&<button type="button" role="menuitem" disabled={busy} onClick={()=>{M(false);onBranch();}}><Icon name="branch"/> 建立分支</button>}
       {message.role==='assistant'&&onVersions&&<button type="button" role="menuitem" disabled={busy||readOnly} onClick={()=>{M(false);onVersions();}}><Icon name="layers"/> 回复版本</button>}
       {attempts.length>0&&<button type="button" role="menuitem" onClick={()=>{M(false);History(true);}}><Icon name="history"/> 此前回复（{attempts.length}）</button>}
       <ConfirmButton disabled={busy||readOnly} question="删除此消息？后续消息保留。" onConfirm={async()=>{const ok=await remove();if(ok)M(false);return ok;}}/>
      </div>,document.body
     )}
    </div>
   </div>

   <div className="message-main-col">
    <small className="message-meta">
     第 {index+1} 楼 · {name}
     {message.role==='system'?' · 系统消息':''}
     {message.contextExcluded&&(
      <span
       className="hidden-eye-badge"
       title="已隐藏（不进入上下文）"
       aria-label="已隐藏（不进入上下文）"
       style={{display:'inline-flex',alignItems:'center',marginLeft:6,verticalAlign:'middle',opacity:0.75}}
      >
       <Icon name="eye-off"/>
      </span>
     )}
     {message.incomplete?' · 未完成':''}
     {copy?' · 已复制':''}
    </small>

    {editing?(
     <div ref={inlineEditorRef} className="message-inline-editor">
      <textarea
       ref={editAreaRef}
       aria-label="消息内容"
       value={text}
       disabled={busy}
       onChange={e=>T(e.target.value)}
       onKeyDown={e=>{
        if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!e.nativeEvent.isComposing){
         e.preventDefault();
         if(!busy&&text.trim()&&text!==message.text)void save(text).then(ok=>{if(ok)E(false);});
        }else if(e.key==='Escape'){
         e.preventDefault();
         close();
        }
       }}
      />
      <div className="message-inline-editor-bar">
       <small>{text.length} 字 · Ctrl+Enter 保存</small>
       <div className="message-inline-editor-actions">
        <button type="button" disabled={busy||text===message.text} onClick={()=>T(message.text)}>还原</button>
        <button type="button" disabled={busy} onClick={close}><Icon name="close"/> 取消</button>
        <button type="button" className="btn-primary" disabled={busy||!text.trim()||text===message.text} onClick={async()=>{if(await save(text))E(false);}}>
         <Icon name="check"/> 保存修改
        </button>
       </div>
      </div>
     </div>
    ):(
     <NativeWaveContent text={renderedText} kinds={displayKinds} onChoose={busy||readOnly?undefined:onChoose}/>
    )}

    {message.role==='assistant'&&!validationDismissed&&validationIssues&&validationIssues.length>0&&(
     <div className="reply-validation-bar" role="status" aria-label="本地底部校验提醒">
      {validationIssues.map((issue,idx)=>(
       <button
        key={issue.code+idx}
        type="button"
        className={'reply-validation-tag'+(issue.severity==='info'?' is-info':'')}
        title={issue.detail}
        aria-expanded={validationExpanded}
        onClick={()=>ExpandValidation(v=>!v)}
       >
        {issue.label}
       </button>
      ))}
      <span className="reply-validation-actions">
       {onRegenerate&&!readOnly&&(
        <button type="button" className="reply-validation-btn" disabled={busy} onClick={onRegenerate}>重试</button>
       )}
       <button type="button" className="reply-validation-btn" onClick={()=>DismissValidation(true)}>忽略</button>
      </span>
      {validationExpanded&&(
       <div className="reply-validation-details">
        {validationIssues.map((issue,idx)=><p key={issue.code+idx}>· {issue.detail}</p>)}
       </div>
      )}
     </div>
    )}

    <DismissibleBanner kind="status" message={plannedNotice} onDismiss={()=>PlannedNotice('')}/>

    {!liteMode&&(displayText!==undefined&&renderedText!==baseDisplay||!!displayKinds?.length)&&!(views.enabled&&(views.blocks>0||views.diagnostics.length>0))&&(
     <details><summary>原始消息（显示适配前）</summary><pre className="card-text">{message.text}</pre></details>
    )}
    {!liteMode&&views.enabled&&(views.blocks>0||views.diagnostics.length>0)&&(
     <details>
      <summary>原始回复与状态处理</summary>
      <p>本楼原始规则判定：{({unprocessed:'尚未经宿主校验',expired:'来源已变化，旧判定失效',applied:'含规则通过的更新',proposed:'包含待人工审核的提议',rejected:'更新已拒绝，未作为状态应用',incomplete:'未完整闭合',unchanged:'无状态变化'} as const)[views.status]}。规则通过与人工确认分别记录。</p>
      <p>判定时：规则接受 {views.decisions.accepted} 项，待审提议 {views.decisions.proposed} 项，拒绝 {views.decisions.rejected} 项。</p>
      {views.manualReason&&<p>此楼历史人工基线记录：{views.manualReason}</p>}
      {views.diagnostics.map((d,i)=><p key={i}>{d}</p>)}
      <pre className="card-text">{message.text}</pre>
     </details>
    )}
    {!liteMode&&delivery&&(
     <details>
      <summary>正文通道原始参数（传输资料，不执行）</summary>
      <p>{delivery.status==='partial'?'回复未完成；心理处理以本楼规则判定为准，传输记录本身不是确认依据。':delivery.mode==='continue'?'本次续写仅记录追加部分；原始JSON参数保留。':'已读取为此候选正文；原始JSON参数保留。'}</p>
      <pre className="card-text">{delivery.rawArguments}</pre>
     </details>
    )}
    {swipe&&swipe.total>1&&(
     <div
      className="inline-actions-row"
      aria-label="切换回复版本"
      style={{justifyContent:'flex-end',gap:6,marginTop:6,fontSize:'0.85em',opacity:0.85}}
     >
      <button type="button" disabled={busy||readOnly||editing} aria-label="上一版本" title="上一版本" onClick={e=>{e.stopPropagation();swipe.prev();}} style={{padding:'2px 8px'}}>‹</button>
      <span>{swipe.index+1} / {swipe.total}</span>
      <button type="button" disabled={busy||readOnly||editing} aria-label="下一版本" title="下一版本" onClick={e=>{e.stopPropagation();swipe.next();}} style={{padding:'2px 8px'}}>›</button>
     </div>
    )}
   </div>

   {manualCopy&&<Modal label="复制消息" onClose={()=>ManualCopy(false)}><div className="heading"><h2>复制消息</h2><button onClick={()=>ManualCopy(false)}>关闭</button></div><textarea readOnly aria-label="可复制的消息" value={message.text} onFocus={event=>event.target.select()}/></Modal>}

   {history&&(
    <Modal label="此前回复" onClose={()=>History(false)}>
     <div className="heading">
      <h2>此前回复</h2>
      <button type="button" className="icon-close-btn" aria-label="关闭" onClick={()=>History(false)}><Icon name="close"/></button>
     </div>
     <p className="hint">继续或重新生成前的文本仍保留，可选中复制；不会重复送入模型。</p>
     {attempts.map((attempt,position)=><section key={position}><small>{attempt.at}{attempt.incomplete?' · 未完成':''}</small><p className="card-text">{attempt.text}</p></section>)}
    </Modal>
   )}
  </article>
 );
}

function sameValidationIssues(a?:ReplyValidationIssue[],b?:ReplyValidationIssue[]){
 if(a===b)return true;
 if(!a||!b||a.length!==b.length)return false;
 for(let i=0;i<a.length;i++)if(a[i].code!==b[i].code||a[i].detail!==b[i].detail)return false;
 return true;
}

export const MessageItem=memo(MessageItemInner,(prev,next)=>
 prev.message===next.message&&
 prev.displayText===next.displayText&&
 prev.displayKinds===next.displayKinds&&
 prev.avatar===next.avatar&&
 prev.selected===next.selected&&
 prev.index===next.index&&
 prev.name===next.name&&
 prev.charName===next.charName&&
 prev.userName===next.userName&&
 prev.busy===next.busy&&
 prev.readOnly===next.readOnly&&
 prev.liteMode===next.liteMode&&
 prev.psychologyEnabled===next.psychologyEnabled&&
 Boolean(prev.onSelect)===Boolean(next.onSelect)&&
 Boolean(prev.onMemory)===Boolean(next.onMemory)&&
 Boolean(prev.onRegenerate)===Boolean(next.onRegenerate)&&
 Boolean(prev.onContinue)===Boolean(next.onContinue)&&
 prev.swipe?.index===next.swipe?.index&&
 prev.swipe?.total===next.swipe?.total&&
 prev.swipe?.activeId===next.swipe?.activeId&&
 sameValidationIssues(prev.validationIssues,next.validationIssues)
);
