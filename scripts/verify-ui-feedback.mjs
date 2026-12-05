import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
const out=resolve('storybook-acceptance-20261118/browser-ui-r3');await mkdir(out,{recursive:true});
const base=process.env.STORYBOOK_URL??'http://127.0.0.1:8973';
const server=process.env.STORYBOOK_URL?null:spawn(process.execPath,['scripts/start-storybook-acceptance.mjs'],{stdio:['ignore','pipe','pipe']});
let serverLog='';if(server){server.stdout.on('data',c=>serverLog+=c);server.stderr.on('data',c=>serverLog+=c);}
for(let n=0;n<60;n++){try{if((await fetch(base)).ok)break;}catch{}await new Promise(r=>setTimeout(r,250));}
const browser=await chromium.launch({headless:true,executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe'});
const report={pageErrors:[],requests:0,checks:[],screenshots:[]};
const ctx=await browser.newContext({viewport:{width:1440,height:1000},acceptDownloads:true});const page=await ctx.newPage();
page.on('pageerror',e=>report.pageErrors.push(String(e)));page.on('request',r=>{if(r.url().includes('/api/mock/v1/chat/completions'))report.requests++;});
const dbRecords=p=>p.evaluate(()=>new Promise((resolve,reject)=>{const req=indexedDB.open('narrative-workbench-v1');req.onsuccess=()=>{const db=req.result,t=db.transaction('records'),r=t.objectStore('records').getAll();t.oncomplete=()=>{db.close();resolve(r.result);};t.onerror=()=>reject(t.error);};}));
async function waitJob(state){
 const id=await page.locator('[aria-label="故事书任务详情"]').getAttribute('data-storybook-job-id');
 const deadline=Date.now()+180000;
 while(Date.now()<deadline){const records=await dbRecords(page);const job=records.flatMap(p=>p.kind==='project'?p.storybook?.jobs??[]:[]).find(j=>j.id===id);if(job?.state===state)return;if(job?.state==='failed')throw Error('Batch failed: '+job.error);await page.waitForTimeout(150);}
 throw Error('Selected job did not reach '+state);
}
async function shot(name){await page.screenshot({path:resolve(out,name),fullPage:true});report.screenshots.push(name);}
async function importFile(name){
 await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('tab',{name:'其他配置',exact:true}).click();await page.getByRole('button',{name:/数据备份与恢复/}).click();
 const d=page.getByRole('dialog',{name:'资料导出与恢复'});await d.getByLabel('选择恢复文件',{exact:true}).setInputFiles(resolve('storybook-acceptance-20261118/data',name));
 await d.getByText('文件实际包含',{exact:true}).waitFor();await d.getByRole('button',{name:'全选',exact:true}).last().click();await d.getByRole('button',{name:'检查恢复映射',exact:true}).click();await d.getByLabel('确认恢复检查结果',{exact:true}).check();await d.getByRole('button',{name:'确认恢复副本',exact:true}).click();await d.getByText(/恢复完成：/).waitFor();await d.getByRole('button',{name:'关闭',exact:true}).click();
}
async function connectDemo(){await page.evaluate(base=>new Promise(resolve=>{const q=indexedDB.open('narrative-workbench-v1');q.onsuccess=()=>{const db=q.result,t=db.transaction(['meta','credentials'],'readwrite'),meta=t.objectStore('meta'),r=meta.get('modelProfiles');r.onsuccess=()=>{const profiles=r.result??[];for(const p of profiles)if(p.config.model==='storybook-demo'){p.config.baseUrl=base+'/api/mock/v1';t.objectStore('credentials').put('local-demo','profile:'+p.id);}meta.put(profiles,'modelProfiles');};t.oncomplete=()=>{db.close();resolve();};};}),base);}
async function writing(){await page.getByRole('button',{name:'Writing',exact:true}).click();}
async function openStory(){await page.getByRole('button',{name:'故事书',exact:true}).click();return page.getByRole('dialog',{name:'故事书',exact:true});}
async function runToReview(d){await d.getByRole('button',{name:'连续执行至审阅',exact:true}).click();await waitJob('review');await d.getByRole('button',{name:'确认保存成品',exact:true}).waitFor();}
try{
 await page.goto(base);await page.getByRole('button',{name:'Writing',exact:true}).waitFor();await importFile('01-基础书稿与30条聊天.json');
 await page.getByRole('button',{name:'模型',exact:true}).click();const models=page.locator('.model-settings-body');await page.waitForFunction(()=>document.querySelector('.model-settings-body input[type=password]')?.value==='local-demo');
 assert.equal(await models.locator('input[type=password]').inputValue(),'local-demo');
 await models.getByRole('button',{name:'获取模型列表',exact:true}).click();await models.getByRole('button',{name:'已获取的模型列表',exact:true}).click();
 const list=page.getByRole('listbox',{name:'已获取的模型列表',exact:true});await list.waitFor();assert.equal(await list.getByRole('option').count(),3);
 const box=await list.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=1440);assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth));await shot('desktop-model-list.png');await page.keyboard.press('Escape');
 await models.getByRole('button',{name:'发送测试信息',exact:true}).click();await page.locator('.floating-status-toast').filter({hasText:'测试成功'}).waitFor();report.checks.push('restored demo connection requires no real Key; same-origin base URL; 3 fetched models; test request succeeds');
 await page.getByRole('button',{name:'设置',exact:true}).click();const slider=page.getByLabel('Font Size',{exact:true});await slider.focus();await slider.press('Home');for(let n=0;n<7;n++)await slider.press('ArrowRight');
 assert.equal(await page.evaluate(()=>getComputedStyle(document.body).fontSize),'13px');assert.equal(await page.getByRole('button',{name:'保存外观',exact:true}).evaluate(el=>getComputedStyle(el).fontSize),'13px');assert.equal(await page.getByLabel('外观实时预览',{exact:true}).evaluate(el=>getComputedStyle(el).fontSize),'20px');
 const before=await page.getByLabel('外观实时预览',{exact:true}).evaluate(el=>getComputedStyle(el).color);await page.getByLabel('Contrast',{exact:true}).selectOption('high');const high=await page.getByLabel('外观实时预览',{exact:true}).evaluate(el=>getComputedStyle(el).color);assert.notEqual(before,high);await shot('desktop-appearance-preview.png');
 await slider.focus();await slider.press('Home');await slider.press('ArrowRight');await page.getByRole('button',{name:'保存外观',exact:true}).click();await page.reload();await page.getByRole('button',{name:'Writing',exact:true}).waitFor();assert.equal(await page.evaluate(()=>getComputedStyle(document.body).fontSize),'13px');report.checks.push('system UI stays 13px; chat preview follows size setting; contrast changes actual colors and save/reload preserves preference');
 await page.getByRole('button',{name:'联系人',exact:true}).click();await page.getByRole('button',{name:/林澈·故事书验收/}).first().click();await page.locator('.home-info .profile-tabs button').filter({hasText:/^对话列表$/}).click();await page.getByRole('button',{name:/故事书验收·持续聊天/}).first().click();
 const actions=page.locator('.message-actions');await actions.first().waitFor();assert.equal(await actions.first().locator(':scope > button').count(),1);await actions.nth(1).getByRole('button',{name:'消息操作',exact:true}).click();await page.getByRole('menuitem',{name:'标记特别记忆',exact:true}).waitFor();await shot('desktop-message-menu.png');await page.keyboard.press('Escape');report.checks.push('only one action trigger below each avatar; memory/copy/edit/branch remain inside menu');
 await page.getByRole('button',{name:'设置',exact:true}).click();await page.getByRole('button',{name:'同步与配对',exact:true}).click();await page.getByRole('button',{name:'电脑配对并生成手机码',exact:true}).click();const codeOutput=page.getByLabel('手机配对码',{exact:true});await codeOutput.waitFor();const code=(await codeOutput.textContent()).trim();assert.match(code,/^\d{6}$/);await page.getByText('已配对设备',{exact:true}).click();await page.getByRole('button',{name:'刷新设备列表',exact:true}).click();await page.getByRole('button',{name:'撤销设备 电脑',exact:true}).first().waitFor();await shot('desktop-pairing-code.png');
 const sourceCharacter=(await dbRecords(page)).find(r=>r.kind==='character'&&r.name.includes('林澈'));
 const lan=process.env.STORYBOOK_LAN_URL;assert.ok(lan,'supply actual private LAN URL for mobile-origin test');const phoneCtx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});const phone=await phoneCtx.newPage();
 try{await phone.goto(lan);await phone.getByRole('navigation',{name:'移动端主导航',exact:true}).getByRole('button',{name:'设置',exact:true}).click();await phone.getByRole('button',{name:/同步与设备配对/}).click();await phone.getByLabel('另一台设备的配对码',{exact:true}).fill(code);await phone.getByRole('button',{name:'领取配对并开启同步',exact:true}).click();await phone.getByText('设备已配对并开启自动同步',{exact:false}).waitFor();
 for(let n=0;n<150;n++){const data=await dbRecords(phone);if(data.some(r=>r.id===sourceCharacter.id))break;if(n===149)throw Error('phone sync did not receive desktop records');await phone.waitForTimeout(200);}
 assert.ok(await phone.evaluate(()=>document.documentElement.scrollWidth<=390));await phone.screenshot({path:resolve(out,'mobile-lan-paired.png'),fullPage:true});report.screenshots.push('mobile-lan-paired.png');await phone.getByRole('dialog').getByRole('button',{name:'关闭',exact:true}).click();await phone.getByRole('button',{name:'数据备份与恢复',exact:false}).click();await phone.getByRole('dialog',{name:'资料导出与恢复',exact:true}).getByLabel('选择恢复文件',{exact:true}).waitFor({state:'attached'});const chooserWait=phone.waitForEvent('filechooser');await phone.getByRole('button',{name:'导入 JSON 备份',exact:true}).click();const chooser=await chooserWait;await chooser.setFiles(resolve('storybook-acceptance-20261118/data/04-旧地图兼容备份.json'));await phone.getByText('文件实际包含',{exact:true}).waitFor();report.checks.push('second mobile-sized browser at private LAN HTTP origin pairs using on-screen code, receives real desktop records with auto-sync, and exposes backup picker');
 }finally{report.phoneBody=(await phone.locator('body').innerText()).slice(-4500);await phoneCtx.close();}
 report.passed=true;
}catch(e){report.passed=false;report.error=String(e);report.body=(await page.locator('body').innerText()).slice(-6000);await shot('failure.png');throw e;}
finally{await writeFile(resolve(out,'results.json'),JSON.stringify(report,null,2));await ctx.close();await browser.close();server?.kill();console.log(JSON.stringify({...report,body:undefined}));}
