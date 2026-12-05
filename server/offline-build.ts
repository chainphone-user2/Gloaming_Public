import {createHash} from 'node:crypto';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import type {Plugin} from 'vite';

const SW_CACHE_VERSION='v2';

function normalizePrecacheFile(file:string){
 return file==='index.html'||file==='/index.html'||file==='./index.html'||file==='/'?'./':file;
}

export function offlineWorker(version:string,files:string[],integrity:Record<string,string>={}){
 const precacheFiles=[...new Set(files.map(normalizePrecacheFile))];
 return `// Generated application-only offline cache. No API or model responses.
const PREFIX='narrative-workbench-shell-',VERSION=${JSON.stringify(version)},CACHE=PREFIX+VERSION;
const FILES=${JSON.stringify(precacheFiles)},URLS=FILES.map(file=>new URL(file,self.registration.scope).href);
const INTEGRITY=${JSON.stringify(integrity)};
async function precache(cache){const responses=await Promise.all(URLS.map(async(url,index)=>{const response=await fetch(new Request(url,{cache:'reload'}));if(!response.ok||response.redirected)throw Error('Offline asset unavailable');const file=FILES[index],expected=INTEGRITY[file]||(file==='./'?INTEGRITY['index.html']:undefined);if(expected){const digest=await crypto.subtle.digest('SHA-256',await response.clone().arrayBuffer()),actual=[...new Uint8Array(digest)].map(byte=>byte.toString(16).padStart(2,'0')).join('');if(actual!==expected)throw Error('Offline build integrity mismatch');}return response;}));await Promise.all(URLS.map((url,index)=>{const response=responses[index];if(!response.ok||response.redirected)throw Error('Refusing to cache redirected or invalid response');return cache.put(url,response);}));}
self.addEventListener('install',event=>event.waitUntil((async()=>{try{const cache=await caches.open(CACHE);await precache(cache);}catch(error){await caches.delete(CACHE);throw error;}})()));
// No skipWaiting: all old pages must close before this version replaces them.
self.addEventListener('activate',event=>event.waitUntil((async()=>{for(const key of await caches.keys())if(key.startsWith(PREFIX)&&key!==CACHE)await caches.delete(key);await self.clients.claim();})()));
self.addEventListener('fetch',event=>{const request=event.request,url=new URL(request.url);if(url.origin!==self.location.origin||url.pathname==='/api'||url.pathname.startsWith('/api/')||request.method!=='GET'||url.search||request.headers.has('Authorization')||request.headers.has('X-Device-Token')||request.headers.has('X-Pairing-Admin'))return;
 const root=new URL('./',self.registration.scope).href,indexUrl=new URL('index.html',root).href;
 if(request.mode==='navigate'){if(url.href!==root&&url.href!==indexUrl)return;event.respondWith((async()=>{try{return await fetch(request);}catch(error){const cache=await caches.open(CACHE),cached=await cache.match(root);if(cached&&cached.ok&&!cached.redirected)return cached;throw error;}})());return;}
 if(!URLS.includes(url.href))return;
 event.respondWith((async()=>{const cache=await caches.open(CACHE),cached=await cache.match(url.href);if(cached&&cached.ok&&!cached.redirected)return cached;return fetch(request);})());
});
self.addEventListener('message',event=>{if(!['OFFLINE_STATUS','REPAIR_OFFLINE_CACHE'].includes(event.data?.type)||!event.ports[0])return;event.waitUntil((async()=>{const cache=await caches.open(CACHE);if(event.data.type==='REPAIR_OFFLINE_CACHE'){try{await precache(cache);}catch{event.ports[0].postMessage({version:VERSION,ready:false,repairFailed:true});return;}}const missing=[];for(const url of URLS)if(!await cache.match(url))missing.push(url);event.ports[0].postMessage({version:VERSION,ready:missing.length===0,missing:missing.length});})());});
`;}

export function offlineBuild():Plugin{return {name:'workbench-offline-shell',apply:'build',enforce:'post',generateBundle(){
 this.emitFile({type:'asset',fileName:'sw.js',source:'// Offline manifest is finalized after all bundle transforms.\n'});
},async writeBundle(options,bundle){
 // Vite may still substitute asset URLs after generateBundle. Hash the bytes actually shipped.
 const directory=resolve(options.dir??'dist');
 const files=Object.keys(bundle).filter(file=>file!=='sw.js'&&(file==='index.html'||/\.(js|css)$/.test(file)));
 const publicFiles=['manifest.webmanifest','app-icon.svg','app-icon-192.png','app-icon-512.png'];
 const hash=createHash('sha256'),integrity:Record<string,string>={};hash.update(SW_CACHE_VERSION);for(const file of [...files.sort(),...publicFiles]){const content=await readFile(resolve(directory,file));hash.update(file);hash.update(content);integrity[file]=createHash('sha256').update(content).digest('hex');}
 const precacheFiles=[...files.map(normalizePrecacheFile),...publicFiles];
 await writeFile(resolve(directory,'sw.js'),offlineWorker(`${SW_CACHE_VERSION}-${hash.digest('hex').slice(0,20)}`,precacheFiles,integrity),'utf8');
}};}
