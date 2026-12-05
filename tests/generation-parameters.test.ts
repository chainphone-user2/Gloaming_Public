import {activateProfile} from '../src/services/model-profiles';
import {exportChat,parseChat,importChat} from '../src/services/st-chat';
import {exportCard,parseCard} from '../src/services/character-card';
import {exportSnapshot,parseSnapshot,restoreCopies} from '../src/services/snapshot';
import 'fake-indexeddb/auto';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {prepareContext} from '../src/services/request-context';
import {providerPayload,describeThinkingConfig} from '../src/services/provider-payload';
import {formatPreview} from '../src/services/context';
import {effectiveOutputLimit} from '../src/services/provider';
import {parsePreset} from '../src/services/preset';
import {exportSTPreset} from '../src/services/st-preset';
import {inspectSTGenerationParameters} from '../src/services/preset-parameters';
import {test} from 'node:test';import assert from 'node:assert/strict';import {validateGenerationParameters,validateGenerationParameterLayer} from '../src/core/generation-parameters';import {resolveGenerationParameters,resolveChatParameters} from '../src/services/generation-parameters';
const layer=(values:object,enabled=true)=>({version:1 as const,enabled,values});
test('B13 generation parameter layers are ordered, reversible and never mutate the connection',()=>{const connection={temperature:.1,topP:.9,maxTokens:100,contextTokens:10000,seed:99},before=structuredClone(connection),resolved=resolveGenerationParameters(connection,'openai',[{name:'预设',layer:layer({temperature:.2,maxTokens:200})},{name:'人物',layer:layer({temperature:.3})},{name:'会话',layer:layer({temperature:.4})},{name:'本次',layer:layer({temperature:.5})}]);assert.equal(resolved.effective.temperature,.5);assert.equal(resolved.effective.maxTokens,200);assert.equal(resolved.effective.contextTokens,10000);assert.deepEqual(connection,before);assert.equal(resolveGenerationParameters(connection,'openai',[{name:'预设',layer:layer({temperature:.2},false)}]).effective.temperature,.1);assert.throws(()=>resolveGenerationParameters(connection,'openai',[{name:'会话'},{name:'预设'}]),/顺序错误/);});
test('B13 clear sentinel and provider filtering do not leak old seeds, stops or unsupported topK',()=>{const source={seed:88,stop:['END'],topK:40},resolved=resolveGenerationParameters(source,'openai',[{name:'预设',layer:layer({seed:-1,stop:[]})}]);assert.equal(resolved.effective.seed,undefined);assert.equal(resolved.effective.stop,undefined);assert.equal(resolved.effective.topK,undefined);assert.ok(resolved.provenance.some(p=>p.field==='topK'&&p.action==='unsupported'));assert.deepEqual(source,{seed:88,stop:['END'],topK:40});assert.equal(resolveGenerationParameters(source,'gemini').effective.topK,40);assert.throws(()=>resolveGenerationParameters({stop:['1','2','3','4','5']},'openai'),/最多4/);});
test('B13 layers reject connection identity, credentials, unsafe values and ambiguous nulls before applying',()=>{for(const value of [{baseUrl:'https://wrong.test'},{model:'changed'},{key:'do-not-print'},{temperature:NaN},{maxTokens:1.5},{seed:2147483648},{topP:null},{stop:['']},{unknown:1}])assert.throws(()=>validateGenerationParameters(value));assert.throws(()=>validateGenerationParameterLayer({version:1,enabled:true,values:{},key:'do-not-print'}));assert.deepEqual(validateGenerationParameters({temperature:0,topP:0,presencePenalty:-2,frequencyPenalty:1.5}),{temperature:0,topP:0,presencePenalty:-2,frequencyPenalty:1.5});});


test('B13 ST parameters import inactive, preserve unsupported raw fields, and roundtrip edited layer state',()=>{const raw={name:'合成参数',temperature:.7,top_p:.8,openai_max_tokens:256,max_tokens:512,openai_max_context:16384,seed:-1,min_p:.1,custom_stopping_strings:'["END"]',api_key:'synthetic-not-real',reverse_proxy:'https://not-applied.test',prompts:[{identifier:'main',content:'plain'}],prompt_order:[{character_id:100001,order:[{identifier:'main',enabled:true}]}]},preset=parsePreset(raw);assert.equal(preset.generationParameters?.enabled,false);assert.equal(preset.generationParameters?.values.maxTokens,256);assert.equal((preset.generationParameters?.values as any).api_key,undefined);assert.ok(preset.warnings?.some(w=>w.includes('min_p')));assert.ok(preset.warnings?.some(w=>w.includes('其它同义字段')));preset.generationParameters={version:1,enabled:true,values:{temperature:.2,maxTokens:300,stop:['DONE']}};const exported=exportSTPreset(preset) as any;assert.equal(exported.temperature,.2);assert.equal(exported.openai_max_tokens,300);assert.equal(exported.min_p,.1);assert.equal(exported.api_key,raw.api_key);assert.deepEqual(parsePreset(exported).generationParameters,preset.generationParameters);assert.deepEqual((preset.sourceData as any).temperature,.7);});
test('B13 malformed plain ST sampler values stay visible without activating while malformed native control rejects',()=>{const inspection=inspectSTGenerationParameters({temperature:'not a number',top_k:0,custom_stopping_strings:'broken'});assert.deepEqual(inspection.layer,{version:1,enabled:false,values:{topK:0}});assert.equal(inspection.report.length,2);assert.throws(()=>inspectSTGenerationParameters({extensions:{narrative_workbench_generation:{version:1,enabled:true,values:{baseUrl:'https://bad.test'}}}}));const cleared=resolveGenerationParameters({topK:40},'gemini',[{name:'预设',layer:layer({topK:0})}]);assert.equal(cleared.effective.topK,undefined);});


test('B13 actual compilation, window macros, budget and both provider payloads use the same layered parameters',async()=>{
 const r=new Repository('B13-request-'+crypto.randomUUID());try{const w=new Workspace(r),a=await w.character('合成人物',''),actor=await w.save({...a,generationParameters:layer({temperature:.3,topP:.7,presencePenalty:.4})}),s=await w.session(actor.id,'合成会话',''),session=await w.save({...s,generationParameters:layer({maxTokens:128,temperature:.4})}),preset=parsePreset({temperature:.2,openai_max_context:8192,prompts:[{identifier:'main',content:'窗口={{maxContextTokens}}；输出={{maxResponseTokens}}；输入={{maxPromptTokens}}'},{identifier:'chatHistory',marker:true}]});preset.generationParameters!.enabled=true;const base={kind:'openai' as const,baseUrl:'https://example.test/v1',model:'synthetic',temperature:.1,maxTokens:256,contextTokens:16384,topK:40};await r.setSetting('modelConfig',base);const rows=await r.list(),before=await r.changes(),context=await prepareContext(r,actor,session,preset,rows,[{role:'user',text:'检查'}],undefined,'normal',{generationParameters:layer({temperature:.5,frequencyPenalty:.6,seed:42,stop:['END']})}),config=context.modelConfig!;assert.equal(config.temperature,.5);assert.equal(config.presencePenalty,.4);assert.equal(config.maxTokens,128);assert.equal(config.contextTokens,8192);assert.equal(config.topK,undefined);assert.ok(context.turns.some(t=>t.text==='窗口=8192；输出=128；输入=7808'));assert.ok(context.report.some(t=>t.includes('窗口8192，预留输出128+256')));const body=providerPayload(config,context.system,context.turns,false,effectiveOutputLimit(config)) as any;assert.equal(body.temperature,.5);assert.equal(body.max_tokens,128);assert.equal(body.presence_penalty,.4);assert.equal(body.frequency_penalty,.6);assert.equal(body.seed,42);assert.deepEqual(body.stop,['END']);assert.equal(body.top_k,undefined);assert.deepEqual(await r.setting('modelConfig'),base);assert.deepEqual(await r.changes(),before);const gemini=providerPayload({...config,kind:'gemini',topK:40},context.system,context.turns,false,config.maxTokens) as any;assert.equal(gemini.generationConfig.topK,40);assert.equal(gemini.generationConfig.maxOutputTokens,128);assert.equal(gemini.generationConfig.frequencyPenalty,.6);assert.deepEqual(gemini.generationConfig.stopSequences,['END']);assert.equal(gemini.generationConfig.frequency_penalty,undefined);
 }finally{await r.close();}
});


test('B13 disabling and clearing native layers never resurrects an old active extension on ST/card roundtrip',()=>{
 const active=layer({temperature:.7}),raw={extensions:{narrative_workbench_generation:active},prompts:[{identifier:'main',content:'test'}]},preset=parsePreset(raw);preset.generationParameters=undefined;const cleared=exportSTPreset(preset) as any;assert.equal(cleared.extensions?.narrative_workbench_generation,undefined);assert.notEqual(parsePreset(cleared).generationParameters?.enabled,true);const actor={kind:'character',id:'a',name:'A',description:'',generationParameters:active,sourceData:{data:{name:'A',extensions:{narrative_workbench_generation:active}}}} as any;assert.deepEqual(parseCard(exportCard(actor)).generationParameters,active);assert.equal(parseCard(exportCard({...actor,generationParameters:undefined})).generationParameters,undefined);const disabled={...active,enabled:false};assert.equal(parseCard(exportCard({...actor,generationParameters:disabled})).generationParameters?.enabled,false);
});
test('B13 native backup and restore preserve model defaults and character/session parameter layers without credentials',async()=>{
 const r=new Repository('B13-backup-'+crypto.randomUUID()),copy=new Repository('B13-copy-'+crypto.randomUUID());try{const w=new Workspace(r),a=await w.character('合成人物',''),actor=await w.save({...a,generationParameters:layer({temperature:.3})}),s=await w.session(actor.id,'合成会话','');await w.save({...s,generationParameters:layer({topP:.7})});await r.setSetting('modelConfig',{kind:'gemini',model:'synthetic',baseUrl:'https://example.test',seed:123,presencePenalty:.4,frequencyPenalty:.5,topK:40,stop:['END']});await r.setSetting('modelKey','synthetic-private-not-exported',true);const snapshot=parseSnapshot(await exportSnapshot(r));assert.equal((snapshot.settings!.modelConfig as any).seed,123);assert.equal(snapshot.settings!.modelKey,undefined);const copies=restoreCopies(snapshot,[]);await copy.restoreBatch(copies.records,copies.history);const rows=await copy.list();assert.deepEqual(rows.find(x=>x.kind==='character')?.generationParameters,actor.generationParameters);assert.equal((rows.find(x=>x.kind==='session') as any).generationParameters.values.topP,.7);await assert.rejects(w.save({...s,generationParameters:layer({baseUrl:'https://bad.test'} as any)}));
 }finally{await r.close();await copy.close();}
});


test('B13 stop sequences expand only inert participant placeholders once, preserve other raw macros and never mutate stored layers',()=>{
 const connection={kind:'openai' as const,model:'synthetic',baseUrl:'https://example.test'},source=layer({stop:['\n{{char}}:','{{user}}:','{{setvar::hidden::bad}}']});const before=structuredClone(source),resolved=resolveChatParameters(connection,{name:'{{user}}',generationParameters:undefined},{userName:'访客',generationParameters:undefined},{generationParameters:source});assert.deepEqual(resolved.config?.stop,['\n{{user}}:','访客:','{{setvar::hidden::bad}}']);assert.deepEqual(resolved.effective?.stop,resolved.config?.stop);assert.ok(resolved.report.some(r=>r.includes('按字面发送')));assert.deepEqual(source,before);
});

test('B13 unrecognized ST top-level controls are individually reported and never become connection fields',()=>{const result=inspectSTGenerationParameters({name:'test',prompts:[],prompt_order:[],extensions:{},model:'not-imported',reverse_proxy:'https://not-imported.test',custom_unknown_sampler:3});assert.equal(result.layer,undefined);for(const key of ['model','reverse_proxy','custom_unknown_sampler'])assert.ok(result.report.some(line=>line.startsWith(key)));});


test('B13 session ST metadata roundtrip preserves only validated parameter layers and clearing cannot revive old header state',async()=>{
 const r=new Repository('B13-ST-session-'+crypto.randomUUID());try{const w=new Workspace(r),actor=await w.character('合成人物',''),s=await w.session(actor.id,'合成会话',''),session=await w.save({...s,generationParameters:layer({temperature:.4,seed:12})}),message=await w.message(s.id,'合成原文','assistant'),data=parseChat(exportChat(session,actor,[message])),imported=await importChat(r,data,actor,'恢复副本');assert.deepEqual(imported.generationParameters,session.generationParameters);const cleared=parseChat(exportChat({...imported,generationParameters:undefined},actor,[]));assert.equal((cleared.header.chat_metadata as any).narrative_workbench.generationParameters,undefined);const invalid=structuredClone(data);(invalid.header.chat_metadata as any).narrative_workbench.generationParameters=layer({baseUrl:'https://bad.test'});const before=await r.list();await assert.rejects(importChat(r,invalid,actor,'不能保存'),/不允许生成字段/);assert.deepEqual(await r.list(),before);
 }finally{await r.close();}
});


test('B13 older accepted connection ranges remain restorable as data but cannot silently activate or send invalid protocol values',async()=>{
 const old={kind:'openai' as const,model:'legacy',baseUrl:'https://example.test',temperature:3,topP:1.5,maxTokens:256,contextTokens:8192},snapshot=parseSnapshot({format:'narrative-workbench-snapshot',version:1,records:[],history:[],settings:{modelConfig:old,modelProfiles:[{id:'legacy',name:'旧连接',config:old}]}});assert.deepEqual(snapshot.settings!.modelConfig, {...old,stream:true});assert.throws(()=>resolveChatParameters(old,{}, {}, {}),/参数范围无效/);const r=new Repository('B13-legacy-range-'+crypto.randomUUID());try{await r.setSetting('modelProfiles',snapshot.settings!.modelProfiles);const current={...old,model:'current',temperature:.5,topP:1};await r.setSetting('modelConfig',current);await r.setSetting('modelKey','synthetic-private',true);await assert.rejects(activateProfile(r,'legacy'),/参数范围无效/);assert.deepEqual(await r.setting('modelConfig'),current);assert.equal(await r.setting('modelKey',true),'synthetic-private');}finally{await r.close();}
});

test('reasoningEffort validates allowed values and maps to OpenAI reasoning_effort and Gemini thinkingConfig without leaking when unset',()=>{
 assert.deepEqual(validateGenerationParameters({reasoningEffort:'none'}),{reasoningEffort:'none'});
 assert.deepEqual(validateGenerationParameters({reasoningEffort:'minimal'}),{reasoningEffort:'minimal'});
 assert.throws(()=>validateGenerationParameters({reasoningEffort:'ultra'} as any),/思考强度无效/);
 const baseOpenai={kind:'openai' as const,model:'m',baseUrl:'https://example.test/v1',temperature:.7,maxTokens:256,contextTokens:8192};
 const plainOpenai=providerPayload(baseOpenai,'sys',[{role:'user',text:'hi'}],false,256) as any;
 assert.equal('reasoning_effort' in plainOpenai,false);
 const offOpenai=providerPayload({...baseOpenai,reasoningEffort:'none'},'sys',[{role:'user',text:'hi'}],false,256) as any;
 assert.equal(offOpenai.reasoning_effort,'none');
 const baseGemini={kind:'gemini' as const,model:'gemini-2.5-flash',baseUrl:'https://example.test',temperature:.7,maxTokens:256,contextTokens:8192};
 const plainGemini=providerPayload(baseGemini,'sys',[{role:'user',text:'hi'}],false,256) as any;
 assert.equal('thinkingConfig' in plainGemini.generationConfig,false);
 const offGemini=providerPayload({...baseGemini,reasoningEffort:'none'},'sys',[{role:'user',text:'hi'}],false,256) as any;
 assert.deepEqual(offGemini.generationConfig.thinkingConfig,{thinkingBudget:0});
 const minGemini=providerPayload({...baseGemini,reasoningEffort:'minimal'},'sys',[{role:'user',text:'hi'}],false,256) as any;
 assert.deepEqual(minGemini.generationConfig.thinkingConfig,{thinkingBudget:128});
});

test('reasoningEffort xhigh validates and maps to OpenAI xhigh, Gemini <=2.5 thinkingBudget, and Gemini 3/4 thinkingLevel', () => {
  assert.deepEqual(validateGenerationParameters({ reasoningEffort: 'xhigh' }), { reasoningEffort: 'xhigh' });
  const baseOpenai = { kind: 'openai' as const, model: 'o3', baseUrl: 'https://example.test/v1', temperature: 0.7, maxTokens: 256, contextTokens: 8192 };
  const xhighOpenai = providerPayload({ ...baseOpenai, reasoningEffort: 'xhigh' }, 'sys', [{ role: 'user', text: 'hi' }], false, 256) as any;
  assert.equal(xhighOpenai.reasoning_effort, 'xhigh');

  const g25 = providerPayload({ kind: 'gemini', model: 'gemini-2.5-pro', baseUrl: 'https://example.test', temperature: 0.7, maxTokens: 256, contextTokens: 8192, reasoningEffort: 'xhigh' }, 'sys', [{ role: 'user', text: 'hi' }], false, 256) as any;
  assert.deepEqual(g25.generationConfig.thinkingConfig, { thinkingBudget: 24576 });

  const g3xhigh = providerPayload({ kind: 'gemini', model: 'gemini-3-pro', baseUrl: 'https://example.test', temperature: 0.7, maxTokens: 256, contextTokens: 8192, reasoningEffort: 'xhigh' }, 'sys', [{ role: 'user', text: 'hi' }], false, 256) as any;
  assert.deepEqual(g3xhigh.generationConfig.thinkingConfig, { thinkingLevel: 'XHIGH' });

  const g3min = providerPayload({ kind: 'gemini', model: 'gemini-3.5-flash', baseUrl: 'https://example.test', temperature: 0.7, maxTokens: 256, contextTokens: 8192, reasoningEffort: 'minimal' }, 'sys', [{ role: 'user', text: 'hi' }], false, 256) as any;
  assert.deepEqual(g3min.generationConfig.thinkingConfig, { thinkingLevel: 'MINIMAL' });

  const g4min = providerPayload({ kind: 'gemini', model: 'gemini-4-hydrogen', baseUrl: 'https://example.test', temperature: 0.7, maxTokens: 256, contextTokens: 8192, reasoningEffort: 'minimal' }, 'sys', [{ role: 'user', text: 'hi' }], false, 256) as any;
  assert.deepEqual(g4min.generationConfig.thinkingConfig, { thinkingLevel: 'LOW' });

  const g4xhigh = providerPayload({ kind: 'gemini', model: 'gemini-4-hydrogen', baseUrl: 'https://example.test', temperature: 0.7, maxTokens: 256, contextTokens: 8192, reasoningEffort: 'xhigh' }, 'sys', [{ role: 'user', text: 'hi' }], false, 256) as any;
  assert.deepEqual(g4xhigh.generationConfig.thinkingConfig, { thinkingLevel: 'XHIGH' });
});

test('snapshot export and parseSnapshot preserve reasoningEffort xhigh across modelConfig and modelProfiles', async () => {
  const r = new Repository('snapshot-xhigh-' + crypto.randomUUID());
  try {
    const cfg = { kind: 'gemini' as const, model: 'gemini-4-hydrogen', baseUrl: 'https://example.test', temperature: 0.7, maxTokens: 256, contextTokens: 8192, reasoningEffort: 'xhigh' as const };
    await r.setSetting('modelConfig', cfg);
    await r.setSetting('modelProfiles', [{ id: 'p-xhigh', name: 'G4-XHigh', config: cfg }]);
    const exported = await exportSnapshot(r);
    const parsed = parseSnapshot(exported);
    assert.equal((parsed.settings?.modelConfig as any).reasoningEffort, 'xhigh');
    assert.equal((parsed.settings?.modelProfiles as any)[0].config.reasoningEffort, 'xhigh');
  } finally {
    await r.close();
  }
});

test('P1.4 describeThinkingConfig, formatPreview and prepareContext report thinking settings clearly', async () => {
  assert.equal(describeThinkingConfig({ kind: 'gemini', model: 'gemini-4-hydrogen' }), undefined);
  assert.equal(describeThinkingConfig({ kind: 'openai', model: 'o3-mini', apiMode: 'text', reasoningEffort: 'xhigh' }), undefined);
  assert.equal(
    describeThinkingConfig({ kind: 'gemini', model: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' }),
    'Gemini thinkingLevel=XHIGH（由 xhigh 映射）',
  );
  assert.equal(
    describeThinkingConfig({ kind: 'gemini', model: 'gemini-2.5-pro', reasoningEffort: 'xhigh' }),
    'Gemini thinkingBudget=24576（由 xhigh 映射）',
  );
  assert.equal(
    describeThinkingConfig({ kind: 'openai', model: 'o3-mini', reasoningEffort: 'xhigh' }),
    'OpenAI reasoning_effort=xhigh',
  );

  const g4Config = { kind: 'gemini' as const, model: 'gemini-4-hydrogen', baseUrl: 'https://example.test', temperature: 0.7, maxTokens: 256, contextTokens: 8192, reasoningEffort: 'xhigh' as const };
  const preview = formatPreview('gemini-4-hydrogen', 'gemini', {
    system: '系统提示',
    turns: [{ role: 'user', text: '测试' }],
    modelConfig: g4Config,
  });
  assert.ok(preview.includes('思考参数：Gemini thinkingLevel=XHIGH（由 xhigh 映射）'));

  const r = new Repository('thinking-report-' + crypto.randomUUID());
  try {
    const w = new Workspace(r);
    const actor = await w.character('思考观测', '');
    const session = await w.session(actor.id, '会话', '');
    await w.message(session.id, '你好', 'user');
    await r.setSetting('modelConfig', g4Config);
    const ctx = await prepareContext(r, actor, session, parsePreset({ prompts: [{ identifier: 'main', content: '普通' }, { identifier: 'chatHistory', marker: true }] }), await r.list(), [{ role: 'user', text: '你好' }]);
    assert.ok(ctx.report.some(line => line.includes('思考参数：Gemini thinkingLevel=XHIGH（由 xhigh 映射）')));
  } finally {
    await r.close();
  }
});
