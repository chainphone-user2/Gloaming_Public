import {mkdir,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {randomUUID,randomInt,createHash,timingSafeEqual} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {parseSyncPackage,type SyncChange} from '../src/services/sync';

interface Device {id:string;name:string;expires:number;revoked?:boolean;deviceId?:string}
export interface SyncEvent {sequence:number;sourceDeviceId:string;change:SyncChange;conflict:boolean}
interface State {version:1;serverId:string;devices:Record<string,Device>;accepted:Record<string,number>;events:SyncEvent[]}
class HttpError extends Error {constructor(public status:number,message:string){super(message);}}
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const equal=(a:string,b:string)=>timingSafeEqual(Buffer.from(hash(a)),Buffer.from(hash(b)));
export async function atomicJson(path:string,value:unknown){await mkdir(dirname(path),{recursive:true});const temporary=path+'.'+randomUUID()+'.tmp';try{await writeFile(temporary,JSON.stringify(value),{flag:'wx',mode:0o600});await rename(temporary,path);}finally{await rm(temporary,{force:true}).catch(()=>{});}}

export function privateLanAddress(address:string){const ip=address.replace(/^::ffff:/,'').replace(/^\[|\]$/g,'');const parts=ip.split('.').map(Number);return /^(fc|fd)[0-9a-f:]+$/i.test(ip)||parts.length===4&&parts.every(n=>Number.isInteger(n)&&n>=0&&n<=255)&&(parts[0]===10||parts[0]===192&&parts[1]===168||parts[0]===172&&parts[1]>=16&&parts[1]<=31);}
export function lanHttpSyncAllowed(remote:string,host:string){return process.env.MOBILE_ALLOW_LAN_HTTP_SYNC==='true'&&privateLanAddress(remote)&&privateLanAddress(host);}

// One runtime owns this store. All authorization checks and writes share this queue.
export class DeviceSync {
 private state:State={version:1,serverId:randomUUID(),devices:{},accepted:{},events:[]};
 private queue:Promise<unknown>=Promise.resolve();
 private ready:Promise<void>;
 private codes=new Map<string,number>();
 private attempts=new Map<string,{until:number;count:number}>();
 constructor(private path:string,private legacyPath?:string,private persist=atomicJson){this.ready=this.load();void this.ready.catch(()=>{});}
 private async load(){try{const value=JSON.parse(await readFile(this.path,'utf8'));if(value.version!==1||typeof value.serverId!=='string'||!value.devices||!value.accepted||!Array.isArray(value.events))throw Error('同步存储格式损坏，请从备份恢复');this.state=value;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
   if(this.legacyPath){try{const old=JSON.parse(await readFile(this.legacyPath,'utf8'));for(const [token,item] of Object.entries(old) as [string,{expires:number}][])if(Number.isFinite(item.expires))this.state.devices[hash(token)]={id:randomUUID(),name:'旧配对设备',expires:item.expires};}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}}
 }}
 private serial<T>(action:()=>Promise<T>):Promise<T>{const operation=this.queue.catch(()=>{}).then(async()=>{await this.ready;return action();});this.queue=operation;return operation;}
 private admin(req:IncomingMessage){const secret=process.env.MOBILE_PAIRING_SECRET,provided=req.headers['x-pairing-admin'];return !!secret&&typeof provided==='string'&&equal(secret,provided);}
 private localAdmin(req:IncomingMessage,url:URL){return ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'')&&['127.0.0.1','localhost','[::1]'].includes(url.hostname)&&req.headers['x-workbench-local']==='pair'&&typeof req.headers.origin==='string'&&['http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin);}
 private device(req:IncomingMessage){const token=req.headers['x-device-token'];const key=typeof token==='string'?hash(token):'',device=this.state.devices[key];if(!device||device.revoked||device.expires<=Date.now())throw new HttpError(401,'设备未配对、已撤销或令牌已过期');return {key,device};}
 private async commit(next:State){await this.persist(this.path,next);this.state=next;}
 async handle(req:IncomingMessage,res:ServerResponse,url:URL,read:()=>Promise<string>){
  if(!url.pathname.startsWith('/api/pairing/')&&!url.pathname.startsWith('/api/sync/'))return false;
  const send=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  try{
   const local=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress??'');
   if(!(req.socket as {encrypted?:boolean}).encrypted&&!local&&!lanHttpSyncAllowed(req.socket.remoteAddress??'',url.hostname))throw new HttpError(426,'设备配对和自动同步需要 HTTPS');
   // Read slow bodies before joining the queue: revocation queued during a slow upload wins.
   const body=req.method==='POST'?JSON.parse((await read())||'{}'):{};
   const result=await this.serial(async()=>{
    const now=Date.now(),route=url.pathname;
    if((route==='/api/pairing/start'||route==='/api/pairing/local-start')&&req.method==='POST'){
     const localStart=route==='/api/pairing/local-start';
     if(localStart&&(!local||!['127.0.0.1','localhost','[::1]'].includes(url.hostname)||req.headers['x-workbench-local']!=='pair'||!req.headers.origin||!['http://'+req.headers.host,'https://'+req.headers.host].includes(req.headers.origin)))throw new HttpError(403,'本机快捷配对仅允许电脑通过 localhost 同源页面操作');
     if(!localStart&&!this.admin(req))throw new HttpError(403,'需要可信设备授权才能生成配对码');
     for(const [code,expires] of this.codes)if(expires<=now)this.codes.delete(code);
     if(this.codes.size>=3)throw new HttpError(429,'配对请求过多，请稍后再试');
     let code:string;do{code=String(randomInt(100000,1000000));}while(this.codes.has(code));const expires=now+300000;this.codes.set(code,expires);return {status:201,value:{code,expires}};
    }
    if(route==='/api/pairing/claim'&&req.method==='POST'){
     const ip=req.socket.remoteAddress??'',attempt=this.attempts.get(ip);const counter=attempt&&attempt.until>now?attempt:{until:now+60000,count:0};counter.count++;this.attempts.set(ip,counter);if(counter.count>10)throw new HttpError(429,'配对尝试过多，请一分钟后再试');
     const code=String(body.code??''),expires=this.codes.get(code);if(!/^\d{6}$/.test(code)||!expires||expires<=now)throw new HttpError(404,'配对码无效或已过期');
     const token=randomUUID()+randomUUID(),device:Device={id:randomUUID(),name:String(body.name??'未命名设备').slice(0,80),expires:now+30*86400000,deviceId:typeof body.deviceId==='string'&&body.deviceId.length>0?body.deviceId:undefined};
     const next=structuredClone(this.state);next.devices[hash(token)]=device;await this.commit(next);this.codes.delete(code);return {status:201,value:{token,...device,serverId:this.state.serverId}};
    }
    if(route==='/api/pairing/devices'&&['GET','POST'].includes(req.method??'')){
     if(!this.admin(req)&&!this.localAdmin(req,url))throw new HttpError(403,'仅允许电脑本机管理设备');return {status:200,value:{devices:Object.values(this.state.devices).map(device=>({...device,active:!device.revoked&&device.expires>now}))}};
    }
    if(route==='/api/pairing/revoke'&&req.method==='POST'){
     const self=body.scope==='self'||body.id===undefined;
     const own=self||!(this.admin(req)||this.localAdmin(req,url))?this.device(req).device.id:undefined;
     const id=self?own!:String(body.id);if(own&&id!==own)throw new HttpError(403,'只能撤销本机');
     const next=structuredClone(this.state),entry=Object.values(next.devices).find(device=>device.id===id);if(!entry)throw new HttpError(404,'设备不存在');entry.revoked=true;await this.commit(next);return {status:200,value:{revoked:true}};
    }
    const {key,device}=this.device(req);
    if(route==='/api/pairing/status'&&req.method==='GET')return {status:200,value:{paired:true,...device,serverId:this.state.serverId}};
    if(route==='/api/sync/exchange'&&req.method==='POST'){
     if(typeof body.deviceId!=='string'||!body.deviceId||body.deviceId.length>200||['__proto__','constructor','prototype'].includes(body.deviceId))throw new HttpError(400,'设备身份无效');
     if(device.deviceId&&device.deviceId!==body.deviceId)throw new HttpError(403,'令牌与来源设备不匹配');
     if(body.serverId&&body.serverId!==this.state.serverId)throw new HttpError(409,'同步服务身份已变化，请重新配对');
     if(!Number.isSafeInteger(body.after)||body.after<0||body.after>this.state.events.length)throw new HttpError(409,'同步游标无效，请检查服务端备份');
     let pkg:ReturnType<typeof parseSyncPackage>;try{pkg=parseSyncPackage(body.package);}catch{throw new HttpError(400,'同步包格式无效');}if(pkg.sourceDeviceId!==body.deviceId)throw new HttpError(403,'同步包来源不匹配');
     const next=structuredClone(this.state);next.devices[key].deviceId=body.deviceId;
     let accepted=next.accepted[body.deviceId]??0;if(pkg.fromSequence>accepted)throw new HttpError(409,'发送游标存在缺口');
     const latest=new Map(next.events.map(event=>[event.change.entityId,event.change.record]));
     for(const change of pkg.changes){
      if(change.sequence<=accepted)continue;
      if(change.record.id!==change.entityId||change.record.revision!==change.revision||change.record.parentRevision!==change.parentRevision||!!change.record.deletedAt!==(change.operation==='delete'))throw new HttpError(400,'同步记录身份或删除状态不一致');
      const previous=latest.get(change.entityId),conflict=!!previous&&previous.revision!==change.parentRevision&&previous.revision!==change.revision;
      next.events.push({sequence:next.events.length+1,sourceDeviceId:body.deviceId,change,conflict});latest.set(change.entityId,change.record);accepted=change.sequence;
     }
     next.accepted[body.deviceId]=accepted;
     if(JSON.stringify(next)!==JSON.stringify(this.state))await this.commit(next);
     const events:SyncEvent[]=[];let bytes=0;for(const event of this.state.events.slice(body.after)){const size=Buffer.byteLength(JSON.stringify(event));if(events.length&&(events.length>=200||bytes+size>1024*1024))break;events.push(event);bytes+=size;}
     const cursor=events.at(-1)?.sequence??body.after;return {status:200,value:{serverId:this.state.serverId,accepted,cursor,events,hasMore:cursor<this.state.events.length}};
    }
    throw new HttpError(404,'同步接口不存在');
   });send(result.status,result.value);
  }catch(error){send(error instanceof HttpError?error.status:503,{error:error instanceof HttpError?error.message:'同步存储不可用，本次未确认，请稍后重试'});}
  return true;
 }
}
