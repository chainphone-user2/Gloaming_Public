import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {parseChat,importChat,exportChat} from '../src/services/st-chat';
import {emptyCard} from '../src/services/character-card';
import {effectiveWorldEntries} from '../src/services/world-books';
import {deleteCharacter} from '../src/services/character-delete';
import {extractScene,saveScene,diffText,autoUpdateScene} from '../src/services/scene';
import {saveProfile} from '../src/services/model-profiles';
import {exportSnapshot,parseSnapshot,restoreCopies} from '../src/services/snapshot';
import {selectBackup} from '../src/services/backup-selection';
import {branchSession} from '../src/services/branches';
import {createSummary} from '../src/services/continuity';
import {activeSummaries} from '../src/services/summarization';
import {buildIndex,defaultRag,retrieve} from '../src/services/rag';
import {fitTokenBudget} from '../src/services/token-budget';
import {parseWorld} from '../src/services/world';
import {stamp,type Message,type Summary,type WorldBook} from '../src/core/models';

test('mixed ST roles and unsupported rows survive import and export without rejecting valid messages',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('甲',''),raw=[{user_name:'我',character_name:'群',chat_metadata:{}},{mes:'规则',is_system:true,is_user:false},{mes:'乙发言',is_user:false,name:'乙'},{content:[{type:'text',text:'我的回复'}],role:'user'},{unknown:'保留资料'}],parsed=parseChat(JSON.stringify(raw));assert.equal(parsed.messages.length,4);const session=await importChat(repository,parsed,actor,'迁移'),messages=(await repository.list()).filter((record):record is Message=>record.kind==='message').sort((left,right)=>left.createdAt!.localeCompare(right.createdAt!));assert.equal(messages[0].role,'system');assert.equal(messages[1].speakerName,'乙');assert.equal(messages[2].text,'我的回复');assert.equal(messages[3].contextExcluded,true);const exported=JSON.parse(exportChat(session,actor,messages,false));assert.deepEqual(exported.at(-1),raw.at(-1));assert.equal(exported[1].is_system,true);}finally{await repository.close();}
});

test('embedded card books are live, deduplicated and retained when a character is deleted',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const draft={...emptyCard,name:'甲',sourceData:{data:{character_book:{name:'内嵌',entries:[{keys:['茶馆'],content:'桥头茶馆',enabled:true,name:'地点'}]}}}},actor=await workspace.createCharacter(draft),other=await workspace.createCharacter({...draft,name:'乙'}),session=await workspace.session(actor.id,'会话','');let records=await repository.list();assert.equal(records.filter(record=>record.kind==='worldBook'&&!record.historyForSessionId).length,1);assert.deepEqual(actor.worldBookIds,other.worldBookIds);assert.equal(effectiveWorldEntries(records,session)[0].content,'桥头茶馆');const book=records.find((record):record is WorldBook=>record.kind==='worldBook'&&!record.historyForSessionId)!,bound=await workspace.save({...book,binding:'character',targetId:actor.id});const otherSession=await workspace.session(other.id,'其他会话','');assert.equal(effectiveWorldEntries(await repository.list(),otherSession).length,0);await workspace.save({...bound,binding:'manual',targetId:undefined});await workspace.message(session.id,'原话');await deleteCharacter(repository,actor,other.id);records=await repository.list();assert.equal((records.find(record=>record.id===session.id) as any).characterId,other.id);assert.equal(records.filter(record=>record.kind==='worldBook'&&!record.deletedAt&&!record.historyForSessionId).length,1);assert.equal(records.filter(record=>record.kind==='message'&&!record.deletedAt).length,1);}finally{await repository.close();}
});

test('external worldbook references are explained instead of inventing missing content',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.createCharacter({...emptyCard,name:'引用',sourceData:{data:{extensions:{world:'外部书'}}}});assert.ok(actor.importNotes?.some(note=>note.includes('文件没有包含正文')));assert.equal((await repository.list()).filter(record=>record.kind==='worldBook').length,0);}finally{await repository.close();}
});

test('scene independent API and persisted diffs reject stale edits; automatic calls remain opt in',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=globalThis.fetch;
 try{const actor=await workspace.character('甲',''),session=await workspace.session(actor.id,'线',''),message=await workspace.message(session.id,'坐在茶馆'),connection=await saveProfile(repository,{id:crypto.randomUUID(),name:'状态专用',config:{kind:'openai',model:'scene-only',baseUrl:'https://example.test/v1'}},'fake');let calls=0;globalThis.fetch=async(_url,init)=>{calls++;assert.equal(JSON.parse(init!.body as string).model,'scene-only');return Response.json({choices:[{message:{content:'地点：茶馆\n姿势：站立'}}]});};assert.equal(await autoUpdateScene(repository,session),'');assert.equal(calls,0);const initial=await saveScene(repository,session,'地点：茶馆\n姿势：坐着',[{id:message.id,text:message.text}]);const draft=await extractScene(repository,{...initial,sceneProfileId:connection.id});const updated=await saveScene(repository,initial,draft.text,draft.sources,draft.model);assert.equal(updated.sceneState?.previousText,initial.sceneState?.text);const diff=diffText(updated.sceneState!.previousText!,updated.sceneState!.text);assert.ok(diff.some(part=>part.kind==='removed'&&part.text.includes('坐着')));assert.ok(diff.some(part=>part.kind==='added'&&part.text.includes('站立')));await assert.rejects(()=>saveScene(repository,session,'过时',draft.sources),/另一个窗口/);assert.equal(calls,1);assert.ok(await autoUpdateScene(repository,{...updated,autoScene:true,sceneProfileId:connection.id}));assert.equal(calls,2);}finally{globalThis.fetch=original;await repository.close();}
});

test('selective backups strip nested scene and memory data and restore source dependencies as copies',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('甲',''),session=await workspace.session(actor.id,'线',''),message=await workspace.message(session.id,'源文','assistant');await workspace.save({...message,specialMemory:true,memoryText:'特别原话',sourceData:{st:{extra:{narrative_workbench:{specialMemory:true,memoryText:'特别原话'}}}}});await saveScene(repository,session,'状态',[{id:message.id,text:message.text}]);const summary=await repository.put(createSummary(session.id,'摘要',[message],1,1,'m')),snapshot=await exportSnapshot(repository);const chat=selectBackup(snapshot,['chat']).snapshot;assert.ok(!JSON.stringify(chat).includes('特别原话'));assert.ok(!JSON.stringify(chat).includes('"sceneState"'));const selected=selectBackup(snapshot,['summary']);assert.equal(selected.snapshot.records.filter(record=>record.kind==='message').length,1);assert.ok(selected.dependencies>=3);const copies=restoreCopies(parseSnapshot(selected.snapshot),await repository.list());assert.ok(!copies.records.some(record=>record.kind==='summary'));assert.ok(copies.identical>=2);assert.equal(selectBackup(snapshot,[]).snapshot.records.length,0);}finally{await repository.close();}
});

test('branches isolate messages, remap private books and keep only active in-range summaries',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('甲',''),session=await workspace.session(actor.id,'原线',''),first=await workspace.message(session.id,'第一楼'),second=await workspace.message(session.id,'第二楼','assistant'),last=await workspace.message(session.id,'第三楼');const old=await repository.put(createSummary(session.id,'旧摘要',[first,second],1,1,'m'));await repository.put({...createSummary(session.id,'整合摘要',[first,second],1,2,'m'),supersedes:[old.id]});const book=await repository.put({...stamp('worldBook'),kind:'worldBook',title:'私有',enabled:true,binding:'session',targetId:session.id} as WorldBook),entry=await workspace.worldEntry('私条','当前资料','memory');await workspace.save({...entry,bookId:book.id,sessionId:session.id});const current=await workspace.save({...session,worldIds:[entry.id],worldBookIds:[book.id]});const branch=await branchSession(repository,current,second.id,'分线'),records=await repository.list(),messages=records.filter((record):record is Message=>record.kind==='message'&&record.sessionId===branch.id);assert.equal(messages.length,2);assert.ok(!messages.some(message=>message.id===first.id||message.text===last.text));assert.equal(activeSummaries(records.filter((record):record is Summary=>record.kind==='summary'&&record.sessionId===branch.id),messages).length,1);assert.ok(branch.worldIds?.[0]!==entry.id);assert.ok(branch.worldBookIds?.[0]!==book.id);assert.ok(records.some(record=>record.kind==='worldEntry'&&record.id===branch.worldIds?.[0]&&record.bookId===branch.worldBookIds?.[0]));}finally{await repository.close();}
});

test('selected reindex replaces changed chunks and custom terms without duplicating untouched sources',async()=>{
 const repository=new Repository(crypto.randomUUID()),original=globalThis.fetch;let submitted='';
 globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init!.body as string);submitted+=body.input.join('\n');return Response.json({embeddings:body.input.map(()=>[1,0])});};
 try{const sources=[{id:'long',scope:'s',text:'桥头茶馆营业。'.repeat(240)},{id:'other',scope:'s',text:'松林'}],first=await buildIndex(repository,defaultRag,sources);assert.ok(first.items.filter(item=>item.sourceId==='long').length>1);const updated=[{...sources[0],keywords:['喝茶']},sources[1]],second=await buildIndex(repository,defaultRag,updated,undefined,['long']);assert.equal(second.items.length,first.items.length);assert.equal(new Set(second.items.map(item=>item.id)).size,second.items.length);assert.equal(second.items.filter(item=>item.id==='other').length,1);assert.ok(second.items.filter(item=>item.sourceId==='long').every(item=>item.keywords?.[0]==='喝茶'));assert.ok(submitted.includes('喝茶'));const result=await retrieve(repository,{...defaultRag,enabled:true,rerank:false},'喝茶',updated);assert.ok(result.items.some(item=>item.sourceId==='long'));}finally{globalThis.fetch=original;await repository.close();}
});

test('context budget preserves latest input, trims old history and rejects oversized protected context',()=>{
 const history=[{role:'user' as const,text:'早期'.repeat(1000)},{role:'assistant' as const,text:'旧回复'.repeat(1000)},{role:'user' as const,text:'最新问题'}],config={kind:'openai' as const,baseUrl:'https://example.test/v1',model:'m',contextTokens:4000,maxTokens:1000};const fitted=fitTokenBudget({system:'规则',turns:history},history,config);assert.ok(fitted.context.turns.some(turn=>turn.text==='最新问题'));assert.ok(fitted.context.turns.length<history.length);assert.throws(()=>fitTokenBudget({system:'过长规则'.repeat(1000),turns:history.slice(-1)},history.slice(-1),config),/超过上下文预算/);
});

test('nested ST extension rules remain preserved and visibly paused instead of silently simplified',()=>{
 const raw={content:'原文',keys:['桥'],position:'before_char',extensions:{position:2,probability:30,useProbability:true,scan_depth:20,match_scenario:true,sticky:3}},entry=parseWorld({character_book:{entries:[raw]}})[0];assert.equal(entry.enabled,false);assert.ok(entry.importWarning?.includes('概率触发'));assert.ok(entry.importWarning?.includes('特殊插入位置'));assert.ok(entry.importWarning?.includes('人物/人设资料扫描'));assert.deepEqual(entry.sourceData,raw);
});
