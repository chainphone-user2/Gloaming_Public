import 'fake-indexeddb/auto';import {test} from 'node:test';import assert from 'node:assert/strict';import {stamp} from '../src/core/models';import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';import {maybeSummarize} from '../src/services/auto-summary';import {createConversation} from '../src/services/memory/conversations';
test('new sessions default to automatic summary, covers floor batches and does not repeat paid calls for covered messages',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r),c=await w.character('角色','');let s=await w.session(c.id,'测试','');await w.message(s.id,'你好');await w.message(s.id,'你好呀','assistant');const original=globalThis.fetch;let calls=0;globalThis.fetch=async()=>{calls++;return Response.json({choices:[{message:{content:'双方打招呼。'}}]});};const config={kind:'openai' as const,baseUrl:'https://example.test/v1',model:'model'};
 try{assert.equal(s.autoSummary,true);assert.equal(s.summaryEvery,20);assert.equal(await maybeSummarize(r,s,config,'key'),'');assert.equal(calls,0);s=await w.save({...s,autoSummary:true,summaryEvery:2});assert.ok((await maybeSummarize(r,s,config,'key')).includes('已保存'));assert.equal(calls,1);await maybeSummarize(r,s,config,'key');assert.equal(calls,1);const summary=(await r.list()).find(x=>x.kind==='summary');assert.ok(summary?.kind==='summary'&&summary.sources.length===2);assert.equal((await r.list()).filter(x=>x.kind==='message').length,2);}finally{globalThis.fetch=original;await r.close();}
});

test('maybeSummarize skips incomplete historical floors instead of deadlocking subsequent summaries',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r),c=await w.character('角色','');
 let s=await createConversation(r,c.id,'跳过中断楼层','',{type:'main'});
 s=await w.save({...s,autoSummary:true,summaryEvery:3});
 await w.message(s.id,'第1楼','user');
 await w.message(s.id,'第2楼中断','assistant',true);
 await w.message(s.id,'第3楼','user');
 await w.message(s.id,'第4楼正常','assistant');
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({choices:[{message:{content:JSON.stringify({summary:'跳过中断楼层后的摘要',title:'第1—4楼',keywords:['第3楼'],dictionary:[]})}}]});};
 const config={kind:'openai' as const,baseUrl:'https://example.test/v1',model:'model'};
 try{
  const res=await maybeSummarize(r,s,config,'key');
  assert.ok(res.includes('已保存'),`unexpected result: ${res}`);
  assert.equal(calls,1);
  const summary=(await r.list()).find(x=>x.kind==='summary');
  assert.ok(summary?.kind==='summary');
  assert.equal(summary.from,1);
  assert.equal(summary.to,4);
  assert.equal(summary.sources.length,3);
 }finally{globalThis.fetch=original;await r.close();}
});

test('maybeSummarize skips past an earlier manual-conflict window to summarize later uncovered floors',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r),c=await w.character('角色','');
 let s=await w.session(c.id,'跳过冲突区间','');
 s=await w.save({...s,autoSummary:true,summaryEvery:2});
 const m1=await w.message(s.id,'第1楼','user');
 const m2=await w.message(s.id,'第2楼','assistant');
 await w.message(s.id,'第3楼','user');
 await w.message(s.id,'第4楼','assistant');
 // Create a legacy manually edited worldEntry claiming floors 1-2 with no active Summary record covering m1/m2
 await r.put({...stamp('worldBook'),id:'manual-hist-book',kind:'worldBook',title:'历史书',enabled:true,binding:'manual'});
 s=await w.save({...s,historyBookId:'manual-hist-book',worldBookIds:['manual-hist-book']});
 await r.put({
  ...stamp('worldEntry'),
  kind:'worldEntry',
  bookId:'manual-hist-book',
  title:'第1—2楼 · 人工手改版',
  content:'手改内容',
  category:'memory',
  enabled:true,
  historyRange:{from:1,to:2},
  historySources:[{id:m1.id,text:m1.text},{id:m2.id,text:m2.text}],
  historySessionId:s.id,
 } as any);
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({choices:[{message:{content:'第3—4楼干净区间自动摘要。'}}]});};
 const config={kind:'openai' as const,baseUrl:'https://example.test/v1',model:'model'};
 try{
  const res=await maybeSummarize(r,s,config,'key');
  assert.ok(res.includes('已保存'),`unexpected result: ${res}`);
  assert.equal(calls,1);
  const summary=(await r.list()).find(x=>x.kind==='summary');
  assert.ok(summary?.kind==='summary');
  assert.equal(summary.from,3);
  assert.equal(summary.to,4);
 }finally{globalThis.fetch=original;await r.close();}
});
