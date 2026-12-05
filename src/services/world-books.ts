import {arcProjection} from './arc/state';
import {readableMemory} from './memory/frame';
import {bookOrigin,ownedBook,exportOrigin,authorizedExport} from './memory/book-provenance';
import {historyEntryValid} from './history-book';
import {stamp,type RecordEntity,type WorldBook,type WorldEntry,type Session} from '../core/models';
import type {Repository} from '../data/repository';
import {evidenceChecker} from './memory/evidence-access';
export async function migrateWorldBooks(repository:Repository){
 const records=await repository.list(),orphans=records.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.bookId&&!r.deletedAt);if(!orphans.length)return;
 const book:WorldBook={...stamp('worldBook'),kind:'worldBook',title:'原有世界书资料',enabled:true,binding:'manual'};
 await repository.putMany([book,...orphans.map(e=>({...e,bookId:book.id}))]);
}
export function effectiveWorldEntries(records:RecordEntity[],session:Session,checker=evidenceChecker(records)){
 if(checker.records!==records)throw Error('证据检查器不属于当前读帧');
 let validArc: Set<string> | undefined;
 let native:ReturnType<typeof readableMemory>|undefined;
 const books=new Map<string,WorldBook>(),sessions=new Map<string,Session>();
 for(const r of records){
  if(r.kind==='worldBook'&&!books.has(r.id))books.set(r.id,r);
  else if(r.kind==='session'&&!r.deletedAt&&!sessions.has(r.id))sessions.set(r.id,r);
 }
 const actor=records.find(r=>r.kind==='character'&&r.id===session.characterId&&!r.deletedAt);
 return records.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt).filter(entry=>{
  if(entry.sessionId&&entry.sessionId!==session.id)return false;
  const book=books.get(entry.bookId??'');if(entry.bookId&&(!book||book.deletedAt||!book.enabled))return false;
  if(book&&bookOrigin(book)&&!ownedBook(book,session))return false;
  const bound=book?.binding==='character'?book.targetId===session.characterId:book?.binding==='session'?book.targetId===session.id:
   !!(book&&actor?.kind==='character'&&[...(actor.worldBookIds??[]),...(actor.auxiliaryWorldBookIds??[])].includes(book.id))||!!session.worldIds?.includes(entry.id)||!!(book&&session.worldBookIds?.includes(book.id));
  if(!bound)return false;
  if(entry.arcCompletionId && (entry.sessionId!==session.id || !(validArc ??= arcProjection(records,session,Infinity,undefined,checker).valid).has(entry.arcCompletionId)))return false;
  if(exportOrigin(entry)&&!authorizedExport(entry,native??=readableMemory(records,session.id)))return false;
  if(entry.memoryEvidence?.length&&(!session.conversationType||session.isGroup||entry.memoryEvidence.some(ref=>{if(ref.characterId!==session.characterId)return true;if(session.conversationType==='theatre')return ref.sessionId!==session.id;const srcSession=sessions.get(ref.sessionId);return !srcSession||srcSession.characterId!==session.characterId||srcSession.conversationType!=='main'||(srcSession.mainlineEpoch??0)>(session.mainlineEpoch??0);})))return false;
  if(!historyEntryValid(entry,records,checker))return false;
  return true;
 });
}

export type AutomaticWorldBookReason = 'character-card' | 'character-link' | 'character-binding' | 'session-binding';

export interface AutomaticWorldBookItem {
 book: WorldBook;
 reason: AutomaticWorldBookReason;
}

export interface SessionWorldBookClassification {
 automatic: AutomaticWorldBookItem[];
 disabledAutomatic: AutomaticWorldBookItem[];
 selectableManual: WorldBook[];
 hiddenUnauthorizedCount: number;
}

export function isEmbeddedCardWorldBook(book: WorldBook): boolean {
 if (book.sourceFingerprint) return true;
 if (!book.sourceData || typeof book.sourceData !== 'object' || Array.isArray(book.sourceData)) return false;
 const keys = Object.keys(book.sourceData as Record<string, unknown>);
 // Plain standalone JSON imports often carry only { imported: true }
 return keys.some(k => k !== 'imported');
}

export function automaticWorldBookReasonLabel(reason: AutomaticWorldBookReason): string {
 switch (reason) {
  case 'character-card': return '人物卡内嵌关联';
  case 'character-link': return '人物关联书';
  case 'character-binding': return '角色绑定';
  case 'session-binding': return '会话绑定';
 }
}

/**
 * Single source of truth for which WorldBooks auto-apply or can be manually toggled in a session.
 * Mirrors effectiveWorldEntries book-level provenance, binding, and character-inheritance rules.
 */
export function classifySessionWorldBooks(records: RecordEntity[], session: Session): SessionWorldBookClassification {
 const actor = records.find(r => r.kind === 'character' && r.id === session.characterId && !r.deletedAt);
 const inherited = new Set(
  actor?.kind === 'character'
   ? [...(actor.worldBookIds ?? []), ...(actor.auxiliaryWorldBookIds ?? [])]
   : [],
 );
 const automatic: AutomaticWorldBookItem[] = [];
 const disabledAutomatic: AutomaticWorldBookItem[] = [];
 const selectableManual: WorldBook[] = [];
 let hiddenUnauthorizedCount = 0;

 for (const r of records) {
  if (r.kind !== 'worldBook' || r.deletedAt) continue;
  if (bookOrigin(r) && !ownedBook(r, session)) {
   hiddenUnauthorizedCount++;
   continue;
  }

  let autoReason: AutomaticWorldBookReason | null = null;
  if (r.binding === 'character') {
   if (r.targetId === session.characterId) autoReason = 'character-binding';
  } else if (r.binding === 'session') {
   if (r.targetId === session.id) autoReason = 'session-binding';
  } else if (inherited.has(r.id)) {
   autoReason = isEmbeddedCardWorldBook(r) ? 'character-card' : 'character-link';
  }

  if (autoReason) {
   if (r.enabled) automatic.push({book: r, reason: autoReason});
   else disabledAutomatic.push({book: r, reason: autoReason});
   continue;
  }

  if (r.binding === 'manual') {
   if (r.historyForSessionId && r.historyForSessionId !== session.id) continue;
   selectableManual.push(r);
  }
 }

 return {automatic, disabledAutomatic, selectableManual, hiddenUnauthorizedCount};
}
export async function deleteBook(repository:Repository,book:WorldBook){const records=await repository.list(),time=new Date().toISOString();await repository.putMany([book,...records.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&r.bookId===book.id&&!r.deletedAt)].map(r=>({...r,deletedAt:time})));}

export function exportWorldBookJson(book:WorldBook,entries:readonly WorldEntry[]){
 const ordered=[...entries].sort((a,b)=>(b.priority??0)-(a.priority??0)||a.id.localeCompare(b.id));
 return {
  name:book.title,
  entries:Object.fromEntries(ordered.map((entry,index)=>{
   const raw=entry.sourceData&&typeof entry.sourceData==='object'&&!Array.isArray(entry.sourceData)?structuredClone(entry.sourceData as Record<string,unknown>):{};
   const pos=entry.placement==='depth'?4:entry.placement==='after'?1:0;
   const depthVal=entry.placement==='depth'?(entry.depth??4):4;
   const roleVal=entry.placement==='depth'?(entry.depthRole==='user'?1:entry.depthRole==='assistant'?2:0):0;
   const extRaw=raw.extensions&&typeof raw.extensions==='object'&&!Array.isArray(raw.extensions)?raw.extensions as Record<string,unknown>:undefined;
   if(extRaw){
    extRaw.position=pos;
    extRaw.depth=depthVal;
    extRaw.role=roleVal;
    extRaw.selective_logic=entry.selectiveLogic??0;
    if(entry.scanDepth!==undefined)extRaw.scan_depth=entry.scanDepth;else delete extRaw.scan_depth;
    if(entry.group)extRaw.group=entry.group;else delete extRaw.group;
    if(entry.mode==='semantic')extRaw.vectorized=true;else delete extRaw.vectorized;
   }
   const out:Record<string,unknown>={
    ...raw,
    uid:index,
    key:entry.keywords?[...entry.keywords]:[],
    keysecondary:entry.secondaryKeywords?[...entry.secondaryKeywords]:[],
    comment:entry.title,
    content:entry.content,
    constant:entry.mode==='always',
    selective:Boolean(entry.secondaryKeywords?.length),
    selectiveLogic:entry.selectiveLogic??0,
    order:entry.priority??0,
    position:pos,
    depth:depthVal,
    role:roleVal,
    disable:!entry.enabled,
    scanDepth:entry.scanDepth??null,
    group:entry.group??'',
   };
   if(entry.mode==='semantic')out.vectorized=true;else delete out.vectorized;
   delete out.enabled;
   return [String(index),out];
  })),
 };
}

/** Atomically updates a WorldBook's binding scope and syncs non-system entries' sessionId. */
export async function updateWorldBookBinding(
 repository:Repository,
 bookId:string,
 binding:WorldBook['binding'],
 targetId?:string,
):Promise<WorldBook>{
 const resolvedTarget=binding==='manual'?undefined:targetId;
 if(binding!=='manual'&&!resolvedTarget)throw Error('请选择绑定的目标对象。');
 await repository.command(records=>{
  const book=records.find((r):r is WorldBook=>r.kind==='worldBook'&&r.id===bookId&&!r.deletedAt);
  if(!book)throw Error('世界书不存在或已删除。');
  if(book.historyForSessionId)throw Error('历史记忆世界书为只读系统书，不允许修改绑定对象。');
  const nextBook:WorldBook={...book,binding,targetId:resolvedTarget};
  const nextSessionId=binding==='session'?resolvedTarget:undefined;
  const syncedEntries=records
   .filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&r.bookId===bookId&&!r.arcCompletionId&&!r.historySources?.length)
   .filter(e=>(e.sessionId??undefined)!==nextSessionId)
   .map(e=>({...e,sessionId:nextSessionId}));
  return [nextBook,...syncedEntries];
 });
 const committed=(await repository.list()).find((r):r is WorldBook=>r.kind==='worldBook'&&r.id===bookId);
 if(!committed)throw Error('世界书绑定保存未生效，请刷新后重试。');
 return committed;
}

/** Atomically moves or clones a WorldEntry into another writable WorldBook in a single transaction. */
export async function transferWorldEntry(
 repository:Repository,
 entryId:string,
 targetBookId:string,
 mode:'move'|'copy',
):Promise<WorldEntry>{
 let savedId='';
 await repository.command(records=>{
  const source=records.find((r):r is WorldEntry=>r.kind==='worldEntry'&&r.id===entryId&&!r.deletedAt);
  if(!source)throw Error('待操作的词条已不存在。');
  const sourceBook=source.bookId?records.find((r):r is WorldBook=>r.kind==='worldBook'&&r.id===source.bookId&&!r.deletedAt):undefined;
  if(mode==='move'&&sourceBook?.historyForSessionId)throw Error('历史记忆世界书为只读系统书，不允许移出条目（可选择复制）。');
  const targetBook=records.find((r):r is WorldBook=>r.kind==='worldBook'&&r.id===targetBookId&&!r.deletedAt);
  if(!targetBook)throw Error('目标世界书不存在或已删除。');
  if(targetBook.historyForSessionId)throw Error('历史记忆世界书为只读系统书，不允许移入或复制条目。');
  if(mode==='move'&&source.bookId===targetBookId)throw Error('该条目已位于目标世界书中。');
  const scopedSessionId=targetBook.binding==='session'?targetBook.targetId:undefined;
  if(mode==='move'){
   const next:WorldEntry={
    ...source,
    bookId:targetBookId,
    ...(scopedSessionId?{sessionId:scopedSessionId}:{sessionId:undefined}),
   };
   savedId=next.id;
   return [next];
  }
  const copy:WorldEntry={
   ...stamp('worldEntry'),
   kind:'worldEntry',
   bookId:targetBookId,
   ...(scopedSessionId?{sessionId:scopedSessionId}:{}),
   title:source.title,
   content:source.content,
   category:source.category,
   enabled:source.enabled,
   mode:source.mode,
   keywords:source.keywords?[...source.keywords]:undefined,
   ...(source.secondaryKeywords?.length?{secondaryKeywords:[...source.secondaryKeywords],selectiveLogic:source.selectiveLogic??0}:{}),
   ...(source.scanDepth!==undefined?{scanDepth:source.scanDepth}:{}),
   ...(source.group?{group:source.group}:{}),
   placement:source.placement,
   ...(source.depth!==undefined?{depth:source.depth,depthRole:source.depthRole}:{}),
   priority:source.priority,
   ...(source.importWarning!==undefined?{importWarning:source.importWarning}:{}),
   ...(source.simpleRulesConfirmed!==undefined?{simpleRulesConfirmed:source.simpleRulesConfirmed}:{}),
   ...(source.retrievalKeywords?.length?{retrievalKeywords:[...source.retrievalKeywords]}:{}),
   ...(source.sourceData!==undefined?{sourceData:structuredClone(source.sourceData)}:{}),
  };
  savedId=copy.id;
  return [copy];
 });
 const committed=(await repository.list()).find((r):r is WorldEntry=>r.kind==='worldEntry'&&r.id===savedId);
 if(!committed)throw Error('词条写入未生效，请刷新后重试。');
 return committed;
}
