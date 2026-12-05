import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {execFile,execFileSync,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import net from 'node:net';
import https from 'node:https';
const run=promisify(execFile),openssl='C:/Program Files/Git/usr/bin/openssl.exe';
const available=process.platform==='win32'&&existsSync(openssl);
async function fixture(){const home=await mkdtemp(join(tmpdir(),'workbench-service-'));const cert=join(home,'server.crt'),key=join(home,'server.key');execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-keyout',key,'-out',cert,'-days','1','-subj','/CN=Service management test','-addext','subjectAltName=IP:127.0.0.1','-addext','basicConstraints=critical,CA:TRUE'],{stdio:'ignore',windowsHide:true});await writeFile(join(home,'admin-secret.txt'),'test-secret-only-not-for-production-123456');
 const socket=net.createServer();await new Promise<void>(resolve=>socket.listen(0,'127.0.0.1',resolve));const port=(socket.address() as net.AddressInfo).port;await new Promise<void>(resolve=>socket.close(()=>resolve()));
 const config={address:'127.0.0.1',port,cert,key,ca:cert};await writeFile(join(home,'service-config.json'),JSON.stringify(config));
 async function cli(action:string,ok=true){try{const result=await run(process.execPath,['scripts/workbench-service.mjs',action],{cwd:resolve('.'),env:{...process.env,WORKBENCH_SERVICE_HOME:home},windowsHide:true,timeout:60000});assert.ok(ok,'Expected command to reject');return result.stdout;}catch(error){if(ok)throw error;return String((error as any).stderr);}}
 async function request(route:string,method='GET',body?:unknown,headers:Record<string,string>={}){const ca=await readFile(cert);return await new Promise<{status:number;data:any}>((resolve,reject)=>{const actual=https.request({hostname:'127.0.0.1',port,path:route,method,ca,rejectUnauthorized:true,headers:{...headers,'Content-Type':'application/json'}},res=>{let content='';res.on('data',part=>content+=part);res.on('end',()=>resolve({status:res.statusCode!,data:JSON.parse(content)}));});actual.on('error',reject);actual.end(body===undefined?undefined:JSON.stringify(body));});}
 return {home,port,config,cli,request};}

test('managed HTTPS start is idempotent, restart retains pairing, stop refuses mismatched process identity',{skip:!available,timeout:180000},async()=>{
 const f=await fixture();let other:ReturnType<typeof spawn>|undefined;let original:any;
 try{
  assert.match(await f.cli('start'),/Started and verified/);const first=JSON.parse(await readFile(join(f.home,'service.json'),'utf8'));original=first;
  assert.match(await f.cli('start'),/Already running/);assert.equal(JSON.parse(await readFile(join(f.home,'service.json'),'utf8')).pid,first.pid);
  assert.match(await f.cli('status'),/HTTPS \/ CA \/ hostname: OK/);
  const code=await f.request('/api/pairing/start','POST',{}, {'X-Pairing-Admin':'test-secret-only-not-for-production-123456'});assert.equal(code.status,201);
  const claim=await f.request('/api/pairing/claim','POST',{code:code.data.code,name:'restart-test'});assert.equal(claim.status,201);
  await f.cli('stop');assert.match(await f.cli('status'),/Port: not listening/);await f.cli('start');original=JSON.parse(await readFile(join(f.home,'service.json'),'utf8'));
  assert.equal((await f.request('/api/pairing/status','GET',undefined,{'X-Device-Token':claim.data.token})).status,200);
  other=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});await new Promise<void>((resolve,reject)=>{other!.once('spawn',resolve);other!.once('error',reject);});
  await writeFile(join(f.home,'service.json'),JSON.stringify({...original,pid:other.pid}));assert.match(await f.cli('stop',false),/identity mismatch/i);assert.equal(other.exitCode,null);assert.equal((await f.request('/api/pairing/status','GET',undefined,{'X-Device-Token':claim.data.token})).status,200);
  await writeFile(join(f.home,'service.json'),JSON.stringify(original));assert.match(await f.cli('stop'),/Stopped verified process/);
 }finally{if(original){await writeFile(join(f.home,'service.json'),JSON.stringify(original));await f.cli('stop').catch(()=>{});}other?.kill();await rm(f.home,{recursive:true,force:true});}
});

test('service launcher refuses occupied non-HTTPS port and unavailable configured IP',{skip:!available,timeout:60000},async()=>{
 const f=await fixture();const occupied=net.createServer(socket=>socket.destroy());try{await new Promise<void>(resolve=>occupied.listen(f.port,'127.0.0.1',resolve));assert.match(await f.cli('start',false),/Service operation failed/);assert.ok(occupied.listening);assert.equal(existsSync(join(f.home,'service.json')),false);await new Promise<void>(resolve=>occupied.close(()=>resolve()));await writeFile(join(f.home,'service-config.json'),JSON.stringify({...f.config,address:'203.0.113.253'}));assert.match(await f.cli('start',false),/LAN IP is not present/);assert.equal(existsSync(join(f.home,'service.json')),false);}finally{if(occupied.listening)await new Promise<void>(resolve=>occupied.close(()=>resolve()));await rm(f.home,{recursive:true,force:true});}
});
