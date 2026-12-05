import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {buildSyncPackage,parseSyncPackage,planSync} from '../src/services/sync';

test('repository change log records monotonic snapshots and cursor reads',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const character=await workspace.character('同步人物','旧设定');
  const first=(await repository.changes()).at(-1)!;
  const updated=await workspace.save({...character,description:'新设定'});
  const changes=await repository.changesSince(await repository.deviceId(),0);
  assert.ok(changes.length>=2);
  assert.ok(changes.every(change=>Number.isInteger(change.sequence)&&change.record));
  assert.ok((changes.at(-1)!.sequence??0)>(first.sequence??0));
  assert.equal((changes.at(-1)!.record as any).description,updated.description);
 }finally{await repository.close();}
});

test('sync planning applies descendants and blocks divergent edits or deletes',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const character=await workspace.character('同步人物','旧设定');
  const source=(await repository.changes()).at(-1)!;
  const updated={...character,description:'远端设定',revision:'remote-revision',parentRevision:character.revision,updatedAt:new Date().toISOString()};
  const pkg=parseSyncPackage(buildSyncPackage(source.deviceId,[{...source,sequence:source.sequence!,record:character},{...source,id:'remote-change',sequence:(source.sequence??0)+1,entityId:character.id,revision:updated.revision,parentRevision:updated.parentRevision,record:updated}],0));
  const applied=planSync(pkg,[character],0);
  assert.equal(applied.result.applied,1);
  assert.equal(applied.result.identical,1);
  const conflict=planSync(pkg,[{...character,description:'本地新设定',revision:'local-revision'}],0);
  assert.equal(conflict.result.conflicts[0]?.reason,'revision');
  const deletion={...updated,deletedAt:new Date().toISOString()};
  const deletePkg=parseSyncPackage({...pkg,changes:[{...pkg.changes[1],sequence:(source.sequence??0)+1,revision:deletion.revision,parentRevision:character.revision,operation:'delete',record:deletion}],toSequence:(source.sequence??0)+1});
  const pending=planSync(deletePkg,[character],source.sequence??0);
  assert.equal(pending.result.applied,1);
  assert.equal(pending.result.conflicts.length,0);
 }finally{await repository.close();}
});

test('sync application persists remote revision and makes repeated packages no-op',async()=>{
 const sender=new Repository(crypto.randomUUID()),receiver=new Repository(crypto.randomUUID()),workspace=new Workspace(sender);
 try{
  await workspace.character('远端人物','远端设定');
  const sourceDeviceId=await sender.deviceId(),pkg=parseSyncPackage(buildSyncPackage(sourceDeviceId,await sender.changes(),0));
  const first=planSync(pkg,await receiver.list(),await receiver.syncCursor(sourceDeviceId));
  assert.equal(first.result.applied,1);
  await receiver.applySyncChanges(sourceDeviceId,first.applied,first.result.nextCursor);
  assert.equal((await receiver.list()).filter(record=>record.kind==='character').length,1);
  assert.equal(await receiver.syncCursor(sourceDeviceId),first.result.nextCursor);
  const repeated=planSync(pkg,await receiver.list(),await receiver.syncCursor(sourceDeviceId));
  assert.equal(repeated.result.received,0);
  assert.equal(repeated.result.skipped,1);
 }finally{await sender.close();await receiver.close();}
});

test('sync acknowledgements let the sender produce a true incremental package',async()=>{
 const sender=new Repository(crypto.randomUUID()),receiver=new Repository(crypto.randomUUID()),workspace=new Workspace(sender);
 try{
  await workspace.character('首批人物','首批');
  const senderId=await sender.deviceId(),receiverId=await receiver.deviceId();
  const first=parseSyncPackage(buildSyncPackage(senderId,await sender.prepareSyncChanges(),await sender.syncSendCursor(),[],await sender.syncCursors()));
  const plan=planSync(first,await receiver.list(),await receiver.syncCursor(senderId));
  await receiver.applySyncChanges(senderId,plan.applied,plan.result.nextCursor);
  const ack=parseSyncPackage(buildSyncPackage(receiverId,await receiver.prepareSyncChanges(),await receiver.syncSendCursor(),[],await receiver.syncCursors()));
  await sender.recordSyncAcknowledgements(ack.acknowledgements??{});
  await workspace.character('第二批人物','第二批');
  const next=buildSyncPackage(senderId,await sender.prepareSyncChanges(),await sender.syncSendCursor());
  assert.equal(next.changes.length,1);
  assert.equal((next.changes[0].record as any).name,'第二批人物');
 }finally{await sender.close();await receiver.close();}
});

test('mirror snapshot overwrites an existing tombstone without creating a recovery record',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{
  const character=await workspace.character('镜像人物','原始');
  await workspace.save({...character,deletedAt:new Date().toISOString()});
  await repository.applyMirrorSnapshot([{...character,description:'远端覆盖'}]);
  const records=await repository.list();
  assert.equal(records.filter(record=>record.kind==='character').length,1);
  assert.equal((records.find(record=>record.kind==='character') as any).description,'远端覆盖');
  assert.equal(records.some(record=>String((record as any).name).includes('恢复')),false);
 }finally{await repository.close();}
});
