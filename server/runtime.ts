import {createServer,request as httpRequest, type Server as HttpServer} from 'node:http';
import {createServer as createHttpsServer} from 'node:https';
import {request as httpsRequest} from 'node:https';
import {readFile,stat,mkdir,writeFile,rm,readdir,rename} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {randomInt,randomUUID,createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {networkInterfaces} from 'node:os';
import {HttpsProxyAgent} from 'https-proxy-agent';
import {parseSnapshot} from '../src/services/snapshot';
import {parseSyncPackage} from '../src/services/sync';
import {DeviceSync} from './device-sync';

const limit=25*1024*1024,chunkLimit=5*1024*1024;
export function validateTlsConfiguration(certPath?:string,keyPath?:string){if(Boolean(certPath)!==Boolean(keyPath))throw Error('MOBILE_TLS_CERT 和 MOBILE_TLS_KEY 必须同时配置');return Boolean(certPath&&keyPath);}
async function writeChunkAtomically(directory:string,index:number,body:Buffer){const target=resolve(directory,`${index}.part`),temporary=resolve(directory,`${index}.${randomUUID()}.tmp`);try{await writeFile(temporary,body,{flag:'wx'});await rename(temporary,target);}catch(error){await rm(temporary,{force:true}).catch(()=>{});throw error;}}
export function createRuntime(root=resolve('dist'),tls?:{key:Buffer|string;cert:Buffer|string}):HttpServer{
 const allowedHosts=new Set(['localhost','127.0.0.1','[::1]',...Object.values(networkInterfaces()).flatMap(items=>items?.map(item=>item.address)??[])]);
 const packages=new Map<string,{body:string;expires:number}>(),chunkTransfers=new Map<string,{directory:string;manifest:any;expires:number;received:Set<number>;sizes:Map<number,number>;receivedBytes:number}>(),chunkLocks=new Map<string,Promise<void>>(),attempts=new Map<string,{count:number;expires:number}>();
 const transferRoot=resolve(process.env.MOBILE_TRANSFER_DIR??resolve('.transfer-tmp'));
 const creatingDirectories=new Set<string>();
 async function chunkLock<T>(key:string,action:()=>Promise<T>){const previous=chunkLocks.get(key)??Promise.resolve();let release=()=>{};const current=new Promise<void>(resolve=>release=resolve);chunkLocks.set(key,current);await previous;try{return await action();}finally{release();if(chunkLocks.get(key)===current)chunkLocks.delete(key);}}
 const devices=new DeviceSync(resolve(transferRoot,'device-sync.json'),resolve(transferRoot,'pairing-tokens.json'));
 const cleanupDisk=async()=>{try{await mkdir(transferRoot,{recursive:true});for(const entry of await readdir(transferRoot,{withFileTypes:true})){if(!entry.isDirectory())continue;const directory=resolve(transferRoot,entry.name);if(creatingDirectories.has(directory))continue;try{const manifest=JSON.parse(await readFile(resolve(directory,'manifest.json'),'utf8'));if(!Number.isFinite(Number(manifest.expiresAtMs))||Number(manifest.expiresAtMs)<=Date.now())await rm(directory,{recursive:true,force:true});}catch{await rm(directory,{recursive:true,force:true});}}}catch{}};
 const cleanupReady=cleanupDisk();
 const cleanupTimer=setInterval(()=>void cleanupDisk(),60_000);cleanupTimer.unref();
 const targets:Record<string,string>={'/local-models/embedding-models':'http://127.0.0.1:11434/api/tags','/local-models/rerank-models':'http://127.0.0.1:9931/v1/models','/local-models/embed':'http://127.0.0.1:11434/api/embed','/local-models/rerank':'http://127.0.0.1:9931/rerank'};
 const proxyAddress=process.env.HTTPS_PROXY??process.env.HTTP_PROXY;
 const handler=async(req:any,res:any)=>{
  const send=(status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  try{
   await cleanupReady;
   const host=req.headers.host??'',url=new URL(req.url??'/',`http://${host}`),origin=req.headers.origin;
   if(!allowedHosts.has(url.hostname)){send(403,{error:'请使用电脑局域网 IP 或 localhost 访问'});return;}
   // Public app navigation from the HTTP setup page is safe; data/API requests remain same-origin only.
   const appNavigation=(req.method==='GET'||req.method==='HEAD')&&(url.pathname==='/'||url.pathname==='/index.html')&&req.headers['sec-fetch-mode']==='navigate'&&req.headers['sec-fetch-dest']==='document';
   if(!appNavigation&&(origin&&origin!==`http://${host}`&&origin!==`https://${host}`||req.headers['sec-fetch-site']==='cross-site')){send(403,{error:'不接受跨站请求'});return;}
   const read=async()=>{let size=0;const chunks:Buffer[]=[];for await(const chunk of req){size+=chunk.length;if(size>limit)throw Error('资料超过25MB，请改用文件导出');chunks.push(chunk);}return Buffer.concat(chunks).toString('utf8');};
   if(await devices.handle(req,res,url,read))return;
   const now=Date.now();for(const [code,item] of packages)if(item.expires<=now)packages.delete(code);for(const [code,item] of chunkTransfers)if(item.expires<=now){chunkTransfers.delete(code);void rm(item.directory,{recursive:true,force:true});}for(const [ip,item] of attempts)if(item.expires<=now)attempts.delete(ip);
   if(url.pathname==='/api/transfer/chunks'&&req.method==='POST'){
    const manifest=JSON.parse(await read());
    if(manifest?.format!=='narrative-workbench-transfer-manifest'||manifest.version!==1||!Number.isInteger(manifest.chunkCount)||manifest.chunkCount<1||manifest.chunkCount>100000||!Number.isSafeInteger(manifest.totalBytes)||manifest.totalBytes<1){send(400,{error:'迁移 manifest 无效'});return;}
    await chunkLock('$create',async()=>{
     if(chunkTransfers.size>=3){send(429,{error:'大资料迁移任务过多：同时最多3个包。请继续已有任务，或在发送端明确放弃不再需要的暂存包后再生成。'});return;}
     const code=randomUUID().replaceAll('-',''),directory=resolve(transferRoot,code),expires=Date.now()+30*60*1000,storedManifest={...manifest,transferId:code,expiresAt:new Date(expires).toISOString(),expiresAtMs:expires};
     creatingDirectories.add(directory);
     try{await mkdir(directory,{recursive:true});await writeFile(resolve(directory,'manifest.json'),JSON.stringify(storedManifest));chunkTransfers.set(code,{directory,manifest:storedManifest,expires,received:new Set(),sizes:new Map(),receivedBytes:0});send(201,{code,expires,chunkBytes:chunkLimit});}
     catch(error){await rm(directory,{recursive:true,force:true}).catch(()=>{});throw error;}finally{creatingDirectories.delete(directory);}
    });return;
   }
   const deleteChunkMatch=url.pathname.match(/^\/api\/transfer\/chunks\/([a-f0-9]{32})$/);if(deleteChunkMatch&&req.method==='DELETE'){const code=deleteChunkMatch[1];await chunkLock(code,async()=>{const item=chunkTransfers.get(code);if(!item){send(404,{error:'分块迁移不存在或已过期'});return;}await rm(item.directory,{recursive:true,force:true});chunkTransfers.delete(code);res.writeHead(204);res.end();});return;}
   const chunkMatch=url.pathname.match(/^\/api\/transfer\/chunks\/([a-f0-9]{32})\/(manifest|status|\d+)$/);
   if(chunkMatch){
    const code=chunkMatch[1],item=chunkTransfers.get(code);if(!item){send(404,{error:'分块迁移不存在、已完成或已过期'});return;}
    const kind=chunkMatch[2];if(kind==='manifest'&&req.method==='GET'){send(200,item.manifest);return;}if(kind==='status'&&req.method==='GET'){send(200,{manifest:item.manifest,received:[...item.received].sort((a,b)=>a-b),receivedBytes:item.receivedBytes});return;}
    if(/^\d+$/.test(kind)&&req.method==='GET'){const index=Number(kind);if(index>=item.manifest.chunkCount){send(400,{error:'分块序号无效'});return;}const body=await readFile(resolve(item.directory,`${index}.part`)).catch(()=>undefined);if(!body){send(404,{error:'分块尚未上传'});return;}res.writeHead(200,{'Content-Type':'application/octet-stream','Cache-Control':'no-store'});res.end(body);return;}
    if(/^\d+$/.test(kind)&&req.method==='PUT'){
     const index=Number(kind);if(index>=item.manifest.chunkCount){send(400,{error:'分块序号无效'});return;}
     const previousLock=chunkLocks.get(code)??Promise.resolve();let release=()=>{};const currentLock=new Promise<void>(resolveLock=>{release=resolveLock});chunkLocks.set(code,currentLock);await previousLock;
     try{
      if(chunkTransfers.get(code)!==item){send(404,{error:'迁移任务已放弃或已过期'});return;}
      let size=0;const chunks:Buffer[]=[];for await(const chunk of req){size+=chunk.length;if(size>chunkLimit)throw Error('单个分块超过5MB');chunks.push(chunk);}const body=Buffer.concat(chunks),hash=req.headers['x-chunk-sha256'];
      if(chunkTransfers.get(code)!==item){send(404,{error:'迁移任务已放弃或已过期'});return;}
      if(typeof hash!=='string'||createHash('sha256').update(body).digest('hex')!==hash){send(400,{error:'分块校验失败'});return;}
      const previous=item.sizes.get(index)??0;if(item.receivedBytes-previous+body.length>item.manifest.totalBytes){send(413,{error:'分块累计大小超过 manifest 声明总量'});return;}
      await writeChunkAtomically(item.directory,index,body);item.sizes.set(index,body.length);item.receivedBytes=item.receivedBytes-previous+body.length;item.received.add(index);send(204,{});return;
     }finally{release();if(chunkLocks.get(code)===currentLock)chunkLocks.delete(code);}
    }
   }
   if(url.pathname==='/api/transfer'&&req.method==='POST'){
    if(packages.size>=10){send(429,{error:'待领取资料过多，请稍后再试'});return;}
    const payload=JSON.parse(await read()),parsed=payload?.format==='narrative-workbench-sync'?parseSyncPackage(payload):parseSnapshot(payload),body=parsed.format==='narrative-workbench-sync'?JSON.stringify(parsed):JSON.stringify({format:parsed.format,version:parsed.version,records:parsed.records,history:parsed.history,settings:parsed.settings,selection:parsed.selection,mirror:(parsed as any).mirror===true});let code:string;do{code=String(randomInt(10000000,100000000));}while(packages.has(code));
    const expires=now+5*60*1000;packages.set(code,{body,expires});send(201,{code,expires});return;
   }
   if(url.pathname.startsWith('/api/transfer/')&&req.method==='DELETE'){
    const code=url.pathname.slice('/api/transfer/'.length);if(!/^\d{8}$/.test(code)){send(400,{error:'传输码格式错误'});return;}const ip=req.socket.remoteAddress??'unknown',attempt=attempts.get(ip)??{count:0,expires:now+60000};attempt.count++;attempts.set(ip,attempt);if(attempt.count>10){send(429,{error:'尝试过多，请一分钟后再试'});return;}const item=packages.get(code);if(!item){send(404,{error:'传输码无效、已领取或已过期'});return;}packages.delete(code);res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(item.body);return;
   }
   const target=targets[url.pathname]??(/^\/official-gemini\/v1(?:beta)?\/models(?:\/[^/]+)?$/.test(url.pathname)?'https://generativelanguage.googleapis.com'+url.pathname.replace('/official-gemini','')+url.search:undefined);
   if(target){const allowed=url.pathname.endsWith('/embed')||url.pathname.endsWith('/rerank')?'POST':url.pathname.startsWith('/official-gemini')?undefined:'GET';if(allowed&&req.method!==allowed||!['GET','POST'].includes(req.method??'')){send(405,{error:'请求方法不允许'});return;}const body=req.method==='POST'?await read():undefined,upstream=new URL(target),headers:Record<string,string>={'Content-Type':'application/json'};for(const name of ['authorization','x-goog-api-key'])if(typeof req.headers[name]==='string')headers[name]=req.headers[name] as string;const request=upstream.protocol==='https:'?httpsRequest:httpRequest;const outgoing=request(upstream,{method:req.method,headers,agent:upstream.protocol==='https:'&&proxyAddress?new HttpsProxyAgent(proxyAddress):undefined},incoming=>{res.writeHead(incoming.statusCode??502,{'Content-Type':incoming.headers['content-type']??'application/json','Cache-Control':'no-store'});incoming.pipe(res);incoming.on('error',()=>res.destroy());});outgoing.setTimeout(120000,()=>outgoing.destroy());outgoing.on('error',()=>{if(!res.headersSent)send(502,{error:'模型服务不可用'});else res.destroy();});res.on('close',()=>outgoing.destroy());outgoing.end(body);return;}
   if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/local-models/')||url.pathname.startsWith('/official-gemini/')){send(404,{error:'接口不存在'});return;}if(req.method!=='GET'&&req.method!=='HEAD'){send(405,{error:'请求方法不允许'});return;}const relative=decodeURIComponent(url.pathname).replace(/^\/+/,''),file=resolve(root,relative||'index.html');if(!file.startsWith(root+sep)&&file!==resolve(root,'index.html')){send(403,{error:'路径不允许'});return;}const selected=await stat(file).then(info=>info.isFile()?file:resolve(root,'index.html')).catch(()=>resolve(root,'index.html'));const content=await readFile(selected);res.writeHead(200,{'Content-Type':({'.html':'text/html; charset=utf-8','.js':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml'} as Record<string,string>)[extname(selected)]??'application/octet-stream','Cache-Control':'no-cache'});res.end(req.method==='HEAD'?undefined:content);
  }catch(error){if(!res.headersSent)send(400,{error:error instanceof Error?error.message:'请求失败'});else res.destroy();}
 };
 const server=tls?createHttpsServer(tls,handler):createServer(handler);
 server.on('close',()=>clearInterval(cleanupTimer));return server;
}
if(process.env.WORKBENCH_RUNTIME_LIBRARY!=='1'&&process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){const port=Number(process.env.MOBILE_PORT??8790),certPath=process.env.MOBILE_TLS_CERT,keyPath=process.env.MOBILE_TLS_KEY;const start=async()=>{const tls=validateTlsConfiguration(certPath,keyPath)?{cert:await readFile(certPath!),key:await readFile(keyPath!)}:undefined;createRuntime(resolve('dist'),tls).listen(port,'0.0.0.0',()=>console.log(`工作台电脑/手机服务：http${tls?'s':''}://0.0.0.0:${port}（停止：Ctrl+C）`));};void start().catch(error=>{console.error('服务启动失败：',error);process.exitCode=1;});}
