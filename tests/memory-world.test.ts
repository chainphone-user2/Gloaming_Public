import 'fake-indexeddb/auto';import {test} from 'node:test';import assert from 'node:assert/strict';import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';import {matchWorld,parseWorld} from '../src/services/world';import {createSummary,sourcesValid,reminderTarget} from '../src/services/continuity';import {prepareContext} from '../src/services/request-context';import {createDefaultPreset} from '../src/services/preset';
test('world linkage, keywords, imported restrictions and budget are explicit',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r);const c=await w.character('角色',''),s=await w.session(c.id,'本线',''),other=await w.session(c.id,'他线','');const fixed=await w.worldEntry('固定','固定原文','setting'),key=await w.worldEntry('桥','关键词原文','setting'),privateEntry=await w.worldEntry('隔离','他线秘密','memory');
 const entries=[{...fixed,mode:'always' as const},{...key,mode:'keyword' as const,keywords:['青石桥']},{...privateEntry,mode:'always' as const,sessionId:other.id}];const session={...s,worldIds:entries.map(e=>e.id)};
 const matched=matchWorld(entries,session,'来到青石桥');assert.equal(matched.filter(m=>m.included).length,2);assert.ok(matched.some(m=>m.reason==='属于另一会话'));assert.equal(matchWorld(entries,session,'别处',0).filter(m=>m.included).length,0);
 const parsed=parseWorld({entries:{0:{comment:'导入',content:'原文',constant:true,position:0},1:{comment:'正则',content:'正则原文',use_regex:true,key:['x']}}});assert.equal(parsed[0].mode,'always');assert.equal(parsed[1].enabled,false);assert.ok(parsed[1].sourceData);assert.throws(()=>parseWorld({bad:1}));await r.close();
});
test('source edits invalidate summary and state while special memory retains original words',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r),c=await w.character('角色','');let s=await w.session(c.id,'会话','');const user=await w.message(s.id,'你会回来吗？'),answer=await w.message(s.id,'我答应你明天回来。','assistant');const marked=await w.save({...answer,specialMemory:true,memoryText:answer.text});assert.equal(reminderTarget('记住你刚才说过的话',[user,marked])?.id,answer.id);assert.equal(reminderTarget('你忘了什么？',[user,marked]),undefined);
 const summary=await w.save(createSummary(s.id,'承诺明天回来',[user,marked],1,2,'model'));s=await w.save({...s,sceneState:{lineageVersion:1,text:'角色站在门边',sources:[{id:marked.id,text:marked.text}],updatedAt:new Date().toISOString()}});
 let context=await prepareContext(r,c,s,createDefaultPreset(),await r.list(),[{role:'user',text:'你好'}]);const initial=context.turns.map(t=>t.text).join('\n');assert.ok(initial.includes('承诺明天回来'));assert.ok(initial.includes('角色站在门边'));assert.ok(initial.includes('特别记忆'));
 await w.editMessage(marked,'改过的原文');assert.equal(sourcesValid(summary.sources,(await r.list()).filter((x):x is typeof marked=>x.kind==='message')),false);context=await prepareContext(r,c,s,createDefaultPreset(),await r.list(),[{role:'user',text:'你好'}]);assert.ok(!context.turns.some(t=>t.text.includes('角色站在门边')));assert.ok(context.report.some(t=>t.includes('过期总结 1')));assert.ok(context.turns.some(t=>t.text.includes(answer.text)));await r.close();
});
test('native ST secondary keywords, scanDepth, inclusion group, @D depth placement and non-recursive flags work out of the box',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r),c=await w.character('Shane','');
 const s=await w.session(c.id,'主线','');
 const parsed=parseWorld({entries:{
  0:{comment:'支配与顺从',content:'支配玩法正文',key:['麻绳','掌控'],keysecondary:['卧室','地下室'],selective:true,selectiveLogic:0,order:150,position:4,depth:1,role:0,scanDepth:2,group:'Intimacy_Play',excludeRecursion:true,preventRecursion:true,disable:false},
  1:{comment:'挑逗边缘',content:'挑逗玩法正文',key:['慢一点','掌控'],keysecondary:['卧室','喘'],selective:true,selectiveLogic:0,order:160,position:4,depth:1,role:0,scanDepth:2,group:'Intimacy_Play',excludeRecursion:true,preventRecursion:true,disable:false},
  2:{comment:'安全版已禁用',content:'安全版正文',key:['掌控'],selective:true,order:200,position:1,excludeRecursion:true,preventRecursion:true,disable:true},
 }});
 // Entry 0 and 1 must be enabled with zero importWarning; entry 2 disabled because disable:true in source
 assert.equal(parsed[0].enabled,true);assert.equal(parsed[0].importWarning,undefined);
 assert.equal(parsed[1].enabled,true);assert.equal(parsed[1].importWarning,undefined);
 assert.equal(parsed[2].enabled,false);assert.equal(parsed[2].importWarning,undefined);

 const e0=await w.save({...(await w.worldEntry(parsed[0].title,parsed[0].content,'setting')),...parsed[0]});
 const e1=await w.save({...(await w.worldEntry(parsed[1].title,parsed[1].content,'setting')),...parsed[1]});
 const session={...s,worldIds:[e0.id,e1.id]};

 // 1. Primary hit ('麻绳') without secondary ('卧室'/'地下室') -> NOT included (AND_ANY)
 let m=matchWorld([e0,e1],session,['在牧场捆麻绳']);
 assert.equal(m.filter(x=>x.included).length,0);

 // 2. Keyword present 3 turns ago, but scanDepth=2 -> NOT included
 m=matchWorld([e0,e1],session,['在卧室用麻绳','聊别的1','聊别的2']);
 assert.equal(m.filter(x=>x.included).length,0);

 // 3. Both entries hit in last 2 turns -> inclusion group 'Intimacy_Play' keeps only higher order (e1, order=160 > 150)
 m=matchWorld([e0,e1],session,['在卧室里喘着气说慢一点，试图掌控麻绳']);
 const inc=m.filter(x=>x.included);
 assert.equal(inc.length,1);
 assert.equal(inc[0].entry.title,'挑逗边缘');
 assert.ok(m.some(x=>!x.included&&x.reason.includes('同互斥组（Intimacy_Play）')));

 // 4. Depth placement (@D 1) injects directly at depth 1 in prepareContext
 const ctx=await prepareContext(r,c,session,createDefaultPreset(),await r.list(),[{role:'user',text:'早期'},{role:'assistant',text:'回应'},{role:'user',text:'在卧室里喘着气说慢一点，试图掌控麻绳'}]);
 assert.ok(ctx.turns.at(-2)?.text.includes('挑逗玩法正文'),'Depth=1 entry must sit immediately before the last turn');
 await r.close();
});
