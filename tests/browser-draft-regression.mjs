import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 for(const fallback of [false,true]){
  const context=await browser.newContext({viewport:{width:1280,height:900}}),errors=[];
  if(fallback)await context.addInitScript(()=>{window.BroadcastChannel=undefined;});
  const page=await context.newPage(),other=await context.newPage();
  for(const current of [page,other])current.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://localhost:8790');await other.goto('http://localhost:8790');
  const fixture=await other.evaluate(async()=>{
   const {Repository}=await import('/src/data/repository.ts'),{Workspace}=await import('/src/services/workspace.ts');
   const repository=new Repository(),workspace=new Workspace(repository),project=await workspace.project('草稿回归写作'),chapter=await workspace.chapter(project.id,'旧标题');
   await workspace.save({...chapter,body:'旧正文',outline:'旧章节提纲',notes:'旧便笺'});
   const actor=await workspace.character('检索人物',''),session=await workspace.session(actor.id,'线',''),first=await workspace.message(session.id,'第一楼检索正文'),second=await workspace.message(session.id,'第二楼检索正文');
   await repository.put({...first,retrievalKeywords:['原词']});await repository.close();
   return {chapter:chapter.id,project:project.id,first:first.id,second:second.id};
  });
  async function read(id){return other.evaluate(async id=>{const {Repository}=await import('/src/data/repository.ts'),repository=new Repository(),record=(await repository.list()).find(record=>record.id===id);await repository.close();return record;},id);}
  async function change(id,fields){return other.evaluate(async({id,fields})=>{const {Repository}=await import('/src/data/repository.ts'),repository=new Repository(),record=(await repository.list()).find(record=>record.id===id),saved=await repository.put({...record,...fields});await repository.close();return saved;},{id,fields});}
  async function saveProject(text){await page.getByLabel('全书提纲',{exact:true}).fill(text);await page.locator('.field').filter({has:page.getByLabel('全书提纲',{exact:true})}).getByRole('button',{name:'保存',exact:true}).click();await page.waitForFunction(()=>document.querySelector('.field button')?.disabled===true&&[...document.querySelectorAll('header button')].every(button=>!button.disabled));}
  await page.getByRole('button',{name:/进入写作项目/}).click();await page.getByRole('button',{name:/草稿回归写作/}).click();
  assert.equal(await page.getByLabel('章节正文',{exact:true}).inputValue(),'旧正文');
  const latest=await change(fixture.chapter,{body:'B新正文',title:'B新标题',outline:'B新章节提纲'});
  await page.getByText(/其他窗口的资料已更新/).waitFor();await saveProject('无关全书提纲');
  await page.waitForFunction(()=>document.querySelector('[aria-label="章节正文"]').value==='B新正文');
  assert.equal(await page.getByLabel('章节名称',{exact:true}).inputValue(),'B新标题');
  assert.equal(await page.getByLabel('章节提纲',{exact:true}).inputValue(),'B新章节提纲');
  await page.waitForTimeout(1800);assert.equal((await read(fixture.chapter)).revision,latest.revision);
  await page.getByLabel('章节正文',{exact:true}).fill('A正文草稿');
  const competing=await change(fixture.chapter,{body:'B再次更新正文',title:'B再次更新标题'});
  await saveProject('再次保存无关提纲');
  await page.getByRole('alert').filter({hasText:/章节已在另一个窗口更新/}).waitFor();
  assert.equal(await page.getByLabel('章节正文',{exact:true}).inputValue(),'A正文草稿');assert.equal(await page.getByRole('button',{name:'立即保存',exact:true}).isDisabled(),true);
  await page.waitForTimeout(1800);assert.equal((await read(fixture.chapter)).revision,competing.revision);
  page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'首页',exact:true}).click();await page.getByRole('button',{name:/进入写作项目/}).click();await page.getByRole('button',{name:/草稿回归写作/}).click();
  await page.waitForFunction(()=>document.querySelector('[aria-label="章节正文"]').value==='B再次更新正文');
  await page.getByLabel('章节正文',{exact:true}).fill('A正常保存正文');await page.getByText('已保存到本机 · 停笔约1.4秒保存，未保存切换仍会提醒。',{exact:true}).waitFor();
  assert.equal((await read(fixture.chapter)).body,'A正常保存正文');
  await page.getByRole('button',{name:/^历史版本 /}).click();await page.locator('.history-row button').first().click();page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'恢复此版本',exact:true}).click();await page.getByText('已恢复 · 停笔约1.4秒保存，未保存切换仍会提醒。',{exact:true}).waitFor();assert.equal((await read(fixture.chapter)).body,'');assert.equal((await read(fixture.chapter)).notes,'旧便笺');
  await page.getByLabel('章节提纲',{exact:true}).fill('A正常章节提纲');await page.locator('.field').filter({has:page.getByLabel('章节提纲',{exact:true})}).getByRole('button',{name:'保存',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#card-outline button')?.disabled===true&&[...document.querySelectorAll('header button')].every(button=>!button.disabled));assert.equal((await read(fixture.chapter)).outline,'A正常章节提纲');
  await page.getByLabel('章节提纲',{exact:true}).fill('A章节提纲草稿');
  await change(fixture.chapter,{outline:'B章节提纲最终版'});await saveProject('触发章节资料刷新');
  await page.getByRole('alert').filter({hasText:/章节资料已在另一个窗口更新/}).waitFor();assert.equal(await page.getByLabel('章节提纲',{exact:true}).inputValue(),'A章节提纲草稿');
  assert.equal((await read(fixture.chapter)).outline,'B章节提纲最终版');
  await page.getByRole('button',{name:/^▾ 章节提纲/}).click();assert.equal(await page.getByLabel('章节提纲',{exact:true}).isVisible(),true);assert.equal((await read(fixture.chapter)).outline,'B章节提纲最终版');
  page.once('dialog',dialog=>dialog.accept());await page.getByRole('button',{name:'首页',exact:true}).click();await page.getByRole('button',{name:/进入人物卡/}).click();
  let embeds=0;await page.route('**/local-models/embed',async route=>{embeds++;await route.fulfill({contentType:'application/json',body:JSON.stringify({embeddings:route.request().postDataJSON().input.map(()=>[1,0])})});});
  await page.getByRole('button',{name:'本地检索',exact:true}).click();const dialog=page.getByRole('dialog',{name:'本地检索'}),terms=dialog.getByLabel('自定义检索词（逗号分隔）');
  for(const button of ['仅保存检索词','保存并重建所选索引']){
   await dialog.locator('.index-list button').filter({hasText:'第一楼检索正文'}).click();await terms.fill('A旧词草稿');
   const newer=await change(fixture.first,{retrievalKeywords:[button+'的新词']});
   await dialog.locator('.index-list button').filter({hasText:button+'的新词'}).waitFor();
   await dialog.getByRole('button',{name:button,exact:true}).click();await dialog.getByText(/来源已在另一个窗口变化/).waitFor();
   assert.equal(await terms.inputValue(),'A旧词草稿');assert.equal((await read(fixture.first)).revision,newer.revision);assert.equal(embeds,0);
  }
  await dialog.locator('.index-list button').filter({hasText:'第一楼检索正文'}).click();await terms.fill('A批量旧词');await dialog.getByLabel('应用范围').selectOption('floors');await dialog.getByLabel('结束楼',{exact:true}).fill('2');
  const firstBefore=await read(fixture.first),secondNew=await change(fixture.second,{retrievalKeywords:['B第二楼新词']});
  await dialog.locator('.index-list button').filter({hasText:'B第二楼新词'}).waitFor();await dialog.getByRole('button',{name:'保存并重建所选索引',exact:true}).click();await dialog.getByText(/来源已在另一个窗口变化/).waitFor();
  assert.equal((await read(fixture.first)).revision,firstBefore.revision);assert.equal((await read(fixture.second)).revision,secondNew.revision);assert.equal(embeds,0);
  await dialog.locator('.index-list button').filter({hasText:'第一楼检索正文'}).click();await terms.fill('重新选择后的新词');await dialog.getByRole('button',{name:'保存并重建所选索引',exact:true}).click();await dialog.getByText('检索词与所选范围已重新索引，原条目替换，没有追加副本',{exact:true}).waitFor();
  assert.deepEqual((await read(fixture.first)).retrievalKeywords,['重新选择后的新词']);assert.equal(embeds,1);
  assert.deepEqual(errors,[]);await context.close();console.log((fallback?'storage fallback':'BroadcastChannel')+': unrelated saves preserve new writing; dirty baselines freeze; both keyword actions and floor batches reject stale drafts; fresh saves succeed.');
 }
}finally{await browser.close();}
