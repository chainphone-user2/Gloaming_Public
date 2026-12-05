import {exportSnapshot,restoreCopies} from '../src/services/snapshot';
import {selectBackup} from '../src/services/backup-selection';
import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace,resolvePersona} from '../src/services/workspace';
import {batchMessages,deleteSession} from '../src/services/message-actions';
import {cardExport} from '../src/services/card-export';
import {effectiveWorldEntries} from '../src/services/world-books';
import {stamp,type WorldBook,type WorldEntry} from '../src/core/models';
test('batch conflict rolls back every selected message and session deletion cascades without deleting shared books',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('甲',''),session=await workspace.session(actor.id,'对话',''),first=await workspace.message(session.id,'一'),second=await workspace.message(session.id,'二');
 await workspace.editMessage(second,'变化');await assert.rejects(batchMessages(repository,session.id,[first,second],'delete'));
 assert.equal((await repository.list()).find(record=>record.id===first.id)?.deletedAt,null);
 const book:WorldBook={...stamp('worldBook'),kind:'worldBook',title:'共享书',enabled:true,binding:'manual'};await repository.put(book);
 await deleteSession(repository,session);const records=await repository.list();assert.ok(records.filter(record=>record.kind==='message').every(record=>record.deletedAt));assert.equal(records.find(record=>record.id===book.id)?.deletedAt,null);
 }finally{await repository.close();}
});
test('character persona fallback and two world scopes work; card export only embeds role books',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{let actor=await workspace.character('甲','');const persona=await workspace.persona('默认用户','身份'),session=await workspace.session(actor.id,'对话','');
 const role:WorldBook={...stamp('worldBook'),kind:'worldBook',title:'角色书',enabled:true,binding:'manual'},auxiliary:WorldBook={...stamp('worldBook'),kind:'worldBook',title:'辅助书',enabled:true,binding:'manual'};
 const entries=[role,auxiliary].map(book=>({...stamp('worldEntry'),kind:'worldEntry' as const,bookId:book.id,title:book.title,content:book.title,category:'setting' as const,enabled:true,mode:'always' as const} satisfies WorldEntry));
 await repository.putMany([role,auxiliary,...entries]);actor=await workspace.save({...actor,worldBookIds:[role.id],auxiliaryWorldBookIds:[auxiliary.id],personaId:persona.id});
 const records=await repository.list();assert.equal(resolvePersona(session,records).userName,'默认用户');assert.equal(resolvePersona({...session,personaId:null},records).userName,undefined);
 assert.equal(effectiveWorldEntries(records,session).length,2);assert.equal(cardExport(actor,records,false).data.character_book,undefined);assert.equal((cardExport(actor,records,true).data.character_book as any).entries.length,1);
 const backup=selectBackup(await exportSnapshot(repository),['character','persona','world']).snapshot,restored=restoreCopies(backup,[]);
 const copy=restored.records.find(record=>record.kind==='character');assert.ok(copy?.kind==='character');
 assert.notEqual(copy.personaId,persona.id);assert.notEqual(copy.auxiliaryWorldBookIds?.[0],auxiliary.id);assert.ok(restored.records.some(record=>record.id===copy.personaId));assert.ok(restored.records.some(record=>record.id===copy.auxiliaryWorldBookIds?.[0]));
 }finally{await repository.close();}
});
