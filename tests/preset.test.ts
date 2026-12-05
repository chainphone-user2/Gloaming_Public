import {expandMacros} from '../src/services/macros';
import {compileContext} from '../src/services/context';
import {stamp,type Character,type Session} from '../src/core/models';
import 'fake-indexeddb/auto';import {test} from 'node:test';import assert from 'node:assert/strict';import {Repository} from '../src/data/repository';import {loadPreset,loadLibrary,saveLibrary,presetText,parsePreset,removePreset} from '../src/services/preset';
test('legacy prompt migrates and enabled blocks retain user order after save',async()=>{const name=crypto.randomUUID(),r=new Repository(name);await r.setSetting('preset','旧提示');const preset=await loadPreset(r);assert.equal(presetText(preset),'旧提示');preset.blocks=[{id:'b',name:'二',content:'第二段',enabled:true},{id:'a',name:'一',content:'第一段',enabled:false},{id:'c',name:'三',content:'第三段',enabled:true}];await r.setSetting('promptPreset',preset);await r.close();const reopened=new Repository(name);assert.equal(presetText(await loadPreset(reopened)),'第二段\n\n第三段');const imported=parsePreset(JSON.parse(JSON.stringify(preset)));assert.equal(presetText(imported),presetText(preset));assert.notEqual(imported.blocks[0].id,'b');assert.throws(()=>parsePreset({invalid:true}),/ST/);await reopened.close();});

test('ST import follows global order and retains enabled macro, depth and external slots',()=>{const p=parsePreset({prompts:[{identifier:'b',name:'后段',role:'user',content:'你好 {{char}}'},{identifier:'a',name:'前段',role:'system',content:'规则'},{identifier:'marker',marker:true,name:'历史',content:''},{identifier:'depth',name:'深度',content:'深度内容',injection_position:1},{identifier:'macro',name:'宏',content:'{{unsupported_test_macro}}'}],prompt_order:[{character_id:100001,order:[{identifier:'a',enabled:true},{identifier:'b',enabled:true},{identifier:'marker',enabled:true},{identifier:'depth',enabled:true},{identifier:'macro',enabled:true}]}]});assert.deepEqual(p.blocks.map(b=>b.name),['前段','后段','历史','深度','宏']);assert.equal(p.blocks[1].role,'user');assert.ok(p.blocks.every(b=>b.enabled&&!b.unsupported));assert.equal(p.blocks[3].injectionPosition,1);assert.equal(p.blocks[4].content,'{{unsupported_test_macro}}');assert.ok(p.sourceData);});

test('dynamic markers retain identifiers and unordered text remains available but disabled',()=>{const p=parsePreset({prompts:[{identifier:'charDescription',marker:true},{identifier:'chatHistory',marker:true},{identifier:'unused',content:'未列入顺序的原文'}],prompt_order:[{character_id:100001,order:[{identifier:'charDescription',enabled:true},{identifier:'chatHistory',enabled:true}]}]});assert.equal(p.blocks[0].marker,'charDescription');assert.equal(p.blocks[0].enabled,true);assert.equal(p.blocks[1].enabled,true);assert.equal(p.blocks[2].content,'未列入顺序的原文');assert.equal(p.blocks[2].enabled,false);});

test('preset library migrates, switches, isolates copies and persists deletion',async()=>{
 const name=crypto.randomUUID(),r=new Repository(name);await r.setSetting('preset','旧预设内容');
 const library=await loadLibrary(r);assert.equal(presetText(library.items[0].preset),'旧预设内容');
 const original=library.items[0];const copy={id:'copy',preset:structuredClone(original.preset)};copy.preset.name='副本';copy.preset.blocks[0].content='副本内容';library.items.push(copy);library.activeId=copy.id;
 await saveLibrary(r,library);assert.equal(presetText(await loadPreset(r)),'副本内容');assert.equal(presetText(original.preset),'旧预设内容');
 library.activeId=original.id;await saveLibrary(r,library);assert.equal(presetText(await loadPreset(r)),'旧预设内容');
 await assert.rejects(()=>saveLibrary(r,{activeId:'missing',items:library.items}));await assert.rejects(()=>saveLibrary(r,{activeId:'',items:[]}));
 library.items=[original];await saveLibrary(r,library);await r.close();const reopened=new Repository(name);assert.equal((await loadLibrary(reopened)).items.length,1);assert.equal(presetText(await loadPreset(reopened)),'旧预设内容');await reopened.close();
});

const samplePresetFixture={prompts:[{identifier:'sys_main',name:'系统设定',role:'system',content:'你是 {{char}}，正在与 {{User}} 对话。性格：{{personality}}。'},{identifier:'world_bg',name:'场景设定',role:'system',content:'当前场景：{{scenario}}，分组：{{group}}。'},{identifier:'unused_note',name:'未启用段落',role:'system',content:'不应当激活的内容'},{identifier:'example_turn',name:'示例回复',role:'assistant',content:'{{char}} 的示例台词。'},{identifier:'charDescription',marker:true,name:'角色描述',content:''},{identifier:'chatHistory',marker:true,name:'对话历史',content:''}],prompt_order:[{character_id:100001,order:[{identifier:'sys_main',enabled:true},{identifier:'world_bg',enabled:true},{identifier:'unused_note',enabled:false},{identifier:'example_turn',enabled:true},{identifier:'charDescription',enabled:true},{identifier:'chatHistory',enabled:true}]}]};
test('deleting last preset creates a usable default and preserves selected session persona',async()=>{
 const r=new Repository(crypto.randomUUID());const library=await loadLibrary(r);const reset=removePreset(library,library.activeId);assert.equal(reset.items.length,1);assert.equal(reset.items[0].preset.name,'default');await saveLibrary(r,reset);
 const actor={...stamp('character'),kind:'character',name:'角色',description:'角色资料'} as Character;
 const session={...stamp('session'),kind:'session',characterId:actor.id,title:'会话',background:'',userName:'阿青',userDescription:'旅行者'} as Session;
 const context=compileContext(actor,session,await loadPreset(r),[{role:'user',text:'你好'}]);assert.ok(context.turns.some(t=>t.text.includes('旅行者')));assert.ok(context.turns.some(t=>t.text.includes('阿青')));assert.equal(context.turns.filter(t=>t.text==='你好').length,1);
 await r.close();
});
test('user supplied ST preset retains every prompt and expands all used macros',()=>{
 const raw=structuredClone(samplePresetFixture);const preset=parsePreset(raw);assert.equal(preset.blocks.length,raw.prompts.length);
 const order=raw.prompt_order.find((o:any)=>o.character_id===100001)!.order;
 for(const prompt of raw.prompts){const block=preset.blocks.find(b=>b.sourceIdentifier===prompt.identifier)!;assert.ok(block);assert.equal(block.content,prompt.content??'');if(!prompt.marker){assert.ok(!block.unsupported,block.name);assert.equal(block.enabled,order.find((o:any)=>o.identifier===prompt.identifier)?.enabled===true);}}
 const actor={...stamp('character'),kind:'character',name:'测试角色',description:'描述',personality:'测试性格',scenario:'测试背景'} as Character;const story={...stamp('session'),kind:'session',characterId:actor.id,title:'测试',background:'会话背景'} as Session;preset.userName='测试用户';const compiled=compileContext(actor,story,preset,[{role:'user',text:'你好'}]);assert.ok(!/\{\{/.test(compiled.turns.map(t=>t.text).join('')));assert.ok(compiled.turns.some(t=>t.text.includes('测试用户')));assert.ok(!compiled.turns.some(t=>t.text.includes('不应当激活的内容')));
 assert.equal(expandMacros('{{User}}/{{char}}/{{group}}/{{personality}}/{{scenario}}',actor,story,'名字'),'名字/测试角色/测试角色/测试性格/会话背景');
});
