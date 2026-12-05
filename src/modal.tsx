import {useEffect,useRef,type ReactNode} from 'react';
import {Icon} from './icon';
import {useEdgeBackSwipe} from './use-swipe-navigation';
interface ModalEntry {
 token:symbol;
 handleBack:()=>void;
}
const modalStack:ModalEntry[]=[];
export function hasOpenModal():boolean{return modalStack.length>0;}
export function closeTopModal():boolean{
 const top=modalStack.at(-1);
 if(!top)return false;
 top.handleBack();
 return true;
}
export function Modal({
 label,
 onClose,
 onBack,
 children,
 wide=false,
 size,
}: {
 label:string;
 onClose:()=>void;
 onBack?:()=>void;
 children:ReactNode;
 wide?:boolean;
 size?:'default'|'wide'|'xl';
}){
 const token=useRef(Symbol());const outside=useRef<number|null>(null);const panel=useRef<HTMLElement>(null),close=useRef(onClose),back=useRef(onBack);close.current=onClose;back.current=onBack;
 const isTop=()=>modalStack.at(-1)?.token===token.current;
 const triggerBack=()=>{
  if(back.current)back.current();
  else close.current();
 };
 const edgeCue=useEdgeBackSwipe({
  enabled:true,
  targetRef:panel,
  slideRef:panel,
  canTrigger:isTop,
  onBack:()=>{
   if(!isTop())return;
   triggerBack();
  },
 });
 useEffect(()=>{
  const entry:ModalEntry={token:token.current,handleBack:()=>triggerBack()};
  modalStack.push(entry);
  const previous=document.activeElement as HTMLElement|null;
  const root=panel.current;
  root?.focus();
  const overflow=document.body.style.overflow;
  document.body.style.overflow='hidden';
  function key(e:KeyboardEvent){
   if(!isTop())return;
   if(e.key==='Escape'){e.preventDefault();close.current();}
   if(e.key==='Tab'&&root){
    const items=Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled):not([hidden]),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]'));
    const first=items[0],last=items.at(-1);
    if(!first){e.preventDefault();return;}
    if(e.shiftKey&&(document.activeElement===first||document.activeElement===root)){e.preventDefault();last?.focus();}
    else if(!e.shiftKey&&(document.activeElement===last||document.activeElement===root)){e.preventDefault();first.focus();}
   }
  }
  document.addEventListener('keydown',key);
  return()=>{
   const idx=modalStack.findIndex(item=>item.token===token.current);
   if(idx>=0)modalStack.splice(idx,1);
   document.removeEventListener('keydown',key);
   document.body.style.overflow=overflow;
   previous?.focus();
  };
 },[]);
 const resolvedSize=size??(wide?'wide':'default');
 const sizeClass=resolvedSize==='xl'?'settings-dialog xl-dialog':resolvedSize==='wide'?'settings-dialog wide-dialog':'settings-dialog';
 return (
  <div
   className="modal-backdrop"
   onPointerDown={e=>{outside.current=e.button===0&&e.target===e.currentTarget?e.pointerId:null;}}
   onPointerCancel={()=>{outside.current=null;}}
   onPointerUp={e=>{const dismiss=outside.current===e.pointerId&&e.target===e.currentTarget;outside.current=null;if(dismiss)onClose();}}
  >
   {edgeCue&&(()=>{
    const clamped=Math.min(1,edgeCue.progress);
    const ready=edgeCue.progress>=1;
    const tx=(edgeCue.edge==='left'?1:-1)*Math.round((1-clamped)*-14);
    return (
     <div
      className={'edge-back-indicator is-'+edgeCue.edge+(ready?' is-ready':'')}
      style={{opacity:Math.min(1,0.38+clamped*0.62),transform:`translate3d(${tx}px,-50%,0) scale(${0.88+clamped*0.16})`}}
      aria-hidden="true"
     >
      <Icon name={edgeCue.edge==='left'?'chevronRight':'chevronLeft'}/>
     </div>
    );
   })()}
   <section ref={panel} tabIndex={-1} className={sizeClass} role="dialog" aria-modal="true" aria-label={label}>
    <div className="modal-mobile-topbar">
     <button type="button" className="modal-mobile-icon-btn" onClick={onBack??onClose} aria-label={onBack?'返回上一层':'返回'} title={onBack?'返回上一层':'返回'}>
      <Icon name="back"/>
     </button>
     <span className="modal-mobile-title">{label}</span>
     <button type="button" className="modal-mobile-icon-btn" onClick={onClose} aria-label="关闭" title="关闭">
      <Icon name="close"/>
     </button>
    </div>
    {onBack&&(
     <div className="modal-back-bar">
      <button type="button" className="modal-back-btn" onClick={onBack} aria-label="返回上一层">
       ← 返回上一层
      </button>
     </div>
    )}
    {children}
   </section>
  </div>
 );
}
