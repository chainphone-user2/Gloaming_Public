import 'fake-indexeddb/auto';import {test} from 'node:test';import assert from 'node:assert/strict';import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';
test('duplicate identities and session isolation persist after reopening',async()=>{const name=crypto.randomUUID(),r=new Repository(name),w=new Workspace(r);const a=await w.character('角色','原卡'),b=await w.character('角色','副本');assert.equal(b.name,'角色_(1)');assert.notEqual(a.id,b.id);const s=await w.session(a.id,'主线',''),other=await w.session(a.id,'支线','');await w.message(s.id,'主线消息');assert.equal((await r.list()).filter(x=>x.kind==='message'&&x.sessionId===other.id).length,0);await r.close();const again=new Repository(name);assert.equal((await again.list()).filter(x=>x.kind==='message').length,1);await again.close();});
test('stale writes rejected without recording extra changes',async()=>{const r=new Repository(crypto.randomUUID()),w=new Workspace(r);const a=await w.character('人物','旧');await w.save({...a,description:'新'});await assert.rejects(()=>w.save({...a,description:'过期'}));assert.equal((await r.changes()).length,2);const all=await r.list();assert.equal(all[0].kind==='character'&&all[0].description,'新');await r.close();});
test('chapter edits retain revision lineage and device identity',async()=>{const r=new Repository(crypto.randomUUID()),w=new Workspace(r);const p=await w.project('小说'),c=await w.chapter(p.id,'第一章');const saved=await w.save({...c,body:'正文',notes:'便笺'});assert.equal(saved.parentRevision,c.revision);assert.equal(new Set((await r.changes()).map(x=>x.deviceId)).size,1);await r.close();});

test('LAN HTTP without randomUUID supports creating and reopening records',async()=>{
 const descriptor=Object.getOwnPropertyDescriptor(globalThis.crypto,'randomUUID');
 const name=crypto.randomUUID();
 Object.defineProperty(globalThis.crypto,'randomUUID',{value:undefined,configurable:true});
 try{
  const r=new Repository(name),w=new Workspace(r);
  const c=await w.character('手机人物',''),p=await w.project('手机项目');
  await w.chapter(p.id,'手机章节');
  const ids=[c.id,p.id,...(await r.changes()).flatMap(x=>[x.id,x.revision,x.deviceId])];
  for(const id of ids)assert.match(id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(c.id,p.id);
  await r.close();
  const reopened=new Repository(name);assert.equal((await reopened.list()).length,3);await reopened.close();
 }finally{if(descriptor)Object.defineProperty(globalThis.crypto,'randomUUID',descriptor);else Reflect.deleteProperty(globalThis.crypto,'randomUUID');}
});

test('writing restore retains displaced body and does not roll back notes',async()=>{
 let clock=0;const r=new Repository(crypto.randomUUID(),()=>clock+=1800001),w=new Workspace(r);
 const p=await w.project('小说');let c=await w.chapter(p.id,'第一章');
 c=await w.save({...c,body:'版本一'});c=await w.save({...c,body:'版本二',notes:'现在的便笺'});
 const history=await r.history(c.id);const first=history.find(h=>h.chapter.body==='版本一')!;
 assert.ok(first);assert.equal(history.length,2);
 const restored=await w.restoreChapter(c,first);
 assert.equal(restored.body,'版本一');assert.equal(restored.notes,'现在的便笺');
 assert.ok((await r.history(c.id)).some(h=>h.chapter.body==='版本二'));
 const count=(await r.history(c.id)).length;
 await assert.rejects(()=>w.restoreChapter(c,first));assert.equal((await r.history(c.id)).length,count);
 const noted=await w.save({...restored,notes:'仅便笺变化'});assert.equal((await r.history(c.id)).length,count);
 const other=await w.chapter(p.id,'其他章节');assert.throws(()=>w.restoreChapter(other,first));
 await w.character('人物','');assert.equal((await r.history()).length,count);
 await r.close();
});
test('version one database upgrades without losing original records',async()=>{
 const name=crypto.randomUUID();
 await new Promise<void>((resolve,reject)=>{const request=indexedDB.open(name,1);request.onupgradeneeded=()=>{const db=request.result;db.createObjectStore('records',{keyPath:'id'});db.createObjectStore('changes',{keyPath:'id'});db.createObjectStore('meta');};request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result;const tx=db.transaction('meta','readwrite');tx.objectStore('meta').put('old-device','deviceId');tx.oncomplete=()=>{db.close();resolve();};};});
 const r=new Repository(name);assert.equal(await r.deviceId(),'old-device');assert.deepEqual(await r.history(),[]);
 const w=new Workspace(r);const p=await w.project('升级后项目');let c=await w.chapter(p.id,'正文');await w.save({...c,body:'可以保存'});assert.equal((await r.history(c.id)).length,1);await r.close();
});

test('repeated restores reuse snapshots while new edits remain recoverable',async()=>{
 let clock=0;const name=crypto.randomUUID(),r=new Repository(name,()=>clock+=1800001),w=new Workspace(r);
 const p=await w.project('恢复测试');let c=await w.chapter(p.id,'标题');
 c=await w.save({...c,body:'一'});c=await w.save({...c,body:'二'});
 c=await w.restoreChapter(c,(await r.history(c.id)).find(h=>h.chapter.body==='一')!);
 const initial=await r.history(c.id);
 for(let i=0;i<8;i++)c=await w.restoreChapter(c,initial.find(h=>h.chapter.body===(i%2===0?'二':'一'))!);
 assert.equal((await r.history(c.id)).length,initial.length);
 c=await w.save({...c,body:'新文字'});
 c=await w.restoreChapter(c,initial.find(h=>h.chapter.body==='一')!);
 assert.equal((await r.history(c.id)).length,initial.length+1);
 assert.ok((await r.history(c.id)).some(h=>h.chapter.body==='新文字'));
 c=await w.save({...c,title:'不同标题'});
 await w.save({...c,body:'下一段'});
 assert.ok((await r.history(c.id)).some(h=>h.chapter.title==='不同标题'&&h.chapter.body==='一'));
 await r.close();const reopened=new Repository(name);assert.equal((await reopened.history(c.id)).length,initial.length+2);await reopened.close();
});

test('manual history deletion removes old duplicate snapshots but leaves current chapter intact',async()=>{
 let clock=0;const name=crypto.randomUUID(),r=new Repository(name,()=>clock+=1800001),w=new Workspace(r);const p=await w.project('删除测试');let c=await w.chapter(p.id,'第一章');
 c=await w.save({...c,body:'旧正文'});c=await w.save({...c,body:'当前正文'});
 const selected=(await r.history(c.id)).find(h=>h.chapter.body==='旧正文')!;
 await new Promise<void>((resolve,reject)=>{const request=indexedDB.open(name);request.onerror=()=>reject(request.error);request.onsuccess=()=>{const db=request.result,tx=db.transaction('history','readwrite');tx.objectStore('history').put({...selected,id:crypto.randomUUID()});tx.oncomplete=()=>{db.close();resolve();};tx.onerror=()=>reject(tx.error);};});
 const count=(await r.history(c.id)).length;
 await assert.rejects(()=>r.deleteHistory('other-chapter',selected.id));assert.equal((await r.history(c.id)).length,count);
 await r.deleteHistory(c.id,selected.id);assert.equal((await r.history(c.id)).length,count-1);
 assert.ok(!(await r.history(c.id)).some(h=>h.chapter.body==='旧正文'));
 assert.equal((await r.list()).find(x=>x.id===c.id)?.revision,c.revision);
 await r.close();const again=new Repository(name);assert.ok(!(await again.history(c.id)).some(h=>h.chapter.body==='旧正文'));await again.close();
});
test('model key is separate from ordinary data and settings',async()=>{
 const r=new Repository(crypto.randomUUID());await r.setSetting('modelKey','test-secret',true);await r.setSetting('modelConfig',{model:'example'});
 assert.equal(await r.setting('modelKey'),undefined);assert.equal(await r.setting('modelKey',true),'test-secret');assert.equal(JSON.stringify(await r.list()).includes('test-secret'),false);await r.close();
});

test('message edit preserves original placement and deletion keeps later replies',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r);const c=await w.character('人物',''),s=await w.session(c.id,'会话','');
 const first=await w.message(s.id,'旧文字'),later=await w.message(s.id,'后续回复','assistant');
 const edited=await w.editMessage(first,'新文字');assert.equal(edited.createdAt,first.createdAt);assert.equal(edited.id,first.id);assert.throws(()=>w.editMessage(edited,' '));
 const deleted=await w.deleteMessage(edited);assert.ok(deleted.deletedAt);const all=await r.list();assert.ok(all.some(x=>x.id===later.id&&!x.deletedAt));assert.ok((await r.changes()).some(x=>x.entityId===first.id&&x.operation==='delete'));await r.close();
});
