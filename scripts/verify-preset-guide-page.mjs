import {chromium} from 'playwright';import assert from 'node:assert/strict';import {readFile,writeFile} from 'node:fs/promises';
const base='http://127.0.0.1:8925',directory='preset-test-20261115/evidence/step5',expected=(await readFile('preset-test-20261115/expected/plain-text-output.txt','utf8')).trim(),browser=await chromium.launch({channel:'chrome',headless:true}),results=[];
try{for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
 const context=await browser.newContext({viewport,serviceWorkers:'block'}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{await page.goto(base+'/');await page.getByRole('link',{name:'打开逐步测试手册（含截图）',exact:true}).click();await page.getByRole('heading',{name:'预设＋辅助模块：一步一步测试手册',exact:true}).waitFor();
  await page.waitForFunction(()=>[...document.images].every(image=>image.complete&&image.naturalWidth>0));assert.equal(await page.locator('img').count(),4);assert.ok((await page.locator('pre code').allTextContents()).some(text=>text.trim()===expected));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'handbook horizontal overflow');
  await page.getByRole('navigation',{name:'测试目录'}).getByRole('link',{name:/^D．/}).click();await page.screenshot({path:`${directory}/handbook-branch-${viewport.width}.png`});
  await page.getByLabel('D测试结果',{exact:true}).selectOption('通过');await page.getByLabel('D实际情况',{exact:true}).fill('自动验证用：新分支面板为5，没有未来两楼。');
  await page.getByRole('navigation',{name:'测试目录'}).getByRole('link',{name:/^F．/}).click();await page.screenshot({path:`${directory}/handbook-global-${viewport.width}.png`});
  const download=page.waitForEvent('download');await page.getByRole('button',{name:'导出测试反馈',exact:true}).click();const feedback=JSON.parse(await readFile(await (await download).path(),'utf8'));assert.equal(feedback.results.D.status,'通过');assert.ok(feedback.results.D.note.includes('面板为5'));assert.equal(feedback.results.F.status,'未测');assert.equal(Object.keys(feedback.results).length,9);assert.equal(feedback.format,'preset-playtest-feedback-v1');
  await page.reload();await page.getByRole('heading',{name:'预设＋辅助模块：一步一步测试手册',exact:true}).waitFor();assert.equal(await page.getByLabel('D测试结果',{exact:true}).inputValue(),'通过');assert.ok((await page.getByLabel('D实际情况',{exact:true}).inputValue()).includes('面板为5'));assert.deepEqual(errors,[]);
  results.push({viewport,passed:true,images:4,checks:['landing link','full instructions','raw JSON example','no horizontal overflow','branch/global navigation','local progress persistence','nine-case feedback download','no pageerror']});
 }finally{await context.close();}
}await writeFile(`${directory}/guide-results.json`,JSON.stringify(results,null,2));console.log(JSON.stringify(results,null,2));}finally{await browser.close();}
