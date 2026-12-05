import {registerLogSecret} from './app-log';
import {resolveProxyUrl} from './endpoints';
import type {Repository} from '../data/repository';
import type {RagConfig} from './rag';
export function embeddingIdentity(config:RagConfig){return JSON.stringify([config.embedUrl,config.model,config.embedFormat??'ollama',config.embedRevision??'']);}
export function validateRetrievalConfig(config:RagConfig):RagConfig{
 for(const address of [config.embedUrl,config.rerankUrl]){
  if(address.startsWith('/')&&!address.startsWith('//')){if(address.includes('?')||address.includes('#'))throw Error('接口地址不能包含参数或令牌');continue;}
  const url=new URL(address);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error('请填写不含参数、账号或令牌的HTTP/HTTPS接口地址');
 }
 if(!config.model.trim()||!['ollama','openai'].includes(config.embedFormat??'ollama')||!Number.isInteger(config.topK)||config.topK<1||config.topK>12)throw Error('检索模型配置无效');
 return {enabled:!!config.enabled,rerank:!!config.rerank,embedUrl:config.embedUrl.trim(),rerankUrl:config.rerankUrl.trim(),model:config.model.trim(),topK:config.topK,embedFormat:config.embedFormat??'ollama',rerankModel:config.rerankModel?.trim(),embedRevision:config.embedRevision};
}
export async function modelPost(repository:Repository,purpose:'embedding'|'rerank',url:string,body:unknown,signal?:AbortSignal,keyOverride?:string){
 const savedKey=await repository.setting<string>('retrievalKey:'+purpose,true),endpoint=await repository.setting<string>('retrievalEndpoint:'+purpose,true);const key=keyOverride??(endpoint===url?savedKey??'':'');
 const targetUrl=url.startsWith('/local-models/')?resolveProxyUrl(url):url;
 const timeoutMs=url.startsWith('/local-models/')?2500:20000;
 registerLogSecret(key);const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),timeoutMs),stop=()=>controller.abort();
 signal?.addEventListener('abort',stop,{once:true});
 try{
  if(signal?.aborted)throw Error('已停止');
  const response=await fetch(targetUrl,{method:'POST',headers:{'Content-Type':'application/json',...(key.trim()?{Authorization:'Bearer '+key.trim()}:{})},body:JSON.stringify(body),signal:controller.signal});
  if(!response.ok)throw Error((purpose==='embedding'?'Embedding':'Rerank')+' HTTP '+response.status+'，请检查地址、授权和模型配置');
  return await response.json();
 }catch(error){if(controller.signal.aborted)throw Error('模型请求已停止或超时');if(error instanceof TypeError)throw Error('无法连接模型服务，请检查网络、CORS及手机是否误用了localhost');throw error;}
 finally{clearTimeout(timeout);signal?.removeEventListener('abort',stop);}
}
function validateVectors(value:unknown,count:number):number[][]{
 if(!Array.isArray(value)||value.length!==count||value.some(v=>!Array.isArray(v)||!v.length||v.some(n=>!Number.isFinite(n)))||value.some(v=>v.length!==value[0].length))throw Error('向量返回格式或维度无效');
 return value;
}
function openAiVectors(data:any,count:number):number[][]{
 if(!Array.isArray(data?.data)||data.data.length!==count||data.data.some((row:any)=>!row||typeof row!=='object'))throw Error('向量返回格式或维度无效');
 const rows=[...data.data];
 // One text and one vector have an unambiguous mapping even when index is omitted.
 if(count===1&&rows[0].index==null)rows[0]={...rows[0],index:0};
 if(rows.some(row=>!Number.isInteger(row.index)||row.index<0||row.index>=count))throw Error('向量返回序号无效');
 if(new Set(rows.map(row=>row.index)).size!==count)throw Error('向量返回序号重复');
 return validateVectors(rows.sort((a,b)=>a.index-b.index).map(row=>row.embedding),count);
}
function googleEmbeddingEndpoint(config:RagConfig){
 if(config.embedFormat!=='openai')return false;
 try{const url=new URL(config.embedUrl);return url.protocol==='https:'&&url.hostname==='generativelanguage.googleapis.com'&&url.pathname.replace(/\/+$/,'')==='/v1beta/openai/embeddings';}catch{return false;}
}
/** buildIndex submits at most eight chunks per group; Google requires scalar requests. */
export const embeddingBatchSize=(config:RagConfig)=>googleEmbeddingEndpoint(config)?1:8;
export async function embedTexts(repository:Repository,config:RagConfig,input:string[],signal?:AbortSignal,key?:string,onVector?:(vector:number[],index:number)=>Promise<void>|void,onBatch?:(vectors:number[][])=>Promise<void>|void,beforeRequest?:()=>void):Promise<number[][]>{
 signal?.throwIfAborted();if(!input.length)return [];
 if(googleEmbeddingEndpoint(config)){
  // Google can omit indices, and Embedding 2 native multi-input semantics aggregate.
  // Scalar requests preserve per-source identity without trusting batch array order.
  const vectors:number[][]=[];
  for(const text of input){signal?.throwIfAborted();beforeRequest?.();const data=await modelPost(repository,'embedding',config.embedUrl,{model:config.model,input:text},signal,key),vector=openAiVectors(data,1)[0];if(vectors.length&&vector.length!==vectors[0].length)throw Error('向量返回格式或维度无效');vectors.push(vector);await onVector?.(vector,vectors.length-1);}
  return validateVectors(vectors,input.length);
 }
 beforeRequest?.();const data=await modelPost(repository,'embedding',config.embedUrl,{model:config.model,input},signal,key);
 const vectors=config.embedFormat==='openai'?openAiVectors(data,input.length):validateVectors(data?.embeddings,input.length);
 if(onBatch)await onBatch(vectors);else for(let i=0;i<vectors.length;i++)await onVector?.(vectors[i],i);
 return vectors;
}
export async function rerankTexts(repository:Repository,config:RagConfig,query:string,documents:string[],signal?:AbortSignal,key?:string){
 const data=await modelPost(repository,'rerank',config.rerankUrl,{...(config.rerankModel?{model:config.rerankModel}:{}),query,documents,top_n:config.topK},signal,key),rows=data.results??data.data;
 if(!Array.isArray(rows)||!rows.length||rows.some(row=>!Number.isInteger(row.index)||row.index<0||row.index>=documents.length||!Number.isFinite(row.relevance_score))||new Set(rows.map(row=>row.index)).size!==rows.length)throw Error('重排返回格式无效');
 return rows as {index:number;relevance_score:number}[];
}
