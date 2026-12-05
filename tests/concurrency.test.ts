import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {buildIndex,defaultRag,type VectorIndex} from '../src/services/rag';
import {indexSources} from '../src/services/index-sources';

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>resolve=done);return {promise,resolve};}
function embeddings(init?:RequestInit){const body=JSON.parse(init!.body as string);return Response.json({embeddings:body.input.map(()=>[1,0])});}

test('repository broadcasts committed invalidations across connections without data or keys',async()=>{
 const name=crypto.randomUUID(),first=new Repository(name),second=new Repository(name),other=new Repository(crypto.randomUUID()),channel=new BroadcastChannel('narrative-workbench-change:'+name);
 const received=deferred<unknown>(),changed=deferred<boolean>();let local=0,unrelated=0;
 channel.onmessage=event=>received.resolve(event.data);first.onChange(external=>{assert.equal(external,false);local++;});second.onChange(external=>changed.resolve(external));other.onChange(()=>unrelated++);
 try{
  await first.setSetting('modelKey','private-secret',true);
  const payload=await received.promise;
  assert.equal(await changed.promise,true);assert.deepEqual(Object.keys(payload as object).sort(),['at','source']);assert.ok(!JSON.stringify(payload).includes('private-secret'));assert.equal(local,1);assert.equal(unrelated,0);
  const workspace=new Workspace(first),actor=await workspace.character('人物',''),latest=await workspace.save({...actor,description:'新'});
  const before=local;await assert.rejects(()=>workspace.save({...actor,description:'旧'}));assert.equal(local,before);assert.equal((await second.list())[0].revision,latest.revision);
  const unsubscribe=first.onChange(()=>{throw Error('listener failure');});await first.setSetting('safe',true);unsubscribe();assert.equal(await first.setting('safe'),true);
 }finally{channel.close();await first.close();await second.close();await other.close();}
});

for(const partial of [false,true])test('late '+(partial?'selected':'full')+' build cannot replace a newer committed index',async()=>{
 const name=crypto.randomUUID(),first=new Repository(name),second=new Repository(name),original=globalThis.fetch,entered=deferred<void>(),release=deferred<void>();
 let calls=0;globalThis.fetch=async(_url,init)=>{if(++calls===1){entered.resolve();await release.promise;}return embeddings(init);};
 try{
  const slow=buildIndex(first,defaultRag,[{id:'slow',scope:'a',text:'旧'}],undefined,partial?['slow']:undefined);
  const rejected=assert.rejects(slow,/索引或检索配置已/);await entered.promise;
  const winner=await buildIndex(second,defaultRag,[{id:'winner',scope:'b',text:'新'}]);release.resolve();await rejected;
  assert.deepEqual(await first.setting('vectorIndex'),winner);
 }finally{release.resolve();globalThis.fetch=original;await first.close();await second.close();}
});

for(const action of ['edit','delete','exclude','keywords','add','config','cancel'] as const)test('index commit preserves old data after '+action+' during embedding',async()=>{
 const name=crypto.randomUUID(),repository=new Repository(name),other=new Repository(name),workspace=new Workspace(repository),original=globalThis.fetch,entered=deferred<void>(),release=deferred<void>(),controller=new AbortController();
 globalThis.fetch=async(_url,init)=>{entered.resolve();await release.promise;return embeddings(init);};
 try{
  const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'线',''),message=await workspace.message(session.id,'原文');
  await repository.setSetting('vectorIndex',{model:'legacy',embedUrl:'legacy',items:[],builtAt:'old'});
  const previous=await repository.settingState<VectorIndex>('vectorIndex'),sources=indexSources(await repository.list()),pending=buildIndex(repository,defaultRag,sources,controller.signal);
  const rejected=assert.rejects(pending,/变化|更新|停止/);await entered.promise;
  if(action==='config')await other.settingsBatch({ragConfig:{...defaultRag,model:'different'}});
  else if(action==='cancel')controller.abort();
  else if(action==='add')await new Workspace(other).message(session.id,'新楼');
  else await other.put({...message,...(action==='edit'?{text:'改文'}:action==='delete'?{deletedAt:new Date().toISOString()}:action==='exclude'?{contextExcluded:true}:{retrievalKeywords:['新词']})});
  release.resolve();await rejected;assert.deepEqual(await repository.settingState('vectorIndex'),previous);assert.ok((await repository.list()).some(record=>record.id===actor.id));
 }finally{release.resolve();globalThis.fetch=original;await repository.close();await other.close();}
});

test('stale caller sources and stale model configuration are rejected before embedding',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=globalThis.fetch;let calls=0;
 globalThis.fetch=async(_url,init)=>{calls++;return embeddings(init);};
 try{
  const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'线',''),message=await workspace.message(session.id,'原文'),sources=indexSources(await repository.list());
  await workspace.save({...message,text:'新原文'});await assert.rejects(()=>buildIndex(repository,defaultRag,sources),/来源已变化/);
  await repository.setSetting('ragConfig',{...defaultRag,model:'new'});await assert.rejects(async()=>buildIndex(repository,defaultRag,indexSources(await repository.list())),/模型或接口已变化/);assert.equal(calls,0);
 }finally{globalThis.fetch=original;await repository.close();}
});

test('legacy index receives a revision and is reused without embedding',async()=>{
 const name=crypto.randomUUID(),repository=new Repository(name),original=globalThis.fetch;
 globalThis.fetch=async()=>{throw Error('must reuse legacy vectors');};
 try{
  const sources=[{id:'old',scope:'test',text:'原文'}],old={...defaultRag,items:[{...sources[0],vector:[1,0]}],builtAt:'old'};
  await repository.list();const request=indexedDB.open(name);
  await new Promise<void>((resolve,reject)=>{request.onsuccess=()=>{const database=request.result,transaction=database.transaction('meta','readwrite');transaction.objectStore('meta').put(old,'vectorIndex');transaction.oncomplete=()=>{database.close();resolve();};transaction.onerror=()=>reject(transaction.error);};request.onerror=()=>reject(request.error);});
  assert.equal((await repository.settingState('vectorIndex')).revision,undefined);
  const built=await buildIndex(repository,defaultRag,sources);assert.equal(built.items.length,1);assert.ok((await repository.settingState('vectorIndex')).revision);
 }finally{globalThis.fetch=original;await repository.close();}
});
