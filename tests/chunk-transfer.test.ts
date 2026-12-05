import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRuntime} from '../server/runtime';

test('chunk transfer creates manifest, stores idempotent chunks, and reports status',async()=>{
 const previous=process.env.MOBILE_TRANSFER_DIR;process.env.MOBILE_TRANSFER_DIR=await mkdtemp(join(tmpdir(),'chunk-transfer-test-'));const server=createRuntime();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',()=>resolve()));
 try{
  const address=server.address();assert.ok(address&&typeof address!=='string');const base=`http://127.0.0.1:${address.port}`;
  const created=await fetch(base+'/api/transfer/chunks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:'narrative-workbench-transfer-manifest',version:1,chunkCount:1,totalBytes:3})});assert.equal(created.status,201);const {code}=await created.json() as {code:string};
  const chunk=Buffer.from('abc'),hash=createHash('sha256').update(chunk).digest('hex');
  assert.equal((await fetch(`${base}/api/transfer/chunks/${code}/0`,{method:'PUT',headers:{'X-Chunk-SHA256':hash},body:chunk})).status,204);
  assert.equal((await fetch(`${base}/api/transfer/chunks/${code}/0`,{method:'PUT',headers:{'X-Chunk-SHA256':hash},body:chunk})).status,204);
  const status=await fetch(`${base}/api/transfer/chunks/${code}/status`);assert.deepEqual((await status.json()).received,[0]);
  assert.equal((await fetch(`${base}/api/transfer/chunks/${code}/0`,{method:'PUT',headers:{'X-Chunk-SHA256':'0'.repeat(64)},body:chunk})).status,400);
  const limited=await fetch(base+'/api/transfer/chunks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:'narrative-workbench-transfer-manifest',version:1,chunkCount:1,totalBytes:2})});const limitedCode=(await limited.json() as {code:string}).code;
  assert.equal((await fetch(`${base}/api/transfer/chunks/${limitedCode}/0`,{method:'PUT',headers:{'X-Chunk-SHA256':hash},body:chunk})).status,413);
  const concurrent=await fetch(base+'/api/transfer/chunks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:'narrative-workbench-transfer-manifest',version:1,chunkCount:2,totalBytes:3})});const concurrentCode=(await concurrent.json() as {code:string}).code;
  const results=await Promise.all([0,1].map(index=>fetch(`${base}/api/transfer/chunks/${concurrentCode}/${index}`,{method:'PUT',headers:{'X-Chunk-SHA256':hash},body:chunk})));assert.equal(results.filter(response=>response.status===204).length,1);assert.equal(results.filter(response=>response.status===413).length,1);
  const deleted=await fetch(`${base}/api/transfer/chunks/${concurrentCode}`,{method:'DELETE'});assert.equal(deleted.status,204);assert.equal((await fetch(`${base}/api/transfer/chunks/${concurrentCode}/status`)).status,404);
 }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));if(previous===undefined)delete process.env.MOBILE_TRANSFER_DIR;else process.env.MOBILE_TRANSFER_DIR=previous;}
});
