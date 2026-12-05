import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createRuntime} from '../server/runtime';

test('LAN transfer validates packages, blocks cross-site requests and permits one claim',async()=>{
 const previous=process.env.MOBILE_TRANSFER_DIR;process.env.MOBILE_TRANSFER_DIR=await mkdtemp(join(tmpdir(),'mobile-runtime-test-'));const server=createRuntime();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();assert.ok(address&&typeof address==='object');const base='http://127.0.0.1:'+address.port;
 try{
  const snapshot={format:'narrative-workbench-snapshot',version:1,records:[],history:[],credentials:{key:'must-not-travel'},settings:{unknownSecret:'must-not-travel'}};
  const blocked=await fetch(base+'/api/transfer',{method:'POST',headers:{Origin:'https://evil.example'},body:JSON.stringify(snapshot)});assert.equal(blocked.status,403);
  assert.equal((await fetch(base+'/api/transfer',{method:'POST',body:'{}'})).status,400);
  const response=await fetch(base+'/api/transfer',{method:'POST',body:JSON.stringify(snapshot)});assert.equal(response.status,201);const ticket=await response.json();assert.match(ticket.code,/^\d{8}$/);
  const claimed=await fetch(base+'/api/transfer/'+ticket.code,{method:'DELETE'});assert.equal(claimed.status,200);const body=await claimed.text();assert.ok(!body.includes('must-not-travel'));
  assert.equal((await fetch(base+'/api/transfer/'+ticket.code,{method:'DELETE'})).status,404);
  assert.equal((await fetch(base+'/local-models/embed',{method:'GET'})).status,405);
  assert.equal((await fetch(base+'/api/unknown')).status,404);
 }finally{await new Promise<void>((resolve,reject)=>server.close(error=>error?reject(error):resolve()));if(previous===undefined)delete process.env.MOBILE_TRANSFER_DIR;else process.env.MOBILE_TRANSFER_DIR=previous;}
});
