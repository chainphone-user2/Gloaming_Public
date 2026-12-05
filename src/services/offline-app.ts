export interface OfflineState {ready:boolean;message:string;online:boolean;update:boolean;version?:string;installable:boolean;persisted?:boolean;usage?:number;quota?:number}
interface InstallPrompt extends Event {prompt:()=>Promise<void>;userChoice:Promise<{outcome:string}>}
let state:OfflineState={ready:false,message:'正在准备离线启动…',online:typeof navigator==='undefined'?true:navigator.onLine,update:false,installable:false};
let registration:ServiceWorkerRegistration|undefined,prompt:InstallPrompt|undefined;
const listeners=new Set<()=>void>();
export const offlineState=()=>state;
export function onOfflineChange(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};}
function update(value:Partial<OfflineState>){state={...state,...value};for(const listener of listeners)listener();}
async function checkCache(){const worker=navigator.serviceWorker.controller;if(!worker)return;const channel=new MessageChannel();await new Promise<void>(resolve=>{const timer=setTimeout(()=>{channel.port1.close();resolve();},4000);channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();update({ready:event.data.ready===true,version:event.data.version,message:event.data.ready?'离线启动已就绪':'离线文件不完整，请联网后修复离线缓存'});resolve();};worker.postMessage({type:'OFFLINE_STATUS'},[channel.port2]);});}
export async function storageInfo(){try{const estimate=await navigator.storage?.estimate();update({persisted:await navigator.storage?.persisted?.(),usage:estimate?.usage,quota:estimate?.quota});}catch{update({message:'浏览器无法提供存储状态，请保留文件备份'});}}
export async function requestPersistentStorage(){try{const granted=await navigator.storage?.persist?.();await storageInfo();update({message:granted?'已获持久存储保护，仍请定期导出备份':'浏览器未授予持久存储保护；本机保存仍可使用，请定期备份'});}catch{update({message:'无法请求持久存储保护，请定期备份'});}}
export async function installOfflineApp(){if(!prompt){update({message:'请使用 Chrome 菜单中的“安装应用”或“添加到主屏幕”'});return;}const event=prompt;prompt=undefined;update({installable:false});await event.prompt();await event.userChoice;}
export async function checkOfflineUpdate(){try{await registration?.update();await checkCache();if(registration?.waiting)update({update:true});}catch{update({message:state.ready?'当前离线版本可用；无法连接电脑检查更新':'未能连接服务准备离线文件'});}}
export async function repairOfflineCache(){const worker=navigator.serviceWorker?.controller;if(!worker){update({message:'请先在可信 HTTPS 的生产页面完成离线准备'});return;}const channel=new MessageChannel();update({message:'正在修复离线文件…'});const timer=setTimeout(()=>{channel.port1.close();update({message:'修复超时，请检查电脑服务；现有缓存和本机资料保留'});},30000);channel.port1.onmessage=()=>{clearTimeout(timer);channel.port1.close();void checkCache();};worker.postMessage({type:'REPAIR_OFFLINE_CACHE'},[channel.port2]);}
export function startOfflineApp(){
 window.addEventListener('online',()=>{update({online:true});void checkCache();});window.addEventListener('offline',()=>update({online:false}));
 window.addEventListener('beforeinstallprompt',event=>{event.preventDefault();prompt=event as InstallPrompt;update({installable:true});});
 window.addEventListener('appinstalled',()=>{prompt=undefined;update({installable:false});});
 const production=(import.meta as ImportMeta&{env?:{PROD?:boolean}}).env?.PROD;
 if(!production){update({message:'开发模式不启用离线缓存；请使用构建后的手机服务'});return;}
 if(!window.isSecureContext||!('serviceWorker' in navigator)){update({message:'离线启动需要受信任的 HTTPS 和支持 Service Worker 的浏览器'});return;}
 navigator.serviceWorker.addEventListener('controllerchange',()=>void checkCache());
 void (async()=>{await checkCache();const value=await navigator.serviceWorker.register(new URL('sw.js',document.baseURI),{scope:'./',updateViaCache:'none'});registration=value;const watch=()=>{const worker=value.installing;if(worker)worker.addEventListener('statechange',()=>{if(worker.state==='installed'&&value.waiting)update({update:true});if(worker.state==='redundant'&&!state.ready)update({message:'离线文件准备失败，请联网后重试'});});};watch();value.addEventListener('updatefound',watch);if(value.waiting)update({update:true});await navigator.serviceWorker.ready;await checkCache();await storageInfo();})().catch(()=>update({message:state.ready?'离线启动已就绪；暂时无法连接电脑检查更新':'离线启动准备失败，请检查 HTTPS 证书和网络'}));
}
