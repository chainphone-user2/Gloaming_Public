import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {exportSnapshot,restoreCopies} from '../src/services/snapshot';
import {saveProfile,modelFor} from '../src/services/model-profiles';
import {createSummary} from '../src/services/continuity';
import {prepareContext} from '../src/services/request-context';
import {createDefaultPreset} from '../src/services/preset';
import {mergeSceneState,extractScene,saveScene} from '../src/services/scene';
import {providerBase} from '../src/services/provider';

test('restore reuses identical records, recovers missing data once and preserves conflicting ancestry',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('人物','原设定'),session=await workspace.session(actor.id,'会话',''),message=await workspace.message(session.id,'原话'),snapshot=await exportSnapshot(repository);
  assert.equal(restoreCopies(snapshot,await repository.list()).records.length,0);
  await workspace.save({...message,deletedAt:new Date().toISOString()});let current=await repository.list(),plan=restoreCopies(snapshot,current);assert.equal(plan.records.length,1);assert.equal(plan.records[0].kind,'message');await repository.restoreBatch(plan.records,plan.history,{},current);assert.equal(restoreCopies(snapshot,await repository.list()).records.length,0);
  await workspace.save({...actor,description:'新设定'});current=await repository.list();plan=restoreCopies(snapshot,current);assert.equal(plan.records.length,4);const recoveredActor=plan.records.find(record=>record.kind==='character')!,recoveredSession=plan.records.find(record=>record.kind==='session')!;assert.equal((recoveredActor as any).name,'人物（恢复）');assert.equal((recoveredSession as any).characterId,recoveredActor.id);await repository.restoreBatch(plan.records,plan.history,{},current);assert.equal(restoreCopies(snapshot,await repository.list()).records.length,0);assert.equal((await repository.list()).find(record=>record.id===actor.id)?.revision,current.find(record=>record.id===actor.id)?.revision);
 }finally{await repository.close();}
});

test('restore rejects changed dependencies atomically',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'会话',''),message=await workspace.message(session.id,'消息'),snapshot=await exportSnapshot(repository);await workspace.save({...message,deletedAt:new Date().toISOString()});const current=await repository.list(),plan=restoreCopies(snapshot,current);await workspace.save({...actor,description:'并发修改'});const before=await repository.list();await assert.rejects(()=>repository.restoreBatch(plan.records,plan.history,{},current),/资料已变化/);assert.equal((await repository.list()).length,before.length);}finally{await repository.close();}
});

test('summary original retention accepts zero and custom count while preserving latest input',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'会话',''),messages=[];for(let count=0;count<6;count++)messages.push(await workspace.message(session.id,'楼层-'+count));await repository.put(createSummary(session.id,'已总结',messages,1,6,'test'));const records=await repository.list();for(const keep of [0,2,6]){const context=await prepareContext(repository,actor,{...session,summaryKeepRecent:keep},createDefaultPreset(),records,messages);assert.equal(context.turns.filter(turn=>turn.text.startsWith('楼层-')).length,Math.max(1,keep));assert.ok(context.turns.some(turn=>turn.text==='楼层-5'));}}finally{await repository.close();}
});

test('selected connection model supersedes obsolete session overrides',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'会话',''),profile=await saveProfile(repository,{id:crypto.randomUUID(),name:'总结连接',config:{kind:'openai',baseUrl:'https://example.test/v1',model:'selected-model'}},'fake');for(const purpose of ['summary','scene','memory'] as const){const resolved=await modelFor(repository,{...session,summaryProfileId:profile.id,sceneProfileId:profile.id,memoryProfileId:profile.id,summaryModel:'old',sceneModel:'old',memoryModel:'old'},purpose);assert.equal(resolved.config.model,'selected-model');}}finally{await repository.close();}
});

test('scene field merge inherits omitted and unknown facts, applies explicit changes and rejects cancellation',async()=>{
 assert.equal(mergeSceneState('时间：夜晚\n地点：灯塔\n手持物：甲拿钥匙','地点：未知\n进行中动作：甲说话'),'时间：夜晚\n地点：灯塔\n手持物：甲拿钥匙\n进行中动作：甲说话');assert.ok(mergeSceneState('地点：灯塔\n手持物：钥匙','地点：码头\n手持物：甲已放下钥匙，手中空着').includes('地点：码头'));assert.throws(()=>mergeSceneState('地点：灯塔','无法确定'),/旧状态保留/);
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=globalThis.fetch,controller=new AbortController();
 try{const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'会话',''),message=await workspace.message(session.id,'你好');await saveProfile(repository,{id:crypto.randomUUID(),name:'测试',config:{kind:'openai',baseUrl:'https://example.test/v1',model:'fake'}},'fake');const saved=await saveScene(repository,session,'地点：灯塔',[{id:message.id,text:message.text}]);globalThis.fetch=async()=>{controller.abort();return Response.json({choices:[{message:{content:'地点：码头'}}]});};await assert.rejects(()=>extractScene(repository,saved,controller.signal));assert.equal(((await repository.list()).find(record=>record.id===session.id) as any).sceneState.text,'地点：灯塔');}finally{globalThis.fetch=original;await repository.close();}
});

test('official Gemini development route is fixed to Google while custom providers remain direct',()=>{
 assert.equal(providerBase({kind:'gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',model:'m'},true),'/official-gemini/v1beta');assert.equal(providerBase({kind:'gemini',baseUrl:'https://example.test/v1beta',model:'m'},true),'https://example.test/v1beta');assert.equal(providerBase({kind:'gemini',baseUrl:'https://generativelanguage.googleapis.com/v1beta',model:'m'},false),'https://generativelanguage.googleapis.com/v1beta');
});
