import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {offlineWorker} from '../server/offline-build';
import {providerBase,generate,type ModelConfig} from '../src/services/provider';
import {validatedSettings} from '../src/services/snapshot';

test('offline worker intercepts application files only, never authenticated or API requests',()=>{
 const listeners:Record<string,(event:any)=>void>={};runInNewContext(offlineWorker('v2-test',['index.html','assets/main.js','assets/main.css']),{self:{registration:{scope:'https://workbench.test/'},location:{origin:'https://workbench.test'},addEventListener:(type:string,callback:any)=>listeners[type]=callback},URL});
 const request=(url:string,method='GET',mode='cors',headers={})=>({url,method,mode,headers:new Headers(headers)});
 for(const item of [request('https://workbench.test/api'),request('https://workbench.test/api/sync/exchange'),request('https://workbench.test/api/sync/pull','GET','navigate'),request('https://workbench.test/api/transfer/12345678'),request('https://workbench.test/official-gemini/v1beta/models'),request('https://workbench.test/local-models/embed'),request('https://models.test/assets/main.js'),request('https://workbench.test/assets/main.js','POST'),request('https://workbench.test/assets/main.js?key=secret'),request('https://workbench.test/assets/main.js','GET','cors',{'X-Device-Token':'secret'})])listeners.fetch({request:item,respondWith:()=>assert.fail('must bypass offline cache')});
 // Observe dispatch without executing the returned cache promise.
 let intercepted=0;const never=new Promise(()=>{});const context={self:{registration:{scope:'https://workbench.test/'},location:{origin:'https://workbench.test'},addEventListener:(type:string,callback:any)=>listeners[type]=callback},URL,caches:{open:()=>never}};runInNewContext(offlineWorker('v2-test',['index.html','assets/main.js']),context);for(const item of [request('https://workbench.test/','GET','navigate'),request('https://workbench.test/index.html','GET','navigate'),request('https://workbench.test/assets/main.js')])listeners.fetch({request:item,respondWith:()=>intercepted++});assert.equal(intercepted,3);
});

test('offline worker precaches root ./ instead of index.html, rejects redirected responses, uses Network-First for navigate with clean / fallback, and cleans old caches',async()=>{
 const fetchedUrls:string[]=[];
 const stores=new Map<string,Map<string,Response>>([['narrative-workbench-shell-old-v1',new Map()]]);
 const cachesApi={
  open:async(name:string)=>{
   let store=stores.get(name);if(!store){store=new Map();stores.set(name,store);}
   return {
    put:async(url:string,res:Response)=>{store!.set(url,res);},
    match:async(url:string)=>store!.get(url)
   };
  },
  keys:async()=>[...stores.keys()],
  delete:async(name:string)=>stores.delete(name)
 };
 let claimed=false;
 const listeners:Record<string,(event:any)=>void>={};
 const makeRedirectedResponse=(body:string)=>{
  const res=new Response(body,{status:200,statusText:'OK',headers:{'content-type':'text/html'}});
  Object.defineProperty(res,'redirected',{value:true});
  return res;
 };

 // 1. Redirected response during precache must fail and never enter Cache Storage.
 let redirectMode=true,offlineMode=false;
 const swSource=offlineWorker('v2-test',['index.html','assets/main.js']);
 assert.ok(!swSource.includes('new Response('),'must not launder redirected responses with new Response(...)');
 runInNewContext(swSource,{
  self:{registration:{scope:'https://workbench.test/'},location:{origin:'https://workbench.test'},clients:{claim:async()=>{claimed=true;}},addEventListener:(type:string,callback:any)=>listeners[type]=callback},
  URL,Request,Response,Headers,caches:cachesApi,crypto:globalThis.crypto,
  fetch:async(input:Request|string)=>{
   const url=typeof input==='string'?input:input.url;
   fetchedUrls.push(url);
   if(offlineMode)throw Error('network offline');
   if(redirectMode&&url==='https://workbench.test/')return makeRedirectedResponse('<html>redirected</html>');
   return new Response(url.endsWith('.js')?'console.log(1)':'<html>network-ok</html>',{status:200,headers:{'content-type':url.endsWith('.js')?'text/javascript':'text/html'}});
  }
 });

 let installPromise:Promise<unknown>|undefined;
 listeners.install({waitUntil:(p:Promise<unknown>)=>{installPromise=p;}});
 await assert.rejects(()=>installPromise!,/Offline asset unavailable/);
 assert.ok(fetchedUrls.includes('https://workbench.test/'));
 assert.ok(!fetchedUrls.some(u=>u.endsWith('/index.html')),'must never precache /index.html');
 assert.equal(stores.has('narrative-workbench-shell-v2-test'),false,'failed install must delete cache');

 // 2. Clean non-redirected precache succeeds and activate removes old caches.
 redirectMode=false;
 fetchedUrls.length=0;
 listeners.install({waitUntil:(p:Promise<unknown>)=>{installPromise=p;}});
 await installPromise;
 assert.ok(fetchedUrls.includes('https://workbench.test/'));
 assert.ok(!fetchedUrls.some(u=>u.endsWith('/index.html')));
 assert.equal(stores.get('narrative-workbench-shell-v2-test')?.has('https://workbench.test/'),true);

 let activatePromise:Promise<unknown>|undefined;
 listeners.activate({waitUntil:(p:Promise<unknown>)=>{activatePromise=p;}});
 await activatePromise;
 assert.equal(claimed,true);
 assert.equal(stores.has('narrative-workbench-shell-old-v1'),false,'old cache must be deleted on activate');
 assert.equal(stores.has('narrative-workbench-shell-v2-test'),true);

 // 3. Online navigate uses Network-First directly via fetch(request) without laundering redirects.
 let responded:Promise<Response>|undefined;
 fetchedUrls.length=0;
 listeners.fetch({request:{url:'https://workbench.test/',method:'GET',mode:'navigate',headers:new Headers()},respondWith:(p:Promise<Response>)=>{responded=p;}});
 const navOnline=await responded!;
 assert.equal(navOnline.redirected,false);
 assert.equal(await navOnline.text(),'<html>network-ok</html>');
 assert.deepEqual(fetchedUrls,['https://workbench.test/']);

 // 4. Offline navigate falls back to the clean cached / response.
 offlineMode=true;
 listeners.fetch({request:{url:'https://workbench.test/index.html',method:'GET',mode:'navigate',headers:new Headers()},respondWith:(p:Promise<Response>)=>{responded=p;}});
 const navOffline=await responded!;
 assert.equal(navOffline.ok,true);
 assert.equal(navOffline.redirected,false);
 assert.equal(await navOffline.text(),'<html>network-ok</html>');

 // 5. If cache somehow held a redirected response, refuse to serve it as offline fallback.
 stores.get('narrative-workbench-shell-v2-test')!.set('https://workbench.test/',makeRedirectedResponse('<html>poisoned</html>'));
 listeners.fetch({request:{url:'https://workbench.test/',method:'GET',mode:'navigate',headers:new Headers()},respondWith:(p:Promise<Response>)=>{responded=p;}});
 await assert.rejects(()=>responded!,/network offline/);
});

test('Gemini direct access bypasses the workbench proxy and survives settings validation',()=>{
 const original=(globalThis as any).window;try{(globalThis as any).window={location:{port:'8790'}};const config:ModelConfig={kind:'gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',model:'test',geminiTransport:'direct'};assert.equal(providerBase(config,false),config.baseUrl);assert.equal(providerBase({...config,geminiTransport:'workbench'},true),'/official-gemini/v1beta');assert.equal((validatedSettings({modelConfig:config}).modelConfig as ModelConfig).geminiTransport,'direct');assert.throws(()=>validatedSettings({modelConfig:{...config,geminiTransport:'unknown'}}),/访问方式/);}finally{if(original===undefined)delete (globalThis as any).window;else (globalThis as any).window=original;}
});

test('offline generation fails clearly without sending or retrying a paid request',async()=>{
 const navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator'),originalFetch=globalThis.fetch;let calls=0;Object.defineProperty(globalThis,'navigator',{configurable:true,value:{onLine:false}});globalThis.fetch=async()=>{calls++;return Response.json({});};try{await assert.rejects(()=>generate({kind:'openai',baseUrl:'https://models.test',model:'m'},'test','',[],new AbortController().signal),/当前无网络/);assert.equal(calls,0);}finally{globalThis.fetch=originalFetch;if(navigatorDescriptor)Object.defineProperty(globalThis,'navigator',navigatorDescriptor);else delete (globalThis as any).navigator;}
});
