import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 for(const fallback of [false,true]){
  const context=await browser.newContext(),errors=[];
  if(fallback)await context.addInitScript(()=>{window.BroadcastChannel=undefined;});
  const page=await context.newPage(),other=await context.newPage();
  for(const current of [page,other])current.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://localhost:8790');await other.goto('http://localhost:8790');
  await page.getByRole('button',{name:/进入人物卡/}).click();
  const fixture=await other.evaluate(async()=>{
   const {Repository}=await import('/src/data/repository.ts'),{Workspace}=await import('/src/services/workspace.ts'),repository=new Repository(),workspace=new Workspace(repository);
   const actor=await workspace.character('广播人物','原简介'),session=await workspace.session(actor.id,'广播会话',''),message=await workspace.message(session.id,'原消息'),project=await workspace.project('广播写作项目');
   let chapter=await workspace.chapter(project.id,'第一章');chapter=await workspace.save({...chapter,body:'原正文'});await repository.close();return {actor:actor.id,session:session.id,message:message.id,chapter:chapter.id};
  });
  await page.getByRole('heading',{name:'广播人物',exact:true}).waitFor();
  await page.locator('.character-tile').getByRole('button',{name:'编辑',exact:true}).click();
  const editor=page.getByRole('dialog',{name:'编辑人物卡'});await editor.getByLabel(/^人物描述/).fill('本窗口草稿');
  await other.evaluate(async({actor})=>{const {Repository}=await import('/src/data/repository.ts'),repository=new Repository(),record=(await repository.list()).find(record=>record.id===actor);await repository.put({...record,description:'其他窗口新简介'});await repository.close();},fixture);
  await page.getByText(/其他窗口的资料已更新/).waitFor();assert.equal(await editor.getByLabel(/^人物描述/).inputValue(),'本窗口草稿');
  await editor.getByRole('button',{name:'保存修改',exact:true}).click();await editor.getByRole('alert').filter({hasText:/修改|变化/}).waitFor();
  page.once('dialog',dialog=>dialog.accept());await editor.getByRole('button',{name:'关闭',exact:true}).click();
  await page.locator('.character-tile').getByText('其他窗口新简介',{exact:true}).waitFor();
  await page.getByRole('button',{name:/广播人物.*1 个会话/}).click();await page.getByRole('button',{name:/广播会话.*普通会话/}).click();
  await page.getByLabel('消息',{exact:true}).fill('未发送草稿');
  await other.evaluate(async({session,message})=>{const {Repository}=await import('/src/data/repository.ts'),{Workspace}=await import('/src/services/workspace.ts'),repository=new Repository(),record=(await repository.list()).find(record=>record.id===message);await repository.put({...record,text:'跨窗口修改消息'});await new Workspace(repository).message(session,'跨窗口新增消息','assistant');await repository.close();},fixture);
  await page.locator('.messages').getByText('跨窗口修改消息',{exact:true}).waitFor();await page.locator('.messages').getByText('跨窗口新增消息',{exact:true}).waitFor();assert.equal(await page.getByLabel('消息',{exact:true}).inputValue(),'未发送草稿');
  await page.getByRole('button',{name:'首页',exact:true}).click();await page.getByRole('button',{name:/进入写作项目/}).click();await page.getByRole('button',{name:/广播写作项目/}).click();
  await other.evaluate(async({chapter})=>{const {Repository}=await import('/src/data/repository.ts'),repository=new Repository(),record=(await repository.list()).find(record=>record.id===chapter);await repository.put({...record,body:'其他窗口新正文'});await repository.close();},fixture);
  await page.getByText(/其他窗口的资料已更新/).waitFor();assert.equal(await page.getByLabel('章节正文',{exact:true}).inputValue(),'原正文');
  await page.getByLabel('章节正文',{exact:true}).fill('本窗口正文草稿');await page.getByRole('button',{name:'立即保存',exact:true}).click();await page.getByRole('alert').filter({hasText:/另一个页面修改/}).waitFor();assert.equal(await page.getByLabel('章节正文',{exact:true}).inputValue(),'本窗口正文草稿');
  assert.equal(await other.evaluate(async({chapter})=>{const {Repository}=await import('/src/data/repository.ts'),repository=new Repository(),record=(await repository.list()).find(record=>record.id===chapter);await repository.close();return record.body;},fixture),'其他窗口新正文');
  assert.deepEqual(errors,[]);await context.close();console.log((fallback?'storage fallback':'BroadcastChannel')+': lists and chats refresh; character and writing drafts survive; stale saves rejected.');
 }
}finally{await browser.close();}
