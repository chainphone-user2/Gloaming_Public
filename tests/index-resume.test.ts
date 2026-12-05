import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {buildIndex,defaultRag,indexText,type VectorIndex,type VectorIndexDraft,type VectorIndexDraftSummary,type IndexBuildProgress} from '../src/services/rag';
import {indexSources} from '../src/services/index-sources';
import {exportSnapshot} from '../src/services/snapshot';
import {clearLogs,listLogs} from '../src/services/app-log';
const google={...defaultRag,enabled:true,rerank:false,embedFormat:'openai' as const,model:'gemini-embedding-2',embedUrl:'https://generativelanguage.googleapis.com/v1beta/openai/embeddings'};
const sources=Array.from({length:12},(_,i)=>({id:'source-'+i,scope:'world',text:'synthetic item '+i}));
const scalar=(text:string)=>Response.json({data:[{embedding:[text.length,1]}]});

test('Google progress survives failure and reopen; paid completed inputs are reused and private cache is not exported',async()=>{
 const name=crypto.randomUUID();let r=new Repository(name);const original=fetch,calls:string[]=[],progress:IndexBuildProgress[]=[];let fail=true,storyEvents=0,progressEvents=0;
 try{
  await r.setSetting('ragConfig',google);const off=r.onChange(()=>storyEvents++),offProgress=r.onIndexProgress(()=>progressEvents++);
  globalThis.fetch=async(_url,init)=>{const text=JSON.parse(String(init?.body)).input;assert.equal(typeof text,'string');calls.push(text);if(fail&&calls.length===6)return new Response('',{status:503});return scalar(text);};
  await assert.rejects(buildIndex(r,google,sources,undefined,undefined,p=>progress.push(p)),/503/);
  assert.equal(await r.setting('vectorIndex'),undefined);const summary=await r.setting<VectorIndexDraftSummary>('vectorIndexDraft');assert.equal(summary?.items.length,5);assert.ok(summary?.items.every(item=>!('vector' in item)));
  const draft=await r.indexProgressState<VectorIndexDraft>();assert.equal(draft.value?.items.length,5);assert.ok(draft.value?.items.every(item=>item.vector.length===2));
  assert.equal(storyEvents,0);assert.equal(progressEvents,5);assert.equal(progress.at(-1)?.saved,5);assert.equal(progress.at(-1)?.phase,'stopped');
  const exported=JSON.stringify(await exportSnapshot(r));assert.ok(!exported.includes('vectorIndexDraft'));assert.ok(!exported.includes('synthetic item'));
  off();offProgress();await r.close();r=new Repository(name);fail=false;
  const built=await buildIndex(r,google,sources);assert.equal(built.items.length,12);assert.equal(calls.length,13);
  for(const source of sources.slice(0,5))assert.equal(calls.filter(text=>text===source.text).length,1);
  assert.equal(await r.setting('vectorIndexDraft'),undefined);assert.equal(await r.setting('vectorIndexDraftItem:source-0'),undefined);
 }finally{globalThis.fetch=original;await r.close();}
});

test('stop retains the last completed vector and resumes without re-embedding it',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,controller=new AbortController();let calls=0;
 try{
  globalThis.fetch=async(_url,init)=>{calls++;return scalar(JSON.parse(String(init?.body)).input);};
  await assert.rejects(buildIndex(r,google,sources,controller.signal,undefined,p=>{if(p.completed===3)controller.abort();}),/停止/);
  assert.equal((await r.indexProgressState<VectorIndexDraft>()).value?.items.length,3);assert.equal(await r.setting('vectorIndex'),undefined);
  assert.equal((await buildIndex(r,google,sources)).items.length,12);assert.equal(calls,12);
 }finally{globalThis.fetch=original;await r.close();}
});

test('generic batch progress is retained across failure and unchanged entries are not repeated',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,inputs:string[][]=[];let fail=true;
 try{
  globalThis.fetch=async(_url,init)=>{const input=JSON.parse(String(init?.body)).input;inputs.push(input);if(fail&&inputs.length===2)return new Response('',{status:500});return Response.json({embeddings:input.map(()=>[1,0])});};
  await assert.rejects(buildIndex(r,defaultRag,sources),/500/);assert.equal((await r.indexProgressState<VectorIndexDraft>()).value?.items.length,8);
  fail=false;await buildIndex(r,defaultRag,sources);assert.deepEqual(inputs.map(v=>v.length),[8,4,4]);
 }finally{globalThis.fetch=original;await r.close();}
});

test('source edits only re-embed changed cached chunks and publish fresh source metadata',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,calls:string[]=[];let fail=true;
 try{
  const w=new Workspace(r),actor=await w.character('Synthetic',''),session=await w.session(actor.id,'Main','');
  const messages=[];for(let i=0;i<4;i++)messages.push(await w.message(session.id,'synthetic '+i));
  globalThis.fetch=async(_url,init)=>{const text=JSON.parse(String(init?.body)).input;calls.push(text);if(fail&&calls.length===4)return new Response('',{status:503});return scalar(text);};
  const before=indexSources(await r.list());await assert.rejects(buildIndex(r,google,before),/503/);
  // IDB lists by record ID, which is not message creation order. Edit a proven cached source.
  const edited=messages.find(m=>m.id===before[0].id)!;const retainedTexts=calls.slice(1,3);
  await w.save({...edited,text:'changed first input'});fail=false;const current=indexSources(await r.list());
  const built=await buildIndex(r,google,current);assert.equal(built.items.length,4);assert.ok(calls.includes(indexText(current.find(v=>v.id===edited.id)!)));
  for(const text of retainedTexts)assert.equal(calls.filter(v=>v===text).length,1);
  assert.equal(calls.length,6);
 }finally{globalThis.fetch=original;await r.close();}
});

test('new model progress never overwrites the old published index until final commit',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0,fail=true;
 try{
  const old:VectorIndex={model:'old',embedUrl:'/old',items:[],builtAt:'old'};await r.setSetting('vectorIndex',old);
  globalThis.fetch=async(_url,init)=>{calls++;if(fail&&calls===3)return new Response('',{status:503});return scalar(JSON.parse(String(init?.body)).input);};
  await assert.rejects(buildIndex(r,google,sources),/503/);assert.deepEqual(await r.setting('vectorIndex'),old);assert.equal((await r.indexProgressState<VectorIndexDraft>()).value?.items.length,2);
  fail=false;await buildIndex(r,google,sources);assert.equal((await r.setting<VectorIndex>('vectorIndex'))?.model,google.model);assert.equal(calls,13);
 }finally{globalThis.fetch=original;await r.close();}
});

test('progress notification reaches peer windows without story-change broadcasts',async()=>{
 const name=crypto.randomUUID(),a=new Repository(name),b=new Repository(name),original=fetch;let stories=0;
 try{
  a.onChange(()=>stories++);b.onChange(()=>stories++);
  let notify!:()=>void;const received=new Promise<void>(resolve=>notify=resolve);b.onIndexProgress(notify);
  globalThis.fetch=async(_url,init)=>scalar(JSON.parse(String(init?.body)).input);
  const controller=new AbortController();await assert.rejects(buildIndex(a,google,sources,controller.signal,undefined,p=>{if(p.completed===1)controller.abort();}),/停止/);
  await Promise.race([received,new Promise((_,reject)=>setTimeout(()=>reject(Error('no progress notification')),1500))]);assert.equal(stories,0);assert.equal((await b.indexProgressState<VectorIndexDraft>()).value?.items.length,1);
 }finally{globalThis.fetch=original;await a.close();await b.close();}
});

function gate(){let resolve!:()=>void;const promise=new Promise<void>(r=>resolve=r);return {promise,resolve};}
test('concurrent draft writers cannot overwrite or delete the leading task shards',async()=>{
 const name=crypto.randomUUID(),slow=new Repository(name),fast=new Repository(name),original=fetch,slowEntered=gate(),releaseSlow=gate(),fastEntered=gate(),releaseFast=gate();let calls=0;
 try{
  globalThis.fetch=async(_url,init)=>{const text=JSON.parse(String(init?.body)).input;calls++;if(calls===1){slowEntered.resolve();await releaseSlow.promise;return Response.json({data:[{embedding:[99,0]}]});}if(text===sources[2].text){fastEntered.resolve();await releaseFast.promise;}return Response.json({data:[{embedding:[1,0]}]});};
  const losing=buildIndex(slow,google,sources),rejected=assert.rejects(losing,/索引或检索配置已/);await slowEntered.promise;
  const winning=buildIndex(fast,google,sources);await fastEntered.promise;
  const before=await fast.indexProgressState<VectorIndexDraft>();assert.equal(before.value?.items.length,2);
  releaseSlow.resolve();await rejected;assert.deepEqual(await fast.indexProgressState<VectorIndexDraft>(),before);
  releaseFast.resolve();const index=await winning;assert.equal(index.items.length,12);assert.ok(index.items.every(item=>item.vector[0]===1));assert.equal(await fast.setting('vectorIndexDraft'),undefined);
 }finally{releaseSlow.resolve();releaseFast.resolve();globalThis.fetch=original;await slow.close();await fast.close();}
});

for(const change of ['key','model'] as const)test('in-flight '+change+' change stops via CAS and resumes with only compatible progress',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,entered=gate(),release=gate(),calls:{text:string;key:string|null}[]=[];let paused=true;
 try{
  await r.settingsBatch({ragConfig:google},{'retrievalKey:embedding':'old-synthetic-key','retrievalEndpoint:embedding':google.embedUrl});
  globalThis.fetch=async(_url,init)=>{const text=JSON.parse(String(init?.body)).input;calls.push({text,key:new Headers(init?.headers).get('Authorization')});if(paused&&calls.length===3){entered.resolve();await release.promise;}return scalar(text);};
  const pending=buildIndex(r,google,sources),rejected=assert.rejects(pending,/索引或检索配置已/);await entered.promise;
  const next=change==='key'?google:{...google,model:'different-model'};
  await r.settingsBatch({ragConfig:next},{'retrievalKey:embedding':'new-synthetic-key','retrievalEndpoint:embedding':next.embedUrl});release.resolve();await rejected;
  assert.equal((await r.indexProgressState<VectorIndexDraft>()).value?.items.length,2);assert.equal(await r.setting('vectorIndex'),undefined);
  paused=false;const progress:IndexBuildProgress[]=[];await buildIndex(r,next,sources,undefined,undefined,p=>progress.push(p));
  assert.equal(progress.at(-1)?.reused,change==='key'?2:0);assert.equal(calls.length,change==='key'?13:15);assert.equal(calls.at(-1)?.key,'Bearer new-synthetic-key');
 }finally{release.resolve();globalThis.fetch=original;await r.close();}
});

test('selected publish preserves other draft shards and full continuation reuses both official and draft vectors',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0,fail=true;
 try{
  globalThis.fetch=async(_url,init)=>{calls++;if(fail&&calls===5)return new Response('',{status:503});return scalar(JSON.parse(String(init?.body)).input);};
  await assert.rejects(buildIndex(r,google,sources),/503/);assert.equal((await r.indexProgressState<VectorIndexDraft>()).value?.items.length,4);
  fail=false;const partial=await buildIndex(r,google,sources,undefined,sources.slice(0,2).map(s=>s.id));assert.equal(partial.items.length,2);assert.equal(calls,5);
  assert.deepEqual((await r.indexProgressState<VectorIndexDraft>()).value?.items.map(s=>s.id),sources.slice(2,4).map(s=>s.id));
  const progress:IndexBuildProgress[]=[];const all=await buildIndex(r,google,sources,undefined,undefined,p=>progress.push(p));assert.equal(all.items.length,12);assert.equal(progress.at(-1)?.reused,4);assert.equal(calls,13);
 }finally{globalThis.fetch=original;await r.close();}
});

test('dimension changes are rejected before persistence and old index and valid progress survive',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0,bad=true;
 try{
  const old:VectorIndex={model:'old',embedUrl:'/old',items:[],builtAt:'old'};await r.setSetting('vectorIndex',old);
  globalThis.fetch=async()=>{calls++;return Response.json({data:[{embedding:bad&&calls>=3?[1,0,0]:[1,0]}]});};
  await assert.rejects(buildIndex(r,google,sources),/维度/);const before=await r.indexProgressState<VectorIndexDraft>();assert.equal(before.value?.items.length,2);assert.deepEqual(await r.setting('vectorIndex'),old);
  await assert.rejects(buildIndex(r,google,sources),/维度/);assert.deepEqual(await r.indexProgressState<VectorIndexDraft>(),before);
  bad=false;await buildIndex(r,google,sources);assert.equal((await r.setting<VectorIndex>('vectorIndex'))?.items.length,12);
 }finally{globalThis.fetch=original;await r.close();}
});

test('generic batch writes one progress transaction and failed atomic publication retains both index and shards',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0,notifications=0;
 try{
  const old={model:'old',embedUrl:'/old',items:[],builtAt:'old'};await r.setSetting('vectorIndex',old);r.onIndexProgress(()=>notifications++);
  globalThis.fetch=async(_url,init)=>{calls++;const input=JSON.parse(String(init?.body)).input;return calls===2?new Response('',{status:503}):Response.json({embeddings:input.map(()=>[1,0])});};
  await assert.rejects(buildIndex(r,defaultRag,sources),/503/);assert.equal(notifications,1);const draft=await r.indexProgressState<VectorIndexDraft>(),index=await r.settingState('vectorIndex');assert.equal(draft.value?.items.length,8);
  const prototype=IDBObjectStore.prototype,put=prototype.put;
  try{
   prototype.put=function(value:any,key?:IDBValidKey){if(key==='settingRevision:vectorIndexDraft')throw new DOMException('synthetic quota failure','QuotaExceededError');return put.call(this,value,key!);};
   await assert.rejects(r.publishVectorIndex({model:'new'},undefined,[{key:'vectorIndex',revision:index.revision},{key:'vectorIndexDraft',revision:draft.revision}],()=>{}),e=>(e as Error).name==='QuotaExceededError');
  }finally{prototype.put=put;}
  assert.deepEqual(await r.settingState('vectorIndex'),index);assert.deepEqual(await r.indexProgressState<VectorIndexDraft>(),draft);
 }finally{globalThis.fetch=original;await r.close();}
});

for(const stage of ['progress','publish'] as const)test(stage+' asynchronous storage abort rolls back and logs only error classification',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,prototype=IDBObjectStore.prototype,put=prototype.put;
 try{
  const old={model:'old',embedUrl:'/old',items:[],builtAt:'old'};await r.setSetting('vectorIndex',old);
  globalThis.fetch=async(_url,init)=>scalar(JSON.parse(String(init?.body)).input);
  const controller=new AbortController();await assert.rejects(buildIndex(r,google,sources,controller.signal,undefined,p=>{if(p.completed===1)controller.abort();}),/停止/);
  const draft=await r.indexProgressState<VectorIndexDraft>(),index=await r.settingState('vectorIndex');clearLogs();
  // add to an existing key fails asynchronously inside IndexedDB, unlike a synchronous put throw.
  prototype.put=function(value:any,key?:IDBValidKey){return key==='settingRevision:vectorIndexDraft'?this.add(value,key):put.call(this,value,key!);};
  if(stage==='progress')await assert.rejects(r.saveIndexProgress(draft.value,[]),/ConstraintError/);
  else await assert.rejects(r.publishVectorIndex({model:'new'},undefined,[],()=>{}),/ConstraintError/);
  prototype.put=put;
  assert.deepEqual(await r.settingState('vectorIndex'),index);assert.deepEqual(await r.indexProgressState<VectorIndexDraft>(),draft);
  const logs=listLogs().filter(log=>log.event==='index.storage.failed');assert.equal(logs.length,1);assert.deepEqual(logs[0].meta,{errorName:'ConstraintError'});
 }finally{prototype.put=put;globalThis.fetch=original;await r.close();}
});

test('synchronous progress storage exception aborts all writes and records the failure name',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,prototype=IDBObjectStore.prototype,put=prototype.put;
 try{
  globalThis.fetch=async(_url,init)=>scalar(JSON.parse(String(init?.body)).input);
  const controller=new AbortController();await assert.rejects(buildIndex(r,google,sources,controller.signal,undefined,p=>{if(p.completed===1)controller.abort();}),/停止/);
  const before=await r.indexProgressState<VectorIndexDraft>();clearLogs();
  prototype.put=function(value:any,key?:IDBValidKey){if(key==='settingRevision:vectorIndexDraft')throw new DOMException('synthetic quota','QuotaExceededError');return put.call(this,value,key!);};
  await assert.rejects(r.saveIndexProgress({...before.value,updatedAt:'changed'},[]),/QuotaExceededError/);prototype.put=put;
  assert.deepEqual(await r.indexProgressState<VectorIndexDraft>(),before);assert.deepEqual(listLogs().find(log=>log.event==='index.storage.failed')?.meta,{errorName:'QuotaExceededError'});
 }finally{prototype.put=put;globalThis.fetch=original;await r.close();}
});
