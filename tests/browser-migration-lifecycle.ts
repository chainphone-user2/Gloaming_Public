import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright';
import {createRuntime} from '../server/runtime';

process.env.MOBILE_TRANSFER_DIR=await mkdtemp(join(tmpdir(),'migration-lifecycle-ui-'));
const server=createRuntime(resolve('dist'));await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
const base=`http://127.0.0.1:${(server.address() as {port:number}).port}`,browser=await chromium.launch({channel:'chrome',headless:true}),evidence:Record<string,unknown>={};
try{
 const context=await browser.newContext({viewport:{width:1280,height:900},serviceWorkers:'block'}),page=await context.newPage(),errors:string[]=[];page.setDefaultTimeout(20000);
 page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>void dialog.accept());await page.goto(base);
 await page.getByRole('button',{name:'导入新人物卡',exact:true}).click();const importing=page.getByRole('dialog',{name:'导入人物卡'});
 await importing.locator('input[accept*="application/json"]').setInputFiles({name:'lifecycle.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({spec:'chara_card_v2',data:{name:'任务生命周期验证',description:'a'.repeat(5*1024*1024)}}))});
 await importing.getByRole('button',{name:'保存人物卡',exact:true}).click();await importing.waitFor({state:'hidden'});
 async function open(){if(!await page.getByRole('button',{name:'更多选项',exact:true}).isVisible())await page.getByRole('button',{name:'展开人物/项目信息',exact:true}).click();await page.getByRole('button',{name:'更多选项',exact:true}).click();await page.getByRole('button',{name:'备份恢复',exact:true}).click();return page.getByRole('dialog',{name:'资料导出与恢复',exact:true});}
 const panel=await open(),migration=panel.getByRole('heading',{name:'大资料分块迁移',exact:true}).locator('..'),generate=migration.getByRole('button',{name:'生成并上传迁移包',exact:true}),resume=migration.getByRole('button',{name:/^继续上传迁移包/});
 let creates=0,firstBlocks=0,held=0,release:()=>void=()=>{};let hold=true;
 page.on('request',request=>{if(request.method()==='POST'&&request.url()===base+'/api/transfer/chunks')creates++;if(request.method()==='PUT'&&request.url().endsWith('/0'))firstBlocks++;});
 await page.route('**/api/transfer/chunks/*/1',async route=>{if(hold){held++;await new Promise<void>(resolve=>release=resolve);}await route.continue().catch(()=>{});});
 async function waitFor(check:()=>Promise<boolean>){const end=Date.now()+30000;while(Date.now()<end){if(await check())return;await new Promise(resolve=>setTimeout(resolve,50));}throw Error('migration UI timeout');}
 await generate.click();await waitFor(async()=>held===1);const original=await migration.getByLabel('迁移码',{exact:true}).inputValue();assert.match(original,/^[a-f0-9]{32}$/);
 for(let round=0;round<5;round++){await migration.getByRole('button',{name:'取消迁移',exact:true}).click();release();await resume.waitFor();await generate.click();await migration.getByRole('status').filter({hasText:'当前有未完成迁移'}).waitFor();assert.equal(creates,1);assert.equal(await migration.getByLabel('迁移码',{exact:true}).inputValue(),original);if(round<4){await resume.click();await waitFor(async()=>held===round+2);}}
 assert.equal(firstBlocks,1);evidence.fivePausesKeepCodeAndFirstBlock=true;
 await page.route('**/api/transfer/chunks/'+original,async route=>{if(route.request().method()==='DELETE')await route.fulfill({status:500,body:'failure'});else await route.continue();});
 await migration.getByRole('button',{name:'放弃当前迁移任务',exact:true}).click();await migration.getByRole('status').filter({hasText:'删除暂存任务失败'}).waitFor();await resume.waitFor();assert.equal((await fetch(base+`/api/transfer/chunks/${original}/status`)).status,200);evidence.failedDeletePreservesResume=true;
 await page.unroute('**/api/transfer/chunks/'+original);hold=false;await resume.click();await migration.getByRole('status').filter({hasText:'上传完成'}).first().waitFor();assert.equal(firstBlocks,1);console.log('Completed original upload');
 await panel.getByRole('button',{name:'关闭',exact:true}).click();await open();await migration.getByRole('region',{name:'本浏览器迁移任务'}).getByRole('button',{name:'放弃暂存包 '+original,exact:true}).waitFor();assert.equal((await fetch(base+`/api/transfer/chunks/${original}/0`)).status,200);evidence.readyPackageSurvivesPanelClose=true;
 for(let count=0;count<2;count++){const response=await fetch(base+'/api/transfer/chunks',{method:'POST',body:JSON.stringify({format:'narrative-workbench-transfer-manifest',version:1,chunkCount:1,totalBytes:3})});assert.equal(response.status,201);}
 await generate.click();await migration.getByRole('status').filter({hasText:'大资料迁移任务过多'}).waitFor();assert.equal(await migration.getByLabel('迁移码',{exact:true}).inputValue(),'');await migration.getByRole('button',{name:'放弃暂存包 '+original,exact:true}).waitFor();evidence.quotaFailurePreservesCompletedLedger=true;console.log('Completed quota failure check');
 await migration.getByRole('button',{name:'放弃暂存包 '+original,exact:true}).click();console.log('Clicked explicit delete');await migration.getByRole('status').filter({hasText:'名额已释放'}).waitFor();console.log('Observed freed slot');assert.equal((await fetch(base+`/api/transfer/chunks/${original}/status`)).status,404);
 await generate.click();await migration.getByRole('status').filter({hasText:'上传完成'}).first().waitFor();console.log('Completed replacement upload');const next=await migration.getByLabel('迁移码',{exact:true}).inputValue();assert.notEqual(next,original);evidence.explicitDeleteReleasesSlot=true;
 await generate.click();await migration.getByRole('status').filter({hasText:'大资料迁移任务过多'}).waitFor();assert.equal(await migration.getByLabel('迁移码',{exact:true}).inputValue(),next);await resume.waitFor();evidence.failedCreatePreservesCurrentCodeAndContext=true;
 await migration.getByRole('button',{name:'放弃当前迁移任务',exact:true}).click();await migration.getByRole('status').filter({hasText:'名额已释放'}).waitFor();await page.setViewportSize({width:390,height:844});hold=true;
 for(let round=0;round<4;round++){const expected=held+1;await generate.click();await waitFor(async()=>held===expected);const code=await migration.getByLabel('迁移码',{exact:true}).inputValue();await migration.getByRole('button',{name:'取消迁移',exact:true}).click();release();await panel.getByRole('button',{name:'关闭',exact:true}).click();await waitFor(async()=>(await fetch(base+`/api/transfer/chunks/${code}/status`)).status===404);await open();}
 evidence.fourMobilePanelClosesReleaseIncompleteTasks=true;
 assert.deepEqual(errors,[]);evidence.pageErrors=errors;console.log('PASS: five pauses, original block skip, delete failure, completed retention, quota failure, explicit slot release and four 390px panel-close cycles');
}catch(error){console.error(error);throw error;}finally{server.closeAllConnections();await browser.close();await new Promise<void>(resolve=>server.close(()=>resolve()));await writeFile(resolve('验证记录_2026-11-14_迁移任务生命周期浏览器.json'),JSON.stringify(evidence,null,2));}
