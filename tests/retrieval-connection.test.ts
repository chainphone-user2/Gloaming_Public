import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {defaultRag,buildIndex,retrieve} from '../src/services/rag';
import {embedTexts,rerankTexts} from '../src/services/retrieval-connection';
import {exportSnapshot,validatedSettings} from '../src/services/snapshot';
test('independent embedding and rerank APIs route keys to bound endpoints and exclude secrets from backups',async()=>{
 const repository=new Repository(crypto.randomUUID()),original=fetch,requests:{url:string;headers:Headers;body:any}[]=[];
 const config={...defaultRag,enabled:true,embedUrl:'https://embedding.example/v1/embeddings',rerankUrl:'https://rank.example/v1/rerank',embedFormat:'openai' as const,model:'embed',rerankModel:'rank'};
 globalThis.fetch=async(url,options)=>{const body=JSON.parse(String(options?.body));requests.push({url:String(url),headers:new Headers(options?.headers),body});return Response.json(String(url).includes('embeddings')?{data:body.input.map((_:string,index:number)=>({index,embedding:[1,0]}))}:{results:[{index:0,relevance_score:0.9}]});};
 try{
  await repository.settingsBatch({ragConfig:config},{'retrievalKey:embedding':'embedding-secret','retrievalKey:rerank':'rerank-secret','retrievalEndpoint:embedding':config.embedUrl,'retrievalEndpoint:rerank':config.rerankUrl});
  await buildIndex(repository,config,[{id:'a',scope:'s',text:'测试'}]);await retrieve(repository,config,'查询',[{id:'a',scope:'s',text:'测试'}]);
  assert.equal(requests[0].headers.get('Authorization'),'Bearer embedding-secret');assert.equal(requests.at(-1)?.headers.get('Authorization'),'Bearer rerank-secret');assert.equal(requests.at(-1)?.body.model,'rank');
  await embedTexts(repository,{...config,embedUrl:'https://other.example/embeddings'},['测试']);assert.equal(requests.at(-1)?.headers.get('Authorization'),null);
  assert.ok(!JSON.stringify(await exportSnapshot(repository)).includes('secret'));assert.equal((validatedSettings({ragConfig:config}).ragConfig as any).rerankModel,'rank');
  const stale=await retrieve(repository,{...config,embedRevision:'changed'},'查询',[{id:'a',scope:'s',text:'测试'}]);assert.match(stale.warnings.join(),/建立当前模型的索引/);
  globalThis.fetch=async()=>Response.json({data:[{index:4,embedding:[1,0]}]});await assert.rejects(embedTexts(repository,config,['测试']),/序号/);
  globalThis.fetch=async()=>new Response('private service body',{status:401});await assert.rejects(rerankTexts(repository,config,'查询',['测试']),error=>!String(error).includes('private service body'));
 }finally{globalThis.fetch=original;await repository.close();}
});
test('guarded model settings save is atomic with credentials',async()=>{
 const repository=new Repository(crypto.randomUUID());
 try{await repository.settingsBatch({ragConfig:defaultRag},{'retrievalKey:embedding':'original'});const state=await repository.settingState('ragConfig');await repository.setSetting('ragConfig',{...defaultRag,model:'newer'});
 await assert.rejects(repository.settingsBatch({ragConfig:defaultRag},{'retrievalKey:embedding':'stale'},[{key:'ragConfig',revision:state.revision}]));
 assert.equal(await repository.setting('retrievalKey:embedding',true),'original');assert.equal((await repository.setting<any>('ragConfig')).model,'newer');
 }finally{await repository.close();}
});

test('Google official embedding maps scalar requests without indices to exact source order and preserves bound credentials',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch,requests:any[]=[];
 const config={...defaultRag,enabled:true,embedFormat:'openai' as const,model:'gemini-embedding-2',embedUrl:'https://generativelanguage.googleapis.com/v1beta/openai/embeddings'};
 try{
  await r.settingsBatch({ragConfig:config},{'retrievalKey:embedding':'synthetic-google-key','retrievalEndpoint:embedding':config.embedUrl});
  globalThis.fetch=async(url,options)=>{const body=JSON.parse(String(options?.body));requests.push({url:String(url),body,key:new Headers(options?.headers).get('Authorization')});assert.equal(typeof body.input,'string');return Response.json({data:[{index:requests.length%2?null:undefined,embedding:[body.input==='甲'?1:0,body.input==='乙'?1:0]}]});};
  assert.deepEqual(await embedTexts(r,config,['甲','乙']),[[1,0],[0,1]]);
  assert.deepEqual(requests.map(v=>v.body.input),['甲','乙']);assert.ok(requests.every(v=>v.key==='Bearer synthetic-google-key'));
  requests.length=0;assert.deepEqual(await embedTexts(r,config,['甲']),[[1,0]]);assert.equal(requests.length,1);
  requests.length=0;const index=await buildIndex(r,config,[{id:'a',scope:'world',text:'甲'},{id:'b',scope:'world',text:'乙'}]);
  assert.deepEqual(index.items.map(v=>({id:v.id,vector:v.vector})),[{id:'a',vector:[1,0]},{id:'b',vector:[0,1]}]);
  assert.deepEqual(requests.map(v=>v.body.input),['甲','乙']);
 }finally{globalThis.fetch=original;await r.close();}
});

test('OpenAI missing single index is safe but explicit invalid indices and ambiguous batches remain rejected',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;
 const config={...defaultRag,embedFormat:'openai' as const,embedUrl:'https://embedding.example/embeddings'};
 try{
  for(const row of [{embedding:[1,0]},{index:null,embedding:[1,0]}]){globalThis.fetch=async()=>Response.json({data:[row]});assert.deepEqual(await embedTexts(r,config,['a']),[[1,0]]);}
  for(const index of [-1,1,'0',0.5]){globalThis.fetch=async()=>Response.json({data:[{index,embedding:[1,0]}]});await assert.rejects(embedTexts(r,config,['a']),/序号/);}
  globalThis.fetch=async()=>Response.json({data:[{embedding:[1,0]},{embedding:[0,1]}]});await assert.rejects(embedTexts(r,config,['a','b']),/序号/);
  globalThis.fetch=async()=>Response.json({data:[{index:0,embedding:[1,0]},{index:0,embedding:[0,1]}]});await assert.rejects(embedTexts(r,config,['a','b']),/重复/);
  globalThis.fetch=async()=>Response.json({data:[{index:1,embedding:[0,1]},{index:0,embedding:[1,0]}]});assert.deepEqual(await embedTexts(r,config,['a','b']),[[1,0],[0,1]]);
  for(const response of [null,{data:[null]},{data:[{embedding:[]}]},{data:[{embedding:[1,'bad']}]}]){globalThis.fetch=async()=>Response.json(response);await assert.rejects(embedTexts(r,config,['a']),/格式|维度/);}
 }finally{globalThis.fetch=original;await r.close();}
});

test('Google scalar indexing keeps old index on partial failure and honors abort between requests',async()=>{
 const r=new Repository(crypto.randomUUID()),original=fetch;
 const config={...defaultRag,enabled:true,embedFormat:'openai' as const,model:'gemini-embedding-2',embedUrl:'https://generativelanguage.googleapis.com/v1beta/openai/embeddings'};
 try{
  const old={model:'old-model',items:[{id:'old',vector:[1,0]}]};await r.setSetting('vectorIndex',old);
  let calls=0;globalThis.fetch=async()=>{calls++;return calls===1?Response.json({data:[{embedding:[1,0]}]}):new Response('',{status:503});};
  await assert.rejects(buildIndex(r,config,[{id:'a',scope:'world',text:'a'},{id:'b',scope:'world',text:'b'}]),/503/);assert.equal(calls,2);assert.deepEqual(await r.setting('vectorIndex'),old);
  const controller=new AbortController();calls=0;globalThis.fetch=async()=>{calls++;controller.abort();return Response.json({data:[{embedding:[1,0]}]});};
  await assert.rejects(embedTexts(r,config,['a','b'],controller.signal),/abort|停止/i);assert.equal(calls,1);
  calls=0;assert.deepEqual(await embedTexts(r,config,[]),[]);assert.equal(calls,0);
 }finally{globalThis.fetch=original;await r.close();}
});
