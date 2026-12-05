import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {request} from 'node:http';
import {createHash} from 'node:crypto';
import {createRuntime} from '../server/runtime';

async function fixture(){const old=process.env.MOBILE_TRANSFER_DIR,dir=await mkdtemp(join(tmpdir(),'chunk-lifecycle-'));process.env.MOBILE_TRANSFER_DIR=dir;const server=createRuntime();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;const create=()=>fetch(base+'/api/transfer/chunks',{method:'POST',body:JSON.stringify({format:'narrative-workbench-transfer-manifest',version:1,chunkCount:1,totalBytes:3})});return {dir,server,base,create,close:async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));if(old===undefined)delete process.env.MOBILE_TRANSFER_DIR;else process.env.MOBILE_TRANSFER_DIR=old;}};}

test('concurrent creations obey three slots and explicit deletion frees only the selected package',async()=>{
 const f=await fixture();try{const results=await Promise.all(Array.from({length:8},()=>f.create()));assert.equal(results.filter(response=>response.status===201).length,3);assert.equal(results.filter(response=>response.status===429).length,5);const codes=await Promise.all(results.filter(response=>response.status===201).map(async response=>(await response.json()).code as string));const body=Buffer.from('abc'),hash=createHash('sha256').update(body).digest('hex');for(const code of codes)assert.equal((await fetch(f.base+`/api/transfer/chunks/${code}/0`,{method:'PUT',headers:{'X-Chunk-SHA256':hash},body})).status,204);
 for(let i=0;i<5;i++){assert.equal((await f.create()).status,429);assert.equal(await (await fetch(f.base+`/api/transfer/chunks/${codes[0]}/0`)).text(),'abc');}
 assert.equal((await fetch(f.base+'/api/transfer/chunks/'+codes[0],{method:'DELETE'})).status,204);assert.equal((await fetch(f.base+`/api/transfer/chunks/${codes[0]}/status`)).status,404);for(const code of codes.slice(1))assert.equal(await (await fetch(f.base+`/api/transfer/chunks/${code}/0`)).text(),'abc');assert.equal((await f.create()).status,201);
 }finally{await f.close();}
});

test('delete waits for an active upload and queued reupload cannot resurrect the abandoned task',async()=>{
 const f=await fixture();try{const {code}=await (await f.create()).json(),url=f.base+`/api/transfer/chunks/${code}`,hash=createHash('sha256').update('abc').digest('hex');let seen=0;const waiters:Array<{n:number;resolve:()=>void}>=[];f.server.on('request',req=>{if(req.url?.startsWith('/api/transfer/chunks/'+code)){seen++;for(const waiter of waiters)if(seen>=waiter.n)waiter.resolve();}});const observed=(n:number)=>new Promise<void>(resolve=>{if(seen>=n)resolve();else waiters.push({n,resolve});});let first:ReturnType<typeof request>;
 const initial=new Promise<number>((resolve,reject)=>{first=request(url+'/0',{method:'PUT',headers:{'X-Chunk-SHA256':hash,'Transfer-Encoding':'chunked'}},response=>{response.resume();resolve(response.statusCode!);});first.on('error',reject);first.write('a');});await observed(1);const deleted=fetch(url,{method:'DELETE'});await observed(2);const later=fetch(url+'/0',{method:'PUT',headers:{'X-Chunk-SHA256':hash},body:'abc'});await observed(3);first!.end('bc');assert.equal(await initial,204);assert.equal((await deleted).status,204);assert.equal((await later).status,404);assert.equal((await fetch(url+'/status')).status,404);await assert.rejects(()=>access(join(f.dir,code)));
 }finally{await f.close();}
});
