import {WaveDeliveryError,readWaveDelivery} from './auxiliary/wave';
import type {NativeDeliveryReceipt} from '../core/preset-adapters';
import type {GenerationParameters} from '../core/generation-parameters';
import {modelServiceError,type RequestDiagnostic} from './model-diagnostics';
import {newId} from '../core/id';
import {describeThinkingConfig,geminiAdaptations,providerPayload} from './provider-payload';
import {resolveProxyUrl} from './endpoints';
export type ProviderKind='openai'|'gemini';
export interface ModelConfig extends GenerationParameters {waveDelivery?:boolean;apiMode?:'chat'|'text';completionTemplates?:import('../core/completion-templates').CompletionTemplates;completionFrame?:import('../core/completion-templates').CompletionFrame;kind:ProviderKind;baseUrl:string;model:string;stream?:boolean;temperature?:number;topP?:number;maxTokens?:number;contextTokens?:number;geminiTransport?:'workbench'|'direct'}
export interface ChatTurn {role:'system'|'user'|'assistant';text:string;messageId?:string;speakerName?:string;speakerCharacterId?:string;id?:string;origin?:'preset';presetBlock?:string;completionParts?:{slot?:string;text:string}[];cacheBreakpoint?:'static'|'history'}
export const defaultConfig:ModelConfig={kind:'openai',baseUrl:'https://api.openai.com/v1',model:''};
export function effectiveOutputLimit(config:ModelConfig){return config.maxTokens??(config.contextTokens?2048:undefined);}
export class GenerationInterrupted extends Error {constructor(message:string,readonly text:string,readonly reason:string,readonly nativeDelivery?:NativeDeliveryReceipt){super(message);this.name='GenerationInterrupted';}}
function checkFinish(reason:string|undefined,text:string){if(!reason||['stop','STOP'].includes(reason))return;if(['length','MAX_TOKENS'].includes(reason))throw new GenerationInterrupted('达到输出上限，回复未完成，可继续或重新生成。',text,'length');throw new GenerationInterrupted('模型提前结束或拦截了回复（'+reason+'），已返回内容将保留。',text,reason);}
export function normalizeBase(config:ModelConfig):string {
 const url=new URL(config.baseUrl.trim());
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.search||url.hash)throw Error('请填写不含令牌或参数的 HTTP/HTTPS 接口地址。');
 return url.href.replace(/\/$/,'');
}
export function providerBase(config:ModelConfig,development=(import.meta as ImportMeta&{env?:{DEV?:boolean}}).env?.DEV??false){const base=normalizeBase(config),url=new URL(base);const browserRuntime=typeof window!=='undefined';return config.geminiTransport!=='direct'&&(development||browserRuntime)&&config.kind==='gemini'&&url.origin==='https://generativelanguage.googleapis.com'?resolveProxyUrl('/official-gemini'+url.pathname):base;}
export const DEFAULT_503_RETRY_DELAYS_MS=[1500,3000,6000];
function sleepWithAbort(ms:number,signal?:AbortSignal|null):Promise<void>{
 if(signal?.aborted)return Promise.reject(Error('请求已停止或超时。'));
 return new Promise((resolve,reject)=>{
  const onAbort=()=>{clearTimeout(timer);reject(Error('请求已停止或超时。'));};
  const timer=setTimeout(()=>{signal?.removeEventListener('abort',onAbort);resolve();},ms);
  signal?.addEventListener('abort',onAbort,{once:true});
 });
}
function retryAfterMs(response:Response,fallbackMs:number):number{
 const raw=response.headers.get('retry-after')?.trim();
 if(!raw)return fallbackMs;
 const sec=Number(raw);
 if(Number.isFinite(sec)&&sec>0)return Math.min(30000,Math.round(sec*1000));
 return fallbackMs;
}
async function fetchWith503Retry(url:string,init:RequestInit,diagnostic?:RequestDiagnostic,onStatus?:(message:string)=>void,retryDelaysMs:readonly number[]=DEFAULT_503_RETRY_DELAYS_MS):Promise<Response>{
 for(let attempt=0;;attempt++){
  let response:Response;
  try{response=await fetch(url,init);}catch{
   if(init.signal?.aborted)throw Error('请求已停止或超时；未自动重试。');
   throw Error('无法连接模型服务，请检查网络、地址及跨来源访问限制。');
  }
  if(response.status!==503||attempt>=retryDelaysMs.length)return response;
  await response.text().catch(()=>{});
  const waitMs=retryAfterMs(response,retryDelaysMs[attempt]);
  const waitSec=Math.max(0.1,Math.round(waitMs/100)/10);
  const statusMsg=`模型服务繁忙（HTTP 503），${waitSec} 秒后自动第 ${attempt+1}/${retryDelaysMs.length} 次重试…`;
  appendLog({level:'warn',event:'model.retry.503',model:diagnostic?.model,message:statusMsg,meta:{...diagnostic,attempt:attempt+1,maxRetries:retryDelaysMs.length,waitMs}});
  onStatus?.(statusMsg);
  await sleepWithAbort(waitMs,init.signal);
 }
}
async function request(url:string,init:RequestInit,diagnostic?:RequestDiagnostic,retry503?:{onStatus?:(message:string)=>void;retryDelaysMs?:readonly number[]}):Promise<any>{
 const response=retry503?await fetchWith503Retry(url,init,diagnostic,retry503.onStatus,retry503.retryDelaysMs):await (async()=>{try{return await fetch(url,init);}catch{if(init.signal?.aborted)throw Error('请求已停止或超时；未自动重试。');throw Error('无法连接模型服务，请检查网络、地址及跨来源访问限制。');}})();
 if(!response.ok)throw await modelServiceError(response,diagnostic);
 try{return await response.json();}catch{throw Error('服务返回内容无法识别，请检查是否填写了正确的 API 地址。');}
}
export async function listModels(config:ModelConfig,key:string,signal:AbortSignal):Promise<string[]>{
 if(typeof navigator!=='undefined'&&navigator.onLine===false)throw Error('当前无网络，可继续查看和编辑本机资料；联网后再连接模型。');
 registerLogSecret(key);const base=providerBase(config),gemini=config.kind==='gemini';
 const data=await request(base+'/models',{headers:gemini?{'x-goog-api-key':key}:{Authorization:'Bearer '+key},signal},{requestId:newId(),provider:config.kind,model:config.model,operation:'models',route:new URL(config.baseUrl).origin+'/models'});
 const models=gemini?data.models?.filter((m:any)=>m.supportedGenerationMethods?.includes('generateContent')).map((m:any)=>String(m.name).replace(/^models\//,'')):data.data?.map((m:any)=>m.id);
 if(!Array.isArray(models))throw Error('未获取到模型列表，可以手动填写模型名称。');return models.filter((m:unknown):m is string=>typeof m==='string').sort();
}
import {appendLog,registerLogSecret} from './app-log';
export async function generate(config:ModelConfig,key:string,system:string,turns:ChatTurn[],signal:AbortSignal,onText?:(text:string)=>void,onDelivery?:(receipt:NativeDeliveryReceipt)=>void,onStatus?:(message:string)=>void,retryDelaysMs:readonly number[]=DEFAULT_503_RETRY_DELAYS_MS):Promise<string>{
 if(typeof navigator!=='undefined'&&navigator.onLine===false)throw Error('当前无网络，可继续查看和编辑本机资料；联网后再生成回复。');
 if(!key.trim())throw Error('请先填写并保存 API Key。');if(!config.model.trim())throw Error('请先选择或填写模型名称。');
 registerLogSecret(key);
 const base=providerBase(config),gemini=config.kind==='gemini',textMode=config.apiMode==='text';
 const streaming=config.stream!==false&&!!onText&&!config.waveDelivery;
 const endpoint=gemini?`${base}/models/${encodeURIComponent(config.model.replace(/^models\//,''))}:${streaming?'streamGenerateContent?alt=sse':'generateContent'}`:base+(textMode?'/completions':'/chat/completions');
 const requestId=newId(),payload=providerPayload(config,system,turns,streaming,effectiveOutputLimit(config)),body=JSON.stringify(payload);
 const diagnostic:RequestDiagnostic={requestId,provider:config.kind,model:config.model,operation:streaming?'streamGenerateContent':'generateContent',streaming,route:new URL(normalizeBase(config)).origin+(gemini?'/models/[model]:'+ (streaming?'streamGenerateContent':'generateContent'):textMode?'/completions':'/chat/completions'),inputTurns:turns.length,contents:'contents' in payload?payload.contents?.map(turn=>({role:turn.role,parts:turn.parts.length,characters:turn.parts.reduce((sum,part)=>sum+part.text.length,0)})):'messages' in payload?payload.messages?.map(turn=>({role:turn.role,parts:Array.isArray(turn.content)?turn.content.length:1,characters:typeof turn.content==='string'?turn.content.length:Array.isArray(turn.content)?turn.content.reduce((sum,part)=>sum+part.text.length,0):0})):[{role:'text',parts:1,characters:payload.prompt?.length??0}],systemCharacters:'contents' in payload?payload.systemInstruction?.parts[0].text.length??0:system.length,parameters:'contents' in payload?payload.generationConfig:{temperature:config.temperature,topP:config.topP,maxTokens:effectiveOutputLimit(config)},adaptations:gemini?geminiAdaptations(turns,config.model):[],bodyBytes:new TextEncoder().encode(body).length};
 const thinking=describeThinkingConfig(config);
 appendLog({level:'info',event:'model.request',message:'模型请求已组装，开始发送',model:config.model,meta:{...diagnostic,...(thinking?{thinking}:{})}});
 const init:RequestInit={
  method:'POST',headers:{'Content-Type':'application/json',...(gemini?{'x-goog-api-key':key}:{Authorization:'Bearer '+key})},signal,
  body
 };
 if(streaming)return readStream(endpoint,init,gemini,onText!,diagnostic,textMode,onStatus,retryDelaysMs,thinking);
 const data=await request(endpoint,init,diagnostic,{onStatus,retryDelaysMs});
 const thoughtsTokenCount=gemini?data?.usageMetadata?.thoughtsTokenCount:data?.usage?.completion_tokens_details?.reasoning_tokens;
 if(thinking||thoughtsTokenCount!==undefined)appendLog({level:'info',event:'model.response',message:'模型响应完成',model:config.model,meta:{requestId,provider:config.kind,...(thinking?{thinking}:{}),...(thoughtsTokenCount!==undefined?{thoughtsTokenCount}:{})}});
 let delivery:ReturnType<typeof readWaveDelivery>|undefined;if(config.waveDelivery){try{delivery=readWaveDelivery(data,config.kind);if(delivery.rawArguments)onDelivery?.({version:1,rawArguments:delivery.rawArguments,status:'complete'});if(delivery.fallback)appendLog({level:'info',event:'model.delivery.fallback',message:'后端未使用正文容器，按普通正文保留',model:config.model});}catch(e){if(e instanceof WaveDeliveryError)throw new GenerationInterrupted(e.message,'','tool-arguments',{version:1,rawArguments:e.rawArguments,status:'partial'});throw e;}}
 const text=config.waveDelivery?delivery?.text:gemini?data.candidates?.[0]?.content?.parts?.filter((p:any)=>!p.thought).map((p:any)=>p.text??'').join(''):textMode?data.choices?.[0]?.text:data.choices?.[0]?.message?.content;
 const reason=gemini?data.candidates?.[0]?.finishReason??data.promptFeedback?.blockReason:data.choices?.[0]?.finish_reason;checkFinish(config.waveDelivery&&!delivery?.fallback&&['tool_calls','function_call'].includes(reason)?'stop':reason,typeof text==='string'?text:'');if(typeof text!=='string'||!text.trim())throw Error('模型没有返回正文，可能被服务拦截或达到限制；原消息已保留。');return text;
}

async function readStream(url:string,init:RequestInit,gemini:boolean,onText:(text:string)=>void,diagnostic:RequestDiagnostic,textMode=false,onStatus?:(message:string)=>void,retryDelaysMs:readonly number[]=DEFAULT_503_RETRY_DELAYS_MS,thinking?:string):Promise<string>{
 const response=await fetchWith503Retry(url,init,diagnostic,onStatus,retryDelaysMs);
 if(!response.ok)throw await modelServiceError(response,diagnostic);
 if(!response.body)throw Error('服务未返回可读取的内容。');
 if(!response.headers.get('content-type')?.includes('text/event-stream'))throw Error('服务未返回逐字回复格式，请在模型连接中关闭逐字显示后重试。');
 const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='',text='',finished=false,finishReason:string|undefined,thoughtsTokenCount:number|undefined;
 function event(block:string){
  const data=block.split('\n').filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
  if(!data)return;if(data==='[DONE]'){finished=true;return;}
  let chunk:any;try{chunk=JSON.parse(data);}catch{throw Error('逐字回复格式异常，已接收文字会保留。');}
  if(chunk.error){appendLog({level:'error',event:'model.stream.error',message:'模型在生成中返回错误',meta:{...diagnostic,error:chunk.error}});throw Error('模型服务在生成中返回错误，请查看 model.stream.error，未自动重试。');}
  const usageTokens=gemini?chunk?.usageMetadata?.thoughtsTokenCount:chunk?.usage?.completion_tokens_details?.reasoning_tokens;
  if(typeof usageTokens==='number')thoughtsTokenCount=usageTokens;
  const candidate=chunk.candidates?.[0];
  const delta=gemini?candidate?.content?.parts?.filter((p:any)=>!p.thought).map((p:any)=>p.text??'').join(''):textMode?chunk.choices?.[0]?.text:chunk.choices?.[0]?.delta?.content;
  if(typeof delta==='string'){text+=delta;onText(text);}
  const reason=gemini?candidate?.finishReason??chunk.promptFeedback?.blockReason:chunk.choices?.[0]?.finish_reason;if(reason){finished=true;finishReason=reason;}
 }
 try{while(true){const r=await reader.read();buffer+=decoder.decode(r.value,{stream:!r.done});buffer=buffer.replace(/\r\n/g,'\n');let index:number;while((index=buffer.indexOf('\n\n'))>=0){event(buffer.slice(0,index));buffer=buffer.slice(index+2);}if(r.done){if(buffer.trim())event(buffer);break;}}}catch(e){if(thinking||thoughtsTokenCount!==undefined)appendLog({level:'warn',event:'model.response',message:'流式响应异常结束',model:diagnostic.model,meta:{requestId:diagnostic.requestId,provider:diagnostic.provider,...(thinking?{thinking}:{}),...(thoughtsTokenCount!==undefined?{thoughtsTokenCount}:{}),...(finishReason?{finishReason}:{}),textCharacters:text.length}});if(init.signal?.aborted)throw Error('请求已停止或超时，已接收文字会保留。');throw e;}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
 if(thinking||thoughtsTokenCount!==undefined)appendLog({level:finished&&text.trim()?'info':'warn',event:'model.response',message:finished&&text.trim()?'模型响应完成':'流式响应中断或为空',model:diagnostic.model,meta:{requestId:diagnostic.requestId,provider:diagnostic.provider,...(thinking?{thinking}:{}),...(thoughtsTokenCount!==undefined?{thoughtsTokenCount}:{}),...(finishReason?{finishReason}:{}),textCharacters:text.length}});
 if(!finished)throw new GenerationInterrupted('连接提前结束，已接收文字会保留。',text,'connection');checkFinish(finishReason,text);
 if(!text.trim())throw Error('模型没有返回正文。');
 return text;
}
