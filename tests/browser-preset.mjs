import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from 'playwright';
const base=process.env.PRESET_TEST_URL??'http://127.0.0.1:8894';
const browser=await chromium.launch({channel:'chrome',headless:true}),results=[];
const output=new URL('../audit-preset/',import.meta.url);await mkdir(output,{recursive:true});
try{
 for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
  const context=await browser.newContext({viewport,acceptDownloads:true}),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(base+'/tests/preset-harness.html');
  await page.getByRole('heading',{name:'预设管理'}).waitFor();
  const long='长文本不可截断。\n'.repeat(800)+'END-OF-PROMPT';
  const raw={name:'界面验收',temperature:0.71,custom_setting:'保留顶层字段',prompts:[{identifier:'long',name:'长提示',role:'system',content:long},{identifier:'chatHistory',name:'聊天历史',marker:true},{identifier:'depth',name:'深度与宏',role:'assistant',content:'原文 {{setvar::x::1}} {{getvar::x}}',injection_position:1,injection_depth:0,injection_order:50,injection_trigger:['continue']},{identifier:'off',name:'关闭段',content:'关闭内容'}],prompt_order:[{character_id:100000,order:[]},{character_id:100001,order:[{identifier:'long',enabled:true},{identifier:'chatHistory',enabled:true},{identifier:'depth',enabled:true},{identifier:'off',enabled:false}]}]};
  await page.locator('input[type=file]').setInputFiles({name:'ST验收.json',mimeType:'application/json',buffer:Buffer.from('\uFEFF'+JSON.stringify(raw))});
  await page.getByRole('button',{name:'确认导入',exact:true}).click();
  await page.getByLabel('预设名称',{exact:true}).fill('界面验收已编辑');
  assert.equal(await page.getByRole('checkbox',{name:'启用 关闭段',exact:true}).isChecked(),false);
  await page.getByRole('button',{name:/^长提示 ·/}).click();
  const editor=page.getByRole('dialog',{name:'编辑提示词段落'}),text=editor.getByLabel('Prompt',{exact:true});
  assert.equal(await text.inputValue(),long);await text.fill(long+'\n用户编辑后');
  await editor.getByRole('button',{name:'应用到预设草稿'}).click();
  await page.getByRole('button',{name:/^深度与宏 ·/}).click();
  assert.equal(await editor.getByLabel('Prompt',{exact:true}).inputValue(),'原文 {{setvar::x::1}} {{getvar::x}}');
  await editor.getByLabel('深度（消息数，0 为最新端）').fill('1');
  await editor.getByLabel('API 角色').selectOption('user');
  await editor.getByRole('button',{name:'应用到预设草稿'}).click();
  await page.getByRole('checkbox',{name:'启用 关闭段',exact:true}).check();
  await page.getByRole('button',{name:'保存预设',exact:true}).click();
  await page.reload();await page.getByRole('button',{name:/^深度与宏 · user · 深度 1/}).waitFor();
  assert.equal(await page.getByRole('checkbox',{name:'启用 关闭段',exact:true}).isChecked(),true);
  await page.getByRole('button',{name:'查看 / 编辑完整 ST JSON',exact:true}).click();
  const rawEditor=page.getByLabel('完整 ST JSON',{exact:true}),json=JSON.parse(await rawEditor.inputValue());
  assert.equal(json.temperature,0.71);assert.equal(json.custom_setting,'保留顶层字段');assert.ok(json.prompts.find(p=>p.identifier==='long').content.endsWith('用户编辑后'));
  json.custom_setting='已编辑额外字段';await rawEditor.fill(JSON.stringify(json,null,2));
  await page.getByRole('button',{name:'应用 JSON 到草稿',exact:true}).click();
  await page.getByRole('button',{name:'保存预设',exact:true}).click();
  const downloadPromise=page.waitForEvent('download');await page.getByRole('button',{name:'导出 ST 格式',exact:true}).click();const download=await downloadPromise,stream=await download.createReadStream();let body='';for await(const chunk of stream)body+=chunk;const exported=JSON.parse(body);
  assert.equal(exported.custom_setting,'已编辑额外字段');assert.equal(exported.prompts.find(p=>p.identifier==='depth').injection_depth,1);assert.equal(exported.prompts.find(p=>p.identifier==='depth').role,'user');
  assert.equal(exported.prompt_order.find(g=>g.character_id===100001).order.find(e=>e.identifier==='off').enabled,true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.getByRole('button',{name:/^深度与宏 ·/}).click();await editor.getByLabel('Prompt',{exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:fileURLToPath(new URL(`preset-${viewport.width}.png`,output)),fullPage:true});
  assert.deepEqual(errors,[]);results.push({viewport,passed:true,checks:['BOM import','group selection','all blocks','long text','macro preservation','role/depth edit','toggle','save/reload','extra JSON edit','ST export','no horizontal overflow']});await context.close();
 }
 await writeFile(new URL('browser-results.json',output),JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));
}finally{await browser.close();}
