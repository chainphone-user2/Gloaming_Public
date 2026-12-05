import {JSDOM} from 'jsdom';
import 'fake-indexeddb/auto';
import {Repository} from '../src/data/repository';
import {withAutoSyncLease} from '../src/services/auto-sync';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DeviceSync,lanHttpSyncAllowed} from '../server/device-sync';
import {defaultAppearance,resolveAppearanceTokens,contrastRatio,applyAppearanceToRoot} from '../src/theme';

test('contrast changes actual foreground and panel while keeping readable text',()=>{
 const normal=resolveAppearanceTokens(defaultAppearance),high=resolveAppearanceTokens({...defaultAppearance,contrast:'high'}),soft=resolveAppearanceTokens({...defaultAppearance,contrast:'soft'});
 assert.notEqual(high.ink,normal.ink);assert.notEqual(soft.ink,normal.ink);assert.notEqual(high.panel,normal.panel);
 for(const tokens of [normal,high,soft])assert.ok(contrastRatio(tokens.surface,tokens.ink)>=4.5);
});
test('LAN HTTP sync requires explicit flag and private remote AND host; public and spoofed hosts denied',()=>{
 const before=process.env.MOBILE_ALLOW_LAN_HTTP_SYNC;
 try{delete process.env.MOBILE_ALLOW_LAN_HTTP_SYNC;assert.equal(lanHttpSyncAllowed('192.168.1.2','192.168.1.3'),false);process.env.MOBILE_ALLOW_LAN_HTTP_SYNC='true';
 assert.equal(lanHttpSyncAllowed('::ffff:192.168.1.2','192.168.1.3'),true);
 for(const [remote,host] of [['8.8.8.8','192.168.1.3'],['192.168.1.2','8.8.8.8'],['172.32.1.2','172.32.1.3'],['evil','192.168.1.3'],['192.168.1.2','evil']])assert.equal(lanHttpSyncAllowed(remote,host),false);
 }finally{if(before===undefined)delete process.env.MOBILE_ALLOW_LAN_HTTP_SYNC;else process.env.MOBILE_ALLOW_LAN_HTTP_SYNC=before;}
});
test('local shortcut cannot mint codes without same-origin and local-only proof; normal admin route remains protected',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'pair-shortcut-')),service=new DeviceSync(join(dir,'devices.json'));
 const server=createServer(async(req,res)=>{await service.handle(req,res,new URL(req.url!,`http://${req.headers.host}`),async()=>{let text='';for await(const b of req)text+=b;return text;});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;
 try{const post=(path:string,headers:Record<string,string>={})=>fetch(base+path,{method:'POST',headers,body:'{}'});
 assert.equal((await post('/api/pairing/start')).status,403);
 assert.equal((await post('/api/pairing/local-start')).status,403);
 assert.equal((await post('/api/pairing/local-start',{'Origin':'http://evil.test','X-Workbench-Local':'pair'})).status,403);
 assert.equal((await post('/api/pairing/local-start',{'Origin':base})).status,403);
 const response=await post('/api/pairing/local-start',{'Origin':base,'X-Workbench-Local':'pair'});assert.equal(response.status,201);const issued=await response.json();assert.match(issued.code,/^\d{6}$/);
 const claim=await fetch(base+'/api/pairing/claim',{method:'POST',body:JSON.stringify({code:issued.code,name:'test-device'})});assert.equal(claim.status,201);const device=await claim.json();
 assert.equal((await post('/api/pairing/devices')).status,403);
 const proof={'Origin':base,'X-Workbench-Local':'pair'};const listed=await post('/api/pairing/devices',proof);assert.equal(listed.status,200);assert.ok((await listed.json()).devices.some((d:any)=>d.id===device.id));
 const revoked=await fetch(base+'/api/pairing/revoke',{method:'POST',headers:proof,body:JSON.stringify({id:device.id})});assert.equal(revoked.status,200);
 assert.equal((await fetch(base+'/api/pairing/status',{headers:{'X-Device-Token':device.token}})).status,401);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});

test('HTTP fallback serializes sync across browser repositories and releases after errors',async()=>{
 const db='sync-lease-'+crypto.randomUUID(),one=new Repository(db),two=new Repository(db);let enter!:()=>void,release!:()=>void;const entered=new Promise<void>(resolve=>enter=resolve),gate=new Promise<void>(resolve=>release=resolve);
 try{const first=withAutoSyncLease(one,async()=>{enter();await gate;});await entered;assert.equal(await withAutoSyncLease(two,async()=>{throw Error('must not run concurrently');}),false);release();assert.equal(await first,true);
 await assert.rejects(withAutoSyncLease(two,async()=>{throw Error('expected request failure');}),/expected request failure/);assert.equal(await withAutoSyncLease(one,async()=>{}),true);
 }finally{release?.();await one.close();await two.close();}
});

test('chat font preference never resizes system chrome',()=>{
 const previous=Object.getOwnPropertyDescriptor(globalThis,'document'),dom=new JSDOM('<!doctype html><html><body></body></html>');Object.defineProperty(globalThis,'document',{value:dom.window.document,configurable:true});
 try{for(const size of [13,24,16]){applyAppearanceToRoot({...defaultAppearance,fontSize:size});const style=dom.window.document.documentElement.style;assert.equal(style.getPropertyValue('--ui-size'),'13px');assert.equal(style.getPropertyValue('--control-font'),'13px');assert.equal(style.getPropertyValue('--message-size'),size+'px');}}finally{if(previous)Object.defineProperty(globalThis,'document',previous);else Reflect.deleteProperty(globalThis,'document');dom.window.close();}
});
