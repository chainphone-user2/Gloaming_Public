import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {saveRetrievalKeywords} from '../src/services/retrieval-keywords';

for(const action of ['words','delete','text'] as const)test('keyword draft rejects source '+action+' changes and preserves new data',async()=>{
 const name=crypto.randomUUID(),repository=new Repository(name),other=new Repository(name),workspace=new Workspace(repository);
 try{
  const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'线',''),message=await workspace.message(session.id,'原文'),baseline=await repository.list();
  const latest=await other.put({...message,...(action==='words'?{retrievalKeywords:['新词']}:action==='delete'?{deletedAt:new Date().toISOString()}:{text:'新正文'})}),changes=(await repository.changes()).length;
  await assert.rejects(()=>saveRetrievalKeywords(repository,baseline,message.id,['旧草稿']),/来源已在另一个窗口变化/);
  assert.deepEqual((await repository.list()).find(record=>record.id===message.id),latest);assert.equal((await repository.changes()).length,changes);
 }finally{await repository.close();await other.close();}
});

for(const action of ['words','delete','add'] as const)test('floor keyword changes reject '+action+' conflicts atomically',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'线',''),first=await workspace.message(session.id,'一'),second=await workspace.message(session.id,'二'),baseline=await repository.list();
  if(action==='add')await workspace.message(session.id,'三');else await repository.put({...second,...(action==='words'?{retrievalKeywords:['新词']}:{deletedAt:new Date().toISOString()})});
  const current=await repository.list(),changes=(await repository.changes()).length;
  await assert.rejects(()=>saveRetrievalKeywords(repository,baseline,first.id,['范围旧词'],{from:1,to:2}),/来源已|会话楼层已/);
  assert.deepEqual(await repository.list(),current);assert.equal((await repository.changes()).length,changes);
 }finally{await repository.close();}
});

test('keyword save accepts current baselines and updates only selected floors',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const actor=await workspace.character('人物',''),session=await workspace.session(actor.id,'线',''),first=await workspace.message(session.id,'一'),second=await workspace.message(session.id,'二'),third=await workspace.message(session.id,'三');
  await assert.rejects(()=>saveRetrievalKeywords(repository,[],first.id,['词']),/来源已不存在/);
  const baseline=await repository.list();await assert.rejects(()=>saveRetrievalKeywords(repository,baseline,first.id,['词'],{from:0,to:2}),/范围无效/);
  assert.deepEqual(await saveRetrievalKeywords(repository,baseline,first.id,['范围词'],{from:1,to:2}),[first.id,second.id]);
  const records=await repository.list();assert.deepEqual(records.find(record=>record.id===first.id)?.retrievalKeywords,['范围词']);assert.deepEqual(records.find(record=>record.id===second.id)?.retrievalKeywords,['范围词']);assert.equal(records.find(record=>record.id===third.id)?.retrievalKeywords,undefined);
  await saveRetrievalKeywords(repository,records,first.id,[]);assert.deepEqual((await repository.list()).find(record=>record.id===first.id)?.retrievalKeywords,[]);
 }finally{await repository.close();}
});
