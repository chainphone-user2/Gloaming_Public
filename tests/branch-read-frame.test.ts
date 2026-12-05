import test from 'node:test';
import assert from 'node:assert/strict';
import type {Character,Message,RecordEntity,Session} from '../src/core/models';
import {readableEpisodes} from '../src/services/memory/episodes';
import {frozenMemory} from '../src/services/memory/freeze';
import {collectMemorySearchSources} from '../src/services/memory/search-sources';
import {memorySearchEligibility} from '../src/services/memory/search';
import {indexSources} from '../src/services/index-sources';
import {captureReplyCandidate} from '../src/services/reply-candidates';
import {markSpecialMemory} from '../src/services/special-memory';
import {sourceValid,sourceValidator} from '../src/services/memory/policy';
import {memoryGraph,messageSources} from '../src/services/memory/frame';

function fixture(){
 const common={revision:'r1',parentRevision:null,deletedAt:null,updatedAt:'2026-11-29T00:00:00Z'};
 const main:Session={...common,id:'main',kind:'session',characterId:'c',title:'main',background:'',conversationType:'main',mainlineEpoch:0,branchState:'active'};
 const actor:Character={...common,id:'c',kind:'character',name:'test',description:'',mainSessionId:main.id,mainlineEpoch:0};
 const messages:Message[]=Array.from({length:20},(_,i)=>({...common,id:'m'+i,kind:'message',sessionId:main.id,role:i%2?'assistant':'user',text:'合成历史'+i,storySequence:i+1}));
 const records:RecordEntity[]=[actor,main,...messages];
 const branch:Session={...common,id:'branch',kind:'session',characterId:'c',title:'branch',background:'',conversationType:'theatre',branchState:'active',branchOf:main.id,branchAt:'m9',memoryReadMode:'snapshot',memorySnapshot:frozenMemory(records,main,'m9')};
 records.push(branch);return {records,main,branch,messages};
}

test('read-frame reuse preserves cutoff, rechecks in-place source changes and never leaks sibling history',()=>{
 const {records,main,branch,messages}=fixture();
 const expected=messages.slice(0,10).map(m=>m.id);
 assert.deepEqual(readableEpisodes(records,branch).map(e=>e.id),expected);
 assert.equal(readableEpisodes(records,main).length,20);
 // Same array and record identity, new source content: no cache may outlive a read.
 messages[0].text='changed';
 assert.deepEqual(readableEpisodes(records,branch).map(e=>e.id),expected.slice(1));
 messages[1].contextExcluded=true;
 assert.deepEqual(readableEpisodes(records,branch).map(e=>e.id),expected.slice(2));
 records.push({...messages[2],id:'sibling-only',sessionId:'sibling'});
 assert.equal(readableEpisodes(records,branch).some(e=>e.id==='sibling-only'),false);
 messages[9].contextExcluded=true;
 assert.deepEqual(readableEpisodes(records,branch),[]); // Revoked anchor requires recovery.
});

test('grandchild keeps ancestor membership and cuts parent-local experiences at its own anchor',()=>{
 const {records,branch,messages}=fixture();
 const one:Message={...messages[0],id:'child-one',sessionId:branch.id,text:'父分支早期',storySequence:1},two:Message={...one,id:'child-two',text:'父分支未来',storySequence:2};
 records.push(one,two);
 const grand:Session={...branch,id:'grandchild',title:'grandchild',branchOf:branch.id,branchAt:one.id,memorySnapshot:frozenMemory(records,branch,one.id)};
 records.push(grand);
 const ids=readableEpisodes(records,grand).map(e=>e.id);
 assert.ok(ids.includes('m0'));assert.ok(ids.includes('m9'));assert.ok(ids.includes(one.id));
 assert.ok(!ids.includes(two.id));assert.ok(!ids.includes('m10'));
});

test('reader index reuse keeps a branch pinned to a retained candidate after the main selects another',()=>{
 const {records,main,branch,messages}=fixture(),old=messages[1],text=old.text;
 const retained=captureReplyCandidate(old,main,records);
 Object.assign(old,{text:'主线新候选',replyIdentity:{version:1,candidateId:'candidate-b',variant:1},replyCandidates:[retained]});
 const collection=collectMemorySearchSources(records,branch,new Set(),new Set());
 assert.ok(collection.episodes.some(e=>e.id===old.id&&e.text.includes(text)));
 const global=memorySearchEligibility(records,branch,indexSources(records),new Set(),new Set());
 const reused=memorySearchEligibility(records,branch,indexSources(records,branch,collection.sources),new Set(),new Set(),collection);
 assert.deepEqual(reused,global);assert.ok(reused.some(s=>(s.sourceId??s.id).startsWith(old.id)&&s.text.includes(text)));
});

test('recall special memories and arc-canon base entries remain available with a precomputed collection',()=>{
 const {records,main,messages}=fixture();Object.assign(messages[1],markSpecialMemory(messages[1],undefined,{injectMode:'recall'}));
 records.push({...messages[0],id:'arc-world',kind:'worldEntry',title:'弧光事实',content:'稳定事实',category:'setting',enabled:true,mode:'keyword',sourceData:{arcCanonEntry:true}} as any);
 const collection=collectMemorySearchSources(records,main,new Set(),new Set()),global=indexSources(records),reused=indexSources(records,main,collection.sources);
 for(const id of [messages[1].id,'arc-world'])assert.deepEqual(reused.find(s=>s.id===id),global.find(s=>s.id===id));
 assert.ok(reused.find(s=>s.id===messages[1].id));assert.ok(reused.find(s=>s.id==='arc-world'));
});

test('call-scoped source indexes preserve all sourceValid rejection checks',()=>{
 const {records}=fixture(),source=messageSources(records)[0],graph=memoryGraph(records),validate=sourceValidator(graph);
 for(const change of [{},{text:'wrong'},{storySequence:999},{candidateId:'wrong'},{contentVersion:'sha256:'+'0'.repeat(64)},{sessionId:'sibling'},{role:'assistant' as const},{speakerName:'other'}]){
  const input={...source,...change};assert.equal(validate(input),sourceValid(graph,input));
 }
 graph.messages[0].excluded=true;assert.equal(validate(source),false);
});

test('reader-scoped request indexing grants exactly the same eligible sources as global indexing',()=>{
 const {records,main,branch}=fixture(),world=new Set<string>(),excluded=new Set<string>();
 for(const session of [main,branch]){
  const global=memorySearchEligibility(records,session,indexSources(records),world,excluded);
  const scoped=memorySearchEligibility(records,session,indexSources(records,session),world,excluded,collectMemorySearchSources(records,session,world,excluded));
  assert.deepEqual(scoped,global);
 }
});
