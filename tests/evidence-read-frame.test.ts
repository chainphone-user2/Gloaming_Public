import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {stamp,type Character,type Message,type RecordEntity,type Session,type WorldBook,type WorldEntry} from '../src/core/models';
import type {MemoryPlan} from '../src/core/memory';
import type {ArcEvent} from '../src/core/arc';
import {defaultMemoryRetrievalPolicy} from '../src/core/memory-retrieval';
import {buildConversationBase} from '../src/services/conversation-base';
import {evidenceChecker,checkEvidenceChange,readConversationEvidence} from '../src/services/memory/evidence-access';
import {effectiveWorldEntries} from '../src/services/world-books';
import {arcProjection} from '../src/services/arc/state';
import {collectMemorySearchSources,memorySourcesSignature} from '../src/services/memory/search-sources';
import {assertMemoryPlan,memoryEchoWrite,memoryReadSignature} from '../src/services/memory/retrieval';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {createConversation} from '../src/services/memory/conversations';
import {prepareContext} from '../src/services/request-context';
import {createDefaultPreset} from '../src/services/preset';
import {defaultRag} from '../src/services/rag';

function fixture(){
 const actor:Character={...stamp('character'),id:'actor',kind:'character',name:'Synthetic',description:'',mainSessionId:'main',mainlineEpoch:0};
 const main:Session={...stamp('session'),id:'main',kind:'session',characterId:actor.id,title:'Main',background:'',conversationType:'main',mainlineEpoch:0};
 const messages:Message[]=Array.from({length:40},(_,i)=>({...stamp('message'),id:'m'+i,kind:'message',sessionId:main.id,role:i%2?'assistant':'user',text:'灯塔线索'+i,storySequence:i+1,createdAt:new Date((i+1)*1000).toISOString()}));
 const records:RecordEntity[]=[actor,main,...messages];
 const child:Session={...stamp('session'),id:'branch',kind:'session',characterId:actor.id,title:'Branch',background:'',branchOf:main.id,branchAt:'m39'};
 records.push(...buildConversationBase(records,main,child,{atMessageId:'m39'},'transcript').records);
 const branch=records.find((r):r is Session=>r.kind==='session'&&r.id===child.id)!;
 const evidence=readConversationEvidence(records,{characterId:actor.id,sessionId:branch.id});
 const book:WorldBook={...stamp('worldBook'),id:'book',kind:'worldBook',title:'Summaries',enabled:true,binding:'session',targetId:branch.id};
 const entry:WorldEntry={...stamp('worldEntry'),id:'summary',kind:'worldEntry',bookId:book.id,title:'Summary',content:'灯塔线索总结',enabled:true,category:'memory',mode:'semantic',keywords:['灯塔'],historySessionId:branch.id,memoryEvidence:evidence.slice(0,20).map(e=>e.reference)};
 records.push(book,entry);branch.worldBookIds=[book.id];
 return {records,actor,main,branch,book,entry,evidence};
}
function planFor(f:ReturnType<typeof fixture>):MemoryPlan {
 const worldIds=new Set([f.entry.id]),pool=collectMemorySearchSources(f.records,f.branch,worldIds),row=pool.sources.find(s=>s.id===f.entry.id)!;
 return {version:1,sessionId:f.branch.id,query:'灯塔',signature:memoryReadSignature(f.records,f.branch,'灯塔'),frameId:'frame',now:1000000,memoryIds:[],retrieval:{version:1,worldIds:[...worldIds],excludedSourceIds:[],sourcesSignature:memorySourcesSignature(pool.sources),selectedSourceIds:[row.id],scores:[{id:row.id,contentVersion:row.contentVersion,lexical:1,semantic:0,tag:1,temporal:0,recency:0,echo:0,priority:0,score:1,timeBasis:'test',dates:[]}],frame:{version:1,policy:structuredClone(defaultMemoryRetrievalPolicy),echo:{version:2,generations:[],memoryIds:[],entries:[],at:0}}}};
}
function appended(f:ReturnType<typeof fixture>):Message{return {...stamp('message'),id:'new-reply',kind:'message',sessionId:f.branch.id,role:'assistant',text:'新回复',createdAt:'2030-01-01T00:00:00.000Z'};}

test('one read-frame checker validates hundreds of references with one branch graph; fresh frames see edits and recovery',()=>{
 const f=fixture(),scope={characterId:f.actor.id,sessionId:f.branch.id},check=evidenceChecker(f.records);
 for(let i=0;i<10;i++)for(const e of f.evidence)assert.equal(check(scope,e.reference),checkEvidenceChange(f.records,scope,e.reference));
 assert.equal(check.stats.checks,400);assert.equal(check.stats.baseChecks,1);assert.equal(check.stats.graphBuilds,1);
 const ref=f.evidence[0].reference;
 const edited=f.records.map(r=>r.id===ref.messageId?{...r,text:'edited'} as RecordEntity:r);
 assert.equal(evidenceChecker(edited)(scope,ref),'edited');
 const removed=f.records.map(r=>r.id===ref.messageId?{...r,deletedAt:'2030-01-01'}:r);
 assert.equal(evidenceChecker(removed)(scope,ref),'deleted');
 const switched=f.records.map(r=>r.id===ref.messageId?{...r,replyIdentity:{version:1,candidateId:'another-candidate',variant:1}} as RecordEntity:r);
 assert.equal(evidenceChecker(switched)(scope,ref),'candidate-changed');
 const excluded=f.records.map(r=>r.id===ref.messageId?{...r,contextExcluded:true} as RecordEntity:r);
 assert.equal(evidenceChecker(excluded)(scope,ref),'unavailable');
 assert.equal(check({characterId:'other',sessionId:scope.sessionId},ref),'unavailable');
 assert.throws(()=>check({characterId:'other',sessionId:scope.sessionId},{...ref,characterId:'other'}),/不可读取/);
 const pending=f.records.map(r=>r.id===f.branch.id?{...f.branch,memorySnapshot:{...f.branch.memorySnapshot!,state:'needs-recovery' as const}}:r);
 const failed=evidenceChecker(pending);assert.equal(failed(scope,ref),'unavailable');assert.equal(failed(scope,ref),'unavailable');assert.equal(failed.stats.graphBuilds,1);
});

test('read-frame checker resolves embedded fixed-base evidence without exposing sibling messages',()=>{
 const f=fixture(),child:Session={...stamp('session'),kind:'session',id:'embedded',characterId:f.actor.id,title:'Embedded',background:'',branchOf:f.main.id,branchAt:'m39'};
 f.records.push(...buildConversationBase(f.records,f.main,child,{atMessageId:'m39'},'evidence').records);
 const scope={characterId:f.actor.id,sessionId:child.id},check=evidenceChecker(f.records),rows=readConversationEvidence(f.records,scope,check);
 assert.ok(rows.length>0);for(const row of rows)assert.equal(check(scope,row.reference),'unchanged');
 assert.equal(check.stats.graphBuilds,1);
 assert.equal(check(scope,{...f.evidence[0].reference,sessionId:child.id}),'deleted');
});

test('world books exclude unrelated and disabled bindings before evidence work and share readiness with arc references',()=>{
 const f=fixture(),other=evidenceChecker(f.records);
 assert.deepEqual(effectiveWorldEntries(f.records,f.main,other),[]);assert.equal(other.stats.checks,0);assert.equal(other.stats.graphBuilds,0);
 const check=evidenceChecker(f.records);assert.deepEqual(effectiveWorldEntries(f.records,f.branch,check).map(e=>e.id),[f.entry.id]);
 const event:ArcEvent={id:'arc',key:'arc-key',title:'Goal',createdAt:'2026-11-29T00:00:00.000Z',topic:'goal',status:'applied',author:'user',sequence:40,state:'当前',behavior:'行为',stage:'practice',sources:f.evidence.slice(0,3).map(e=>({...e.reference,text:e.text,quote:'灯塔'}))};
 const branch:Session={...f.branch,arc:{version:1,enabled:true,review:true,every:1,maxCalls:100,rules:[],events:[event],processed:[],calls:0}};
 assert.deepEqual([...arcProjection(f.records,branch,Infinity,undefined,check).valid],['arc']);assert.equal(check.stats.graphBuilds,1);
 const disabled=f.records.map(r=>r.id===f.book.id?{...f.book,enabled:false}:r),off=evidenceChecker(disabled);
 assert.deepEqual(effectiveWorldEntries(disabled,f.branch,off),[]);assert.equal(off.stats.checks,0);
 assert.throws(()=>effectiveWorldEntries(disabled,f.branch,check),/不属于当前读帧/);
});

test('append-only Echo reuses a validated collection with exactly the same result as a fresh post-write read',()=>{
 const f=fixture(),plan=planFor(f),read=assertMemoryPlan(f.records,plan,f.branch.id)!;
 const after=[...f.records,appended(f)];
 assert.deepEqual(memoryEchoWrite(after,plan,'generation',read),memoryEchoWrite(after,plan,'generation'));
 assert.deepEqual(read.stats,{sourceCollections:1,echoReused:1});
});

test('Echo falls back for replacements, deletion, book changes, base changes and previously unavailable Echo ids',()=>{
 for(const change of ['replace','delete','book','base','unknown-echo'] as const){
  const f=fixture(),plan=planFor(f);if(change==='unknown-echo')plan.retrieval!.frame.echo.entries.push({id:'not-readable',contentVersion:'old',lastSeenAt:0,weightAt:0,weight:1});
  const read=assertMemoryPlan(f.records,plan,f.branch.id)!;let after:RecordEntity[]=[...f.records,appended(f)];
  if(change==='replace')after=after.map(r=>r.id===f.evidence[0].reference.messageId?{...r,text:'replaced'} as RecordEntity:r);
  if(change==='delete')after=after.filter(r=>r.id!==f.evidence[0].reference.messageId);
  if(change==='book')after=after.map(r=>r.id===f.book.id?{...f.book,enabled:false}:r);
  if(change==='base')after=after.map(r=>r.id===f.branch.id?{...f.branch,memorySnapshot:{...f.branch.memorySnapshot!,state:'needs-recovery' as const}}:r);
  assert.deepEqual(memoryEchoWrite(after,plan,'generation',read),memoryEchoWrite(after,plan,'generation'),change);
  assert.deepEqual(read.stats,{sourceCollections:2,echoReused:0},change);
 }
});

test('preview source changes still reject the save before any collection can be reused',()=>{
 const f=fixture(),plan=planFor(f);
 const changed=f.records.map(r=>r.id===f.entry.id?{...f.entry,content:'edited summary'}:r);
 assert.throws(()=>assertMemoryPlan(changed,plan,f.branch.id),/来源|记忆或会话/);
});

test('new replies that resolve a pre-existing forward reference force a fresh Echo projection',()=>{
 const f=fixture(),reply=appended(f);
 f.records.push({...stamp('worldEntry'),kind:'worldEntry',id:'future',title:'Future reference',content:'future',category:'memory',enabled:true,bookId:f.book.id,historySessionId:f.branch.id,memoryEvidence:[{...f.evidence[0].reference,messageId:reply.id}]} as WorldEntry);
 const plan=planFor(f),read=assertMemoryPlan(f.records,plan,f.branch.id)!;
 const after=[...f.records,reply];assert.deepEqual(memoryEchoWrite(after,plan,'generation',read),memoryEchoWrite(after,plan,'generation'));
 assert.equal(read.stats.echoReused,0);
});

test('disabled vector retrieval skips its preparation while preserving actual lexical memory and enabled fallback behavior',async()=>{
 const r=new Repository(crypto.randomUUID()),original=globalThis.fetch;
 try{
  const w=new Workspace(r),actor=await w.character('Synthetic',''),s=await createConversation(r,actor.id,'Main','',{type:'main'});
  await w.message(s.id,'灯塔线索存在于旧消息','assistant');await w.message(s.id,'请回忆灯塔线索','user');
  await r.setSetting('modelConfig',{kind:'openai',baseUrl:'https://example.test/v1',model:'synthetic'});
  await r.setSetting('ragConfig',{...defaultRag,enabled:false});
  let requests=0;globalThis.fetch=async()=>{requests++;throw Error('no network expected');};
  const rows=await r.list(),session=rows.find((v):v is Session=>v.kind==='session'&&v.id===s.id)!;
  const context=await prepareContext(r,actor,session,createDefaultPreset(),rows,[{role:'user',text:'请回忆灯塔线索'}]);
  assert.equal(requests,0);assert.ok(context.report.some(x=>x.includes('跳过向量索引准备')));assert.ok(context.memoryPlan.retrieval!.selectedSourceIds.length>0);
  await r.setSetting('ragConfig',{...defaultRag,enabled:true});
  const enabled=await prepareContext(r,actor,session,createDefaultPreset(),rows,[{role:'user',text:'请回忆灯塔线索'}]);
  assert.ok(enabled.report.some(x=>x.includes('语义检索不可用')));assert.ok(!enabled.report.some(x=>x.includes('向量检索已关闭')));
 }finally{globalThis.fetch=original;await r.close();}
});
