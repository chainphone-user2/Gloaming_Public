import {exportCard} from './character-card';
import type {Character,RecordEntity,WorldBook,WorldEntry} from '../core/models';
export function cardExport(character:Character,records:RecordEntity[],includeWorld:boolean){
 const raw=exportCard(character),output={...raw} as ReturnType<typeof exportCard>&{character_book?:unknown;extensions?:unknown},data={...output.data};delete output.character_book;delete output.extensions;
 delete data.character_book;
 const extensions=data.extensions&&typeof data.extensions==='object'?{...data.extensions as Record<string,unknown>}:{};
 delete extensions.world;delete extensions.world_name;
 data.extensions=extensions;
 if(includeWorld){
  const ids=new Set(character.worldBookIds??[]);
  const books=records.filter((record):record is WorldBook=>record.kind==='worldBook'&&!record.deletedAt&&(record.binding==='manual'&&ids.has(record.id)||record.binding==='character'&&record.targetId===character.id));
  const selected=new Set(books.map(book=>book.id));
  const entries=records.filter((record):record is WorldEntry=>record.kind==='worldEntry'&&!record.deletedAt&&!record.sessionId&&selected.has(record.bookId??''));
  data.character_book={name:character.name+' · 角色世界书',entries:entries.map((entry,index)=>({...entry.sourceData as object,id:index,name:entry.title,comment:entry.title,keys:entry.keywords??[],content:entry.content,enabled:entry.enabled,constant:entry.mode==='always',insertion_order:entry.priority??100,position:entry.placement==='after'?'after_char':'before_char'}))};
 }
 return {...output,data};
}
export function downloadCharacter(character:Character,records:RecordEntity[],includeWorld:boolean){
 const data=cardExport(character,records,includeWorld),url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'})),link=document.createElement('a');
 link.href=url;link.download=character.name.replace(/[<>:"/\\|?*]/g,'_')+(includeWorld?'_含角色世界书':'')+'.json';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
