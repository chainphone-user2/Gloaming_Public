import {appendLog} from './app-log';
import {embeddingIdentity,embeddingBatchSize,embedTexts,rerankTexts} from './retrieval-connection';
import {chunkText} from './chunking';
import {fallbackSha256} from './chunk-transfer';
import {indexSources} from './index-sources';
import type {Repository} from '../data/repository';
export interface RagConfig {enabled:boolean;rerank:boolean;embedUrl:string;rerankUrl:string;model:string;topK:number;embedFormat?:'ollama'|'openai';rerankModel?:string;embedRevision?:string}
export const defaultRag:RagConfig={enabled:false,rerank:true,embedUrl:'/local-models/embed',rerankUrl:'/local-models/rerank',model:'bge-m3:latest',topK:4};
export interface IndexSource {id:string;text:string;scope:string;keywords?:string[];sourceId?:string;chunk?:number;sourceRevision?:string}
export interface VectorItem extends IndexSource {vector:number[]}
export interface VectorIndex {model:string;embedUrl:string;items:VectorItem[];builtAt:string;embeddingIdentity?:string}
export interface VectorIndexDraft extends VectorIndex {version:1;updatedAt:string}
export interface VectorIndexDraftSummary extends Omit<VectorIndexDraft,'items'> {items:{id:string;signature:string;dimensions:number}[]}
export const vectorSourceSignature=(source:IndexSource)=>fallbackSha256(new TextEncoder().encode(JSON.stringify([source.id,source.scope,source.text,source.keywords??[]])).buffer as ArrayBuffer);
export interface IndexBuildProgress {total:number;completed:number;reused:number;generated:number;saved:number;phase:'building'|'complete'|'stopped';requests:number}
const validVector=(v:unknown):v is number[]=>Array.isArray(v)&&v.length>0&&v.every(n=>typeof n==='number'&&Number.isFinite(n));
export const DEFAULT_INDEX_REQUEST_BUDGET=50;
export interface IndexBuildOptions {maxRequests?:number;expectedPreview?:string;replaceIncompatibleIndex?:boolean}
export interface IndexBuildPreview {total:number;reused:number;missing:number;estimatedRequests:number;maxRequests:number;requestsThisRun:number;signature:string;replacesModel:boolean}
export class IndexBudgetReached extends Error {constructor(limit:number){super('已达到本次 '+limit+' 次请求预算；已保存进度保留，再次预览后可继续。');this.name='IndexBudgetReached';}}
function requestBudget(options:IndexBuildOptions){const limit=options.maxRequests??DEFAULT_INDEX_REQUEST_BUDGET;if(!Number.isSafeInteger(limit)||limit<1||limit>3000)throw Error('单次请求预算须为1—3000的整数。');return limit;}
async function prepareIndexBuild(repository:Repository,config:RagConfig,sources:IndexSource[],onlySourceIds:string[]|undefined,options:IndexBuildOptions){
 const maxRequests=requestBudget(options);
 const managed=sources.every(source=>source.sourceRevision!==undefined),snapshot=sourceFingerprint(indexSources(await repository.list()));
 if(managed&&sourceFingerprint(sources)!==snapshot)throw Error('索引来源已变化，请刷新后重试。');
 const [configState,indexState,draftState]=await Promise.all([repository.settingState<RagConfig>('ragConfig'),repository.settingState<VectorIndex>('vectorIndex'),repository.indexProgressState<VectorIndexDraft>()]);
 if(configState.value&&embeddingIdentity(configState.value)!==embeddingIdentity(config))throw Error('检索模型或接口已变化，请刷新后重试。');
 const fullSources=expandIndexSources(sources),all=new Map(fullSources.map(s=>[s.id,s]));
 sources=onlySourceIds?fullSources.filter(s=>onlySourceIds.includes(s.sourceId??s.id)):fullSources;
 if(sources.length>3000)throw Error('一次最多索引3000段，请缩小资料范围。');
 const old=indexState.value,oldMatches=!!old&&matchesEmbedding(old,config);
 if(onlySourceIds&&old&&!oldMatches&&!options.replaceIncompatibleIndex)throw Error('模型或接口已变化，请在本地索引与重排中预览所选范围，再确认建立当前模型索引；兼容的已保存进度可复用。');
 const draft=draftState.value?.version===1&&matchesEmbedding(draftState.value,config)?draftState.value:undefined;
 const cache=new Map<string,VectorItem>(),savedDraft=new Map<string,VectorItem>();let dimension:number|undefined;
 const accept=(item:VectorItem)=>{const current=all.get(item.id);if(!current||!sameSource(item,current)||!validVector(item.vector)||dimension!==undefined&&item.vector.length!==dimension)return;dimension??=item.vector.length;return {...current,vector:item.vector,sourceSignature:vectorSourceSignature(current)};};
 if(oldMatches)for(const row of old!.items){const item=accept(row);if(item&&!cache.has(item.id))cache.set(item.id,item);}
 for(const row of draft?.items??[]){const item=accept(row);if(item){cache.set(item.id,item);savedDraft.set(item.id,item);}}
 const missingSources=sources.filter(s=>!cache.has(s.id));
 const reused=sources.length-missingSources.length;
 const batchSize=embeddingBatchSize(config);
 const estimatedRequests=Math.ceil(missingSources.length/batchSize);
 const signature=fallbackSha256(new TextEncoder().encode(JSON.stringify([snapshot,sourceFingerprint(sources),embeddingIdentity(config),configState.revision,indexState.revision,draftState.revision,maxRequests,!!options.replaceIncompatibleIndex])).buffer as ArrayBuffer);
 const preview:IndexBuildPreview={total:sources.length,reused,missing:missingSources.length,estimatedRequests,maxRequests,requestsThisRun:Math.min(maxRequests,estimatedRequests),signature,replacesModel:!!old&&!oldMatches};
 return {sources,all,old,oldMatches,cache,savedDraft,dimension,configState,indexState,draftState,snapshot,preview};
}
/** Read-only: never requests embeddings or mutates saved progress. */
export async function previewIndexBuild(repository:Repository,config:RagConfig,sources:IndexSource[],onlySourceIds?:string[],options:IndexBuildOptions={}):Promise<IndexBuildPreview>{return (await prepareIndexBuild(repository,config,sources,onlySourceIds,options)).preview;}
export async function buildIndex(repository:Repository,config:RagConfig,sources:IndexSource[],signal?:AbortSignal,onlySourceIds?:string[],onProgress?:(progress:IndexBuildProgress)=>void,options:IndexBuildOptions={}){
 const frame=await prepareIndexBuild(repository,config,sources,onlySourceIds,options);
 if(options.expectedPreview&&options.expectedPreview!==frame.preview.signature)throw Error('资料、模型或索引进度已变化，请重新预览请求量后再建立。');
 const {all,old,oldMatches,cache,savedDraft,configState,indexState,draftState,snapshot}=frame;let {dimension}=frame;sources=frame.sources;
 appendLog({level:'info',event:'index.start',message:'开始建立或继续索引',meta:{model:config.model,sources:sources.length,selected:onlySourceIds?.length,maxRequests:frame.preview.maxRequests}});
 let requests=0;
 const beforeRequest=()=>{signal?.throwIfAborted();if(requests>=frame.preview.maxRequests)throw new IndexBudgetReached(frame.preview.maxRequests);requests++;};
 let draftRevision=draftState.revision,generated=0;const reused=frame.preview.reused;
 const report=(phase:IndexBuildProgress['phase'])=>onProgress?.({total:sources.length,completed:sources.filter(s=>cache.has(s.id)).length,reused,generated,saved:sources.filter(s=>cache.has(s.id)).length,phase,requests});
 const guards=()=>[{key:'vectorIndex',revision:indexState.revision},{key:'ragConfig',revision:configState.revision},{key:'vectorIndexDraft',revision:draftRevision}];
 const saveVectors=async(rows:{source:IndexSource;vector:number[]}[])=>{
  const next=new Map(savedDraft),items=[];let nextDimension=dimension;
  for(const {source,vector} of rows){if(!validVector(vector)||nextDimension!==undefined&&vector.length!==nextDimension)throw Error('向量维度与已保存进度不一致；旧索引和已保存进度保留。');nextDimension??=vector.length;const item={...source,vector,sourceSignature:vectorSourceSignature(source)};next.set(source.id,item);items.push(item);}
  const at=new Date().toISOString(),value:VectorIndexDraft={version:1,model:config.model,embedUrl:config.embedUrl,embeddingIdentity:embeddingIdentity(config),items:[...next.values()],builtAt:at,updatedAt:at};
  draftRevision=await repository.saveIndexProgress(value,guards(),items);dimension=nextDimension;
  for(const item of items){savedDraft.set(item.id,item);cache.set(item.id,item);}generated+=items.length;report('building');
 };
 report('building');
 try{
  const pending=sources.filter(s=>!cache.has(s.id)),batchSize=embeddingBatchSize(config);
  for(let offset=0;offset<pending.length;offset+=batchSize){
   if(signal?.aborted)throw Error('索引已停止；已保存进度保留，下次可继续。');
   const missing=pending.slice(offset,offset+batchSize);
   if(missing.length)await embedTexts(repository,config,missing.map(indexText),signal,undefined,(vector,i)=>saveVectors([{source:missing[i],vector}]),vectors=>saveVectors(vectors.map((vector,i)=>({source:missing[i],vector}))),beforeRequest);
  }
  if(signal?.aborted)throw Error('索引已停止；已保存进度保留，下次可继续。');
  const targetIds=new Set(sources.map(s=>s.id)),items:VectorItem[]=onlySourceIds&&oldMatches?old!.items.filter(item=>{const current=all.get(item.id);return !targetIds.has(item.id)&&!!current&&sameSource(item,current)&&validVector(item.vector)&&item.vector.length===dimension;}):[];
  for(const source of sources){const item=cache.get(source.id);if(!item)throw Error('索引仍有未完成分块，已保存进度保留。');items.push({...source,vector:item.vector});}
  const index:VectorIndex={model:config.model,embedUrl:config.embedUrl,items,builtAt:new Date().toISOString(),embeddingIdentity:embeddingIdentity(config)};
  const published=new Map(index.items.map(item=>[item.id,item])),remaining=[...savedDraft.values()].filter(item=>!published.has(item.id));
  await repository.publishVectorIndex(index,remaining.length?{version:1,model:config.model,embedUrl:config.embedUrl,embeddingIdentity:embeddingIdentity(config),items:remaining,builtAt:index.builtAt,updatedAt:index.builtAt}:undefined,guards(),records=>{if(sourceFingerprint(indexSources(records))!==snapshot)throw Error('索引构建期间资料已变化；旧索引和已保存进度保留，请重新继续。');},signal);
  report('complete');appendLog({level:'success',event:'index.complete',message:'索引保存完成',meta:{model:config.model,items:items.length,reused,generated,requests}});return index;
 }catch(error){report('stopped');appendLog({level:'warn',event:'index.paused',message:'索引未完成；已保存进度可继续',meta:{total:sources.length,saved:sources.filter(s=>cache.has(s.id)).length,reused,generated}});if(signal?.aborted)throw Error('索引已停止；已保存进度保留，下次可继续。');throw error;}
}
export function cosine(a:number[],b:number[]){if(a.length!==b.length)return -1;let product=0,aa=0,bb=0;for(let i=0;i<a.length;i++){product+=a[i]*b[i];aa+=a[i]**2;bb+=b[i]**2;}return product/(Math.sqrt(aa*bb)||1);}
export async function retrieve(repository:Repository,config:RagConfig,query:string,eligible:IndexSource[],signal?:AbortSignal){
 const warnings:string[]=[];if(!config.enabled||!query.trim())return {items:[] as IndexSource[],warnings};
 try{const index=await repository.setting<VectorIndex>('vectorIndex');if(!index||!matchesEmbedding(index,config))throw Error('请先建立当前模型的索引');eligible=expandIndexSources(eligible);const allowed=index.items.filter(item=>eligible.some(s=>s.id===item.id&&s.scope===item.scope&&s.text===item.text&&JSON.stringify(s.keywords??[])===JSON.stringify(item.keywords??[])));if(!allowed.length)return {items:[],warnings:['当前资料未索引或已修改，请重建索引。']};
 const vector=(await embedTexts(repository,config,[query],signal))[0];if(!Array.isArray(vector))throw Error('查询向量无效');let candidates=allowed.map(item=>({item,score:cosine(vector,item.vector)+((item.keywords??[]).some(k=>k.trim()&&query.toLowerCase().includes(k.trim().toLowerCase()))?0.5:0)})).filter(c=>c.score>=0).sort((a,b)=>b.score-a.score).slice(0,Math.max(config.topK*3,10));
 if(config.rerank&&candidates.length){try{const rows=await rerankTexts(repository,config,query,candidates.map(candidate=>indexText(candidate.item)),signal);if(!Array.isArray(rows)||rows.some((r:any)=>!Number.isInteger(r.index)||r.index<0||r.index>=candidates.length||!Number.isFinite(r.relevance_score)))throw Error('重排返回格式无效');candidates=rows.map((r:any)=>({item:candidates[r.index].item,score:r.relevance_score})).sort((a,b)=>b.score-a.score);}catch{warnings.push('重排不可用，使用向量相似度结果。');}}
 appendLog({level:'success',event:'retrieval.complete',message:'语义检索完成',meta:{query,results:candidates.slice(0,config.topK),warnings}});return {items:candidates.slice(0,config.topK).map(c=>c.item),warnings};}catch(e){appendLog({level:'warn',event:'retrieval.failed',message:String(e)});return {items:[],warnings:['语义检索不可用，保留固定/关键词与文字记忆。'+(e instanceof Error?e.message:'')]};}
}
export function indexText(source:IndexSource){return source.text+(source.keywords?.length?"\n检索提示词："+source.keywords.join("、"):"");}
export function expandIndexSources(sources:IndexSource[]):IndexSource[]{return sources.flatMap(source=>{if(source.chunk!==undefined)return [source];const chunks=chunkText(source.text);return chunks.length===1?[source]:chunks.map((text,index)=>({...source,id:source.id+"#chunk:"+index,sourceId:source.sourceId??source.id,chunk:index,text}));});}
export function sameSource(left:IndexSource,right:IndexSource){return left.id===right.id&&left.scope===right.scope&&left.text===right.text&&JSON.stringify(left.keywords??[])===JSON.stringify(right.keywords??[]);}
function sourceFingerprint(sources:IndexSource[]){return JSON.stringify(sources.map(source=>[source.id,source.scope,source.text,source.keywords??[],source.sourceId,source.chunk,source.sourceRevision]).sort((left,right)=>String(left[0]).localeCompare(String(right[0]))));}
export function matchesEmbedding(index:Pick<VectorIndex,'embeddingIdentity'|'model'|'embedUrl'>,config:RagConfig){return index.embeddingIdentity?index.embeddingIdentity===embeddingIdentity(config):index.model===config.model&&index.embedUrl===config.embedUrl&&(config.embedFormat??'ollama')==='ollama'&&!config.embedRevision;}
