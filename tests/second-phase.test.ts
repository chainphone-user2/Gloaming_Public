import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {preflightSnapshot,type Snapshot} from '../src/services/snapshot';

test('repository v4 exposes session pagination and counts',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 const character=await workspace.character('分页人物',''),session=await workspace.session(character.id,'长会话','');
 for(let i=0;i<7;i++)await workspace.message(session.id,'第'+i+'楼');
 const page=await repository.page({sessionId:session.id,offset:2,limit:3});
 assert.equal(page.length,3);assert.equal((page[0] as any).text,'第2楼');assert.equal(await repository.count({sessionId:session.id}),7);
 const messages=await repository.messagesPage(session.id,{limit:20});assert.equal(messages.length,7);assert.equal((messages[6] as any).text,'第6楼');
 await repository.close();
});

test('snapshot preflight reports size, counts and large-message warning',()=>{
 const record:any={id:'m',kind:'message',revision:'r',parentRevision:null,updatedAt:new Date().toISOString(),deletedAt:null,sessionId:'s',role:'user',text:'x'.repeat(200001)};
 const snapshot={format:'narrative-workbench-snapshot',version:1,records:[record],history:[]} as Snapshot;
 const result=preflightSnapshot(snapshot);assert.equal(result.activeRecords,1);assert.equal(result.byKind.message,1);assert.ok(result.bytes>200000);assert.ok(result.warnings.some(warning=>warning.includes('200000')));
});
