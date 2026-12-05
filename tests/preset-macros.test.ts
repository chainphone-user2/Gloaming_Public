import {test} from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import {createMacroRuntime,inspectMacros,MacroError} from '../src/services/preset-macros';
import {parsePreset} from '../src/services/preset';
import {exportSTPreset} from '../src/services/st-preset';
import {compileContext} from '../src/services/context';
import {Repository} from '../src/data/repository';
import {loadMacroState,commitMacroChanges} from '../src/services/preset-macro-state';
import {prepareContext} from '../src/services/request-context';
import {Workspace} from '../src/services/workspace';
import {createGenerationCheckpoint} from '../src/services/generation-checkpoint';
import {saveCheckpointReply} from '../src/services/reply-recovery';
const actor={id:'actor',name:'测试人物',description:'人物资料',personality:'稳重',scenario:'人物场景',exampleDialogue:''} as any;
const story={id:'session',background:'会话场景',userName:'测试用户'} as any;
test('nested arguments, empty assignments and comments have ST-style semantics',()=>{
 const runtime=createMacroRuntime({values:{user:'测试用户'},seed:'fixed'});
 assert.equal(runtime.expand('{{setvar::greeting::你好 {{User}}}}{{getvar::greeting}}'),'你好 测试用户');
 assert.equal(runtime.expand('{{setvar::x::}}{{getvar::x}}'),'');
 assert.equal(runtime.expand('{{// ignored {{setvar::x::wrong}}}}{{getvar::x}}'),'');
 assert.equal(runtime.local.x,'');assert.equal(runtime.diagnostics.length,0);
});
test('conditional branches are lazy, nested scopes are balanced and scoped setters work',()=>{
 const runtime=createMacroRuntime();
 assert.equal(runtime.expand('{{if false}}{{setvar::x::wrong}}{{else}}{{setvar::x::right}}{{/if}}{{getvar::x}}'),'right');
 assert.equal(runtime.expand('{{if true}}A{{if false}}bad{{else}}B{{/if}}{{else}}bad{{/if}}'),'AB');
 assert.equal(runtime.expand('{{setvar::y}} value {{/setvar}}{{if .y}}{{getvar::y}}{{/if}}'),'value');
 assert.equal(runtime.expand('{{setvar::nested::{{if true}}yes{{else}}no{{/if}}}}{{getvar::nested}}'),'yes');
 assert.throws(()=>runtime.expand('{{if true}}no close'),MacroError);
});
test('random is deterministic within a frame, pick is stable across frame seeds and escaped commas work',()=>{
 const text='{{random::a::b::c}}'.repeat(20);
 assert.equal(createMacroRuntime({seed:'one'}).expand(text),createMacroRuntime({seed:'one'}).expand(text));
 assert.notEqual(createMacroRuntime({seed:'one'}).expand(text),createMacroRuntime({seed:'two'}).expand(text));
 assert.equal(createMacroRuntime({scope:'chat',seed:'one'}).expand('{{pick::a::b::c}}','block'),createMacroRuntime({scope:'chat',seed:'two'}).expand('{{pick::a::b::c}}','block'));
 const runtime=createMacroRuntime({seed:'one'});assert.ok(['a,b','c'].includes(runtime.expand('{{random a\\,b,c}}')));
});
test('local/global operations, whitespace utilities and unknown macro diagnostics are explicit',()=>{
 const runtime=createMacroRuntime({local:{n:'1'},global:{g:'x'},now:0});
 assert.equal(runtime.expand('{{incvar::n}}/{{addvar::n::2}}{{getvar::n}}/{{setglobalvar::g::y}}{{getglobalvar::g}}'),'2/4/y');
 assert.equal(runtime.expand('a\n{{trim}}\nb{{space::2}}{{newline}}c'),'ab  \nc');
 assert.equal(runtime.expand('{{unknown}} {{constructor}}'),'{{unknown}} {{constructor}}');assert.equal(runtime.diagnostics.length,2);
 assert.throws(()=>runtime.expand('{{space::-1}}'),MacroError);assert.throws(()=>runtime.expand('{{setvar::x'),MacroError);
 assert.deepEqual(inspectMacros('{{setvar::x::{{User}}}}{{getvar::x}}').map(x=>x.name),['setvar','user','getvar']);
});
test('disabled and non-triggered blocks do not mutate variables; dynamic slots resolve at their actual positions',()=>{
 const preset=parsePreset({prompts:[{identifier:'set',content:'{{setvar::x::chosen}}'},{identifier:'off',content:'{{setvar::x::wrong}}'},{identifier:'continue',content:'{{setvar::x::continue}}',injection_trigger:['continue']},{identifier:'charDescription',marker:true},{identifier:'read',content:'{{getvar::x}}'},{identifier:'chatHistory',marker:true}],prompt_order:[{identifier:'set',enabled:true},{identifier:'off',enabled:false},{identifier:'continue',enabled:true},{identifier:'charDescription',enabled:true},{identifier:'read',enabled:true},{identifier:'chatHistory',enabled:true}]});
 const result=compileContext({...actor,description:'{{getvar::x}}'},story,preset,[{role:'user',text:'{{setvar::x::history must stay literal}}'}]);assert.equal(result.macroVariables!.local.x,'chosen');assert.ok(result.turns.some(m=>m.text==='chosen'));assert.ok(result.turns.some(m=>m.text==='人物：测试人物\n人物资料：chosen'));assert.ok(result.turns.at(-1)!.text.includes('{{setvar'));
});
test('macro state commits only explicitly, is idempotent, session-isolated and rejects stale writes',async()=>{
 const r=new Repository(crypto.randomUUID());try{const snapshot=await loadMacroState(r,'A'),next={...snapshot,nextLocal:{x:'one'},nextGlobal:{g:'global'}};assert.equal((await loadMacroState(r,'A')).local.value.variables.x,undefined);await commitMacroChanges(r,next,'generation1');await commitMacroChanges(r,next,'generation1');assert.equal((await loadMacroState(r,'A')).local.value.variables.x,'one');assert.equal((await loadMacroState(r,'B')).local.value.variables.x,undefined);assert.equal((await loadMacroState(r,'B')).global.value.variables.g,'global');await assert.rejects(()=>commitMacroChanges(r,{...snapshot,nextLocal:{x:'stale'},nextGlobal:{}},'generation2'),/变化/);assert.equal((await loadMacroState(r,'A')).local.value.variables.x,'one');}finally{await r.close();}
});
const syntheticComplexPreset={
 prompts:[
  {identifier:'init_vars',name:'变量初始化',role:'system',content:'{{setvar::tone::沉稳}}{{setvar::scene_tag::{{random::雨夜::黄昏::清晨}}}}'},
  {identifier:'rule_motivation',name:'动机开关',role:'system',content:'{{setvar::rule_motivation::保持克制与真实感}}{{if .rule_motivation}}核心准则：{{getvar::rule_motivation}}{{/if}}'},
  {identifier:'summary_block',name:'风格总结',role:'system',content:'当前基调：{{getvar::tone}} · 时刻：{{getvar::scene_tag}} · 角色：{{char}} · 用户：{{User}}'},
  {identifier:'optional_extra',name:'可选扩展',role:'system',content:'扩展段落内容'},
  {identifier:'chatHistory',marker:true,name:'对话历史',content:''}
 ],
 prompt_order:[
  {character_id:100001,order:[{identifier:'init_vars',enabled:true},{identifier:'rule_motivation',enabled:true},{identifier:'summary_block',enabled:true},{identifier:'optional_extra',enabled:false},{identifier:'chatHistory',enabled:true}]},
  {character_id:100002,order:[{identifier:'init_vars',enabled:true},{identifier:'rule_motivation',enabled:false},{identifier:'summary_block',enabled:true},{identifier:'optional_extra',enabled:true},{identifier:'chatHistory',enabled:true}]}
 ]
};

test('complex synthetic preset fixture imports every block and executes all active macros',()=>{
 const raw=structuredClone(syntheticComplexPreset),preset=parsePreset(raw,'complex-fixture.json');assert.equal(preset.blocks.length,raw.prompts.length);
 const result=compileContext(actor,story,preset,[{role:'user',text:'测试输入'}],{before:'',after:''},{macroEnvironment:{seed:'real-fixture',now:0}});
 assert.ok(!result.presetReport.some(x=>x.includes('未支持宏')),result.presetReport.join('\n'));
 assert.ok(!result.turns.some(m=>m.text.includes('{{')),'no unresolved macros in fixture output');
 assert.ok((result.macroCounts.random??0)>=1);
 assert.ok((result.macroVariables!.local.rule_motivation??'').length>0);
 assert.equal(result.turns.filter(m=>m.text==='测试输入').length,1);
});

test('both order groups in synthetic fixture retain switches and remain executable after ST export',()=>{
 const raw=structuredClone(syntheticComplexPreset);
 for(const group of raw.prompt_order){const p=parsePreset(raw,'complex-fixture.json',String(group.character_id));for(const entry of group.order)assert.equal(p.blocks.find(b=>b.sourceIdentifier===entry.identifier)!.enabled,entry.enabled);const roundtrip=parsePreset(exportSTPreset(p),'complex-fixture.json',String(group.character_id));const result=compileContext(actor,story,roundtrip,[{role:'user',text:'输入'}],undefined,{macroEnvironment:{seed:'groups',now:0}});assert.ok(!result.turns.some(m=>m.text.includes('{{')));assert.ok(!result.presetReport.some(x=>x.includes('未支持宏')));}
});

test('complex preset toggles alter final variable-backed rules, not just visible switches',()=>{
 const p=parsePreset(structuredClone(syntheticComplexPreset)),block=p.blocks.find(b=>b.sourceIdentifier==='rule_motivation')!;assert.ok(block);
 const on=compileContext(actor,story,p,[],undefined,{macroEnvironment:{seed:'fixed',now:0}});block.enabled=false;const off=compileContext(actor,story,p,[],undefined,{macroEnvironment:{seed:'fixed',now:0}});
 assert.ok(on.macroVariables!.local.rule_motivation.length>0);assert.equal(off.macroVariables!.local.rule_motivation,undefined);
 assert.ok(on.turns.some(m=>m.text.includes(on.macroVariables!.local.rule_motivation)));assert.ok(!off.turns.some(m=>m.text.includes(on.macroVariables!.local.rule_motivation)));
});

test('request preparation reuses preview randomness/time without mutating state and invalidates changed inputs',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r);try{
  const a=await w.character('宏验收','资料'),s=await w.session(a.id,'会话',''),p=parsePreset({prompts:[{identifier:'main',content:'{{incvar::counter}}/{{random::A::B::C}}/{{isotime}}'},{identifier:'chatHistory',marker:true}]});
  const input=[{role:'user' as const,text:'预览问题'}],preview=await prepareContext(r,a,s,p,await r.list(),input),again=await prepareContext(r,a,s,p,await r.list(),input,undefined,'normal',{macroFrame:preview.macroFrame});
  assert.deepEqual(preview.turns,again.turns);assert.equal(preview.macroChanges!.nextLocal.counter,'1');assert.equal((await loadMacroState(r,s.id)).local.value.variables.counter,undefined);
  const changed=await prepareContext(r,a,s,p,await r.list(),[{role:'user',text:'修改问题'}],undefined,'normal',{macroFrame:preview.macroFrame});assert.notEqual(changed.macroFrame.seed,preview.macroFrame.seed);assert.ok(changed.report.some(x=>x.includes('重新编译')));
  await w.message(s.id,'预览问题');const sent=await prepareContext(r,a,s,p,await r.list(),input,undefined,'normal',{macroFrame:preview.macroFrame});assert.deepEqual(sent.turns.map(({role,text})=>({role,text})),preview.turns.map(({role,text})=>({role,text})));assert.equal(sent.macroFrame.seed,preview.macroFrame.seed);
  await commitMacroChanges(r,sent.macroChanges,'generation');assert.equal((await loadMacroState(r,s.id)).local.value.variables.counter,'1');
 }finally{await r.close();}
});
test('compile or budget errors cannot commit variables and local state never falls back to a parent branch',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r);try{
  const a=await w.character('宏验收','资料'),s=await w.session(a.id,'会话',''),p=parsePreset({prompts:[{identifier:'main',content:'{{setvar::x::changed}}'+'内容'.repeat(200)},{identifier:'chatHistory',marker:true}]});
  await r.setSetting('modelConfig',{kind:'openai',baseUrl:'https://example.test',model:'fake',contextTokens:300,maxTokens:10});
  const records=await r.list();await assert.rejects(()=>prepareContext(r,a,s,p,records,[]),/超过/);assert.equal((await loadMacroState(r,s.id)).local.value.variables.x,undefined);
  await r.setSetting('modelConfig',undefined);p.blocks[0].content='{{setvar::x::changed}}{{if true}}missing close';await assert.rejects(()=>prepareContext(r,a,s,p,records,[]),MacroError);assert.equal((await loadMacroState(r,s.id)).local.value.variables.x,undefined);
  const parent=await loadMacroState(r,s.id);await commitMacroChanges(r,{...parent,nextLocal:{x:'parent-only'},nextGlobal:{}},'parent');const branch=await w.session(a.id,'分支','');await w.save({...branch,branchOf:s.id});assert.equal((await loadMacroState(r,branch.id)).local.value.variables.x,undefined);
 }finally{await r.close();}
});

test('serialized recovery checkpoints retain macro effects and recover a reply without applying effects twice',async()=>{
 const r=new Repository(crypto.randomUUID()),w=new Workspace(r);try{
  const a=await w.character('恢复测试','资料'),s=await w.session(a.id,'会话',''),message=await w.message(s.id,'问题');
  const snapshot=await loadMacroState(r,s.id),checkpoint=createGenerationCheckpoint(s.id,'mock',message);checkpoint.text='恢复的回复';checkpoint.macroChanges={...snapshot,nextLocal:{counter:'1'},nextGlobal:{}};
  const recovered=JSON.parse(JSON.stringify(checkpoint));await saveCheckpointReply(w,recovered,true);await commitMacroChanges(r,recovered.macroChanges,recovered.generationId);await saveCheckpointReply(w,recovered,true);await commitMacroChanges(r,recovered.macroChanges,recovered.generationId);
  assert.equal((await loadMacroState(r,s.id)).local.value.variables.counter,'1');assert.equal((await r.list()).filter(m=>m.kind==='message'&&m.role==='assistant').length,1);
 }finally{await r.close();}
});

test('a concurrent global-variable write also prevents a stale local-only commit',async()=>{
 const r=new Repository(crypto.randomUUID());try{const snapshot=await loadMacroState(r,'A');await r.setSetting('presetMacroGlobal',{variables:{changed:'new'},applied:[]});await assert.rejects(()=>commitMacroChanges(r,{...snapshot,nextLocal:{derived:'stale'},nextGlobal:{}},'stale-local'));assert.equal((await loadMacroState(r,'A')).local.value.variables.derived,undefined);}finally{await r.close();}
});
