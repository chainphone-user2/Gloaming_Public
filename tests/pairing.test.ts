import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRuntime,validateTlsConfiguration} from '../server/runtime';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('TLS requires certificate and key together',()=>{assert.throws(()=>validateTlsConfiguration('cert'),/必须同时配置/);assert.throws(()=>validateTlsConfiguration(undefined,'key'),/必须同时配置/);assert.equal(validateTlsConfiguration(),false);assert.equal(validateTlsConfiguration('cert','key'),true);});

test('pairing codes are one-time and returned tokens are required for status',async()=>{
 const previousSecret=process.env.MOBILE_PAIRING_SECRET,previousDir=process.env.MOBILE_TRANSFER_DIR;process.env.MOBILE_PAIRING_SECRET='test-secret';process.env.MOBILE_TRANSFER_DIR=await mkdtemp(join(tmpdir(),'narrative-pairing-'));const server=createRuntime();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const address=server.address();if(!address||typeof address==='string')throw Error('server address unavailable');const base=`http://127.0.0.1:${address.port}`;
 try{
  assert.equal((await fetch(base+'/api/pairing/start',{method:'POST'})).status,403);
  const started=await fetch(base+'/api/pairing/start',{method:'POST',headers:{'X-Pairing-Admin':'test-secret'}});assert.equal(started.status,201);const {code}=await started.json() as {code:string};assert.match(code,/^\d{6}$/);
  assert.equal((await fetch(base+'/api/pairing/status')).status,401);
  const claimed=await fetch(base+'/api/pairing/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})});assert.equal(claimed.status,201);const {token}=await claimed.json() as {token:string};assert.ok(token);
  assert.equal((await fetch(base+'/api/pairing/status',{headers:{'X-Device-Token':token}})).status,200);
  assert.equal((await fetch(base+'/api/pairing/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})})).status,404);
  await new Promise<void>(resolve=>server.close(()=>resolve()));const restarted=createRuntime();await new Promise<void>(resolve=>restarted.listen(0,'127.0.0.1',resolve));const restartAddress=restarted.address();if(!restartAddress||typeof restartAddress==='string')throw Error('server address unavailable');assert.equal((await fetch(`http://127.0.0.1:${restartAddress.port}/api/pairing/status`,{headers:{'X-Device-Token':token}})).status,200);await new Promise<void>(resolve=>restarted.close(()=>resolve()));
 } finally {if(previousSecret===undefined)delete process.env.MOBILE_PAIRING_SECRET;else process.env.MOBILE_PAIRING_SECRET=previousSecret;if(previousDir===undefined)delete process.env.MOBILE_TRANSFER_DIR;else process.env.MOBILE_TRANSFER_DIR=previousDir;}
});

test('concurrent claims persist both tokens after restart',async()=>{
 const previousSecret=process.env.MOBILE_PAIRING_SECRET,previousDir=process.env.MOBILE_TRANSFER_DIR;process.env.MOBILE_PAIRING_SECRET='test-secret';process.env.MOBILE_TRANSFER_DIR=await mkdtemp(join(tmpdir(),'narrative-pairing-concurrent-'));const server=createRuntime();await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{const address=server.address();if(!address||typeof address==='string')throw Error('server address unavailable');const base=`http://127.0.0.1:${address.port}`,headers={'X-Pairing-Admin':'test-secret'};const codes=await Promise.all([1,2].map(async()=>{const response=await fetch(base+'/api/pairing/start',{method:'POST',headers});return (await response.json() as {code:string}).code;}));const tokens=await Promise.all(codes.map(async code=>(await (await fetch(base+'/api/pairing/claim',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})})).json() as {token:string}).token));await new Promise<void>(resolve=>server.close(()=>resolve()));const restarted=createRuntime();await new Promise<void>(resolve=>restarted.listen(0,'127.0.0.1',resolve));const restartAddress=restarted.address();if(!restartAddress||typeof restartAddress==='string')throw Error('server address unavailable');for(const token of tokens)assert.equal((await fetch(`http://127.0.0.1:${restartAddress.port}/api/pairing/status`,{headers:{'X-Device-Token':token}})).status,200);await new Promise<void>(resolve=>restarted.close(()=>resolve()));}finally{if(previousSecret===undefined)delete process.env.MOBILE_PAIRING_SECRET;else process.env.MOBILE_PAIRING_SECRET=previousSecret;if(previousDir===undefined)delete process.env.MOBILE_TRANSFER_DIR;else process.env.MOBILE_TRANSFER_DIR=previousDir;}
});
