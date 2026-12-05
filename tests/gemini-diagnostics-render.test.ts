import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {geminiContext,providerPayload} from '../src/services/provider-payload';
import {parsePreset} from '../src/services/preset';
import {compileContext,formatPreview} from '../src/services/context';
import {registerLogSecret,redactLog} from '../src/services/app-log';
test('ST Gemini compatibility retains text and order and only changes unsupported final prefill',()=>{
 const turns=[{role:'system' as const,text:'开头'},{role:'assistant' as const,text:'示例'},{role:'system' as const,text:'后置规则'},{role:'user' as const,text:'原文'},{role:'assistant' as const,text:'继续'}];
 const before=structuredClone(turns),context=geminiContext('',turns,'gemini-3.5-flash-lite');
 assert.equal(context.instruction,'开头');assert.deepEqual(context.contents.map(item=>item.role),['model','user']);
 assert.deepEqual(context.contents.flatMap(item=>item.parts.map(part=>part.text)),['示例','后置规则','原文','继续']);
 assert.equal(geminiContext('',turns,'gemini-2.5-pro').contents.at(-1)?.role,'model');assert.deepEqual(turns,before);
});
test('actual imported preset compiles without rewriting assistant blocks into system examples',()=>{
 const raw={prompts:[{identifier:'sys',name:'系统设定',role:'system',content:'基础系统设定'},{identifier:'example',name:'助手示例',role:'assistant',content:'这是一个助手示例回复'},{identifier:'chatHistory',marker:true,name:'历史',content:''}],prompt_order:[{character_id:100001,order:[{identifier:'sys',enabled:true},{identifier:'example',enabled:true},{identifier:'chatHistory',enabled:true}]}]};
 const preset=parsePreset(raw);
 const context=compileContext({name:'测试角色',description:'资料'} as any,{background:'',title:'测试'} as any,preset,[{role:'user',text:'测试输入'}]);
 const payload=providerPayload({kind:'gemini',model:'gemini-3.5-flash-lite',baseUrl:'https://example.test'},context.system,context.turns,false) as any;
 assert.equal(payload.contents.at(-1).role,'user');assert.ok(!JSON.stringify(payload).includes('预设中的 assistant 示例'));
 const preview=formatPreview('gemini-3.5-flash-lite','gemini',context);for(const part of payload.contents.flatMap((item:any)=>item.parts))assert.ok(preview.includes(part.text));
});
test('logs retain errors and prompt text while removing keys even in echoed error text',()=>{
 registerLogSecret('test-private-key');const result=JSON.stringify(redactLog({headers:{Authorization:'Bearer test-private-key','x-goog-api-key':'test-private-key'},body:'失败 test-private-key，正文保留',nested:{apiKey:'unknown-key'},url:'https://example.test?key=other-secret'}));
 assert.ok(!result.includes('test-private-key'));assert.ok(!result.includes('unknown-key'));assert.ok(!result.includes('other-secret'));assert.ok(result.includes('正文保留'));
});
test('message rendering formats safe markup, hides wrappers, highlights dialogue and blocks active HTML',async()=>{
 const dom=new JSDOM('');Object.assign(globalThis,{window:dom.window,document:dom.window.document,NodeFilter:dom.window.NodeFilter});
 const {renderMessage}=await import('../src/message-content');const html=renderMessage('<正文>\n\n**加粗** 与 *斜体*。「你好」 “再见”\n\n<b>标签粗体</b><script>alert(1)</script><img src=x onerror=alert(1)>\n\n`「代码」`\n\n</正文>');
 assert.ok(html.includes('<strong>加粗</strong>'));assert.ok(html.includes('<em>斜体</em>'));assert.ok(html.includes('<b>标签粗体</b>'));assert.equal((html.match(/class="character-speech"/g)??[]).length,2);assert.ok(!/script|onerror|<img|正文/.test(html));assert.ok(html.includes('<code>「代码」</code>'));const custom=renderMessage('<inner_monologue>内心独白</inner_monologue>\n\n<scene_location>茶馆</scene_location>');assert.ok(custom.includes('<em>内心独白</em>'));assert.ok(custom.includes('<small>茶馆</small>'));
});
