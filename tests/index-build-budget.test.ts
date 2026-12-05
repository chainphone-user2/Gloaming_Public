import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {stamp,type RecordEntity} from '../src/core/models';
import {indexSources} from '../src/services/index-sources';
import {buildIndex,previewIndexBuild,defaultRag,IndexBudgetReached,type VectorIndexDraft,type VectorIndex} from '../src/services/rag';
import {embeddingIdentity} from '../src/services/retrieval-connection';
import {defaultIndexBuildSelection,indexBuildSelection,saveIndexBuildSelection,reviewSelectedIndexBuild,selectedIndexSourceIds,INDEX_BUILD_PREFERENCES} from '../src/services/index-build-selection';
import {exportSnapshot} from '../src/services/snapshot';
const google={...defaultRag,enabled:true,rerank:false,embedFormat:'openai' as const,embedUrl:'https://generativelanguage.googleapis.com/v1beta/openai/embeddings',model:'synthetic-model'};
const inputs=Array.from({length:20},(_,i)=>({id:'item-'+i,text:'Synthetic '+i,scope:'world'}));
const response=()=>Response.json({data:[{embedding:[1,0]}]});

test('selection defaults to knowledge and explicitly selected sessions include only their raw sources',()=>{
 const book={...stamp('worldEntry'),kind:'worldEntry',content:'knowledge',category:'setting',enabled:true} as RecordEntity;
 const a={...stamp('message'),kind:'message',sessionId:'a',text:'same text',role:'user'} as RecordEntity,b={...a,id:'other',sessionId:'b'} as RecordEntity;
 const records=[book,a,b],sources=[{id:book.id,text:'knowledge',scope:'world'},{id:a.id,text:'raw',scope:'a'},{id:'frozen-a',sourceId:a.id,text:'frozen',scope:'a'},{id:b.id,text:'raw',scope:'b'}];
 assert.deepEqual(selectedIndexSourceIds(records,sources,defaultIndexBuildSelection),[book.id]);
 assert.deepEqual(selectedIndexSourceIds(records,sources,{...defaultIndexBuildSelection,mode:'sessions',sessionIds:['a']}),[book.id,a.id]);
 assert.equal(selectedIndexSourceIds(records,sources,{...defaultIndexBuildSelection,mode:'all'}),undefined);
 assert.deepEqual(indexBuildSelection({mode:'bad',maxRequests:0,sessionIds:['a','a',3]}),{mode:'knowledge',maxRequests:50,sessionIds:['a']});
});

test('Google preview is read-only; exact request budget preserves progress and resume skips completed inputs',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,calls:string[]=[];
 try{globalThis.fetch=async(_url,init)=>{calls.push(JSON.parse(String(init?.body)).input);return response();};await r.setSetting('ragConfig',google);
  const before=await r.indexProgressState(),plan=await previewIndexBuild(r,google,inputs,undefined,{maxRequests:3});
  assert.equal(calls.length,0);assert.deepEqual(await r.indexProgressState(),before);assert.equal(plan.estimatedRequests,20);assert.equal(plan.requestsThisRun,3);
  await assert.rejects(buildIndex(r,google,inputs,undefined,undefined,undefined,{maxRequests:3,expectedPreview:plan.signature}),IndexBudgetReached);
  assert.equal(calls.length,3);assert.equal((await r.indexProgressState<VectorIndexDraft>()).value?.items.length,3);assert.equal(await r.setting('vectorIndex'),undefined);
  const next=await previewIndexBuild(r,google,inputs,undefined,{maxRequests:17});assert.equal(next.reused,3);assert.equal(next.estimatedRequests,17);
  await buildIndex(r,google,inputs,undefined,undefined,undefined,{maxRequests:17,expectedPreview:next.signature});
  assert.equal(calls.length,20);assert.equal(new Set(calls).size,20);assert.equal((await r.setting<VectorIndex>('vectorIndex'))?.items.length,20);assert.equal(await r.setting('vectorIndexDraft'),undefined);
 }finally{globalThis.fetch=original;await r.close();}
});

test('generic preview and budget count HTTP batches rather than chunks',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,calls:string[][]=[];
 try{globalThis.fetch=async(_url,init)=>{const input=JSON.parse(String(init?.body)).input;calls.push(input);return Response.json({embeddings:input.map(()=>[1,0])});};
  const plan=await previewIndexBuild(r,defaultRag,inputs,undefined,{maxRequests:1});assert.equal(plan.estimatedRequests,3);
  await assert.rejects(buildIndex(r,defaultRag,inputs,undefined,undefined,undefined,{maxRequests:1}),IndexBudgetReached);assert.deepEqual(calls.map(c=>c.length),[8]);
  const next=await previewIndexBuild(r,defaultRag,inputs,undefined,{maxRequests:2});assert.equal(next.reused,8);assert.equal(next.estimatedRequests,2);
  await buildIndex(r,defaultRag,inputs,undefined,undefined,undefined,{maxRequests:2});assert.deepEqual(calls.map(c=>c.length),[8,8,4]);
 }finally{globalThis.fetch=original;await r.close();}
});

test('default request cap protects old entry points without explicit options',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0;
 try{globalThis.fetch=async()=>{calls++;return response();};await assert.rejects(buildIndex(r,google,Array.from({length:55},(_,i)=>({id:'s'+i,text:'raw'+i,scope:'world'}))),IndexBudgetReached);
  assert.equal(calls,50);assert.equal((await r.indexProgressState<VectorIndexDraft>()).value?.items.length,50);
 }finally{globalThis.fetch=original;await r.close();}
});

for(const change of ['source','config','draft','index'] as const)test('stale '+change+' preview cannot send any new request',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0;
 try{globalThis.fetch=async()=>{calls++;return response();};await r.setSetting('ragConfig',google);const w=new Workspace(r),a=await w.character('Synthetic',''),s=await w.session(a.id,'Main','');const m=await w.message(s.id,'before');
  const plan=await previewIndexBuild(r,google,indexSources(await r.list()));
  if(change==='source')await w.save({...m,text:'after'});
  else if(change==='config')await r.setSetting('ragConfig',{...google,topK:5});
  else if(change==='draft')await r.saveIndexProgress(undefined,[]);
  else await r.setSetting('vectorIndex',{...google,embeddingIdentity:embeddingIdentity(google),builtAt:'now',items:[]});
  await assert.rejects(buildIndex(r,google,indexSources(await r.list()),undefined,undefined,undefined,{expectedPreview:plan.signature}),/重新预览/);assert.equal(calls,0);
 }finally{globalThis.fetch=original;await r.close();}
});

test('knowledge-only publication preserves raw progress and previously published raw vectors',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0;
 try{globalThis.fetch=async()=>{calls++;return response();};const w=new Workspace(r),a=await w.character('Synthetic',''),session=await w.session(a.id,'Main','');await w.message(session.id,'raw one');await w.message(session.id,'raw two');
  const book={...stamp('worldBook'),kind:'worldBook' as const,title:'book',binding:'manual' as const,enabled:true};const entry={...stamp('worldEntry'),kind:'worldEntry' as const,title:'knowledge',content:'knowledge',category:'setting' as const,enabled:true,bookId:book.id};await r.putMany([book,entry]);
  const sources=indexSources(await r.list()),raw=sources.filter(s=>s.scope===session.id);
  await buildIndex(r,google,sources,undefined,[raw[0].id]);
  const controller=new AbortController();await assert.rejects(buildIndex(r,google,sources,controller.signal,[raw[1].id],p=>{if(p.generated===1)controller.abort();}),/停止/);
  const draft=await r.indexProgressState<VectorIndexDraft>();assert.equal(draft.value?.items.length,1);
  const ids=selectedIndexSourceIds(await r.list(),sources,defaultIndexBuildSelection)!;const plan=await previewIndexBuild(r,google,sources,ids);assert.equal(plan.total,1);
  await buildIndex(r,google,sources,undefined,ids,undefined,{expectedPreview:plan.signature});
  assert.equal((await r.setting<VectorIndex>('vectorIndex'))?.items.length,2);assert.deepEqual((await r.indexProgressState<VectorIndexDraft>()).value?.items.map(s=>s.id),[raw[1].id]);
  await buildIndex(r,google,sources);assert.equal(calls,3);assert.equal((await r.setting<VectorIndex>('vectorIndex'))?.items.length,3);
  const old=await r.setting('vectorIndex'),next={...google,model:'next-model'};await r.setSetting('ragConfig',next);
  await assert.rejects(previewIndexBuild(r,next,sources,ids),/模型或接口已变化/);
  const replacement=await previewIndexBuild(r,next,sources,ids,{replaceIncompatibleIndex:true,maxRequests:1});assert.equal(replacement.replacesModel,true);
  globalThis.fetch=async()=>new Response('',{status:429});await assert.rejects(buildIndex(r,next,sources,undefined,ids,undefined,{replaceIncompatibleIndex:true,maxRequests:1,expectedPreview:replacement.signature}),/429/);assert.deepEqual(await r.setting('vectorIndex'),old);
  globalThis.fetch=async()=>response();await buildIndex(r,next,sources,undefined,ids,undefined,{replaceIncompatibleIndex:true,maxRequests:1,expectedPreview:replacement.signature});assert.equal((await r.setting<VectorIndex>('vectorIndex'))?.model,'next-model');assert.equal((await r.setting<VectorIndex>('vectorIndex'))?.items.length,1);
 }finally{globalThis.fetch=original;await r.close();}
});

test('429 stops immediately, preserves successful progress and never retries automatically',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0;
 try{globalThis.fetch=async()=>++calls===3?new Response('',{status:429}):response();await assert.rejects(buildIndex(r,google,inputs,undefined,undefined,undefined,{maxRequests:10}),/429/);
  assert.equal(calls,3);assert.equal((await r.indexProgressState<VectorIndexDraft>()).value?.items.length,2);assert.equal(await r.setting('vectorIndex'),undefined);
 }finally{globalThis.fetch=original;await r.close();}
});

test('changing only scope preferences preserves embedding identity and never exports preferences or progress',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;
 try{globalThis.fetch=async()=>response();await r.setSetting('ragConfig',google);const controller=new AbortController();await assert.rejects(buildIndex(r,google,inputs,controller.signal,undefined,p=>{if(p.generated===1)controller.abort();}),/停止/);
  const before=await r.indexProgressState(),config=await r.settingState('ragConfig');await r.setSetting(INDEX_BUILD_PREFERENCES,{mode:'knowledge',sessionIds:[],maxRequests:2});
  assert.deepEqual(await r.indexProgressState(),before);assert.deepEqual(await r.settingState('ragConfig'),config);const exported=JSON.stringify(await exportSnapshot(r));assert.ok(!exported.includes('indexBuildPreferences'));assert.ok(!exported.includes('vectorIndexDraft'));
 }finally{globalThis.fetch=original;await r.close();}
});

test('invalid budget and oversized selection are rejected before calling provider',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;let calls=0;
 try{globalThis.fetch=async()=>{calls++;return response();};for(const maxRequests of [0,NaN,1.5,3001])await assert.rejects(buildIndex(r,google,inputs,undefined,undefined,undefined,{maxRequests}),/预算/);
  await assert.rejects(previewIndexBuild(r,google,Array.from({length:3001},(_,i)=>({id:'x'+i,text:'text',scope:'world'}))),/3000/);assert.equal(calls,0);
 }finally{globalThis.fetch=original;await r.close();}
});

test('preview preferences stay silent locally and in peer windows without changing saved index progress',async()=>{
 const name=crypto.randomUUID(),r=new Repository(name),peer=new Repository(name),original=fetch;let changes=0,peerChanges=0,progress=0,calls=0;
 try{await peer.list();r.onChange(()=>changes++);peer.onChange(()=>peerChanges++);r.onIndexProgress(()=>progress++);globalThis.fetch=async()=>{calls++;return response();};
  const before=await r.indexProgressState();await saveIndexBuildSelection(r,{mode:'all',sessionIds:[],maxRequests:7});const plan=await previewIndexBuild(r,google,inputs);
  await new Promise(resolve=>setTimeout(resolve,75));assert.equal(changes,0);assert.equal(peerChanges,0);assert.equal(progress,0);assert.equal(calls,0);assert.equal(plan.total,20);assert.deepEqual(await r.indexProgressState(),before);assert.equal((await peer.setting<{maxRequests:number}>(INDEX_BUILD_PREFERENCES))?.maxRequests,7);
 }finally{globalThis.fetch=original;await r.close();await peer.close();}
});

test('secondary review uses the current unsaved budget and rejects invalid input before requesting embeddings',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,confirm=globalThis.confirm;let message='',calls=0;
 try{globalThis.fetch=async()=>{calls++;return response();};globalThis.confirm=text=>{message=String(text);return false;};await saveIndexBuildSelection(r,{mode:'knowledge',sessionIds:[],maxRequests:7});
  assert.equal(await reviewSelectedIndexBuild(r,google,inputs,inputs.map(s=>s.id),undefined,2),undefined);assert.ok(message.includes('预算 2 次'));assert.equal((await r.setting<{maxRequests:number}>(INDEX_BUILD_PREFERENCES))?.maxRequests,7);
  await assert.rejects(reviewSelectedIndexBuild(r,google,inputs,inputs.map(s=>s.id),undefined,NaN),/预算/);assert.equal(calls,0);
 }finally{globalThis.fetch=original;globalThis.confirm=confirm;await r.close();}
});

test('sparse missing chunks across windows are packed into dense HTTP batches matching previewIndexBuild',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,calls:string[][]=[];
 try{
  globalThis.fetch=async(_url,init)=>{const input=JSON.parse(String(init?.body)).input;calls.push(input);return Response.json({embeddings:input.map(()=>[1,0])});};
  const sixteen=Array.from({length:16},(_,i)=>({id:'sparse-'+i,text:'Sparse '+i,scope:'world'}));
  const even=sixteen.filter((_,i)=>i%2===0);
  await r.setSetting('vectorIndex',{model:defaultRag.model,embedUrl:defaultRag.embedUrl,embeddingIdentity:embeddingIdentity(defaultRag),builtAt:new Date().toISOString(),items:even.map(s=>({...s,vector:[1,0]}))});
  const plan=await previewIndexBuild(r,defaultRag,sixteen);
  assert.equal(plan.reused,8);assert.equal(plan.missing,8);assert.equal(plan.estimatedRequests,1);
  await buildIndex(r,defaultRag,sixteen,undefined,undefined,undefined,{expectedPreview:plan.signature});
  assert.deepEqual(calls.map(c=>c.length),[8]);
  assert.equal((await r.setting<VectorIndex>('vectorIndex'))?.items.length,16);
 }finally{globalThis.fetch=original;await r.close();}
});
