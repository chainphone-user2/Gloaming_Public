import {test} from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {stamp,type Message,type RecordEntity} from '../src/core/models';
import {logicalIdentity,matchesLogicalIdentity,validateLogicalIdentity} from '../src/services/state-identity';
import {sourceOf,validSources,remapAuxiliary} from '../src/services/auxiliary/state';
import {messageSources,sourceVersion,projectMemory} from '../src/services/memory/frame';
import {sourceValid} from '../src/services/memory/policy';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {createGenerationCheckpoint} from '../src/services/generation-checkpoint';
import {saveCheckpointReply} from '../src/services/reply-recovery';

const row=():Message=>({...stamp('message'),kind:'message',sessionId:'session',role:'assistant',text:'同样的正文'});
test('B01 logical identity distinguishes candidate, body, role and speaker; metadata CAS is separate',()=>{
 const m=row(),id=logicalIdentity(m);
 assert.deepEqual(logicalIdentity({...m,revision:'new',updatedAt:'later',specialMemory:true}),id);
 for(const change of [{text:'不同正文'},{role:'user' as const},{speakerName:'另一个人'},{replyIdentity:{version:1 as const,candidateId:'B',variant:0}}])assert.notDeepEqual(logicalIdentity({...m,...change}),id);
 assert.equal(matchesLogicalIdentity(id,{...m,revision:'new'}),true);
 assert.equal(matchesLogicalIdentity(id,{...m,replyIdentity:{version:1,candidateId:'B',variant:0}}),false);
 assert.throws(()=>validateLogicalIdentity({candidateId:'B'}),/不完整/);
});
test('B01 auxiliary old snapshots remain readable; new snapshots reject same-text candidate replacement',()=>{
 const m=row(),legacy={id:m.id,text:m.text,variant:0},source=sourceOf(m);
 assert.equal(validSources([legacy],[m],m.sessionId),true);
 assert.equal(validSources([source],[{...m,replyIdentity:{version:1,candidateId:'other',variant:0}}],m.sessionId),false);
 assert.equal(validSources([source],[{...m,role:'user'}],m.sessionId),false);
 const copied={...m,id:'copy',auxiliaryBaseline:{anchor:source,state:{version:1 as const,local:{},message:{},sources:[source],baselineId:'manual'}}};
 remapAuxiliary(copied,new Map([[m.id,'copy']]));
 assert.equal(validSources(copied.auxiliaryBaseline.state.sources,[copied],m.sessionId),true);
 assert.deepEqual(logicalIdentity(copied),logicalIdentity(m));
});
test('B01 malformed ST metadata stays inert for ordinary projection and cannot authorize variable reads',()=>{
 const m={...row(),sourceData:{st:{swipe_id:'bad'}}};
 assert.doesNotThrow(()=>logicalIdentity(m));assert.throws(()=>sourceOf(m),/候选编号无效/);
});
test('B01 memory input versions preserve new identity and historical revision; same text B is unavailable',()=>{
 const m=row(),sources=messageSources([m]),version=sourceVersion(sources[0]);
 assert.equal(version.revision,m.revision);assert.equal(version.contentVersion,logicalIdentity(m).contentVersion);
 const memory={...stamp('memory'),kind:'memory',memoryVersion:2,characterId:'character',scope:'character_canon',ownerId:'character',sourceConversationId:m.sessionId,status:'committed',text:'概括',recallMode:'summary',sourceSnapshots:[sources[0]],extraction:{version:2,batchId:'batch',model:'test',trigger:'manual',inputs:[version]}} as const;
 const changed=messageSources([{...m,replyIdentity:{version:1,candidateId:'B',variant:0}}]);
 const result=projectMemory(structuredClone(memory) as any,changed);
 assert.equal(result.extractionInputs![0].text,'\u0000unavailable-memory-input');
 const graph={characters:[],sessions:[{id:m.sessionId,characterId:'character',revision:'s',branchState:'active',mainlineEpoch:undefined}],messages:changed,memories:[]} as any;
 assert.equal(sourceValid(graph,sources[0]),false);
 assert.equal(sourceValid({...graph,messages:messageSources([{...m,revision:'metadata-only'}])},sources[0]),true);
});
test('B01 checkpoint guards logical source as well as storage CAS, without partial reply writes',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r);
 try{const c=await w.character('测试',''),s=await w.session(c.id,'测试',''),m=await w.message(s.id,'问题');
 const checkpoint=createGenerationCheckpoint(s.id,'mock',m);checkpoint.text='回复';checkpoint.source!.logical=logicalIdentity({...m,text:'另一个问题'});
 const before=await r.list();await assert.rejects(()=>saveCheckpointReply(w,checkpoint,false),/来源消息已变化/);assert.deepEqual(await r.list(),before);
 const valid=createGenerationCheckpoint(s.id,'mock',m);valid.text='回复';await saveCheckpointReply(w,valid,false);
 const records=await r.list();assert.equal(records.filter(v=>v.kind==='message'&&v.role==='assistant').length,1);
 }finally{await r.close();}
});
