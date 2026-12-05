import type {MemorySearchSource} from './memory/ranking';
import {evidenceChecker} from './memory/evidence-access';
import {memorySearchText,collectMemorySearchSources,versionedMemoryIndexId} from './memory/search-sources';
import {hasValidCandidate} from './state-identity';
import {messageViews} from './message-views';
import {readableMemory} from './memory/frame';
import {historyEntryValid} from './history-book';
import {isArcCanonEntry,isFloorSummaryEntry,isRetrievedSummaryEntry} from './summary-entry-kinds';
import type {Message,RecordEntity,Session,Summary} from '../core/models';
import {activeSummaries} from './summary-valid';
import {sceneValid} from './continuity';
import type {IndexSource} from './rag';
export function indexSources(records:RecordEntity[],reader?:Session,currentViews?:MemorySearchSource[],checker=evidenceChecker(records)):IndexSource[]{
 if(checker.records!==records)throw Error('证据检查器不属于当前读帧');
 const views=reader&&currentViews?currentViews:records.filter((r):r is Session=>r.kind==='session'&&!!r.conversationType&&!r.deletedAt&&(!reader||r.id===reader.id)).flatMap(s=>collectMemorySearchSources(records,s,undefined,undefined,checker).sources);
 const allMessages=records.filter((r):r is Message=>r.kind==='message'&&!r.deletedAt);
 const base=records.filter(r=>!r.deletedAt).flatMap((r):IndexSource[]=>{
 if(r.kind==='memory'&&views.some(s=>s.kind==='memory'&&s.id===r.id&&s.text===memorySearchText(r)))return [{sourceRevision:r.revision,id:r.id,text:memorySearchText(r),scope:'memory:'+r.ownerId,keywords:r.tags}];
 if(r.kind==='worldEntry'&&!isRetrievedSummaryEntry(r)){
  const ownerSession=r.historySessionId?records.find((s):s is Session=>s.kind==='session'&&s.id===r.historySessionId):undefined;
  const allowRetrievedDisabled=!!ownerSession?.conversationType&&(isFloorSummaryEntry(r)||isArcCanonEntry(r))&&r.mode!=='semantic';
  if((r.enabled||allowRetrievedDisabled)&&!r.importWarning&&(!r.bookId||records.some(book=>book.id===r.bookId&&book.kind==='worldBook'&&!book.deletedAt&&book.enabled))&&historyEntryValid(r,records,checker))return [{sourceRevision:r.revision,id:r.id,text:r.title+'\n'+r.content,scope:r.sessionId??'world',keywords:r.retrievalKeywords??r.keywords}];
  return [];
 }
 if(r.kind==='message'&&!r.contextExcluded&&!r.incomplete&&!r.replyDependencyInvalidated&&hasValidCandidate(r))return [{sourceRevision:r.revision,id:r.id,text:'['+(r.speakerName??r.role)+'] '+messageViews(r,records.find((s):s is import('../core/models').Session=>s.kind==='session'&&s.id===r.sessionId)).extraction,scope:r.sessionId,keywords:r.retrievalKeywords}];
 if(r.kind==='session'&&r.sceneState&&sceneValid(r.sceneState,allMessages))return [{sourceRevision:r.revision,id:'scene:'+r.id,sourceId:r.id,text:r.sceneState.text,scope:r.id,keywords:r.retrievalKeywords}];
 if(r.kind==='summary'&&!r.historyStored&&activeSummaries(records.filter((s):s is Summary=>s.kind==='summary'&&s.sessionId===r.sessionId),allMessages).some(s=>s.id===r.id))return [{sourceRevision:r.revision,id:r.id,text:r.text,scope:r.sessionId,keywords:r.retrievalKeywords}];return [];
 });

 for(const source of views){if(base.some(s=>s.id===source.id&&s.text===source.text&&JSON.stringify(s.keywords??[])===JSON.stringify(source.tags)))continue;const id=versionedMemoryIndexId(source);if(!base.some(s=>s.id===id))base.push({id,sourceId:source.id,sourceRevision:source.revision,text:source.text,scope:source.indexScope??source.scope,keywords:source.tags});}
 return base;
}
