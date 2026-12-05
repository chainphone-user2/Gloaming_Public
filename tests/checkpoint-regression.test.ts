import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {createGenerationCheckpoint,saveGenerationCheckpoint,loadGenerationCheckpoints,clearGenerationCheckpoint,heartbeatGeneration,releaseGenerationOwner,isGenerationActive,startCheckpointWriter} from '../src/services/generation-checkpoint';
import {saveCheckpointReply} from '../src/services/reply-recovery';
import {stamp,type Summary} from '../src/core/models';

test('checkpoint tasks isolate sessions, retain concurrent tasks and report quota failures',async()=>{
 const values=new Map<string,string>();const storage={get length(){return values.size;},key(index:number){return [...values.keys()][index]??null;},getItem(key:string){return values.get(key)??null;},setItem(key:string,value:string){values.set(key,value);},removeItem(key:string){values.delete(key);}};
 Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true});
 try{
  const first=createGenerationCheckpoint('a','mock'),second=createGenerationCheckpoint('a','mock');first.text='first';second.text='second';
  assert.equal(saveGenerationCheckpoint(first),true);saveGenerationCheckpoint(second);heartbeatGeneration();
  assert.equal(loadGenerationCheckpoints('a').length,2);assert.equal(loadGenerationCheckpoints('b').length,0);assert.equal(isGenerationActive(first),true);
  clearGenerationCheckpoint(first);assert.equal(loadGenerationCheckpoints('a')[0].generationId,second.generationId);releaseGenerationOwner();assert.equal(isGenerationActive(second),false);
  let failures=0;const writer=startCheckpointWriter(second,()=>failures++);storage.setItem=()=>{throw Error('quota');};writer.update('latest');writer.flush();writer.flush();assert.equal(failures,1);writer.stop();
 }finally{Reflect.deleteProperty(globalThis,'localStorage');}
});

test('recovery saves once, preserves continuation mode and rejects changed source',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const actor=await workspace.character('恢复测试',''),session=await workspace.session(actor.id,'测试',''),source=await workspace.message(session.id,'问题');
  const checkpoint=createGenerationCheckpoint(session.id,'mock',source);checkpoint.text='半段';
  await saveCheckpointReply(workspace,checkpoint,true);await saveCheckpointReply(workspace,checkpoint,true);
  const messages=await repository.messagesPage(session.id);assert.equal(messages.length,2);assert.equal(messages[1].incomplete,true);
  const continuation=createGenerationCheckpoint(session.id,'mock',messages[1],messages[1],'continue');continuation.text='接续';await saveCheckpointReply(workspace,continuation,true);
  assert.equal((await repository.messagesPage(session.id))[1].text,'半段接续');
  const stale=createGenerationCheckpoint(session.id,'mock',source);stale.text='不能覆盖';await workspace.save({...source,text:'修改问题'});await assert.rejects(()=>saveCheckpointReply(workspace,stale,true),/来源消息已变化/);
  const summary:Summary={...stamp('summary'),kind:'summary',sessionId:session.id,text:'总结',sources:[],from:1,to:1,model:'mock'};await repository.put(summary);
  assert.deepEqual((await repository.page({kind:'summary',sessionId:session.id})).map(record=>record.id),[summary.id]);
  assert.equal((await repository.page({kind:'message',sessionId:'other'})).length,0);
 }finally{await repository.close();}
});
