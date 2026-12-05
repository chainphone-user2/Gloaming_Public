import {forwardRef,memo,useEffect,useImperativeHandle,useRef,useState} from 'react';
import {MessageContent} from './message-content';

import {stripHiddenRelayTags} from './services/group-chat';

export interface StreamingBubbleHandle {
 setText:(text:string)=>void;
 setTextImmediate:(text:string)=>void;
 clear:()=>void;
}

export interface StreamingBubbleProps {
 generating:boolean;
 psychology:boolean;
 speakerName?:string;
 onStreamTick?:()=>void;
}

function stripStreamingState(text:string):string{
 return stripHiddenRelayTags(
  text
   .replace(/<CharacterState>[\s\S]*?(?:<\/CharacterState>|$)/gi,'')
   .replace(/[ \t]*\[\[\s*[@＠][^\]\r\n]*$/,'')
 );
}

const StreamingBubbleInner=forwardRef<StreamingBubbleHandle,StreamingBubbleProps>(function StreamingBubbleInner({generating,psychology,speakerName,onStreamTick},ref){
 const [text,setTextState]=useState('');
 const pendingRef=useRef('');
 const timerRef=useRef<ReturnType<typeof setTimeout>|null>(null);
 const tickRef=useRef(onStreamTick);
 tickRef.current=onStreamTick;

 const flush=()=>{
  timerRef.current=null;
  setTextState(pendingRef.current);
  tickRef.current?.();
 };

 useImperativeHandle(ref,()=>({
  setText:(next:string)=>{
   pendingRef.current=next;
   if(!next){
    if(timerRef.current){clearTimeout(timerRef.current);timerRef.current=null;}
    setTextState('');
    return;
   }
   if(!timerRef.current){
    timerRef.current=setTimeout(flush,80);
   }
  },
  setTextImmediate:(next:string)=>{
   pendingRef.current=next;
   if(timerRef.current){clearTimeout(timerRef.current);timerRef.current=null;}
   setTextState(next);
   if(next)tickRef.current?.();
  },
  clear:()=>{
   pendingRef.current='';
   if(timerRef.current){clearTimeout(timerRef.current);timerRef.current=null;}
   setTextState('');
  },
 }));

 useEffect(()=>()=>{if(timerRef.current)clearTimeout(timerRef.current);},[]);

 if(!text)return null;

 if(generating){
  const display=stripStreamingState(text);
  return (
   <article className="streaming-message-article">
    <small>{speakerName?`${speakerName} 正在回复…`:'正在回复…'}</small>
    <div className="message-body" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{display}</div>
   </article>
  );
 }

 return (
  <article className="streaming-message-article">
   <small>未保存文字，请先复制</small>
   <MessageContent text={text} psychology={psychology}/>
  </article>
 );
});

export const StreamingBubble=memo(StreamingBubbleInner);
