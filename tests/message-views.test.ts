import {test} from 'node:test';import assert from 'node:assert/strict';import 'fake-indexeddb/auto';
import {JSDOM} from 'jsdom';import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';
import {textViews,messageViews} from '../src/services/message-views';import {parseUpdates} from '../src/services/psychology/parser';
import {stamp,type Message,type Session} from '../src/core/models';import {fingerprint} from '../src/services/psychology/data';
import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';import {createConversation} from '../src/services/memory/conversations';
import {savePsychologyConfig,demoPsychologyConfig} from '../src/services/psychology';import {prepareContext} from '../src/services/request-context';import {parsePreset} from '../src/services/preset';
import {extractMemory} from '../src/services/memory/extraction';import {indexSources} from '../src/services/index-sources';
const block='<UpdateVariable>\n_.set("Elias.current_emotion", "FORBIDDEN-FACT");//提议，不应成为叙事事实\n</UpdateVariable>';
const reply=(text:string):Message=>({...stamp('message'),kind:'message',sessionId:'s',role:'assistant',text});
test('B06 closed blocks are removed by the shared parser while suffix narrative, fenced and quoted examples survive',()=>{
 const text='对白一\n<UpdateVariable>_.set("x",1);</UpdateVariable>对白二\n对白三',views=textViews(text,true);assert.equal(views.history,'对白一\n对白二\n对白三');assert.equal(views.display,views.history);assert.equal(views.raw,text);
 for(const literal of ['```text\n'+block+'\n```','~~~~\n'+block+'\n~~~~',block.split('\n').map(l=>'> '+l).join('\n'),'`<UpdateVariable>_.set("x",1);</UpdateVariable>`','例子：<UpdateVariable>_.set("x",1);</UpdateVariable>']){assert.equal(parseUpdates(literal).operations.length,0);assert.equal(textViews(literal,true).display,literal);}
});
test('B06 incomplete updates remain literal in display but cannot serve as narrative evidence or extraction facts',()=>{
 const raw='对白\n<UpdateVariable>\n_.set("x","未确认事实")',views=textViews(raw,true);assert.ok(views.display.includes(raw.slice(3)));assert.ok(views.display.includes('~~~'));assert.equal(views.history,'对白');assert.equal(views.extraction,'对白');assert.equal(parseUpdates(raw).operations.length,0);assert.equal(textViews(raw,false).display,raw);
 const quoted='> <think>这只是引用\n正常对白';assert.ok(parseUpdates(quoted).body.includes('正常对白'));
});
test('B06 UI uses derived body, preserves inspectable raw commands and labels rule status separately from manual confirmation',async()=>{
 const dom=new JSDOM('<!doctype html><html><body></body></html>');Object.assign(globalThis,{window:dom.window,document:dom.window.document,NodeFilter:dom.window.NodeFilter});
 const purifier=(await import('dompurify')).default;if(!purifier.sanitize){const instance=purifier(dom.window as any);Object.assign(purifier,{sanitize:instance.sanitize.bind(instance)});}
 const {MessageItem}=await import('../src/message-item'),{renderMessage}=await import('../src/message-content'),m=reply('访客归还了钥匙。\n'+block);m.psychologyReport={version:1,ruleVersion:'r',generationId:'g',status:'proposed',changes:[],diagnostics:[],bodyFingerprint:fingerprint(m.text),partial:false,variant:0};
 const html=renderToStaticMarkup(React.createElement(MessageItem,{message:m,index:0,name:'角色',busy:false,save:async()=>false,remove:async()=>false,onMemory:async()=>false,psychologyEnabled:true}));const doc=new JSDOM(html).window.document;
 assert.equal(doc.querySelector('.message-body')!.textContent!.trim(),'访客归还了钥匙。');assert.ok(doc.querySelector('details pre')!.textContent!.includes('FORBIDDEN-FACT'));assert.ok(doc.querySelector('details')!.textContent!.includes('待人工审核'));assert.ok(doc.querySelector('details')!.textContent!.includes('规则通过与人工确认分别记录'));
 const literal=new JSDOM(renderMessage('> <UpdateVariable>\n> _.set("x",1);\n> </UpdateVariable>')).window.document.body.textContent!;assert.ok(literal.includes('<UpdateVariable>'));assert.ok(literal.includes('_.set'));
 const code=new JSDOM(renderMessage('~~~\n'+block+'\n~~~')).window.document.body.textContent!;assert.ok(code.includes('<UpdateVariable>'));assert.ok(!code.includes('&lt;UpdateVariable&gt;'));
 const old=messageViews({...m,text:m.text+'编辑'});assert.equal(old.status,'expired');dom.window.close();
});
async function fixture(){const r=new Repository(crypto.randomUUID()),w=new Workspace(r),actor=await w.character('视图测试',''),session=await createConversation(r,actor.id,'主线','',{type:'main'});await savePsychologyConfig(r,session,{...demoPsychologyConfig(),enabled:true});await w.message(session.id,'请记录访客归还钥匙。');return {r,w,actor,session};}
test('B06 ordinary payload uses narrative, continuation retains raw with explicit status notice; preview never rewrites source',async()=>{
 const f=await fixture();try{const m=await f.w.message(f.session.id,'归还了钥匙。\n'+block,'assistant'),records=await f.r.list(),s=records.find((r):r is Session=>r.kind==='session'&&r.id===f.session.id)!,p=parsePreset({prompts:[{identifier:'main',content:'基础指令'},{identifier:'chatHistory',marker:true}]}),rows=records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===s.id).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)),before=await f.r.list();
 const normal=await prepareContext(f.r,f.actor,s,p,records,rows);assert.ok(!normal.turns.some(t=>t.text.includes('FORBIDDEN-FACT')));assert.ok(normal.turns.some(t=>t.role==='assistant'&&t.text.includes('归还了钥匙')));
 const continued=await prepareContext(f.r,f.actor,s,p,records,rows,undefined,'continue');assert.ok(continued.turns.some(t=>t.role==='assistant'&&t.text===m.text));assert.ok(continued.turns.some(t=>t.role==='system'&&t.text.includes('不是已确认事实')));assert.deepEqual(await f.r.list(),before);
 const indexed=indexSources(records).find(s=>s.id===m.id)!;assert.ok(!indexed.text.includes('FORBIDDEN-FACT'));assert.ok(indexed.text.includes('归还了钥匙'));
 }finally{await f.r.close();}
});
test('B06 memory model receives narrative only, persisted provenance retains raw and update-only replies do not call the model',async()=>{
 const f=await fixture();try{await f.r.setSetting('modelConfig',{kind:'openai',model:'mock',baseUrl:'http://127.0.0.1:1/v1',stream:false});await f.r.setSetting('modelKey','synthetic-test',true);const m=await f.w.message(f.session.id,'访客归还了钥匙。\n'+block,'assistant'),s=(await f.r.list()).find((r):r is Session=>r.kind==='session'&&r.id===f.session.id)!;let received='';
 const ids=await extractMemory(f.r,s,[m.id],undefined,'manual',async(_c,_k,_system,turns)=>{received=turns.map(t=>t.text).join('\n');return JSON.stringify({memories:[{text:'访客归还钥匙',sourceIds:[m.id]}]});});assert.ok(!received.includes('FORBIDDEN-FACT'));assert.ok(received.includes('访客归还了钥匙'));const saved=(await f.r.list()).find(r=>r.id===ids[0]);assert.ok(saved?.kind==='memory'&&saved.sourceSnapshots[0].text.includes('FORBIDDEN-FACT'));assert.equal(saved?.kind==='memory'&&saved.status,'candidate');
 const only=await f.w.message(s.id,block,'assistant'),before=await f.r.changes();let called=false;assert.deepEqual(await extractMemory(f.r,s,[only.id],undefined,'manual',async()=>{called=true;return '{}';}),[]);assert.equal(called,false);assert.deepEqual(await f.r.changes(),before);
 }finally{await f.r.close();}
});
