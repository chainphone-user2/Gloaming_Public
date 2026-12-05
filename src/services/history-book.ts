import {memoryExportIdentity,prepareMemoryExportBook} from './memory/export';
import {MEMORY_DESENSITIZE_SETTING_KEY,sanitizeMemoryText} from './memory/desensitize';
import {evidenceChecker,readConversationEvidence,type EvidenceChecker,type EvidenceReference} from './memory/evidence-access';
import {stamp,type Entity,type Session,type WorldBook,type WorldEntry,type Summary,type RecordEntity} from '../core/models';
import type {Repository} from '../data/repository';
import {sessionMessages,sourceRefMatchesText,sourcesValid} from './continuity';
import {summaryValid} from './summary-valid';
import type {SummaryIndexResult} from './summary-index';
import {retrievedSummaryEntryTitle,isRetrievedSummaryEntry,isArcCanonEntry,isFloorSummaryEntry} from './summary-entry-kinds';
export {retrievedSummaryEntryTitle,isRetrievedSummaryEntry,isArcCanonEntry,isFloorSummaryEntry};

export interface MemoryDictionaryItem {term:string;description:string}
export interface MemorySourceCheck {id:string;fingerprint:string}
export function memoryTextFingerprint(text:string){let first=2166136261,second=5381;for(let index=0;index<text.length;index++){const code=text.charCodeAt(index);first=Math.imul(first^code,16777619);second=Math.imul(second,33)^code;}return text.length+':'+(first>>>0).toString(16)+':'+(second>>>0).toString(16);}
export interface MemoryIndex {title:string;keywords:string[];dictionary:MemoryDictionaryItem[]}
export function parseMemoryResult(raw:string):{text:string;index:MemoryIndex}{
 const plain=raw.trim().replace(/^```(?:json)?\s*/i,'').replace(/\s*```$/,'');let data:unknown;
 try{data=JSON.parse(plain);}catch{}
 const value=data as {summary?:unknown;title?:unknown;keywords?:unknown;dictionary?:unknown}|undefined;
 if(!value||typeof value.summary!=='string'||!value.summary.trim()){if(data!==undefined||plain.startsWith('{'))throw Error('总结结构无效，旧总结与历史书保留，请重新生成');return {text:raw.trim(),index:{title:'阶段总结',keywords:[],dictionary:[]}};}
 const keywords=Array.isArray(value.keywords)?[...new Set(value.keywords.filter((term):term is string=>typeof term==='string'&&!!term.trim()).map(term=>term.trim().slice(0,60)))].slice(0,20):[];
 const dictionary=Array.isArray(value.dictionary)?value.dictionary.filter((item):item is MemoryDictionaryItem=>!!item&&typeof item.term==='string'&&typeof item.description==='string').slice(0,30).map(item=>({term:item.term.slice(0,60),description:item.description.slice(0,300)})):[];
 return {text:value.summary.trim(),index:{title:typeof value.title==='string'?value.title.slice(0,100):'阶段总结',keywords,dictionary}};
}
export function attachHistoryBook(session:Session,characterName:string):{session:Session;book:WorldBook}{
 const book:WorldBook={...stamp('worldBook'),kind:'worldBook',title:session.conversationType==='main'?`[主线记忆] ${characterName}`:session.conversationType==='theatre'?`[小剧场记忆] ${characterName}｜${session.title}`:`${characterName}-${session.title}-历史`,enabled:true,binding:'manual',historyForSessionId:session.id};
 return {session:{...session,autoSummary:session.autoSummary??true,summaryEvery:session.summaryEvery??20,historyBookId:book.id,worldBookIds:[...(session.worldBookIds??[]),book.id]},book};
}
export interface HistoryWriteOptions {forceOverwriteManual?:boolean;enableNewBook?:boolean;attachToSession?:boolean;memoryEvidence?:EvidenceReference[]}
function resolveSummaryEvidence(records:RecordEntity[],session:Session,summary:Summary):EvidenceReference[]|undefined{
 if(!session.conversationType||session.isGroup)return undefined;
 try{
  const rows=readConversationEvidence(records,{characterId:session.characterId,sessionId:session.id});
  const byId=new Map(rows.map(row=>[row.reference.messageId,row.reference]));
  const msgById=new Map(records.filter((r):r is import('../core/models').Message=>r.kind==='message'&&r.sessionId===session.id&&!r.deletedAt).map(m=>[m.id,m]));
  const refs:EvidenceReference[]=[];
  for(const source of summary.sources){const ref=byId.get(source.id),msg=msgById.get(source.id);if(!ref||!msg||!sourceRefMatchesText(source,msg.text))return undefined;refs.push(ref);}
  return refs.length?refs:undefined;
 }catch{return undefined;}
}
export function upsertRetrievedSummaryEntry(records:RecordEntity[],bookId:string,sessionId:string,synthesizedContent:string,selectedSummaryIds:string[]=[]):WorldEntry{
 const existing=records.find((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&r.bookId===bookId&&isRetrievedSummaryEntry(r));
 const derivedId=memoryExportIdentity('entry',bookId,'retrieved-summary-injection',sessionId);
 const collision=records.find(r=>r.id===derivedId);
 const base:Entity|WorldEntry=existing??(collision&&collision.kind==='worldEntry'&&collision.bookId===bookId&&collision.deletedAt?{...collision,deletedAt:null}:!collision?{...stamp('worldEntry'),id:derivedId}:stamp('worldEntry'));
 const entry:WorldEntry={
  ...base,
  kind:'worldEntry',
  bookId,
  title:retrievedSummaryEntryTitle,
  content:synthesizedContent,
  category:'memory',
  enabled:existing?.enabled??true,
  mode:existing?.mode??'always',
  keywords:[],
  retrievalKeywords:[],
  historySessionId:sessionId,
 };
 entry.sourceData={...(entry.sourceData as object??{}),retrievedSummaryInjection:{version:1,sessionId,summaryIds:selectedSummaryIds,updatedAt:new Date().toISOString()},historyGenerated:{version:1,fingerprint:historyManagedFingerprint(entry)}};
 return entry;
}
export function historySummaryRecords(records:RecordEntity[],sessionId:string,summary:Summary,options:HistoryWriteOptions={}):RecordEntity[]{
 const session=records.find((record):record is Session=>record.kind==='session'&&record.id===sessionId&&!record.deletedAt);
 if(!session)throw Error('会话已删除，总结未写入');
 let book=records.find((record):record is WorldBook=>record.kind==='worldBook'&&record.id===session.historyBookId&&!record.deletedAt);
 const updates:RecordEntity[]=[];
 if(session.conversationType&&!session.isGroup){
  const prepared=prepareMemoryExportBook(records,session);
  const existed=records.some(r=>r.kind==='worldBook'&&r.id===prepared.book.id&&!r.deletedAt);
  book=options.enableNewBook&&!existed?{...prepared.book,enabled:true}:prepared.book;
  for(const u of prepared.updates)updates.push(u.kind==='worldBook'&&u.id===book.id&&options.enableNewBook&&!existed?{...u,enabled:true}:u);
  if(options.attachToSession&&session.historyBookId!==book.id){
   updates.push({...session,historyBookId:book.id,worldBookIds:[...new Set([...(session.worldBookIds??[]),book.id])]});
  }
 }else if(session.isGroup&&book&&options.attachToSession&&!(session.worldBookIds??[]).includes(book.id)){
  updates.push({...session,worldBookIds:[...new Set([...(session.worldBookIds??[]),book.id])]});
 }
 if(!book){const actor=records.find(record=>record.id===session.characterId);const created=attachHistoryBook({...session,autoSummary:session.autoSummary},actor?.kind==='character'?actor.name:'角色');book=created.book;updates.push(created.session,book);}
 const sessionMsgs=sessionMessages(records.filter((r):r is import('../core/models').Message=>r.kind==='message'),sessionId);
 const floorById=new Map(sessionMsgs.map((m,i)=>[m.id,i+1]));
 const msgTextById=new Map(sessionMsgs.map(m=>[m.id,m.text]));
 const liveEntryRange=(record:WorldEntry)=>{
  const ids=record.memoryEvidence?.map(r=>r.messageId)??record.historySourceChecks?.map(s=>s.id)??record.historySources?.map(s=>s.id)??[];
  const floors=ids.map(id=>floorById.get(id)).filter((n):n is number=>n!==undefined);
  if(floors.length)return {from:Math.min(...floors),to:Math.max(...floors)};
  return record.historyRange;
 };
 const duplicate=records.find((record):record is WorldEntry=>{
  if(record.kind!=='worldEntry'||record.deletedAt||record.bookId!==book!.id||isRetrievedSummaryEntry(record)||isArcCanonEntry(record)||record.arcCompletionId||record.historySessionId&&record.historySessionId!==sessionId)return false;
  if(record.summaryIds?.includes(summary.id))return true;
  const range=liveEntryRange(record);
  return !!range&&range.from===summary.from&&range.to===summary.to;
 });
 if(duplicate&&!historyEntryUnmodified(duplicate,records)&&!options.forceOverwriteManual)throw Error('历史条目已人工修改或原生成基线缺失，未覆盖：'+duplicate.id);
 const index=summary.memoryIndex??{title:'阶段总结',keywords:[],dictionary:[]};
 const memoryEvidence=options.memoryEvidence??resolveSummaryEvidence(records,session,summary);
 let baseEntry:Entity|WorldEntry=duplicate??stamp('worldEntry');
 if(!duplicate&&session.conversationType){
  const derivedId=memoryExportIdentity('entry',book.id,'floor-summary',sessionId,String(summary.from),String(summary.to));
  const collision=records.find(r=>r.id===derivedId);
  if(collision&&collision.kind==='worldEntry'&&collision.bookId===book.id&&collision.deletedAt)baseEntry={...collision,deletedAt:null};
  else if(!collision)baseEntry={...stamp('worldEntry'),id:derivedId};
 }
 const entry:WorldEntry={...baseEntry,kind:'worldEntry',bookId:book.id,title:`第${summary.from}—${summary.to}楼 · ${index.title}`,content:summary.text,category:'memory',enabled:duplicate?.enabled??(!session.conversationType),mode:duplicate?.mode??'always',keywords:index.keywords,retrievalKeywords:index.keywords,memoryDictionary:index.dictionary,summaryIds:[summary.id],historyRange:{from:summary.from,to:summary.to},historySources:undefined,historySourceChecks:summary.sources.map(source=>{const liveText=msgTextById.get(source.id);const verifiedText=liveText!==undefined&&sourceRefMatchesText(source,liveText)?liveText:(source.text||source.textHash||'');return {id:source.id,fingerprint:memoryTextFingerprint(verifiedText)};}),historySessionId:sessionId,...(memoryEvidence?{memoryEvidence}:{})};
 entry.sourceData={...(entry.sourceData as object??{}),historyGenerated:{version:1,fingerprint:historyManagedFingerprint(entry)}};updates.push(entry);
 for(const record of records)if(record.kind==='worldEntry'&&!record.deletedAt&&record.id!==entry.id&&!isRetrievedSummaryEntry(record)&&!isArcCanonEntry(record)&&!record.arcCompletionId&&record.bookId===book.id&&(!record.historySessionId||record.historySessionId===sessionId)&&record.summaryIds?.some(id=>summary.supersedes?.includes(id))){if(!historyEntryUnmodified(record,records)&&!options.forceOverwriteManual)throw Error('待替代的历史条目已经人工修改，未删除或覆盖：'+record.id);updates.push({...record,deletedAt:new Date().toISOString()});}
 if(session.conversationType){
  const mergedEntries=records.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&r.bookId===book!.id&&!isRetrievedSummaryEntry(r)&&r.id!==entry.id&&!updates.some(u=>u.id===r.id&&u.deletedAt)).concat(entry).filter(e=>isFloorSummaryEntry(e)&&historyEntryValid(e,records)).sort((a,b)=>(a.historyRange?.from??0)-(b.historyRange?.from??0));
  const initialInjected=mergedEntries.slice(-3);
  updates.push(upsertRetrievedSummaryEntry(records,book.id,sessionId,initialInjected.map(e=>`[${e.title}]\n${e.content}`).join('\n\n'),initialInjected.flatMap(e=>e.summaryIds??[])));
 }
 return updates;
}
export async function writeSummaryToHistory(repository:Repository,sessionId:string,summary:Summary,signal?:AbortSignal):Promise<SummaryIndexResult>{
 let writtenEntryId='';
 await repository.command(records=>{const current=records.find(record=>record.id===summary.id);if(current?.kind!=='summary'||current.deletedAt||current.revision!==summary.revision)throw Error('总结已变化，请重新选择');const msgs=sessionMessages(records.filter((record):record is import('../core/models').Message=>record.kind==='message'),sessionId);if(!summaryValid(current,msgs))throw Error('总结来源已变化，请重新生成');const updates=historySummaryRecords(records,sessionId,current,{enableNewBook:true,attachToSession:true});const entry=updates.find((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&!isRetrievedSummaryEntry(r));writtenEntryId=entry?.id??'';return updates;});
 const {indexSummaryRecords}=await import('./summary-index');
 return indexSummaryRecords(repository,{sessionId,summaryIds:[summary.id],entryIds:writtenEntryId?[writtenEntryId]:undefined,signal});
}
export function historyEntryValid(entry:WorldEntry,records:RecordEntity[],checker?:EvidenceChecker){
 if(checker&&checker.records!==records)throw Error('证据检查器不属于当前读帧');
 if(entry.memoryEvidence?.length&&!entry.historySessionId)return false;
 if(!entry.historySessionId||!entry.historySources&&!entry.historySourceChecks&&!entry.memoryEvidence)return true;
 const session=records.find((record):record is Session=>record.kind==='session'&&record.id===entry.historySessionId);
 if(!session||session.deletedAt)return !entry.memoryEvidence?.length;
 if(entry.memoryEvidence?.length&&session.conversationType&&!session.isGroup){
  try{
   const check=checker??evidenceChecker(records);
   return entry.memoryEvidence.every(ref=>check({characterId:session.characterId,sessionId:session.id},ref)==='unchanged');
  }catch{return false;}
 }
 if(entry.historySourceChecks)return entry.historySourceChecks.length>0&&entry.historySourceChecks.every(source=>records.some(record=>record.kind==='message'&&record.id===source.id&&!record.deletedAt&&!record.contextExcluded&&memoryTextFingerprint(record.text)===source.fingerprint));
 return sourcesValid(entry.historySources!,records.filter((record):record is import('../core/models').Message=>record.kind==='message'&&record.sessionId===entry.historySessionId));
}

const normalizedHistoryTitle=(s:string)=>s.replace(/（恢复）(?:_\(\d+\))?$/,'');
function historyManagedFingerprint(e:WorldEntry){return memoryTextFingerprint(JSON.stringify([normalizedHistoryTitle(e.title),e.content,e.category,e.enabled,e.mode??'always',e.keywords??[],e.retrievalKeywords??[],e.memoryDictionary??[],e.placement??'before',e.priority??0]));}
export function stampHistoryGenerated(e:WorldEntry):WorldEntry{
 return {...e,sourceData:{...(e.sourceData as object??{}),historyGenerated:{version:1,fingerprint:historyManagedFingerprint(e)}}};
}
export function historyEntryUnmodified(e:WorldEntry,records:RecordEntity[]){const marker=(e.sourceData as any)?.historyGenerated;if(marker?.version===1)return marker.fingerprint===historyManagedFingerprint(e);
 const previous=records.find((r):r is Summary=>r.kind==='summary'&&!!e.summaryIds?.includes(r.id));if(!previous)return false;const index=previous.memoryIndex??{title:'阶段总结',keywords:[],dictionary:[]};return e.content===previous.text&&normalizedHistoryTitle(e.title)===`第${previous.from}—${previous.to}楼 · ${index.title}`&&JSON.stringify(e.keywords??[])===JSON.stringify(index.keywords)&&JSON.stringify(e.memoryDictionary??[])===JSON.stringify(index.dictionary);
}

/** Merge an imported/external world book into a main session's retrieval memory pool as hidden candidate memory entries. */
export async function mergeWorldBookIntoMainMemory(
 repository:Repository,
 sourceBookId:string,
 targetSessionId:string,
):Promise<{bookTitle:string;mergedCount:number;skippedCount:number}>{
 let result={bookTitle:'',mergedCount:0,skippedCount:0};
 const customRules=await repository.setting<string>(MEMORY_DESENSITIZE_SETTING_KEY);
 await repository.command(records=>{
  const sourceBook=records.find((r):r is WorldBook=>r.kind==='worldBook'&&r.id===sourceBookId&&!r.deletedAt);
  if(!sourceBook)throw Error('源世界书已不存在');
  const session=records.find((r):r is Session=>r.kind==='session'&&r.id===targetSessionId&&!r.deletedAt);
  if(!session||session.conversationType!=='main')throw Error('请选择有效的主线会话');

  const prepared=prepareMemoryExportBook(records,session);
  const targetBookExisted=records.some(r=>r.kind==='worldBook'&&r.id===prepared.book.id&&!r.deletedAt);
  const targetBook:WorldBook=targetBookExisted?prepared.book:{...prepared.book,enabled:true};
  const updates:RecordEntity[]=[
   ...prepared.updates.map(u=>u.kind==='worldBook'&&u.id===targetBook.id&&!targetBookExisted?{...u,enabled:true}:u),
  ];
  if(!targetBookExisted&&!updates.some(u=>u.id===targetBook.id))updates.push(targetBook);
  if(session.historyBookId!==targetBook.id||!(session.worldBookIds??[]).includes(targetBook.id)){
   updates.push({
    ...session,
    historyBookId:targetBook.id,
    worldBookIds:[...new Set([...(session.worldBookIds??[]),targetBook.id])],
   });
  }

  const safeDesensitize=session.memorySafeDesensitize!==false;
  const rules=session.memoryDesensitizeRules??customRules;
  const sourceEntries=records
   .filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&r.bookId===sourceBookId)
   .sort((a,b)=>(a.priority??0)-(b.priority??0)||a.title.localeCompare(b.title));

  let mergedCount=0,skippedCount=0;
  for(const src of sourceEntries){
   const trimmed=src.content.trim();
   // Skip empty containers or ST macro-only placeholders like {{ANIMA_BASE_STATUS}}
   if(!trimmed||/^(?:\【[^】]*\】\s*)?\{\{[^{}]+\}\}$/.test(trimmed)){
    skippedCount++;
    continue;
   }
   const cleanContent=safeDesensitize?sanitizeMemoryText(trimmed,rules).text:trimmed;
   const cleanTitle=safeDesensitize?sanitizeMemoryText(src.title,rules).text:src.title;
   const keywords=src.keywords?.length?src.keywords:(src.retrievalKeywords??[]);
   const derivedId=memoryExportIdentity('entry',targetBook.id,'imported-early-memory',sourceBookId,src.id);
   const existing=records.find((r):r is WorldEntry=>r.kind==='worldEntry'&&r.id===derivedId);
   const base:Entity|WorldEntry=existing?{...existing,deletedAt:null}:{...stamp('worldEntry'),id:derivedId};
   const entry:WorldEntry={
    ...base,
    kind:'worldEntry',
    bookId:targetBook.id,
    title:cleanTitle,
    content:cleanContent,
    category:'memory',
    enabled:false,
    mode:'always',
    keywords,
    retrievalKeywords:keywords,
    historyRange:{from:0,to:0},
    priority:src.priority??0,
   };
   entry.sourceData={...(entry.sourceData as object??{}),importedEarlyMemory:{sourceBookId,sourceEntryId:src.id},historyGenerated:{version:1,fingerprint:historyManagedFingerprint(entry)}};
   updates.push(entry);
   mergedCount++;
  }
  if(!mergedCount)throw Error('该世界书内没有可并入的有效记忆正文');
  const existingSynth=records.find((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&r.bookId===targetBook.id&&isRetrievedSummaryEntry(r));
  if(!existingSynth){
   const initial=updates.filter((u):u is WorldEntry=>u.kind==='worldEntry'&&!u.deletedAt&&u.bookId===targetBook.id&&!isRetrievedSummaryEntry(u)).slice(-3);
   updates.push(upsertRetrievedSummaryEntry(records,targetBook.id,targetSessionId,initial.map(e=>`[${e.title}]\n${e.content}`).join('\n\n'),[]));
  }
  result={bookTitle:targetBook.title,mergedCount,skippedCount};
  return updates;
 });
 return result;
}
