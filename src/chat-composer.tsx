import {forwardRef,memo,useEffect,useImperativeHandle,useMemo,useRef,useState,type MutableRefObject} from 'react';
import {Icon} from './icon';
import {getDisplayMediaUrl} from './services/blob-store';
import {findActiveMentionQuery} from './services/group-chat';
import {matchSlashCommands,type SlashCommandSpec} from './services/slash-commands';

export interface ChatComposerHandle {
 getDraft:()=>string;
 setDraft:(text:string)=>void;
 appendDraft:(text:string)=>void;
 clearDraft:()=>void;
}

export interface MentionCandidate {
 id:string;
 name:string;
 avatar?:string;
 muted?:boolean;
 isBard?:boolean;
}

export interface ChatComposerProps {
 sessionId:string;
 view:string;
 draftsBySessionRef:MutableRefObject<Record<string,string>>;
 personaName:string;
 hasActiveGuide:boolean;
 busy:boolean;
 generating:boolean;
 isLiteMode:boolean;
 canContinueOrRegen:boolean;
 canRetryPendingUser?:boolean;
 mentionMembers?:MentionCandidate[];
 placeholder?:string;
 onSend:(draftText:string)=>void;
 onStop:()=>void;
 onFocusChange:(focused:boolean)=>void;
 onMobileNavGuard:()=>void;
 onOpenGuide:()=>void;
 onContinue:()=>void;
 onRegenerate:()=>void;
 onRetryPendingUser?:()=>void;
 onBatchMode:()=>void;
 onPreview:()=>void;
 onAttachFile:()=>void;
 onPlannedTip:(tip:string)=>void;
 onHasDraftChange?:(hasDraft:boolean)=>void;
}

const ChatComposerInner=forwardRef<ChatComposerHandle,ChatComposerProps>(function ChatComposerInner(props,ref){
 const [draft,setDraftState]=useState(()=>props.sessionId?(props.draftsBySessionRef.current[props.sessionId]??''):'');
 const [cursorPos,setCursorPos]=useState(0);
 const [plusOpen,setPlusOpen]=useState(false);
 const [plusMoreOpen,setPlusMoreOpen]=useState(false);
 const [slashDismissed,setSlashDismissed]=useState(false);
 const [slashIndex,setSlashIndex]=useState(0);
 const [mentionDismissed,setMentionDismissed]=useState(false);
 const [mentionIndex,setMentionIndex]=useState(0);
 const draftRef=useRef(draft);
 const prevSessionIdRef=useRef(props.sessionId);
 const lastHasDraftRef=useRef(Boolean(draft.trim()));
 const composerRef=useRef<HTMLTextAreaElement>(null);
 const plusMenuRef=useRef<HTMLDivElement>(null);

 const slashSuggestions=useMemo(()=>slashDismissed?[]:matchSlashCommands(draft),[draft,slashDismissed]);
 const slashOpen=slashSuggestions.length>0&&!props.busy;

 const activeMention=useMemo(()=>{
  if(mentionDismissed||slashOpen||!props.mentionMembers?.length)return null;
  return findActiveMentionQuery(draft,cursorPos);
 },[draft,cursorPos,mentionDismissed,slashOpen,props.mentionMembers]);

 const mentionSuggestions=useMemo(()=>{
  if(!activeMention||!props.mentionMembers?.length)return [];
  const q=activeMention.query.trim().toLowerCase();
  return props.mentionMembers.filter(m=>!q||m.name.toLowerCase().includes(q));
 },[activeMention,props.mentionMembers]);
 const mentionOpen=mentionSuggestions.length>0&&!props.busy;

 useEffect(()=>{
  setSlashIndex(0);
 },[draft]);

 useEffect(()=>{
  setMentionIndex(0);
 },[activeMention?.query,activeMention?.start]);

 useEffect(()=>{
  props.onHasDraftChange?.(Boolean(draftRef.current.trim()));
 },[]);

 const updateDraft=(next:string,nextCursor?:number)=>{
  draftRef.current=next;
  setDraftState(next);
  setCursorPos(nextCursor??next.length);
  setSlashDismissed(false);
  setMentionDismissed(false);
  if(props.sessionId)props.draftsBySessionRef.current[props.sessionId]=next;
  const has=Boolean(next.trim());
  if(has!==lastHasDraftRef.current){
   lastHasDraftRef.current=has;
   props.onHasDraftChange?.(has);
  }
 };

 const applySlashSuggestion=(cmd:SlashCommandSpec)=>{
  if(cmd.needsArg){
   const next=`/${cmd.name} `;
   updateDraft(next,next.length);
   requestAnimationFrame(()=>{
    const el=composerRef.current;
    if(!el)return;
    el.focus();
    el.setSelectionRange(next.length,next.length);
   });
  }else{
   setSlashDismissed(true);
   props.onSend(`/${cmd.name}`);
  }
 };

 const applyMentionSuggestion=(member:MentionCandidate)=>{
  if(!activeMention)return;
  const before=draftRef.current.slice(0,activeMention.start);
  const after=draftRef.current.slice(activeMention.end);
  const inserted=`@${member.name} `;
  const next=before+inserted+after;
  const nextPos=before.length+inserted.length;
  updateDraft(next,nextPos);
  setMentionDismissed(true);
  requestAnimationFrame(()=>{
   const el=composerRef.current;
   if(!el)return;
   el.focus();
   el.setSelectionRange(nextPos,nextPos);
  });
 };

 useEffect(()=>{
  if(prevSessionIdRef.current!==props.sessionId){
   if(prevSessionIdRef.current)props.draftsBySessionRef.current[prevSessionIdRef.current]=draftRef.current;
   prevSessionIdRef.current=props.sessionId;
   const restored=props.sessionId?(props.draftsBySessionRef.current[props.sessionId]??''):'';
   draftRef.current=restored;
   setDraftState(restored);
   setCursorPos(restored.length);
   setSlashDismissed(false);
   setMentionDismissed(false);
   const has=Boolean(restored.trim());
   if(has!==lastHasDraftRef.current){
    lastHasDraftRef.current=has;
    props.onHasDraftChange?.(has);
   }
  }
 },[props.sessionId,props.onHasDraftChange,props.draftsBySessionRef]);

 useImperativeHandle(ref,()=>({
  getDraft:()=>draftRef.current,
  setDraft:(text:string)=>updateDraft(text,text.length),
  appendDraft:(text:string)=>{const merged=(draftRef.current?draftRef.current+'\n\n':'')+text;updateDraft(merged,merged.length);},
  clearDraft:()=>updateDraft('',0),
 }));

 useEffect(()=>{
  if(!plusOpen){setPlusMoreOpen(false);return;}
  const outside=(e:PointerEvent)=>{if(!plusMenuRef.current?.contains(e.target as Node))setPlusOpen(false);};
  const key=(e:KeyboardEvent)=>{if(e.key==='Escape')setPlusOpen(false);};
  document.addEventListener('pointerdown',outside);
  document.addEventListener('keydown',key);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);};
 },[plusOpen]);

 useEffect(()=>{
  const raf=requestAnimationFrame(()=>{
   const el=composerRef.current;
   if(!el)return;
   el.style.height='auto';
   el.style.height=Math.min(160,Math.max(42,el.scrollHeight))+'px';
  });
  return()=>cancelAnimationFrame(raf);
 },[draft,props.sessionId,props.view]);

 return (
  <div className="composer">
   <div className="composer-toolbar">
    <span className="current-persona">身份：{props.personaName}</span>
   </div>
   <div className="composer-input">
    {slashOpen&&(
     <div className="composer-slash-menu" role="listbox" aria-label="斜杠命令自动补全">
      {slashSuggestions.map((cmd,idx)=>(
       <button
        key={cmd.name}
        type="button"
        role="option"
        aria-selected={idx===slashIndex}
        className={'composer-slash-item'+(idx===slashIndex?' is-active':'')}
        onMouseDown={e=>e.preventDefault()}
        onClick={()=>applySlashSuggestion(cmd)}
       >
        <code className="composer-slash-usage">{cmd.usage}</code>
        <span className="composer-slash-desc">{cmd.description}</span>
       </button>
      ))}
     </div>
    )}
    {!slashOpen&&mentionOpen&&(
     <div className="composer-slash-menu composer-mention-menu" role="listbox" aria-label="点名在场成员">
      {mentionSuggestions.map((member,idx)=>{
       const avatarUrl=getDisplayMediaUrl(member.avatar);
       return (
        <button
         key={member.id}
         type="button"
         role="option"
         aria-selected={idx===mentionIndex}
         className={'composer-slash-item composer-mention-item'+(idx===mentionIndex?' is-active':'')}
         onMouseDown={e=>e.preventDefault()}
         onClick={()=>applyMentionSuggestion(member)}
        >
         {avatarUrl
          ?<img className="composer-mention-avatar" src={avatarUrl} alt="" referrerPolicy="no-referrer"/>
          :<span className="composer-mention-avatar is-fallback">{member.name.slice(0,1)}</span>}
         <span className="composer-mention-name">@{member.name}</span>
         <span className="composer-slash-desc">
          {member.isBard?'游吟诗人':''}{member.isBard&&member.muted?' · ':''}{member.muted?'已静音（点名仍回复）':''}
         </span>
        </button>
       );
      })}
     </div>
    )}
    <div className="composer-plus-wrap" ref={plusMenuRef}>
     <button
      type="button"
      className={'composer-plus-btn'+(props.hasActiveGuide?' has-active-guide':'')}
      disabled={props.busy}
      aria-label="展开输入功能菜单"
      aria-expanded={plusOpen}
      title={props.hasActiveGuide?'输入功能（当前有生效中的导演指引）':'更多输入功能'}
      onClick={()=>setPlusOpen(v=>!v)}
     >
      <Icon name={plusOpen?'close':'plus'}/>
     </button>
     {plusOpen&&(
      <div className="composer-plus-menu" role="menu" aria-label="输入扩展功能">
       <button type="button" role="menuitem" disabled={props.busy} onClick={()=>{setPlusOpen(false);props.onOpenGuide();}}>
        <Icon name="assistant"/><span>导演指引与调和{props.hasActiveGuide?' · 生效中':''}</span>
       </button>
       <button type="button" role="menuitem" disabled={props.busy||!props.canContinueOrRegen} onClick={()=>{setPlusOpen(false);props.onContinue();}}>
        <Icon name="continue"/><span>继续回复</span>
       </button>
       <button type="button" role="menuitem" disabled={props.busy||(!props.canContinueOrRegen&&!props.canRetryPendingUser)} onClick={()=>{setPlusOpen(false);if(props.canRetryPendingUser)props.onRetryPendingUser?.();else props.onRegenerate();}}>
        <Icon name="refresh"/><span>{props.canRetryPendingUser?'重试生成回复':'重新生成回复'}</span>
       </button>
       <button type="button" role="menuitem" disabled={props.busy} onClick={()=>{setPlusOpen(false);props.onBatchMode();}}>
        <Icon name="layers"/><span>批量处理（删/导/追）</span>
       </button>
       {!props.isLiteMode&&(
        <button type="button" role="menuitem" disabled={props.busy} onClick={()=>{setPlusOpen(false);props.onPreview();}}>
         <Icon name="preview"/><span>Prompt 预览</span>
        </button>
       )}
       <button type="button" role="menuitem" aria-expanded={plusMoreOpen} disabled={props.busy} onClick={()=>setPlusMoreOpen(v=>!v)}>
        <Icon name="more"/><span>{plusMoreOpen?'▾ 更多':'▸ 更多'}</span>
       </button>
       {plusMoreOpen&&(
        <div className="composer-plus-submenu" role="group" aria-label="更多扩展功能">
         <button type="button" role="menuitem" disabled={props.busy} onClick={()=>{setPlusOpen(false);props.onAttachFile();}}>
          <Icon name="upload"/><span>附加文件</span>
         </button>
         {!props.isLiteMode&&(
          <>
           <button type="button" role="menuitem" className="btn-planned" aria-disabled="true" onClick={()=>{setPlusOpen(false);props.onPlannedTip('「生成图片」功能尚在开发中，当前暂未接入生图后端。');}}>
            <Icon name="image"/><span>生成图片（开发中）</span>
           </button>
           <button type="button" role="menuitem" className="btn-planned" aria-disabled="true" onClick={()=>{setPlusOpen(false);props.onPlannedTip('「朗读」功能尚在开发中，当前暂未接入语音合成。');}}>
            <Icon name="volume"/><span>朗读（开发中）</span>
           </button>
          </>
         )}
        </div>
       )}
      </div>
     )}
    </div>
    <textarea
     ref={composerRef}
     rows={1}
     disabled={props.busy}
     aria-label="消息"
     value={draft}
     onFocus={e=>{setCursorPos(e.currentTarget.selectionStart??draftRef.current.length);props.onFocusChange(true);}}
     onBlur={()=>setTimeout(()=>props.onFocusChange(false),120)}
     onClick={e=>setCursorPos(e.currentTarget.selectionStart??draftRef.current.length)}
     onKeyUp={e=>setCursorPos(e.currentTarget.selectionStart??draftRef.current.length)}
     onChange={event=>updateDraft(event.target.value,event.target.selectionStart??event.target.value.length)}
     onKeyDown={event=>{
      if(slashOpen&&!event.nativeEvent.isComposing){
       if(event.key==='ArrowDown'){
        event.preventDefault();
        setSlashIndex(i=>(i+1)%slashSuggestions.length);
        return;
       }
       if(event.key==='ArrowUp'){
        event.preventDefault();
        setSlashIndex(i=>(i-1+slashSuggestions.length)%slashSuggestions.length);
        return;
       }
       if(event.key==='Tab'||(event.key==='Enter'&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey)){
        const picked=slashSuggestions[slashIndex];
        if(picked){
         event.preventDefault();
         applySlashSuggestion(picked);
         return;
        }
       }
       if(event.key==='Escape'){
        event.preventDefault();
        setSlashDismissed(true);
        return;
       }
      }
      if(!slashOpen&&mentionOpen&&!event.nativeEvent.isComposing){
       if(event.key==='ArrowDown'){
        event.preventDefault();
        setMentionIndex(i=>(i+1)%mentionSuggestions.length);
        return;
       }
       if(event.key==='ArrowUp'){
        event.preventDefault();
        setMentionIndex(i=>(i-1+mentionSuggestions.length)%mentionSuggestions.length);
        return;
       }
       if(event.key==='Tab'||(event.key==='Enter'&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey)){
        const picked=mentionSuggestions[mentionIndex];
        if(picked){
         event.preventDefault();
         applyMentionSuggestion(picked);
         return;
        }
       }
       if(event.key==='Escape'){
        event.preventDefault();
        setMentionDismissed(true);
        return;
       }
      }
      if(event.ctrlKey&&event.key==='Enter'&&!event.nativeEvent.isComposing){
       event.preventDefault();
       props.onSend(draftRef.current);
      }
     }}
     placeholder={props.placeholder??'输入正文 或 /指令'}
    />
    <button
     className="send-button"
     disabled={!props.generating&&(props.busy||!draft.trim())}
     aria-label={props.generating?'停止生成':'发送'}
     title={props.generating?'停止生成':'发送（Ctrl＋回车）'}
     onClick={()=>{
      props.onMobileNavGuard();
      if(props.generating)props.onStop();
      else props.onSend(draftRef.current);
     }}
    >
     <Icon name={props.generating?'stop':'send'}/>
    </button>
   </div>
  </div>
 );
});

export const ChatComposer=memo(ChatComposerInner);
