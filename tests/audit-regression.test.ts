import 'fake-indexeddb/auto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {prepareContext,indexSources} from '../src/services/request-context';
import {parseChat,importChat} from '../src/services/st-chat';
import {summarize} from '../src/services/summarization';
import {extractScene,saveScene} from '../src/services/scene';
import {sourcesValid} from '../src/services/continuity';
import {saveProfile} from '../src/services/model-profiles';
import {generate,GenerationInterrupted,type ModelConfig} from '../src/services/provider';
import {parseWorld,migrateWorldRules} from '../src/services/world';
import {type Message} from '../src/core/models';
import {deleteCharacter} from '../src/services/character-delete';
import {saveReply} from '../src/services/reply-recovery';
import {fitTokenBudget} from '../src/services/token-budget';

test('F1 continuous scene extraction retains early ancestry and invalidates both request and index after edits',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=globalThis.fetch;
 try{const actor=await workspace.character('角色',''),session=await workspace.session(actor.id,'线',''),origin=await workspace.message(session.id,'地点是旧茶馆');await saveProfile(repository,{id:crypto.randomUUID(),name:'模拟',config:{kind:'openai',model:'fake',baseUrl:'https://example.test/v1'}},'fake');let current=await saveScene(repository,session,'地点：旧茶馆',[{id:origin.id,text:origin.text}]);globalThis.fetch=async()=>Response.json({choices:[{message:{content:'地点：旧茶馆；动作继续。'}}]});for(let round=0;round<2;round++){for(let count=0;count<12;count++)await workspace.message(session.id,'继续动作'+round+count);const draft=await extractScene(repository,current);current=await saveScene(repository,current,draft.text,draft.sources);}assert.ok(current.sceneState!.sources.some(source=>source.id===origin.id));await workspace.editMessage(origin,'地点是新公园');const records=await repository.list(),messages=records.filter((record):record is Message=>record.kind==='message');assert.equal(sourcesValid(current.sceneState!.sources,messages),false);assert.ok(!indexSources(records).some(source=>source.id==='scene:'+session.id));const context=await prepareContext(repository,actor,current,{name:'测试',userName:'我',blocks:[]} as any,records,messages);assert.ok(!context.turns.some(turn=>turn.text.includes('当前场景连续性记录')));}finally{globalThis.fetch=original;await repository.close();}
});

test('F2 changing connection settings cannot make a stale scene baseline safe to overwrite',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('角色',''),session=await workspace.session(actor.id,'线',''),message=await workspace.message(session.id,'原文'),sources=[{id:message.id,text:message.text}],base=await saveScene(repository,session,'原场景',sources),latest=await saveScene(repository,base,'新公园',sources);await workspace.save({...latest,sceneModel:'new-model'});await assert.rejects(()=>saveScene(repository,base,'过时编辑',sources),/另一个窗口/);assert.equal(((await repository.list()).find(record=>record.id===session.id) as any).sceneState.text,'新公园');}finally{await repository.close();}
});

test('F3 concurrent creation and character deletion cannot commit orphan sessions or messages',async()=>{
 const name=crypto.randomUUID(),repository=new Repository(name),other=new Repository(name),workspace=new Workspace(repository),second=new Workspace(other);
 try{for(let round=0;round<8;round++){const actor=await workspace.character('并发'+round,'');const results=await Promise.allSettled([deleteCharacter(repository,actor,null),second.session(actor.id,'新会话','')]);assert.equal(results[0].status,'fulfilled');const records=await repository.list();assert.ok(!records.some(record=>record.kind==='session'&&!record.deletedAt&&record.characterId===actor.id));await assert.rejects(()=>second.session(actor.id,'删除后新建',''));}const actor=await workspace.character('消息父对象',''),session=await workspace.session(actor.id,'线','');await deleteCharacter(repository,actor,null);await assert.rejects(()=>second.message(session.id,'删除后消息'));}finally{await repository.close();await other.close();}
});

test('F4 duplicate dialogue retains speaker identity in actual requests and summary inputs; F5 excluded rows never reach summary',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=globalThis.fetch;
 try{const actor=await workspace.character('角色','');await saveProfile(repository,{id:crypto.randomUUID(),name:'模拟',config:{kind:'openai',model:'fake',baseUrl:'https://example.test/v1'}},'fake');const session=await importChat(repository,parseChat(JSON.stringify([{mes:'相同对白',is_user:false,name:'甲'},{mes:'相同对白',is_user:false,name:'乙'},{extension_only:'EXCLUDED_PAYLOAD'},{mes:'继续',is_user:true,name:'我'}])),actor,'线'),records=await repository.list(),messages=records.filter((record):record is Message=>record.kind==='message'&&record.sessionId===session.id).sort((left,right)=>left.createdAt!.localeCompare(right.createdAt!));const context=await prepareContext(repository,actor,session,{name:'测试',userName:'我',blocks:[]} as any,records,messages.filter(message=>!message.contextExcluded));assert.deepEqual(context.turns.filter(turn=>turn.role==='assistant').map(turn=>turn.text),['[甲] 相同对白','[乙] 相同对白']);let body='';globalThis.fetch=async(_url,init)=>{body=init!.body as string;return Response.json({choices:[{message:{content:'甲和乙都说了相同的话。'}}]});};const summary=await summarize(repository,session,1,4);assert.ok(body.includes('[甲]')&&body.includes('[乙]'));assert.ok(!body.includes('EXCLUDED_PAYLOAD'));assert.equal(summary.sources.length,3);assert.equal(sourcesValid(summary.sources,messages),true);await assert.rejects(()=>summarize(repository,session,3,3),/没有可发送消息/);}finally{globalThis.fetch=original;await repository.close();}
});

test('F6 both native ST camelCase and embedded extension rules require explicit simplification',()=>{
 for(const raw of [{scanDepth:20,caseSensitive:true,preventRecursion:true},{extensions:{scan_depth:20,case_sensitive:true,prevent_recursion:true}},{delayUntilRecursion:true},{extensions:{delay_until_recursion:true}}]){const source={content:'资料',key:['触发'],...raw},entry=parseWorld({entries:{one:source}})[0];assert.equal(entry.enabled,false);assert.ok(entry.importWarning);assert.deepEqual(entry.sourceData,source);}
});

test('F7 continuation and regeneration preserve previous partial text and reject concurrent target changes',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('人',''),session=await workspace.session(actor.id,'线',''),partial=await workspace.message(session.id,'前半','assistant',true),continued=await saveReply(workspace,session.id,'后半',false,partial,'continue');assert.equal(continued.text,'前半后半');assert.equal(continued.incomplete,false);assert.equal((continued.sourceData as any).replyAttempts[0].text,'前半');const regenerated=await saveReply(workspace,session.id,'新答',true,continued,'regenerate');assert.equal(regenerated.text,'新答');assert.equal((regenerated.sourceData as any).replyAttempts[1].text,'前半后半');await assert.rejects(()=>saveReply(workspace,session.id,'过时覆盖',false,partial,'regenerate'));}finally{await repository.close();}
});

test('F8 truncated and blocked outputs are classified for both providers and response modes; budget output matches request',async()=>{
 const original=globalThis.fetch;
 try{for(const kind of ['openai','gemini'] as const)for(const stream of [false,true]){const config:ModelConfig={kind,model:'fake',baseUrl:'https://example.test/v1',contextTokens:8000,stream};for(const reason of kind==='openai'?['length','content_filter']:['MAX_TOKENS','SAFETY']){globalThis.fetch=async(_url,init)=>{const body=JSON.parse(init!.body as string);assert.equal(kind==='openai'?body.max_tokens:body.generationConfig.maxOutputTokens,2048);const data=kind==='openai'?{choices:[{message:{content:'半段'},delta:{content:'半段'},finish_reason:reason}]}:{candidates:[{content:{parts:[{text:'半段'}]},finishReason:reason}]};return stream?new Response('data: '+JSON.stringify(data)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}}):Response.json(data);};await assert.rejects(()=>generate(config,'fake','',[{role:'user',text:'问'}],new AbortController().signal,stream?()=>{}:undefined),error=>error instanceof GenerationInterrupted&&error.text==='半段'&&error.reason===(['length','MAX_TOKENS'].includes(reason)?'length':reason));}assert.ok(fitTokenBudget({system:'',turns:[]},[],config).report[0].includes('预留输出2048'));}}finally{globalThis.fetch=original;}
});

test('cancelling a summary after response delivery prevents derived records being saved',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository),original=globalThis.fetch,controller=new AbortController();
 try{const actor=await workspace.character('人',''),session=await workspace.session(actor.id,'线','');await workspace.message(session.id,'有效原文');await saveProfile(repository,{id:crypto.randomUUID(),name:'模拟',config:{kind:'openai',model:'fake',baseUrl:'https://example.test/v1'}},'fake');globalThis.fetch=async()=>{controller.abort();return Response.json({choices:[{message:{content:'摘要'}}]});};await assert.rejects(()=>summarize(repository,session,1,1,true,undefined,controller.signal));assert.equal((await repository.list()).filter(record=>record.kind==='summary').length,0);}finally{globalThis.fetch=original;await repository.close();}
});

test('previously imported ST entries are paused on upgrade, explicit simple-rule conversion survives reopening',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const entry=await workspace.worldEntry('旧导入','资料','setting');await workspace.save({...entry,sourceData:{content:'资料',key:['桥'],scanDepth:30,delayUntilRecursion:true}});await migrateWorldRules(repository);const paused=(await repository.list()).find(record=>record.id===entry.id)!;assert.ok(paused.kind==='worldEntry'&&!paused.enabled&&paused.importWarning);if(paused.kind!=='worldEntry')throw Error();await workspace.save({...paused,simpleRulesConfirmed:true,enabled:true,importWarning:undefined});await migrateWorldRules(repository);assert.equal(((await repository.list()).find(record=>record.id===entry.id) as any).enabled,true);}finally{await repository.close();}
});

test('legacy scenes without complete lineage remain visible but cannot enter retrieval or model context',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const actor=await workspace.character('人',''),session=await workspace.session(actor.id,'线',''),message=await workspace.message(session.id,'旧来源'),legacy=await workspace.save({...session,sceneState:{text:'旧版未验证状态',sources:[{id:message.id,text:message.text}],updatedAt:new Date().toISOString()}}),records=await repository.list();assert.ok(!indexSources(records).some(source=>source.id==='scene:'+session.id));const context=await prepareContext(repository,actor,legacy,{name:'测试',userName:'我',blocks:[]} as any,records,[message]);assert.ok(!context.turns.some(turn=>turn.text.includes('旧版未验证状态')));assert.ok(context.report.some(line=>line.includes('旧版来源链未验证')));}finally{await repository.close();}
});

test('upgraded worldbook capability detection does not duplicate a previously imported embedded book',async()=>{
 const repository=new Repository(crypto.randomUUID()),workspace=new Workspace(repository);
 try{const draft={name:'旧角色',description:'',personality:'',scenario:'',firstMessage:'',exampleDialogue:'',creatorNotes:'',tags:[],sourceData:{data:{character_book:{name:'内嵌资料',entries:[{content:'原文',keys:['桥'],extensions:{prevent_recursion:true}}]}}}},actor=await workspace.createCharacter(draft),book=(await repository.list()).find(record=>record.kind==='worldBook')!;if(book.kind!=='worldBook')throw Error();await workspace.save({...book,sourceFingerprint:'旧版能力判断的指纹'});const imported=await workspace.createCharacter({...draft,name:'重导角色'});assert.deepEqual(imported.worldBookIds,actor.worldBookIds);assert.equal((await repository.list()).filter(record=>record.kind==='worldBook').length,1);}finally{await repository.close();}
});
