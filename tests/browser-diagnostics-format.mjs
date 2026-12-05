import assert from 'node:assert/strict';
import {chromium} from 'playwright';
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const context=await browser.newContext(),page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto('http://localhost:8790');await page.locator('.home-empty').waitFor();
 await page.route('https://diagnostic.example/**',route=>route.fulfill({status:400,json:{error:{code:400,status:'INVALID_ARGUMENT',message:'Requests ending with a model turn are not supported. Echo diagnostic-secret-key'}}}));
 const result=await page.evaluate(async()=>{
  const {generate}=await import('/src/services/provider.ts'),{listLogs}=await import('/src/services/app-log.ts');
  try{await generate({kind:'gemini',model:'gemini-3.5-flash-lite',baseUrl:'https://diagnostic.example',stream:false},'diagnostic-secret-key','完整预设测试',[{role:'user',text:'完整聊天原文测试'}],new AbortController().signal);}catch{}
  await new Promise(resolve=>setTimeout(resolve,100));
  const logs=listLogs(1000);return {logs,raw:JSON.stringify(logs)};
 });
 assert.ok(result.raw.includes('完整聊天原文测试'));assert.ok(result.raw.includes('Requests ending with a model turn'));assert.ok(!result.raw.includes('diagnostic-secret-key'));assert.ok(result.logs.some(log=>log.event==='network.body'));assert.ok(result.logs.some(log=>log.event==='model.response.error'&&log.meta.category==='assistant_prefill'));
 await page.route('https://stream-diagnostic.example/**',route=>route.fulfill({contentType:'text/event-stream',body:'data: {"choices":[{"delta":{"content":"「流式对白」"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'}));
 const stream=await page.evaluate(async()=>{
  const {generate}=await import('/src/services/provider.ts');
  const result=await generate({kind:'openai',model:'fake',baseUrl:'https://stream-diagnostic.example'},'stream-secret-key','测试',[{role:'user',text:'问题'}],new AbortController().signal,()=>{});
  await new Promise(resolve=>setTimeout(resolve,100));const {listLogs}=await import('/src/services/app-log.ts');return {result,logs:listLogs(1000)};
 });
 assert.equal(stream.result,'「流式对白」');assert.ok(stream.logs.some(log=>log.event==='network.stream'));assert.ok(stream.logs.some(log=>log.event==='network.stream.end'));
 await page.evaluate(async()=>{
  const {Repository}=await import('/src/data/repository.ts'),{Workspace}=await import('/src/services/workspace.ts');
  const repository=new Repository(),workspace=new Workspace(repository),actor=await workspace.character('格式验收人物',''),session=await workspace.session(actor.id,'格式测试','');
  await workspace.message(session.id,'<正文>\n\n**加粗测试**\n\n「角色说话」 “第二句”\n\n<b>标签粗体</b><img src=x onerror=alert(1)>\n\n</正文>','assistant');await repository.close();
 });
 await page.reload();await page.locator('.character-filter button').filter({hasText:'格式验收人物'}).click();await page.getByRole('button',{name:'对话列表',exact:true}).click();await page.locator('.character-sessions .session-row').filter({hasText:'格式测试'}).click();
 const body=page.locator('.message-body');await body.locator('strong').getByText('加粗测试').waitFor();assert.equal(await body.locator('.character-speech').count(),2);assert.equal(await body.locator('script,img').count(),0);assert.ok(!(await body.innerText()).includes('<正文>'));
 const colors=await body.locator('.character-speech').first().evaluate(node=>({speech:getComputedStyle(node).color,normal:getComputedStyle(node.parentElement).color}));assert.notEqual(colors.speech,colors.normal);
 await page.setViewportSize({width:390,height:844});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.screenshot({path:'tests/mobile-format-8790.png',fullPage:true});
 assert.deepEqual(errors,[]);console.log('PASS: complete error and SSE logs, key redaction, formatted messages, dialogue emphasis, 390px viewport');
}finally{await browser.close();}
