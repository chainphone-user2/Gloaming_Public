import 'fake-indexeddb/auto';import {test} from 'node:test';import assert from 'node:assert/strict';
import {parseCard,parsePngCard,exportCard} from '../src/services/character-card';import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';import {compileContext} from '../src/services/context';
function png(card:unknown){const text=new TextEncoder().encode('chara\0'+Buffer.from(JSON.stringify(card),'utf8').toString('base64'));const bytes=new Uint8Array(8+12+text.length+12);bytes.set([137,80,78,71,13,10,26,10]);const view=new DataView(bytes.buffer);view.setUint32(8,text.length);bytes.set(new TextEncoder().encode('tEXt'),12);bytes.set(text,16);bytes.set(new TextEncoder().encode('IEND'),24+text.length);return bytes;}
test('ST JSON and PNG import preserve Chinese fields and unsupported source data',()=>{
 const source={spec:'chara_card_v2',data:{name:'角色',description:'描述',personality:'性格',scenario:'背景',first_mes:'开场',mes_example:'示例',creator_notes:'私有备注',tags:['标签'],extensions:{custom:'保留'}}};
 const card=parseCard(source);assert.equal(card.firstMessage,'开场');assert.deepEqual(parsePngCard(png(source)),card);assert.deepEqual(card.sourceData,source);
 assert.equal(parseCard({name:'旧卡',description:'旧格式'}).name,'旧卡');assert.throws(()=>parseCard({messages:[]}),/缺少名称/);assert.throws(()=>parseCard({name:'卡',description:{bad:true}}),/应为文本/);assert.throws(()=>parsePngCard(new Uint8Array([137,80])),/有效/);assert.throws(()=>parsePngCard(png(source).slice(0,20)),/不完整/);
});
test('full character create, duplicate import, editing, greeting and context are isolated',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r);
 try{
  const draft=parseCard({name:'角色',description:'描述',personality:'性格',scenario:'通用背景',first_mes:'你好',mes_example:'例子',creator_notes:'不应发送',extensions:{custom:true}});
  const c=await w.createCharacter(draft),duplicate=await w.createCharacter(draft);assert.equal(duplicate.name,'角色_(1)');assert.equal(c.firstMessage,'你好');
  const session=await w.startSession(c,'会话','本次背景');let messages=(await r.list()).filter(x=>x.kind==='message');assert.equal(messages.length,0);
  const current=(await r.list()).find(record=>record.id===c.id);assert.equal(current?.kind,'character');if(current?.kind!=='character')throw Error('人物不存在');
  const edited=await w.updateCharacter(current,{...draft,description:'改后资料',firstMessage:'新开场'});assert.equal(edited.id,c.id);assert.equal(edited.firstMessage,'新开场');await assert.rejects(()=>w.updateCharacter(c,draft));
  const theatre=await w.startSession(edited,'新会话','',{type:'theatre'});assert.equal((await r.list()).filter(x=>x.kind==='message'&&x.sessionId===theatre.id).length,0);
  const context=compileContext(edited,session,'预设',[]);assert.ok(context.system.includes('性格'));assert.ok(context.system.includes('通用背景'));assert.ok(context.system.includes('例子'));assert.ok(!context.system.includes('不应发送'));
  const exported=exportCard(edited);assert.equal(exported.data.description,'改后资料');assert.deepEqual(exported.data.extensions,{custom:true});assert.equal(parseCard(exported).description,'改后资料');
  await assert.rejects(()=>w.createCharacter({...draft,name:' '}));
 }finally{await r.close();}
});
