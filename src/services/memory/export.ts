import {fallbackSha256} from '../chunk-transfer';
import {stamp,type Session,type RecordEntity,type WorldBook,type WorldEntry} from '../../core/models';
import type {Repository} from '../../data/repository';import {readableMemory} from './frame';
import {exportedMemoryVersion,bookOrigin,exportOrigin,exportText,managedEntryFingerprint,unmodifiedExport,ownedBook,bookOwner,type MemoryBookOrigin} from './book-provenance';
export const memoryExportIdentity=(kind:'book'|'entry',...parts:string[])=>'memory-export-'+kind+':'+fallbackSha256(new TextEncoder().encode(JSON.stringify(parts)).buffer as ArrayBuffer);
export interface MemoryExportReport {bookId:string;created:number;updated:number;unchanged:number;retired:number;conflicts:{id:string;reason:string}[]}
export async function exportMemoryBook(repository:Repository,sessionId:string):Promise<MemoryExportReport>{let report!:MemoryExportReport;
 await repository.command(records=>{
  const session=records.find((r):r is Session=>r.kind==='session'&&r.id===sessionId&&!r.deletedAt);if(!session?.conversationType)throw Error('请先明确会话类型');
  const {book,updates}=prepareMemoryExportBook(records,session);
  report={bookId:book.id,created:0,updated:0,unchanged:0,retired:0,conflicts:[]};const pool=readableMemory(records,session.id),live=new Set(pool.map(m=>m.id)),entries=records.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&r.bookId===book.id);
  for(const m of pool){const matches=entries.filter(e=>exportOrigin(e)?.id===m.id);if(matches.length>1){report.conflicts.push({id:m.id,reason:'同一记忆有多个导出条目，保持原件等待选择'});continue;}const prior=matches[0];if(prior&&!unmodifiedExport(prior)){report.conflicts.push({id:prior.id,reason:'导出条目已经人工修改，未覆盖'});continue;}
   const entryId=memoryExportIdentity('entry',book.id,m.id),collision=records.find(r=>r.id===entryId);if(!prior&&collision&&(collision.kind!=='worldEntry'||exportOrigin(collision)?.id!==m.id||collision.bookId!==book.id))throw Error('记忆导出条目身份冲突，未覆盖现有资料');
   const entry:WorldEntry={...(prior??{...stamp('worldEntry'),id:entryId}),kind:'worldEntry',bookId:book.id,title:m.text.slice(0,60),content:exportText(m),category:'memory',enabled:true,mode:'always'},marker={version:2,id:m.id,revision:m.revision,contentVersion:exportedMemoryVersion(m),sessionId,characterId:session.characterId,recallMode:m.recallMode,generatedFingerprint:managedEntryFingerprint(entry),generatedTitle:entry.title};entry.sourceData={...(prior?.sourceData as object??{}),nativeMemoryExport:marker};
   if(prior&&JSON.stringify({...prior,revision:null,parentRevision:null,updatedAt:null})===JSON.stringify({...entry,revision:null,parentRevision:null,updatedAt:null})){report.unchanged++;continue;}
   updates.push(entry);if(prior)report.updated++;else report.created++;
  }
  for(const entry of entries){const marker=exportOrigin(entry);if(marker&&!live.has(marker.id)){if(unmodifiedExport(entry)){if(!marker.retired){const disabled={...entry,enabled:false};updates.push({...disabled,sourceData:{...(entry.sourceData as object??{}),nativeMemoryExport:{...marker,retired:true,generatedFingerprint:managedEntryFingerprint(disabled)}}});report.retired++;}}else report.conflicts.push({id:entry.id,reason:'原生来源已失效且条目被人工修改，保留原件供核对'});}}
  return updates;
 });return report;
}

export function prepareMemoryExportBook(records:RecordEntity[],session:Session){if(!session.conversationType)throw Error('请先明确会话类型');const sessionId=session.id;
  const character=records.find(r=>r.kind==='character'&&r.id===session.characterId),title=session.conversationType==='main'?`[主线记忆] ${character?.kind==='character'?character.name:'人物'}`:`[小剧场记忆] ${character?.kind==='character'?character.name:'人物'}｜${session.title}`;
  const owned=records.filter((r):r is WorldBook=>r.kind==='worldBook'&&!r.deletedAt&&ownedBook(r,session));if(owned.length>1)throw Error('发现多个同归属的记忆导出书，请先在迁移检查中选择保留映射，未写入任何导出');
  const bookId=memoryExportIdentity('book',session.conversationType,bookOwner(session));const collision=records.find(r=>r.id===bookId);if(!owned.length&&collision&&(collision.kind!=='worldBook'||!ownedBook(collision,session)))throw Error('记忆导出书身份冲突，未覆盖现有资料');
  const chatBook=records.find((r):r is WorldBook=>r.kind==='worldBook'&&!r.deletedAt&&r.id===session.historyBookId&&r.historyForSessionId===session.id&&records.some(e=>e.kind==='worldEntry'&&e.bookId===r.id&&e.arcCompletionId&&e.sessionId===session.id));
  const revivedBook=!owned.length&&!chatBook&&collision?.kind==='worldBook'&&collision.deletedAt?{...collision,deletedAt:null,updatedAt:new Date().toISOString(),title,enabled:false,binding:'manual' as const}:undefined;
  const book:WorldBook=owned[0]??chatBook??revivedBook??{...stamp('worldBook'),id:bookId,kind:'worldBook',title,enabled:false,binding:'manual'},origin:MemoryBookOrigin={version:1,scope:session.conversationType,ownerId:bookOwner(session),characterId:session.characterId,sessionId,generatedTitle:title},old=bookOrigin(book),updates:RecordEntity[]=[];
  if(!old||revivedBook)updates.push({...book,sourceData:{...(book.sourceData as object??{}),nativeMemoryBook:origin}});
  else {const desiredTitle=book.title===old.generatedTitle?title:book.title,newOrigin={...origin,generatedTitle:desiredTitle===title?title:old.generatedTitle};if(book.title!==desiredTitle||JSON.stringify(old)!==JSON.stringify(newOrigin))updates.push({...book,title:desiredTitle,sourceData:{...(book.sourceData as object??{}),nativeMemoryBook:newOrigin}});}
return {book,updates};
}
