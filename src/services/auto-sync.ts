import {newId} from '../core/id';
import {LegacyArcSyncError} from './arc/compatibility';
import type {Repository} from '../data/repository';
import {buildSyncPackage,parseSyncPackage} from './sync';
import type {ExchangeResult} from './auto-sync-types';
import {registerLogSecret,appendLog} from './app-log';
import {deviceTokenStorageKey,isSyncTargetAllowed,readDeviceToken,readSyncBaseUrl,resolveSyncUrl} from './endpoints';
import {SyncDependencyError} from './sync-dependencies';
import {CLOUD_SYNC_MODE_KEY,readSyncTransportMode} from './cloud-sync';
import {cloudSyncRuntime} from './cloud-sync-runtime';
export const deviceTokenKey='narrative-workbench.deviceToken';
export const autoEnabledKey='narrative-workbench.autoSyncEnabled';
export class SyncHttpError extends Error {constructor(public status:number,message:string){super(message);}}
export async function syncRound(repository:Repository,token:string,fetcher=fetch,signal?:AbortSignal,syncBaseUrl?:string){
 signal?.throwIfAborted();registerLogSecret(token);
 const exchangeUrl=resolveSyncUrl('/api/sync/exchange',syncBaseUrl);
 const sourceDeviceId=await repository.deviceId(),snapshot=await repository.autoSyncSnapshot();
 const pending=snapshot.changes.filter(change=>change.deviceId===sourceDeviceId&&(change.sequence??0)>snapshot.checkpoint.sent).sort((a,b)=>(a.sequence??0)-(b.sequence??0));
 const batch:typeof pending=[];let bytes=0;
 for(const change of pending){const size=new TextEncoder().encode(JSON.stringify(change)).length;if(size>20*1024*1024)throw Error('单条资料超过20MB，请使用大资料迁移');if(batch.length&&(batch.length>=200||bytes+size>1024*1024))break;batch.push(change);bytes+=size;}
 const pkg=buildSyncPackage(sourceDeviceId,batch,snapshot.checkpoint.sent);
 const response=await fetcher(exchangeUrl,{method:'POST',headers:{'Content-Type':'application/json','X-Device-Token':token},body:JSON.stringify({deviceId:sourceDeviceId,serverId:snapshot.checkpoint.serverId,after:snapshot.checkpoint.cursor,package:pkg}),signal});
 const raw=await response.json();if(!response.ok)throw new SyncHttpError(response.status,raw.error??'自动同步失败');
 const data=raw as ExchangeResult;
 if(typeof data.serverId!=='string'||!data.serverId||snapshot.checkpoint.serverId&&data.serverId!==snapshot.checkpoint.serverId||!Number.isSafeInteger(data.accepted)||data.accepted<pkg.toSequence||!Number.isSafeInteger(data.cursor)||data.cursor<snapshot.checkpoint.cursor||!Array.isArray(data.events))throw Error('同步响应身份或游标无效');
 let cursor=snapshot.checkpoint.cursor;
 for(const event of data.events){if(event.sequence!==++cursor||!event.change||event.change.record.id!==event.change.entityId||event.change.record.revision!==event.change.revision)throw Error('同步响应记录或顺序无效');parseSyncPackage({format:'narrative-workbench-sync',version:1,sourceDeviceId:event.sourceDeviceId,createdAt:new Date().toISOString(),scope:{parts:[]},fromSequence:event.change.sequence-1,toSequence:event.change.sequence,changes:[event.change]});}
 if(cursor!==data.cursor)throw Error('同步响应末尾游标不一致');
 const moreOutgoing=pending.length>batch.length;
 await repository.commitAutoSync(snapshot,{serverId:data.serverId,sent:data.accepted,cursor:moreOutgoing?snapshot.checkpoint.cursor:data.cursor},moreOutgoing?[]:data.events,signal,moreOutgoing||data.hasMore);
 if(!moreOutgoing&&!data.hasMore&&data.accepted>100){
  await repository.pruneAckedChanges(data.accepted,100).catch(()=>{});
 }
 return {sent:batch.length,received:moreOutgoing?0:data.events.length,conflicts:moreOutgoing?0:data.events.filter(event=>event.conflict).length,pending:pending.length-batch.length,more:moreOutgoing||data.hasMore};
}

export async function withAutoSyncLease(repository:Repository,work:()=>Promise<void>,signal?:AbortSignal){
 const key='autoSyncBrowserLease',token=newId(),state=await repository.settingState<{token:string;expires:number}>(key);
 if(state.value&&state.value.expires>Date.now())return false;
 try{await repository.setSettingIfUnchanged(key,{token,expires:Date.now()+60000},[{key,revision:state.revision}],()=>{},signal);}catch(error){const current=await repository.settingState<{token:string;expires:number}>(key);if(current.value?.token!==token&&current.value&&current.value.expires>Date.now())return false;throw error;}
 try{signal?.throwIfAborted();await work();return true;}finally{const current=await repository.settingState<{token:string;expires:number}>(key);if(current.value?.token===token)await repository.setSettingIfUnchanged(key,{token,expires:0},[{key,revision:current.revision}],()=>{}).catch(()=>{});}
}

export interface AutoStatus {enabled:boolean;running:boolean;message:string;lastSuccess?:string;pending?:number;conflicts?:number;nextRetry?:string}
export class AutoSyncEngine {
 private timer:ReturnType<typeof setTimeout>|undefined;
 private abort:AbortController|undefined;
 private disposed=false;
 private failures=0;
 private listeners=new Set<()=>void>();
 private unsubscribe:()=>void;
 private state:AutoStatus={enabled:false,running:false,message:'自动同步已关闭'};
 constructor(private repository:Repository,private pause:()=>boolean=()=>false){this.state.enabled=localStorage.getItem(autoEnabledKey)==='true';this.unsubscribe=repository.onChange(()=>{this.schedule(1500);});void repository.setting<{at:string}>('autoSyncLastResult').then(value=>{if(value&&!this.disposed)this.update({lastSuccess:value.at});});window.addEventListener('online',this.wake);document.addEventListener('visibilitychange',this.wake);window.addEventListener('storage',this.settings);window.addEventListener('auto-sync-settings',this.settings);this.schedule(0);}
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 status=()=>this.state;
 private update(value:Partial<AutoStatus>){this.state={...this.state,...value};for(const listener of this.listeners)listener();}
 private settings=(event?:Event)=>{if(event instanceof StorageEvent&&event.key!==null&&![autoEnabledKey,deviceTokenKey,deviceTokenStorageKey(),CLOUD_SYNC_MODE_KEY].includes(event.key))return;const enabled=localStorage.getItem(autoEnabledKey)==='true';this.abort?.abort();if(readSyncTransportMode()==='cloud'){clearTimeout(this.timer);this.update({enabled,message:'当前为云端同步模式，局域网自动同步已暂停',nextRetry:undefined});return;}this.update({enabled,message:enabled?'等待同步':'自动同步已关闭',nextRetry:undefined});this.failures=0;this.schedule(0);};
 private wake=()=>{if(document.visibilityState==='visible'&&readSyncTransportMode()!=='cloud')this.schedule(0);};
 private schedule(ms:number){clearTimeout(this.timer);if(!this.disposed&&readSyncTransportMode()!=='cloud')this.timer=setTimeout(()=>void this.run(),ms);}
 setEnabled(enabled:boolean){localStorage.setItem(autoEnabledKey,String(enabled));window.dispatchEvent(new Event('auto-sync-settings'));}
 now=()=>{if(readSyncTransportMode()!=='cloud')this.schedule(0);};
 private async run(){
  if(this.disposed||!this.state.enabled||this.state.running)return;
  if(readSyncTransportMode()==='cloud'){this.update({message:'当前为云端同步模式，局域网自动同步已暂停'});return;}
  if(document.visibilityState!=='visible'||!navigator.onLine||this.pause()){this.update({message:!navigator.onLine?'离线，资料已保存在本机':'等待前台空闲后同步'});this.schedule(10000);return;}
  const pinnedSyncBaseUrl=readSyncBaseUrl();
  if(!isSyncTargetAllowed(pinnedSyncBaseUrl,location)){this.update({message:'自动同步需要通过 HTTPS 同步地址或内网私有地址打开'});return;}
  const token=readDeviceToken(pinnedSyncBaseUrl);if(!token){this.update({message:'请先配对当前同步服务器'});return;}
  this.abort=new AbortController();const abort=this.abort,timeout=setTimeout(()=>abort.abort(),30000);let delay=10000;
  this.update({running:true,message:'正在同步…',nextRetry:undefined});
  try{const work=async()=>{const value=await syncRound(this.repository,token,fetch,abort.signal,pinnedSyncBaseUrl);if(abort.signal.aborted)return;this.failures=0;delay=value.more?100:10000;this.update({message:`同步完成：发送${value.sent}条，接收${value.received}条，冲突覆盖${value.conflicts}条`,lastSuccess:new Date().toISOString(),pending:value.pending,conflicts:value.conflicts});if(value.sent||value.received)appendLog({level:'success',event:'sync.auto.complete',message:'自动同步完成',meta:value});};if(navigator.locks){await navigator.locks.request('narrative-workbench.auto-sync',{ifAvailable:true},async lock=>{if(lock)await work();else this.update({message:'另一窗口正在同步'});});}else if(!await withAutoSyncLease(this.repository,work,abort.signal))this.update({message:'另一窗口正在同步'});}
  catch(error){if(!this.state.enabled||this.disposed)return;this.failures++;delay=Math.min(60000,1000*2**Math.min(this.failures,6));const message=error instanceof Error?error.message:'自动同步失败';this.update({message:message+'；资料保留，稍后重试',nextRetry:new Date(Date.now()+delay).toISOString()});appendLog({level:'error',event:'sync.auto.failed',message});if(error instanceof LegacyArcSyncError){this.setEnabled(false);this.update({message:message+'；自动同步已暂停，双方资料保留。'});}else if(error instanceof SyncDependencyError){this.setEnabled(false);this.update({message:message+'；自动同步已暂停，请查看关联冲突并处理'});}else if(error instanceof SyncHttpError&&[401,403,409,426].includes(error.status)){this.setEnabled(false);this.update({message:message+'；自动同步已暂停，请检查配对或服务身份'});}}
  finally{clearTimeout(timeout);this.abort=undefined;this.update({running:false});if(!this.disposed&&this.state.enabled)this.schedule(delay);}
 }
 dispose(){this.disposed=true;this.abort?.abort();this.unsubscribe();clearTimeout(this.timer);window.removeEventListener('online',this.wake);window.removeEventListener('storage',this.settings);window.removeEventListener('auto-sync-settings',this.settings);document.removeEventListener('visibilitychange',this.wake);}
}
export let autoSyncEngine:AutoSyncEngine|undefined;
export function startAutoSync(repository:Repository,pause:()=>boolean){cloudSyncRuntime.attach(repository);const engine=new AutoSyncEngine(repository,pause);autoSyncEngine=engine;window.dispatchEvent(new Event('auto-sync-ready'));return()=>{engine.dispose();cloudSyncRuntime.dispose();if(autoSyncEngine===engine)autoSyncEngine=undefined;};}
