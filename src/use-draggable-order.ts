import {useRef,useState,type DragEvent} from 'react';

export function reorderArray<T>(list:readonly T[],fromIndex:number,toIndex:number):T[]{
 if(fromIndex===toIndex||fromIndex<0||toIndex<0||fromIndex>=list.length||toIndex>=list.length)return [...list];
 const next=[...list];
 const [moved]=next.splice(fromIndex,1);
 next.splice(toIndex,0,moved);
 return next;
}

export function useDraggableOrder(onReorder:(fromIndex:number,toIndex:number)=>void){
 const dragIndex=useRef<number|null>(null);
 const [dragging,setDragging]=useState<number|null>(null);
 const [overIndex,setOverIndex]=useState<number|null>(null);

 function itemProps(index:number,disabled=false){
  return {
   draggable:!disabled,
   'data-dragging':dragging===index?'true':undefined,
   'data-drag-over':overIndex===index&&dragging!==index?'true':undefined,
   onDragStart:(e:DragEvent)=>{
    if(disabled){e.preventDefault();return;}
    dragIndex.current=index;
    setDragging(index);
    e.dataTransfer.effectAllowed='move';
    try{e.dataTransfer.setData('text/plain',String(index));}catch{}
   },
   onDragOver:(e:DragEvent)=>{
    if(disabled||dragIndex.current===null)return;
    e.preventDefault();
    e.dataTransfer.dropEffect='move';
    if(overIndex!==index)setOverIndex(index);
   },
   onDrop:(e:DragEvent)=>{
    e.preventDefault();
    const from=dragIndex.current;
    dragIndex.current=null;
    setDragging(null);
    setOverIndex(null);
    if(!disabled&&from!==null&&from!==index)onReorder(from,index);
   },
   onDragEnd:()=>{
    dragIndex.current=null;
    setDragging(null);
    setOverIndex(null);
   },
  };
 }

 return {itemProps,dragging,overIndex};
}
