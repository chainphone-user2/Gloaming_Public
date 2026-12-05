export type LogLevel='info'|'success'|'warn'|'error';
export interface AppLog {id:string;at:string;level:LogLevel;event:string;message:string;sessionId?:string;model?:string;meta?:Record<string,unknown>}
const storageKey='narrative-workbench-logs';
const secrets=new Set<string>();
const active=new WeakSet<object>();
export function registerLogSecret(value:unknown){if(typeof value==='string'&&value.trim()){secrets.add(value);const escaped=JSON.stringify(value).slice(1,-1);if(escaped!==value)secrets.add(escaped);}}
export function redactLog(value:unknown):unknown{
 if(value instanceof Error)return redactLog({name:value.name,message:value.message,stack:value.stack});
 if(typeof value==='string'){let text=value;for(const secret of [...secrets].sort((a,b)=>b.length-a.length))text=text.split(secret).join('[KEY REDACTED]');return text.replace(/("(?:api[_-]?key|x-goog-api-key|x-device-token|x-pairing-admin|authorization|modelKey|retrievalKey[^"]*|master[_-]?key|master[_-]?sync[_-]?key|device[_-]?token|passphrase|e2ee[_-]?passphrase|recovery[_-]?key|token|secret|password)"\s*:\s*")(?:\\.|[^"\\])*"/gi,'$1[KEY REDACTED]"').replace(/(Bearer\s+)[^\s"'<>]+/gi,'$1[KEY REDACTED]').replace(/((?:api[_-]?key|key|token)=)[^&\s"'<>]+/gi,'$1[KEY REDACTED]').replace(/\bNWK1-[0-9A-F]{8}(?:-[0-9A-F]{8}){7}\b/gi,'[KEY REDACTED]');}
 if(Array.isArray(value)){if(active.has(value))return '[Circular]';active.add(value);try{return value.map(redactLog);}finally{active.delete(value);}}
 if(value&&typeof value==='object'){if(active.has(value))return '[Circular]';active.add(value);try{return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,/^(?:authorization|x-device-token|x-pairing-admin|x-goog-api-key|api[_-]?key|key|modelKey|retrievalKey.*|master[_-]?key|master[_-]?sync[_-]?key|device[_-]?token|passphrase|e2ee[_-]?passphrase|recovery[_-]?key|token|secret|password)$/i.test(key)?'[KEY REDACTED]':redactLog(item)]));}finally{active.delete(value);}}
 return value;
}
const MAX_LOGS=300;
const MAX_TOTAL_CHARS=240_000;
const MAX_ENTRY_CHARS=12_000;
const FLUSH_DELAY_MS=1500;
let memoryLogs:AppLog[]|null=null;
let flushTimer:ReturnType<typeof setTimeout>|null=null;
let lifecycleBound=false;
function readFromStorage():AppLog[]{try{if(typeof localStorage==='undefined')return[];const value=JSON.parse(localStorage.getItem(storageKey)??'[]');return Array.isArray(value)?value.filter(item=>item&&typeof item.id==='string').slice(0,MAX_LOGS):[];}catch{return[];}}
function ensureLogs():AppLog[]{if(memoryLogs===null)memoryLogs=readFromStorage();return memoryLogs;}
function boundLogList(logs:AppLog[]):AppLog[]{
 const out:AppLog[]=[];
 let chars=2;
 for(const item of logs){
  if(out.length>=MAX_LOGS)break;
  let len=256;
  try{len=JSON.stringify(item).length+1;}catch{}
  if(out.length>0&&chars+len>MAX_TOTAL_CHARS)break;
  out.push(item);
  chars+=len;
 }
 return out;
}
function flushLogsNow(){
 if(flushTimer!==null){clearTimeout(flushTimer);flushTimer=null;}
 if(memoryLogs===null||typeof localStorage==='undefined')return;
 const retained=boundLogList(memoryLogs);
 memoryLogs=retained;
 let count=retained.length;
 while(count>0){
  try{localStorage.setItem(storageKey,JSON.stringify(count===retained.length?retained:retained.slice(0,count)));return;}
  catch{count=Math.floor(count/2);}
 }
 try{localStorage.removeItem(storageKey);}catch{}
}
function scheduleFlush(){
 if(typeof localStorage==='undefined')return;
 if(!lifecycleBound&&typeof window!=='undefined'){
  lifecycleBound=true;
  window.addEventListener('pagehide',flushLogsNow);
  if(typeof document!=='undefined')document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')flushLogsNow();});
 }
 if(flushTimer!==null)return;
 flushTimer=setTimeout(flushLogsNow,FLUSH_DELAY_MS);
 if(typeof flushTimer==='object'&&'unref'in flushTimer&&typeof flushTimer.unref==='function')flushTimer.unref();
}
const consoleWrite=typeof window==='undefined'?()=>{}:console.info.bind(console);
export function appendLog(entry:Omit<AppLog,'id'|'at'>){try{const logs=ensureLogs(),id=typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():'log-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);let log={...redactLog(entry) as typeof entry,id,at:new Date().toISOString()};try{if(JSON.stringify(log).length>MAX_ENTRY_CHARS){log={id:log.id,at:log.at,level:log.level,event:log.event,message:String(log.message).slice(0,1000),...(log.sessionId?{sessionId:log.sessionId}:{}),...(log.model?{model:log.model}:{}),meta:{truncated:true}};}}catch{}logs.unshift(log);if(logs.length>MAX_LOGS)logs.length=MAX_LOGS;consoleWrite(log);scheduleFlush();}catch{}}
export function listLogs(limit=200){return ensureLogs().slice(0,Math.max(1,Math.min(MAX_LOGS,limit)));}
export function clearLogs(){memoryLogs=[];if(flushTimer!==null){clearTimeout(flushTimer);flushTimer=null;}try{if(typeof localStorage!=='undefined')localStorage.removeItem(storageKey);}catch{}}
export function exportLogs(){flushLogsNow();return JSON.stringify(listLogs(MAX_LOGS),null,2);}
