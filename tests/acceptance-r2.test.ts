import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {deleteSession,batchMessages} from '../src/services/message-actions';
import {deleteCharacter} from '../src/services/character-delete';
import {prepareSettingsRestore} from '../src/services/settings-restore';

test('active generation protects both deletion paths atomically before a first token and closes explicitly',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const character=await workspace.character('测试',''),session=await workspace.session(character.id,'会话','');
  await repository.beginGeneration(session.id,'waiting');
  await assert.rejects(deleteSession(repository,session),/仍在生成/);
  await assert.rejects(deleteCharacter(repository,character,null),/仍在生成/);
  assert.ok(!(await repository.list()).find(record=>record.id===character.id)?.deletedAt);
  await repository.endGeneration(session.id,'waiting');await deleteSession(repository,session);
  await assert.rejects(repository.beginGeneration(session.id,'late'),/会话已删除/);
 }finally{await repository.close();}
});
test('selection baseline survives newer records and settings restore includes appearance',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const character=await workspace.character('测试',''),session=await workspace.session(character.id,'会话',''),first=await workspace.message(session.id,'一'),second=await workspace.message(session.id,'二');
  const baseline=[first,second].map(({id,revision})=>({id,revision}));await repository.put({...first,text:'其他窗口修改'});
  await assert.rejects(batchMessages(repository,session.id,baseline,'delete'),/整批操作已撤销/);
  assert.equal((await repository.list()).filter(record=>record.kind==='message'&&record.deletedAt).length,0);
  const settings=await prepareSettingsRestore(repository,{uiSettings:{theme:'night',fontSize:23}},[]);assert.deepEqual(settings.uiSettings,{theme:'night',fontSize:23,background:undefined});
 }finally{await repository.close();}
});
