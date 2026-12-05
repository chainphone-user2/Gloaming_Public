import {createPortal} from 'react-dom';
import {useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {Icon} from './icon';

export interface SelectOption {
 value:string;
 label:string;
 meta?:string;
 badge?:string;
 disabled?:boolean;
}

export function SelectMenu({
 label,
 value,
 options,
 placeholder='请选择',
 disabled=false,
 searchable,
 onChange,
}: {
 label:string;
 value:string;
 options:SelectOption[];
 placeholder?:string;
 disabled?:boolean;
 searchable?:boolean;
 onChange:(value:string)=>void;
}){
 const [open,setOpen]=useState(false);
 const [query,setQuery]=useState('');
 const root=useRef<HTMLDivElement>(null);
 const popover=useRef<HTMLDivElement>(null);
 const [position,Position]=useState({left:12,top:12,width:280,maxHeight:320});
 useLayoutEffect(()=>{if(!open)return;function place(){const rect=root.current?.getBoundingClientRect();if(!rect)return;const vv=window.visualViewport;const vw=vv?.width??window.innerWidth;const vh=vv?.height??window.innerHeight;const vTop=vv?.offsetTop??0;const width=Math.min(Math.max(rect.width,280),vw-24),below=vTop+vh-rect.bottom-12,above=rect.top-vTop-12;const maxHeight=Math.max(80,Math.min(320,below>=160||below>=above?below:above));Position({left:Math.max(12,Math.min(rect.left,vw-width-12)),top:below>=160||below>=above?rect.bottom+4:Math.max(vTop+8,rect.top-maxHeight-4),width,maxHeight});}place();window.addEventListener('resize',place);window.visualViewport?.addEventListener('resize',place);function scroll(e:Event){if(!popover.current?.contains(e.target as Node))place();}window.addEventListener('scroll',scroll,true);return()=>{window.removeEventListener('resize',place);window.visualViewport?.removeEventListener('resize',place);window.removeEventListener('scroll',scroll,true);};},[open]);

 useEffect(()=>{
  if(!open)return;
  function outside(e:PointerEvent){if(!root.current?.contains(e.target as Node)&&!popover.current?.contains(e.target as Node))setOpen(false);}
  function key(e:KeyboardEvent){if(e.key==='Escape')setOpen(false);}
  document.addEventListener('pointerdown',outside);
  document.addEventListener('keydown',key);
  return()=>{document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',key);};
 },[open]);

 const active=options.find(o=>o.value===value);
 const showSearch=searchable??options.length>6;
 const filtered=useMemo(()=>{
  const q=query.trim().toLowerCase();
  if(!q)return options;
  return options.filter(o=>(o.label+' '+(o.meta??'')+' '+(o.badge??'')).toLowerCase().includes(q));
 },[options,query]);

 return (
  <div className="select-menu" ref={root}>
   <button
    type="button"
    className="select-menu-trigger"
    aria-label={label}
    aria-expanded={open}
    aria-haspopup="listbox"
    disabled={disabled}
    onClick={()=>{
     if(!open){
      const el=document.activeElement;
      if(el instanceof HTMLElement&&/^(INPUT|TEXTAREA)$/.test(el.tagName))el.blur();
     }
     setOpen(v=>!v);
     setQuery('');
    }}
   >
    <span className="select-menu-label">{active?.label??placeholder}</span>
    {active?.badge&&<span className="select-menu-badge">{active.badge}</span>}
    <Icon name="chevronDown"/>
   </button>
   {open&&createPortal(
    <div ref={popover} className="select-menu-popover select-menu-portal" role="listbox" aria-label={label} style={position}>
     {showSearch&&(
      <div className="select-menu-search">
       <input
        aria-label={'搜索'+label}
        placeholder="筛选…"
        value={query}
        onChange={e=>setQuery(e.target.value)}
       />
      </div>
     )}
     <div className="select-menu-list">
      {filtered.map(opt=>(
       <button
        type="button"
        role="option"
        aria-selected={opt.value===value}
        key={opt.value}
        disabled={opt.disabled}
        className={'select-menu-option'+(opt.value===value?' is-selected':'')}
        onClick={()=>{
         setOpen(false);
         if(opt.value!==value)onChange(opt.value);
        }}
       >
        <span className="select-menu-opt-main">
         <b title={opt.label}>{opt.label}</b>
         {opt.meta&&<small>{opt.meta}</small>}
        </span>
        {opt.badge&&<span className="select-menu-badge">{opt.badge}</span>}
        {opt.value===value&&<Icon name="check"/>}
       </button>
      ))}
      {!filtered.length&&<p className="select-menu-empty">无匹配项</p>}
     </div>
    </div>,document.body
   )}
  </div>
 );
}
