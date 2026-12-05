import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {summarize} from '../src/services/summarization';
import {maybeSummarize} from '../src/services/auto-summary';
import {writeSummaryToHistory} from '../src/services/history-book';
import {effectiveWorldEntries} from '../src/services/world-books';
import {prepareContext} from '../src/services/request-context';
import {createDefaultPreset,completeDynamicBlocks,type PromptPreset} from '../src/services/preset';
import {compileContext,formatPreview} from '../src/services/context';
import {providerPayload} from '../src/services/provider-payload';
import {mergeSceneState} from '../src/services/scene';
import {exportSnapshot,restoreCopies} from '../src/services/snapshot';
import {stamp} from '../src/core/models';
import {buildIndex,defaultRag} from '../src/services/rag';
import {indexSources} from '../src/services/index-sources';
import type {Message,Session,WorldBook,WorldEntry} from '../src/core/models';

test('history book lifecycle, dictionary, idempotent writes, binding and exact-once prompt injection',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=fetch;
 try{
  const actor=await workspace.character('角色甲','人物资料'),session=await workspace.session(actor.id,'对话甲','');
  const book=(await repository.list()).find((record):record is WorldBook=>record.kind==='worldBook'&&record.id===session.historyBookId)!;
  assert.equal(book.title,'角色甲-对话甲-历史');assert.equal(book.binding,'manual');assert.equal(session.autoSummary,true);assert.equal(session.summaryEvery,20);
  const first=await workspace.message(session.id,'甲与乙约定明日去灯塔调查。'.repeat(20)),second=await workspace.message(session.id,'甲拿着铜钥匙，尚未出发。'.repeat(20),'assistant');
  await repository.setSetting('modelConfig',{kind:'openai',baseUrl:'https://example.test/v1',model:'fake'});await repository.setSetting('modelKey','fake',true);
  globalThis.fetch=async()=>Response.json({choices:[{message:{content:JSON.stringify({summary:'双方约定明日到灯塔调查，铜钥匙由甲保管，尚未出发。',title:'灯塔约定',keywords:['灯塔','铜钥匙'],dictionary:[{term:'铜钥匙',description:'甲保管的物品'}]})}}]});
  const summary=await summarize(repository,session,1,2,false);await Promise.all([writeSummaryToHistory(repository,session.id,summary),writeSummaryToHistory(repository,session.id,summary)]);
  let records=await repository.list(),entries=records.filter((record):record is WorldEntry=>record.kind==='worldEntry'&&!record.deletedAt&&record.bookId===book.id);
  assert.equal(entries.length,1);assert.equal(entries[0].memoryDictionary?.[0].term,'铜钥匙');assert.ok(entries[0].retrievalKeywords?.includes('灯塔'));
  let context=await prepareContext(repository,actor,session,createDefaultPreset(),records,[first,second]);assert.equal(context.turns.filter(turn=>turn.text.includes(summary.text)).length,1);
  const unbound=await repository.put({...session,worldBookIds:[]});records=await repository.list();context=await prepareContext(repository,actor,unbound,createDefaultPreset(),records,[first,second]);assert.ok(!context.turns.some(turn=>turn.text.includes(summary.text)));assert.ok(context.turns.some(turn=>turn.text===first.text));
  const other=await workspace.session(actor.id,'对话乙',''),bound=await repository.put({...other,worldBookIds:[book.id]});assert.equal(effectiveWorldEntries(await repository.list(),bound).filter(entry=>entry.bookId===book.id).length,1);
  const revised=await summarize(repository,unbound,1,2,false);records=await repository.list();assert.equal(records.filter(record=>record.kind==='worldEntry'&&!record.deletedAt&&record.bookId===book.id).length,1);assert.ok(revised.supersedes?.includes(summary.id));
  assert.ok(!(records.find(record=>record.id===unbound.id) as Session).worldBookIds?.includes(book.id));
  await workspace.editMessage(first,'来源被修改');assert.equal(effectiveWorldEntries(await repository.list(),bound).filter(entry=>entry.bookId===book.id).length,0);
 }finally{globalThis.fetch=original;await repository.close();}
});

test('automatic stages create separate history entries and repeated calls do not regenerate covered floors',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=fetch;let calls=0;
 try{
  const actor=await workspace.character('人物',''),base=await workspace.session(actor.id,'阶段',''),session=await repository.put({...base,summaryEvery:2});
  globalThis.fetch=async()=>{calls++;return Response.json({choices:[{message:{content:'第'+calls+'阶段事实。'}}]});};const config={kind:'openai' as const,baseUrl:'https://example.test/v1',model:'fake'};
  for(let index=0;index<4;index++)await workspace.message(session.id,'较长原文内容'.repeat(30));
  await maybeSummarize(repository,session,config,'fake');await maybeSummarize(repository,session,config,'fake');await maybeSummarize(repository,session,config,'fake');assert.equal(calls,2);
  assert.equal((await repository.list()).filter(record=>record.kind==='worldEntry'&&!record.deletedAt&&record.bookId===session.historyBookId).length,2);
  const snapshot=await exportSnapshot(repository),copies=restoreCopies(snapshot,[],[]),restored=copies.records.find((record):record is Session=>record.kind==='session')!,restoredBook=copies.records.find(record=>record.id===restored.historyBookId);
  assert.ok(restoredBook?.kind==='worldBook');assert.equal(restoredBook.historyForSessionId,restored.id);assert.ok(restored.worldBookIds?.includes(restoredBook.id));assert.equal(restoreCopies(snapshot,await repository.list(),[]).records.length,0);
 }finally{globalThis.fetch=original;await repository.close();}
});

test('Gemini preview equals payload, merges roles, guards missing history and completes dynamic blocks without re-enabling disabled history',()=>{
 const turns=[{role:'system' as const,text:'后置规则'},{role:'user' as const,text:'问一'},{role:'user' as const,text:'问二'},{role:'assistant' as const,text:''}];
 const config={kind:'gemini' as const,baseUrl:'https://example.test/v1beta',model:'fake'},payload=providerPayload(config,'前置规则',turns,false) as any;
 assert.equal(payload.contents.length,1);assert.equal(payload.contents[0].parts.length,2);const preview=formatPreview('fake','gemini',{system:'前置规则',turns});assert.ok(preview.includes(payload.systemInstruction.parts[0].text));assert.equal((preview.match(/role: user/g)??[]).length,1);
 assert.throws(()=>providerPayload(config,'规则',[],false),/聊天历史/);
 const actor={kind:'character' as const,id:'actor',name:'甲',description:'{{char}}的资料',personality:'{{char}}温和'},session={kind:'session' as const,characterId:'actor',title:'会话',background:'',userName:'乙'};
 const preset:PromptPreset={version:1,name:'ST',blocks:[{id:'main',name:'规则',content:'续写',enabled:true},{id:'history',name:'历史',content:'',marker:'chatHistory',enabled:false}]};
 const completed=completeDynamicBlocks(preset);assert.equal(completed.blocks.find(b=>b.marker==='chatHistory')!.enabled,false);const fixed={...completed,blocks:completed.blocks.map(b=>b.marker==='chatHistory'?{...b,enabled:true}:b)},context=compileContext(actor as any,session as any,fixed,[{role:'user',text:'问'}]);assert.ok(context.turns.some(turn=>turn.text==='问'));assert.ok(context.turns.some(turn=>turn.text.includes('甲的资料')));assert.ok(!context.turns.some(turn=>turn.text.includes('{{char}}')));const literal=compileContext(actor as any,session as any,fixed,[{role:'user',text:'原始聊天{{char}}'}]);assert.ok(literal.turns.some(turn=>turn.text==='原始聊天{{char}}'));
});

test('scene merges per-person updates and only explicit scene departure clears inherited fields',()=>{
 const old='地点：灯塔\n人物位置/姿势：甲：站立；乙：坐着\n手持物：甲：铜钥匙；乙：书';
 const merged=mergeSceneState(old,'人物位置/姿势：甲：坐下');assert.ok(merged.includes('乙：坐着'));assert.ok(merged.includes('乙：书'));
 assert.ok(mergeSceneState(old,'场景切换：已离开原场景\n地点：灯塔').includes('乙：书'));const moved=mergeSceneState(old,'场景切换：已离开原场景\n地点：码头');assert.equal(moved,'地点：码头');assert.throws(()=>mergeSceneState(old,'场景切换：已离开原场景\n地点：未知'),/旧状态保留/);
});

test('history is automatically vector indexed and shares retrieval rules with ordinary books',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=fetch;
 try{
  const actor=await workspace.character('索引人物',''),session=await workspace.session(actor.id,'索引会话','');await workspace.message(session.id,'甲拿钥匙去灯塔。'.repeat(30));
  const config={kind:'openai' as const,baseUrl:'https://summary.example/v1',model:'fake'};await repository.setSetting('modelConfig',config);await repository.setSetting('modelKey','fake',true);const rag={...defaultRag,enabled:true,rerank:false,topK:12};await repository.setSetting('ragConfig',rag);
  globalThis.fetch=async(url,options)=>String(url).includes('embed')?Response.json({embeddings:JSON.parse(String(options?.body)).input.map(()=>[1,0])}):Response.json({choices:[{message:{content:'甲持有灯塔钥匙。'}}]});
  await summarize(repository,session,1,1,false);let records=await repository.list();let history=records.find((record):record is WorldEntry=>record.kind==='worldEntry'&&record.bookId===session.historyBookId)!;const vector=await repository.setting<any>('vectorIndex');assert.ok(vector.items.some((item:any)=>(item.sourceId??item.id)===history.id));
  history=await repository.put({...history,mode:'semantic'});const normalBook:WorldBook={...stamp('worldBook'),kind:'worldBook',title:'普通世界书',enabled:true,binding:'manual'},normal:WorldEntry={...stamp('worldEntry'),kind:'worldEntry',bookId:normalBook.id,title:'灯塔地点',content:'灯塔位于海岸。',category:'setting',enabled:true,mode:'semantic'};await repository.putMany([normalBook,normal]);const bound=await repository.put({...session,worldBookIds:[session.historyBookId!,normalBook.id]});await buildIndex(repository,rag,indexSources(await repository.list()));
  let context=await prepareContext(repository,actor,bound,createDefaultPreset(),await repository.list(),[{role:'user',text:'灯塔的钥匙和地点？'}]);let body=providerPayload({...config,kind:'gemini'},context.system,context.turns,false) as any;assert.ok(body.systemInstruction.parts[0].text.includes(history.content));assert.ok(body.systemInstruction.parts[0].text.includes(normal.content));
  await repository.put({...history,enabled:false});records=await repository.list();assert.ok(!indexSources(records).some(source=>source.id===history.id));context=await prepareContext(repository,actor,bound,createDefaultPreset(),records,[{role:'user',text:'灯塔的钥匙和地点？'}]);assert.ok(!context.turns.some(turn=>turn.text.includes(history.content)));
 }finally{globalThis.fetch=original;await repository.close();}
});
