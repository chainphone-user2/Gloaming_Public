import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request as httpRequest} from 'node:http';
import {mkdtemp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DeviceSync,atomicJson} from '../server/device-sync';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {syncRound,SyncHttpError} from '../src/services/auto-sync';
import type {Character} from '../src/core/models';
import {stamp,type Session,type Project,type Chapter} from '../src/core/models';
import {deleteCharacter} from '../src/services/character-delete';
import {deleteSession} from '../src/services/message-actions';
import {dependencyIssues,dependencyConflictKey,SyncDependencyError,type DependencyConflict} from '../src/services/sync-dependencies';

async function fixture(persist=atomicJson){const dir=await mkdtemp(join(tmpdir(),'workbench-auto-')),path=join(dir,'devices.json');let server:ReturnType<typeof createServer>;let base='';const boot=async()=>{const service=new DeviceSync(path,undefined,persist);server=createServer(async(req,res)=>{await service.handle(req,res,new URL(req.url!,base),async()=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);return Buffer.concat(chunks).toString();});});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));base=`http://127.0.0.1:${(server.address() as {port:number}).port}`;};await boot();const api=async(path:string,body?:unknown,token?:string,admin=false)=>fetch(base+path,{method:body===undefined?'GET':'POST',headers:{'Content-Type':'application/json',...(token?{'X-Device-Token':token}:{}),...(admin?{'X-Pairing-Admin':'auto-test-secret'}:{})},body:body===undefined?undefined:JSON.stringify(body)});const code=async()=>{const response=await api('/api/pairing/start',{},undefined,true);assert.equal(response.status,201);return (await response.json()).code;};const pair=async(deviceId:string)=>{const response=await api('/api/pairing/claim',{code:await code(),deviceId,name:deviceId});assert.equal(response.status,201);return await response.json() as {token:string;id:string};};return {path,api,code,pair,base:()=>base,fetcher:((input,init)=>fetch(base+String(input),init)) as typeof fetch,restart:async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await boot();},close:()=>new Promise<void>(resolve=>server.close(()=>resolve()))};}

test('serialized atomic claims survive delayed write, failed write, retry and restart',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';let fail=false,hold=false,release=()=>{},entered=()=>{};const started=new Promise<void>(resolve=>entered=resolve),gate=new Promise<void>(resolve=>release=resolve);let writes=0;
 const f=await fixture(async(path,value)=>{writes++;if(hold){hold=false;entered();await gate;}if(fail){fail=false;throw Error('disk full');}await atomicJson(path,value);});
 try{const first=await f.pair('one'),codeA=await f.code(),codeB=await f.code();hold=true;const a=f.api('/api/pairing/claim',{code:codeA,deviceId:'two'});await started;const b=f.api('/api/pairing/claim',{code:codeB,deviceId:'three'});release();const tokens=await Promise.all([a,b].map(async response=>{const r=await response;assert.equal(r.status,201);return (await r.json()).token;}));const old=await readFile(f.path,'utf8'),retryCode=await f.code();fail=true;assert.equal((await f.api('/api/pairing/claim',{code:retryCode,deviceId:'retry'})).status,503);assert.equal(await readFile(f.path,'utf8'),old);assert.equal((await f.api('/api/pairing/status',undefined,first.token)).status,200);const count=writes;assert.equal((await f.api('/api/pairing/status')).status,401);assert.equal(writes,count);const retry=await f.api('/api/pairing/claim',{code:retryCode,deviceId:'retry'});assert.equal(retry.status,201);tokens.push((await retry.json()).token,first.token);await f.restart();for(const token of tokens)assert.equal((await f.api('/api/pairing/status',undefined,token)).status,200);assert.ok(! (await readFile(f.path,'utf8')).includes(first.token),'disk stores token hashes');}finally{await f.close();}
});

test('two replicas converge after offline edits, response loss, concurrent local edits and deletion',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture(),a=new Repository(crypto.randomUUID()),b=new Repository(crypto.randomUUID());
 try{const wa=new Workspace(a),actor=await wa.character('original',''),ta=await f.pair(await a.deviceId()),tb=await f.pair(await b.deviceId());
  const lost:typeof fetch=async(input,init)=>{await f.fetcher(input,init);throw Error('response lost');};await assert.rejects(()=>syncRound(a,ta.token,lost),/response lost/);assert.equal((await a.autoSyncSnapshot()).checkpoint.cursor,0);await syncRound(a,ta.token,f.fetcher);await syncRound(b,tb.token,f.fetcher);assert.equal((await b.list()).length,1);
  const before=actor.revision;await a.put({...actor,name:'A offline'});const rb=(await b.list())[0] as Character;await b.put({...rb,name:'B offline'});await syncRound(a,ta.token,f.fetcher);const report=await syncRound(b,tb.token,f.fetcher);assert.ok(report.conflicts>=1);await syncRound(a,ta.token,f.fetcher);assert.equal((await a.list())[0].revision,(await b.list())[0].revision);assert.equal(((await a.list())[0] as Character).name,'B offline');assert.notEqual((await a.list())[0].revision,before);
  const changeDuring:typeof fetch=async(input,init)=>{const response=await f.fetcher(input,init);const current=(await a.list())[0] as Character;await a.put({...current,name:'new while receiving'});return response;};await assert.rejects(()=>syncRound(a,ta.token,changeDuring),/本机资料已变化/);assert.equal(((await a.list())[0] as Character).name,'new while receiving');await syncRound(a,ta.token,f.fetcher);await syncRound(b,tb.token,f.fetcher);
  const current=(await b.list())[0];await b.put({...current,deletedAt:new Date().toISOString()});await syncRound(b,tb.token,f.fetcher);await syncRound(a,ta.token,f.fetcher);assert.ok((await a.list())[0].deletedAt);const noOp=await syncRound(a,ta.token,f.fetcher);assert.equal(noOp.sent,0);assert.equal(noOp.received,0);await f.restart();assert.equal((await f.api('/api/pairing/status',undefined,ta.token)).status,200);assert.equal((await syncRound(a,ta.token,f.fetcher)).received,0);
 }finally{await a.close();await b.close();await f.close();}
});

test('revoked, mismatched and anonymous requests cannot exchange; revocation beats a slow upload',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture(),repo=new Repository(crypto.randomUUID());
 try{const identity=await repo.deviceId(),device=await f.pair(identity);assert.equal((await f.api('/api/sync/exchange',{})).status,401);assert.equal((await f.api('/api/sync/exchange',{deviceId:'someone else'},device.token)).status,403);
 const response=new Promise<number>((resolve,reject)=>{const url=new URL(f.base()+'/api/sync/exchange'),req=httpRequest(url,{method:'POST',headers:{'X-Device-Token':device.token,'Content-Type':'application/json','Transfer-Encoding':'chunked'}},res=>{res.resume();resolve(res.statusCode!);});req.on('error',reject);req.write('{');void f.api('/api/pairing/revoke',{id:device.id},undefined,true).then(async r=>{assert.equal(r.status,200);req.end('}');});});assert.equal(await response,401);await f.restart();assert.equal((await f.api('/api/pairing/status',undefined,device.token)).status,401);await assert.rejects(()=>syncRound(repo,device.token,f.fetcher),error=>error instanceof SyncHttpError&&error.status===401);
 }finally{await repo.close();await f.close();}
});

test('cancel before applying a response leaves records and cursor unchanged',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture(),repo=new Repository(crypto.randomUUID());try{await new Workspace(repo).character('cancel test','');const device=await f.pair(await repo.deviceId()),abort=new AbortController();const fetcher:typeof fetch=async(input,init)=>{const response=await f.fetcher(input,init);const copy=await response.json();abort.abort();return Response.json(copy);};await assert.rejects(()=>syncRound(repo,device.token,fetcher,abort.signal));assert.equal((await repo.autoSyncSnapshot()).checkpoint.cursor,0);await syncRound(repo,device.token,f.fetcher);assert.ok((await repo.autoSyncSnapshot()).checkpoint.cursor>0);}finally{await repo.close();await f.close();}
});

test('pagination sends all batches before applying remote data, and preserves durable conflict reports',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture(),a=new Repository(crypto.randomUUID()),b=new Repository(crypto.randomUUID());try{const wa=new Workspace(a);for(let i=0;i<205;i++)await wa.character('batch '+i,'');const ta=await f.pair(await a.deviceId()),tb=await f.pair(await b.deviceId());let report=await syncRound(a,ta.token,f.fetcher);assert.equal(report.sent,200);assert.equal(report.received,0);assert.equal((await a.autoSyncSnapshot()).checkpoint.cursor,0);do{report=await syncRound(a,ta.token,f.fetcher);}while(report.more);do{report=await syncRound(b,tb.token,f.fetcher);}while(report.more);assert.equal((await b.list()).length,205);const original=(await a.list())[0] as Character;await a.put({...original,name:'side A'});await b.put({...original,name:'side B'});await syncRound(a,ta.token,f.fetcher);await syncRound(b,tb.token,f.fetcher);await syncRound(a,ta.token,f.fetcher);await syncRound(a,ta.token,f.fetcher);assert.ok((await a.setting<any[]>('autoSyncConflictReports'))!.length>0);assert.equal((await syncRound(b,tb.token,f.fetcher)).sent,0);}finally{await a.close();await b.close();await f.close();}
});

test('an active generation in another tab defers record application and cursor acknowledgement',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture(),a=new Repository(crypto.randomUUID()),b=new Repository(crypto.randomUUID());try{const w=new Workspace(a),actor=await w.character('busy',''),session=await w.session(actor.id,'session',''),ta=await f.pair(await a.deviceId()),tb=await f.pair(await b.deviceId());await syncRound(a,ta.token,f.fetcher);await syncRound(b,tb.token,f.fetcher);const oldCursor=(await b.autoSyncSnapshot()).checkpoint.cursor;await b.beginGeneration(session.id,'active-test');await a.put({...actor,name:'changed remotely'});await syncRound(a,ta.token,f.fetcher);await assert.rejects(()=>syncRound(b,tb.token,f.fetcher),/其他窗口仍在生成/);assert.equal((await b.autoSyncSnapshot()).checkpoint.cursor,oldCursor);await b.endGeneration(session.id,'active-test');await syncRound(b,tb.token,f.fetcher);assert.ok((await b.list()).some(record=>(record as Character).name==='changed remotely'));}finally{await a.close();await b.close();await f.close();}
});

test('multi-page history is staged durably and never rolls a current record back to an old page',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture(),a=new Repository(crypto.randomUUID()),bName=crypto.randomUUID();let b=new Repository(bName);try{const wa=new Workspace(a);let actor=await wa.character('version 0','');for(let i=1;i<=205;i++)actor=await a.put({...actor,name:'version '+i});const ta=await f.pair(await a.deviceId()),tb=await f.pair(await b.deviceId());let round=await syncRound(a,ta.token,f.fetcher);assert.ok(round.more);round=await syncRound(a,ta.token,f.fetcher);assert.ok(round.more);assert.equal(((await a.list())[0] as Character).name,'version 205');while(round.more)round=await syncRound(a,ta.token,f.fetcher);const first=await syncRound(b,tb.token,f.fetcher);assert.ok(first.more);assert.equal((await b.list()).length,0);assert.ok((await b.setting<any[]>('autoSyncStaging'))!.length);await b.close();b=new Repository(bName);const final=await syncRound(b,tb.token,f.fetcher);assert.equal(final.more,false);assert.equal(((await b.list())[0] as Character).name,'version 205');assert.equal(await b.setting('autoSyncStaging'),undefined);}finally{await a.close();await b.close();await f.close();}
});

test('self revocation ignores presence of admin credentials but ordinary devices cannot revoke others',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture();try{const a=await f.pair('self-a'),b=await f.pair('self-b');assert.equal((await f.api('/api/pairing/revoke',{id:b.id},a.token)).status,403);assert.equal((await f.api('/api/pairing/revoke',{},a.token,true)).status,200);assert.equal((await f.api('/api/pairing/status',undefined,a.token)).status,401);assert.equal((await f.api('/api/pairing/status',undefined,b.token)).status,200);await f.restart();assert.equal((await f.api('/api/pairing/status',undefined,a.token)).status,401);assert.equal((await f.api('/api/pairing/revoke',{scope:'self'},b.token,true)).status,200);await f.restart();assert.equal((await f.api('/api/pairing/status',undefined,b.token)).status,401);}finally{await f.close();}
});

for(const mode of ['new-session','new-session-reversed','edit-session','message-summary','ancestor-chain','new-chapter','edit-chapter'] as const)test('dependency conflict retains valid records and recovers explicitly: '+mode,async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture(),a=new Repository(crypto.randomUUID()),bName=crypto.randomUUID();let b=new Repository(bName);
 try{const wa=new Workspace(a);const actor=await wa.character('parent',''),project=await wa.project('project');let session:Session|undefined,chapter:Chapter|undefined;
 if(['edit-session','message-summary','ancestor-chain'].includes(mode))session=await wa.session(actor.id,'before','');
 if(mode==='edit-chapter')chapter=await wa.chapter(project.id,'before');
 const ta=await f.pair(await a.deviceId()),tb=await f.pair(await b.deviceId());await syncRound(a,ta.token,f.fetcher);await syncRound(b,tb.token,f.fetcher);const wb=new Workspace(b);
 if(mode.startsWith('new-session'))session=await wb.session(actor.id,'offline new session','keep this');
 if(mode==='edit-session')session=await b.put({...session!,title:'offline edited session'});
 if(mode==='message-summary'||mode==='ancestor-chain'){const message=await wb.message(session!.id,'offline message must survive');await b.put({...stamp('summary'),kind:'summary',sessionId:session!.id,text:'offline summary must survive',sources:[{id:message.id,text:message.text}],from:1,to:1,model:'test'});}
 if(mode==='new-chapter')chapter=await wb.chapter(project.id,'offline chapter');
 if(mode==='edit-chapter')chapter=await b.put({...chapter!,body:'offline chapter body'});
 if(mode.includes('chapter'))await a.command(records=>records.filter(record=>record.id===project.id||record.kind==='chapter'&&record.projectId===project.id).map(record=>({...record,deletedAt:new Date().toISOString()})));
 else if(mode==='message-summary')await deleteSession(a,session!);else await deleteCharacter(a,actor,null);
 if(mode==='new-session-reversed')await syncRound(b,tb.token,f.fetcher);
 const aBefore=await a.list(),aCursor=(await a.autoSyncSnapshot()).checkpoint.cursor;
 if(mode==='new-session-reversed'){await assert.rejects(()=>syncRound(a,ta.token,f.fetcher),SyncDependencyError);assert.deepEqual(await a.list(),aBefore);assert.equal((await a.autoSyncSnapshot()).checkpoint.cursor,aCursor);}else await syncRound(a,ta.token,f.fetcher);
 const bBefore=await b.list(),cursor=(await b.autoSyncSnapshot()).checkpoint.cursor;
 await assert.rejects(()=>syncRound(b,tb.token,f.fetcher),SyncDependencyError);assert.deepEqual(await b.list(),bBefore);assert.equal((await b.autoSyncSnapshot()).checkpoint.cursor,cursor);assert.deepEqual(dependencyIssues(await b.list()),[]);
 const report=await b.setting<DependencyConflict>(dependencyConflictKey);assert.ok(report?.issues.length);assert.ok(mode==='new-session-reversed'&&(await b.list()).some(record=>record.id===session!.id)||report!.pending.some(event=>mode.includes('chapter')?event.change.record.id===chapter!.id:event.change.record.kind==='session'||event.change.record.kind==='message'));
 // Report and staging survive closing the DB before a user chooses recovery.
 await b.close();b=new Repository(bName);await b.recoverAutoSyncDependencies();await syncRound(b,tb.token,f.fetcher);await syncRound(a,ta.token,f.fetcher);
 assert.deepEqual(dependencyIssues(await a.list()),[]);assert.deepEqual(dependencyIssues(await b.list()),[]);assert.equal(await b.setting(dependencyConflictKey),undefined);assert.equal(await b.setting('autoSyncStaging'),undefined);
 const editable=(await a.list()).find(record=>record.id===(chapter?.id??session!.id))!;assert.ok(!editable.deletedAt);await a.put(editable);await syncRound(a,ta.token,f.fetcher);await syncRound(b,tb.token,f.fetcher);
 const ra=new Map((await a.list()).map(record=>[record.id,record.revision]));for(const record of await b.list())assert.equal(ra.get(record.id),record.revision);
 if(mode==='message-summary'||mode==='ancestor-chain'){assert.ok((await a.list()).some(record=>record.kind==='message'&&record.text==='offline message must survive'&&!record.deletedAt));assert.ok((await a.list()).some(record=>record.kind==='summary'&&record.text==='offline summary must survive'&&!record.deletedAt));}
 assert.equal((await syncRound(a,ta.token,f.fetcher)).sent,0);assert.equal((await syncRound(b,tb.token,f.fetcher)).received,0);
 }finally{await a.close();await b.close();await f.close();}
});

test('dependency validation waits for all pages; a missing parent is retained without partial record commit',async()=>{
 const r=new Repository(crypto.randomUUID());try{const actor={...stamp('character'),kind:'character' as const,name:'page parent',description:''},session={...stamp('session'),kind:'session' as const,characterId:actor.id,title:'child first',background:''};
 const event=(record:any,sequence:number)=>({sequence,sourceDeviceId:'remote',conflict:false,change:{id:crypto.randomUUID(),sequence,deviceId:'remote',entityId:record.id,record,revision:record.revision,parentRevision:record.parentRevision,changedAt:record.updatedAt,operation:'put' as const}});
 let expected=await r.autoSyncSnapshot();await r.commitAutoSync(expected,{serverId:'test',sent:0,cursor:1},[event(session,1)],undefined,true);assert.equal((await r.list()).length,0);expected=await r.autoSyncSnapshot();await r.commitAutoSync(expected,{serverId:'test',sent:0,cursor:2},[event(actor,2)]);assert.equal((await r.list()).length,2);
 const orphan={...session,id:crypto.randomUUID(),characterId:'genuinely-missing'};expected=await r.autoSyncSnapshot();await assert.rejects(()=>r.commitAutoSync(expected,{serverId:'test',sent:0,cursor:3},[event(orphan,3)]),SyncDependencyError);assert.equal((await r.list()).length,2);assert.equal((await r.autoSyncSnapshot()).checkpoint.cursor,2);const report=await r.setting<DependencyConflict>(dependencyConflictKey);assert.equal(report!.issues[0].reason,'missing');await assert.rejects(()=>r.recoverAutoSyncDependencies(),/缺少可恢复/);assert.equal((await r.list()).length,2);
 }finally{await r.close();}
});

test('recovery refuses a stale report after local parent edits, then rechecking converges safely',async()=>{
 process.env.MOBILE_PAIRING_SECRET='auto-test-secret';const f=await fixture(),a=new Repository(crypto.randomUUID()),b=new Repository(crypto.randomUUID());try{const actor=await new Workspace(a).character('original',''),ta=await f.pair(await a.deviceId()),tb=await f.pair(await b.deviceId());await syncRound(a,ta.token,f.fetcher);await syncRound(b,tb.token,f.fetcher);await new Workspace(b).session(actor.id,'new','');await deleteCharacter(a,actor,null);await syncRound(a,ta.token,f.fetcher);await assert.rejects(()=>syncRound(b,tb.token,f.fetcher),SyncDependencyError);await b.put({...actor,name:'new edit after report'});const before=await b.list(),changes=(await b.changes()).length;await assert.rejects(()=>b.recoverAutoSyncDependencies(),/父级资料已变化/);assert.deepEqual(await b.list(),before);assert.equal((await b.changes()).length,changes);await syncRound(b,tb.token,f.fetcher);await syncRound(a,ta.token,f.fetcher);assert.deepEqual(dependencyIssues(await a.list()),[]);assert.ok((await a.list()).some(record=>record.kind==='character'&&record.name==='new edit after report'));}finally{await a.close();await b.close();await f.close();}
});
