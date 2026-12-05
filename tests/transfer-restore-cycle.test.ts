import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {exportSnapshot,restoreCopies} from '../src/services/snapshot';
test('repeated transfer reuses a restored session/history-book cycle regardless of record order',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const actor=await workspace.character('传输人物','旧设定'),session=await workspace.session(actor.id,'传输会话','');await workspace.message(session.id,'原话');
  const snapshot=await exportSnapshot(repository);await workspace.save({...actor,description:'已修改设定'});
  const current=await repository.list(),plan=restoreCopies(snapshot,current);await repository.restoreBatch(plan.records,plan.history,{},current);
  const existing=await repository.list();
  for(const source of [snapshot.records,[...snapshot.records].reverse()])for(const target of [existing,[...existing].reverse()])assert.equal(restoreCopies({...snapshot,records:source},target).records.length,0);
 }finally{await repository.close();}
});
