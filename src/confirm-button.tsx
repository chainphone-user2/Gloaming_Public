import {useState} from 'react';
import {Icon} from './icon';
export function ConfirmButton({
 label='删除',
 question,
 onConfirm,
 disabled=false,
 confirmLabel='确认删除',
 iconOnly=false,
}: {
 label?:string;
 question:string;
 onConfirm:()=>Promise<unknown>|void;
 disabled?:boolean;
 confirmLabel?:string;
 iconOnly?:boolean;
}){
 const [open,O]=useState(false),[busy,B]=useState(false),[error,E]=useState('');
 return (
  <span className="inline-confirm">
   {!open?(
    <button type="button" disabled={disabled} title={label} aria-label={label} onClick={()=>O(true)}>
     {iconOnly?<Icon name="trash"/>:label}
    </button>
   ):(
    <span role="group" aria-label={confirmLabel==='确认删除'?'删除确认':confirmLabel}>
     <span>{question}</span>
     <button
      type="button"
      className="confirm-yes"
      aria-label={confirmLabel}
      title={confirmLabel}
      disabled={busy||disabled}
      onClick={async()=>{
       B(true);E('');
       try{const result=await onConfirm();if(result!==false)O(false);}
       catch(e){E(String(e));}
       finally{B(false);}
      }}
     >
      <Icon name="check"/> {!iconOnly&&confirmLabel}
     </button>
     <button type="button" className="confirm-no" aria-label="取消" title="取消" disabled={busy} onClick={()=>O(false)}>
      <Icon name="close"/> {!iconOnly&&'取消'}
     </button>
     {error&&<small role="alert" onClick={()=>E('')}>{error}</small>}
    </span>
   )}
  </span>
 );
}
