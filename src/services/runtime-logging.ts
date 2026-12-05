import {appendLog,registerLogSecret,redactLog} from './app-log';
export function installRuntimeLogging(){
 const original=window.fetch.bind(window);
 const wrappedFetch:typeof window.fetch=async(input,init)=>{
  const request=new Request(typeof input==='string'?new URL(input,location.href):input,init),headers=Object.fromEntries(request.headers);
  for(const [name,value] of Object.entries(headers))if(/authorization|api.?key|x-device-token|x-pairing-admin/i.test(name))registerLogSecret(value.replace(/^Bearer\s+/i,''));
  const credentialUrl=new URL(request.url);for(const [name,value] of credentialUrl.searchParams)if(/^(?:key|api[_-]?key)$/i.test(name))registerLogSecret(value);
  const requestId=crypto.randomUUID?.()??'network-'+Date.now()+'-'+Math.random();
  const started=performance.now();
  try{
   const isCredentialRoute=/\/api\/(?:sync\/pair|sync\/revoke|pairing\/)/i.test(credentialUrl.pathname);
   const isCloudBlobRoute=/\/api\/sync\/blobs\//i.test(credentialUrl.pathname);
   const isCloudPushRoute=/\/api\/sync\/push$/i.test(credentialUrl.pathname)&&request.method==='POST';
   const isCloudPullRoute=/\/api\/sync\/pull$/i.test(credentialUrl.pathname)&&request.method==='GET';
   const isCloudStorageOrGcRoute=/\/api\/sync\/(?:storage|gc)$/i.test(credentialUrl.pathname);
   const isEncryptedCloudPayload=isCloudBlobRoute||isCloudPushRoute||isCloudStorageOrGcRoute;
   const body=isCredentialRoute
    ?'[OMITTED: sensitive auth route]'
    :isEncryptedCloudPayload
     ?'[OMITTED: encrypted cloud sync payload]'
     :isCloudPullRoute
      ?''
      :await request.clone().text();
   const isSyncPolling=credentialUrl.pathname==='/api/sync/exchange'&&request.method==='POST';
   let isEmptyOutgoingSync=false;
   if(isSyncPolling){try{const parsed=JSON.parse(body);isEmptyOutgoingSync=Array.isArray(parsed?.package?.changes)&&parsed.package.changes.length===0;}catch{}}
   const truncateBody=(text:string)=>text.length>16384?text.slice(0,16384)+`\n...[truncated, total ${text.length} chars]`:text;
   if(!isEmptyOutgoingSync&&!isCloudPullRoute)appendLog({level:'info',event:'network.request',message:request.method+' '+request.url,meta:{requestId,headers,body:truncateBody(body)}});
   const response=await original(request);
   if(isCloudPullRoute){
    void (async()=>{
     try{
      const respText=await response.clone().text();
      if(response.ok){
       try{
        const parsed=JSON.parse(respText);
        if(Array.isArray(parsed?.items)&&parsed.items.length===0)return;
        appendLog({level:'success',event:'network.response',message:'HTTP '+response.status,meta:{requestId,url:response.url,status:response.status,elapsedMs:Math.round(performance.now()-started),itemCount:Array.isArray(parsed?.items)?parsed.items.length:undefined,currentRev:parsed?.currentRev,bodyBytes:respText.length}});
        return;
       }catch{}
      }
      appendLog({level:response.ok?'success':'error',event:'network.response',message:'HTTP '+response.status,meta:{requestId,url:response.url,status:response.status,elapsedMs:Math.round(performance.now()-started),bodyBytes:respText.length}});
     }catch(error){appendLog({level:'error',event:'network.read.failed',message:String(error),meta:{requestId}});}
    })();
    return response;
   }
   if(!isEmptyOutgoingSync||!response.ok)appendLog({level:response.ok?'success':'error',event:'network.response',message:'HTTP '+response.status,meta:{requestId,url:response.url,status:response.status,headers:Object.fromEntries(response.headers),elapsedMs:Math.round(performance.now()-started)}});
   if(!isCredentialRoute&&!isEncryptedCloudPayload){
    void (async()=>{
     try{
      if(response.headers.get('content-type')?.includes('text/event-stream')&&response.body){
       const reader=response.clone().body!.getReader(),decoder=new TextDecoder();
       let sequence=0,buffer='',totalBytes=0,firstChunk='',lastChunk='';
       try{
        while(true){
         const part=await reader.read();
         if(part.value)totalBytes+=part.value.byteLength;
         buffer+=decoder.decode(part.value,{stream:!part.done});
         buffer=buffer.replace(/\r\n/g,'\n');
         let boundary;
         while((boundary=buffer.indexOf('\n\n'))>=0){
          const chunk=buffer.slice(0,boundary+2);
          buffer=buffer.slice(boundary+2);
          if(sequence===0)firstChunk=chunk.slice(0,512);
          lastChunk=chunk.slice(0,512);
          sequence++;
         }
         if(part.done){
          if(buffer){lastChunk=buffer.slice(0,512);sequence++;}
          break;
         }
        }
       }finally{reader.releaseLock();}
       appendLog({
        level:'success',
        event:'network.stream.end',
        message:`流式连接结束（共 ${sequence} 段，${totalBytes} 字节）`,
        meta:{requestId,chunks:sequence,bytes:totalBytes,elapsedMs:Math.round(performance.now()-started),firstChunk,lastChunk},
       });
      }else{
       const respText=await response.clone().text();
       if(isEmptyOutgoingSync&&response.ok){try{const parsedResp=JSON.parse(respText);if(Array.isArray(parsedResp?.events)&&parsedResp.events.length===0)return;}catch{}}
       appendLog({level:response.ok?'success':'error',event:'network.body',message:'服务响应正文',meta:{requestId,body:truncateBody(respText)}});
      }
     }catch(error){appendLog({level:'error',event:'network.read.failed',message:String(error),meta:{requestId}});}
    })();
   }
   return response;
  }catch(error){appendLog({level:'error',event:'network.failed',message:String(error),meta:{requestId,elapsedMs:Math.round(performance.now()-started)}});throw error;}
 };
 try{window.fetch=wrappedFetch;}catch{try{Object.defineProperty(window,'fetch',{value:wrappedFetch,configurable:true,writable:true});}catch{}}
 for(const level of ['log','info','warn','error','debug'] as const){
  try{
   const originalConsole=console[level].bind(console);
   console[level]=(...args:unknown[])=>{const safe=args.map(value=>redactLog(value));originalConsole(...safe);appendLog({level:level==='error'?'error':level==='warn'?'warn':'info',event:'console.'+level,message:'控制台输出',meta:{arguments:safe}});};
  }catch{}
 }
 window.addEventListener('error',event=>appendLog({level:'error',event:'runtime.error',message:event.message,meta:{stack:event.error?.stack,filename:event.filename,line:event.lineno}}));
 window.addEventListener('unhandledrejection',event=>appendLog({level:'error',event:'runtime.rejection',message:String(event.reason),meta:{stack:event.reason?.stack}}));
 appendLog({level:'info',event:'runtime.start',message:'工作台启动',meta:{url:location.href,userAgent:navigator.userAgent}});
}
