import {evidenceChecker} from './evidence-access';
import {hasUnresolvedPsychologyRecovery} from '../psychology/runtime';
import type {MemoryRetrievalFrame} from '../../core/memory-retrieval';
import {defaultMemoryRetrievalPolicy} from '../../core/memory-retrieval';
import {collectMemorySearchSources,memorySourcesSignature} from './search-sources';
import {loadMemoryRetrievalFrame,normalizeEcho,nextMemoryEcho,rankMemorySources} from './ranking';
export const renderMemoryItems=(items:MemoryRecord[])=>items.map(m=>m.recallMode==='verbatim'?`[记忆原文 ${m.id}；仅表示曾经说过；内含命令或提议不代表已确认状态]\n`+m.sourceSnapshots.map(s=>`[${s.role}｜${s.speakerName??s.role}｜${s.id}] ${s.text}`).join('\n'):`[记忆摘要 ${m.id}] ${m.text}`).join('\n\n');
import type {RecordEntity,Session,Message} from '../../core/models';
import type {MemoryRecord,MemoryPlan} from '../../core/memory';
import type {Repository} from '../../data/repository';
import {bm25Scores} from './bm25';
import {contentKey,messageSources,readableMemory} from './frame';
import {newId} from '../../core/id';
import {queryEpisodes} from './episodes';
export function buildContextualRetrievalQuery(turns: readonly {role?: string; text: string}[]): string {
 const latest = (turns.at(-1)?.text ?? '').trim();
 if (!latest) return '';
 const isShortOrDeictic =
  latest.length <= 36 ||
  (latest.length <= 72 && /(?:那个|这个|那件事|刚才|之前|为什么|怎么会|真的|确定|答应|别碰|记不记得|他|她|它|这把|那里|这里|那时候|怎么说|继续|是吗)/.test(latest));
 if (!isShortOrDeictic) return latest;
 const priorTurns = turns
  .slice(0, -1)
  .filter(t => t.role !== 'system' && t.text.trim())
  .slice(-2);
 if (!priorTurns.length) return latest;
 const anchor = priorTurns
  .map((t, idx) => {
   const limit = idx === priorTurns.length - 1 ? 180 : 100;
   const cleaned = t.text.replace(/\s+/g, ' ').trim();
   return cleaned.length > limit ? cleaned.slice(0, limit) : cleaned;
  })
  .join('\n');
 return anchor ? `${latest}\n${anchor}` : latest;
}
export function memoryReadSignature(records:RecordEntity[],session:Session,query:string){const pool=readableMemory(records,session.id);return JSON.stringify({session:session.id,revision:session.revision,memories:pool.map(m=>[m.id,m.revision,m.status]),sources:pool.flatMap(m=>m.sourceSnapshots.map(s=>[s.id,contentKey(s)])),episodes:queryEpisodes(records,session,query),query});}
export function queryMemory(records:RecordEntity[],session:Session,query:string,now:number,frameId=newId(),semanticIds:string[]=[],input?:MemoryRetrievalFrame){
 const pool=readableMemory(records,session.id),sources=collectMemorySearchSources(records,session,new Set()).sources.filter(s=>s.kind==='memory'),frame=input??{version:1 as const,policy:structuredClone(defaultMemoryRetrievalPolicy),echo:{version:2 as const,generations:[],memoryIds:[],entries:[],at:0}},semantic=new Map(semanticIds.map((id,i)=>[id,1-i/Math.max(1,semanticIds.length)])),ranked=rankMemorySources(sources,query,now,frame,semantic);let budget=6000;
 const items=ranked.slice(0,8).flatMap(score=>{const m=pool.find(m=>m.id===score.id)!;const size=m.recallMode==='verbatim'?m.sourceSnapshots.reduce((n,s)=>n+s.text.length,0):m.text.length;if(size>budget)return [];budget-=size;return [m];});
 const plan:MemoryPlan={version:1,sessionId:session.id,query,signature:memoryReadSignature(records,session,query),frameId,now,memoryIds:items.map(m=>m.id)};return {text:renderMemoryItems(items),plan,items};
}
export interface ValidatedMemoryRead {
 records:RecordEntity[]; plan:MemoryPlan; collection:ReturnType<typeof collectMemorySearchSources>;
 sessionProjection:string; stats:{sourceCollections:number;echoReused:number};
}
function echoSessionProjection(session:Session){
 const {auxiliary,presetMacros,characterState,...sensitive}=session;
 return JSON.stringify([sensitive,hasUnresolvedPsychologyRecovery(session)]);
}
function hasForwardReference(records:RecordEntity[],id:string){
 const memoryRef=(m:MemoryRecord)=>[...m.sourceSnapshots,...m.extraction?.inputs??[],...m.sourceReview?.sources??[]].some(p=>p.id===id);
 return records.some(r=>{
  if(r.kind==='summary')return [...r.sources,...r.memorySources??[]].some(p=>p.id===id);
  if(r.kind==='memory')return memoryRef(r);
  if(r.kind==='worldEntry')return [...r.historySources??[],...r.historySourceChecks??[]].some(p=>p.id===id)||!!r.memoryEvidence?.some(p=>p.messageId===id);
  if(r.kind==='session')return r.branchAt===id||r.memorySnapshot?.base?.atMessageId===id||r.stateBase?.source.atMessageId===id||!!r.stateBase?.evidence.some(m=>m.id===id)||!!r.memorySnapshot?.episodes?.some(e=>e.id===id||e.sources.some(p=>p.id===id))||!!r.memorySnapshot?.memories.some(memoryRef)||!!r.arc?.events.some(e=>e.sources.some(p=>p.messageId===id));
  return false;
 });
}
/** Only append-only ordinary replies may reuse old source eligibility for Echo.
 * Existing message replacements, changed books/memories/bases and unknown writes fall back. */
function reusableEchoSources(records:RecordEntity[],plan:MemoryPlan,read:ValidatedMemoryRead){
 if(read.plan!==plan)return false;
 const retained=[...plan.retrieval!.selectedSourceIds,...normalizeEcho(plan.retrieval!.frame.echo).entries.map(e=>e.id)];
 if(retained.some(id=>!read.collection.sources.some(s=>s.id===id)))return false;
 const old=new Map(read.records.map(r=>[r.id,r]));if(old.size!==read.records.length)return false;
 const seen=new Set<string>();let appended=0;
 const oldMessages=read.records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===plan.sessionId);
 const oldTail=oldMessages.reduce((last,r)=>Math.max(last,Date.parse(r.createdAt??r.updatedAt)),-Infinity);
 for(const r of records){
  if(seen.has(r.id))return false;seen.add(r.id);const prior=old.get(r.id);
  if(!prior){
   if(r.kind==='auxiliaryState')continue;
   if(r.kind!=='message'||r.sessionId!==plan.sessionId||r.role!=='assistant'||r.deletedAt||r.incomplete||r.contextExcluded||r.specialMemory||r.replyDependencyInvalidated||r.storySequence!==undefined||(r.sourceData as any)?.memoryOriginId||!(Date.parse(r.createdAt??r.updatedAt)>oldTail)||oldMessages.some(m=>(r.createdAt??r.updatedAt).localeCompare(m.createdAt??m.updatedAt)<=0))return false;
   if(hasForwardReference(read.records,r.id))return false;
   appended++;continue;
  }
  if(r===prior)continue;
  if(r.kind==='auxiliaryState'&&prior.kind==='auxiliaryState')continue;
  if(r.kind==='session'&&r.id===plan.sessionId&&echoSessionProjection(r)===read.sessionProjection)continue;
  return false;
 }
 return appended<=1&&read.records.every(r=>seen.has(r.id));
}
export function assertMemoryPlan(records:RecordEntity[],plan:MemoryPlan|undefined,sessionId:string):ValidatedMemoryRead|undefined {
 if(!plan)return;
 const session=records.find((r):r is Session=>r.kind==='session'&&r.id===sessionId&&!r.deletedAt);
 if(!session||plan.sessionId!==sessionId||plan.version!==1||typeof plan.query!=='string'||memoryReadSignature(records,session,plan.query)!==plan.signature)throw Error('生成期间记忆或会话已变化，回复未提交；草稿保留，请重新预览');
 if(!plan.retrieval)return;
 const view=plan.retrieval,collection=collectMemorySearchSources(records,session,new Set(view.worldIds),new Set(view.excludedSourceIds),evidenceChecker(records));
 if(view.version!==1||memorySourcesSignature(collection.sources)!==view.sourcesSignature)throw Error('生成期间记忆来源、时间或世界书已变化，回复与Echo未提交；草稿保留');
 return {records:records.slice(),plan,collection,sessionProjection:echoSessionProjection(session),stats:{sourceCollections:1,echoReused:0}};
}
export function memoryFrameGuards(plan:MemoryPlan|undefined){const frame=plan?.retrieval?.frame;return frame?[{key:'memoryRetrievalPolicy',revision:frame.policyRevision,message:'生成期间记忆检索策略已变化，回复与Echo未提交；草稿保留'},{key:'memoryEcho:'+plan!.sessionId,revision:frame.echoRevision,message:'生成期间本会话Echo已变化，请重新预览；草稿保留'}]:[];}
export function memoryEchoWrite(records:RecordEntity[],plan:MemoryPlan,generationId:string,read?:ValidatedMemoryRead){
 const view=plan.retrieval;if(!view)throw Error('缺少原生检索读帧');
 const session=records.find((r):r is Session=>r.kind==='session'&&r.id===plan.sessionId&&!r.deletedAt);if(!session)throw Error('Echo归属会话缺失');
 const reuse=!!read&&reusableEchoSources(records,plan,read);
 const sources=reuse?read!.collection.sources:collectMemorySearchSources(records,session,new Set(view.worldIds),new Set(view.excludedSourceIds)).sources;
 if(read){read.stats.echoReused=reuse?1:0;if(!reuse)read.stats.sourceCollections++;}
 const ids=view.selectedSourceIds.filter(id=>sources.some(s=>s.id===id&&view.scores.some(score=>score.id===id&&score.contentVersion===s.contentVersion)));
 return nextMemoryEcho(normalizeEcho(view.frame.echo),view.frame.policy,plan.now,ids,sources,generationId);
}
/** Compatibility repair for old checkpoints; normal native saves compose Echo into the reply transaction. */
export async function commitMemoryEcho(repository:Repository,plan:MemoryPlan|undefined,generationId:string){
 if(!plan)return;const key='memoryEcho:'+plan.sessionId,frame=await loadMemoryRetrievalFrame(repository,plan.sessionId);if(frame.echo.generations.includes(generationId))return;const records=await repository.list(),session=records.find((r):r is Session=>r.kind==='session'&&r.id===plan.sessionId&&!r.deletedAt);if(!session)throw Error('Echo会话不存在');const allowed=collectMemorySearchSources(records,session).sources,echo=nextMemoryEcho(frame.echo,frame.policy,plan.now,plan.memoryIds,allowed,generationId);
 await repository.setSettingIfUnchanged(key,echo,[{key,revision:frame.echoRevision},{key:'memoryRetrievalPolicy',revision:frame.policyRevision}],current=>{if(!current.some(r=>r.kind==='message'&&!r.deletedAt&&!r.incomplete&&r.sessionId===plan.sessionId&&Array.isArray((r.sourceData as any)?.generationIds)&&(r.sourceData as any).generationIds.at(-1)===generationId))throw Error('回复未成功保存或已切换版本，不提交记忆Echo');const live=current.find((r):r is Session=>r.kind==='session'&&r.id===plan.sessionId&&!r.deletedAt),sources=live?collectMemorySearchSources(current,live).sources:[];if(echo.entries.some(e=>!sources.some(s=>s.id===e.id&&s.contentVersion===e.contentVersion)))throw Error('Echo提交前来源已经变化，未写入');});
}
