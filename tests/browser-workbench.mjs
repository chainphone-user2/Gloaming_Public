import assert from 'node:assert/strict';
import {createServer} from 'node:http';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
let response;
const server=createServer((request,res)=>{res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','Content-Type,Authorization');if(request.method==='OPTIONS'){res.writeHead(204);res.end();return;}request.resume();res.writeHead(200,{'Content-Type':'text/event-stream'});res.write('data: '+JSON.stringify({choices:[{delta:{content:'隔离流式片段'},finish_reason:null}]})+'\n\n');response=res;});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
 const page=await browser.newPage({viewport:{width:1600,height:1000}}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));page.on('dialog',dialog=>dialog.accept());
 await page.goto('http://localhost:8790');
 await page.locator('.home-empty').waitFor();assert.equal(await page.locator('.composer').count(),0);
 await page.getByRole('button',{name:'导入新人物卡',exact:true}).click();const importing=page.getByRole('dialog',{name:'导入人物卡'});await importing.locator('input[accept*="application/json"]').setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({spec:'chara_card_v2',data:{name:'导入回归人物',description:'隔离导入'}}))});await importing.getByRole('button',{name:'保存人物卡',exact:true}).click();await importing.waitFor({state:'hidden'});assert.equal(await page.locator('.character-filter button').filter({hasText:'导入回归人物'}).count(),1);
 const fixture=await page.evaluate(async url=>{
  const {Repository}=await import('/src/data/repository.ts'),{Workspace}=await import('/src/services/workspace.ts'),{saveProfile}=await import('/src/services/model-profiles.ts');
  const repository=new Repository(),workspace=new Workspace(repository),alpha=await workspace.character('回归甲','不应在右栏展示的长描述'),beta=await workspace.character('回归乙',''),first=await workspace.session(alpha.id,'长会话甲',''),second=await workspace.session(beta.id,'短会话乙','');
  for(let index=0;index<125;index++)await workspace.message(first.id,'楼层'+index+' '+('长消息验证。'.repeat(index===124?1500:30)),index%2?'assistant':'user');
  await workspace.message(second.id,'乙消息','assistant');
  await saveProfile(repository,{id:crypto.randomUUID(),name:'模拟连接',config:{kind:'openai',baseUrl:url,model:'test',stream:true}},'fake-only');
  await repository.close();return {first:first.id,second:second.id};
 },'http://127.0.0.1:'+server.address().port+'/v1');
 await page.reload();await page.locator('.session-row').filter({hasText:'长会话甲'}).click();
 assert.equal(await page.locator('.messages article').count(),100);
 async function layout(){return page.evaluate(()=>{const rect=selector=>document.querySelector(selector).getBoundingClientRect();return {composerBottom:rect('.composer').bottom,composerTop:rect('.composer').top,height:innerHeight,messagesHeight:rect('.messages').height,width:innerWidth,documentWidth:document.documentElement.scrollWidth};});}
 let metrics=await layout();assert.ok(metrics.composerBottom<=metrics.height);assert.ok(metrics.messagesHeight<metrics.height);assert.ok(metrics.composerTop>0);
 await page.getByLabel('消息',{exact:true}).fill('甲草稿');
 await page.locator('.character-filter button').filter({hasText:'回归乙'}).click();assert.equal(await page.locator('.composer').count(),0);assert.match(await page.locator('.home-info').innerText(),/回归乙/);
 await page.locator('.session-row').filter({hasText:'短会话乙'}).click();assert.equal(await page.getByLabel('消息',{exact:true}).inputValue(),'');
 await page.locator('.character-filter button').filter({hasText:'回归甲'}).click();await page.locator('.session-row').filter({hasText:'长会话甲'}).click();assert.equal(await page.getByLabel('消息',{exact:true}).inputValue(),'甲草稿');
 await page.getByRole('button',{name:'搜索对话',exact:true}).click();await page.getByLabel('搜索当前对话',{exact:true}).fill('楼层0 ');
 assert.equal(await page.locator('.messages article').count(),1);
 await page.getByRole('button',{name:'输入区更多',exact:true}).click();await page.getByRole('menuitem',{name:'批量删除 / 标记',exact:true}).click();
 assert.equal(await page.locator('.messages article input:checked').count(),1);assert.match(await page.locator('.batch-bar').innerText(),/已选 1 条/);
 await page.getByRole('button',{name:'全不选',exact:true}).click();assert.equal(await page.locator('.messages article input:checked').count(),0);await page.getByRole('button',{name:'全选',exact:true}).click();
 await page.locator('.batch-bar').getByRole('button',{name:'删除',exact:true}).click();await page.getByRole('button',{name:'确认删除',exact:true}).click();
 await page.waitForFunction(async id=>{const {Repository}=await import('/src/data/repository.ts');const repository=new Repository(),records=await repository.query({kind:'message',sessionId:id});await repository.close();return records.filter(record=>record.deletedAt).length===1;},fixture.first);
 await page.getByLabel('搜索当前对话',{exact:true}).fill('');await page.getByRole('button',{name:'加载更早消息',exact:true}).click();assert.equal(await page.locator('.messages article').count(),124);
 metrics=await layout();assert.ok(metrics.composerBottom<=metrics.height);
 await page.getByRole('button',{name:'对话功能',exact:true}).click();assert.deepEqual(await page.getByRole('menuitem').allTextContents(),['运行日志']);await page.keyboard.press('Escape');
 await page.getByRole('button',{name:'更多选项',exact:true}).click();const management=page.getByRole('dialog',{name:'更多选项'});for(const name of ['预设','本地检索','备份恢复','总结与记忆','场景状态'])assert.equal(await management.getByRole('button',{name,exact:true}).count(),1);await management.getByRole('button',{name:'关闭',exact:true}).click();
 await page.getByLabel('消息',{exact:true}).fill('模拟请求');await page.getByRole('button',{name:'发送',exact:true}).click();await page.getByText('隔离流式片段',{exact:true}).waitFor();assert.equal(await page.locator('.character-filter button').filter({hasText:'回归乙'}).isDisabled(),true);
 assert.equal(await page.locator('.chat-title h2').innerText(),'长会话甲');await page.getByRole('button',{name:'停止生成',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('[aria-label="消息"]').disabled);
 await page.getByRole('button',{name:'查看人物卡',exact:true}).click();const card=page.getByRole('dialog',{name:'编辑人物卡'});for(const name of ['绑定用户设定','绑定角色世界书','绑定辅助世界书','导出人物卡','导出含角色世界书的人物卡','删除人物卡'])assert.equal(await card.getByRole('button',{name,exact:true}).count(),1);await card.getByRole('button',{name:'关闭',exact:true}).click();
 await page.setViewportSize({width:390,height:844});metrics=await layout();assert.ok(metrics.composerBottom<=metrics.height);assert.ok(metrics.documentWidth<=metrics.width);assert.ok(await page.getByRole('button',{name:'发送',exact:true}).isVisible());
 await page.screenshot({path:'audit-phase2-20261111/workbench-mobile-fixed.png'});

 await page.setViewportSize({width:1600,height:1000});
 await page.evaluate(async()=>{
 const {Repository}=await import('/src/data/repository.ts');const repository=new Repository(),records=await repository.list(),actor=records.find(record=>record.kind==='character'&&record.name==='回归甲');
 const canvas=document.createElement('canvas');canvas.width=400;canvas.height=600;const context=canvas.getContext('2d');context.fillStyle='#7a9a7d';context.fillRect(0,0,400,600);await repository.put({...actor,avatar:canvas.toDataURL()});await repository.close();
 });
 await page.getByRole('button',{name:'离开',exact:true}).click();await page.locator('.session-row').filter({hasText:'长会话甲'}).click();const avatarSize=await page.locator('.session-row .avatar-fallback img').first().boundingBox();assert.ok(avatarSize.width<=34&&avatarSize.height<=34);
 const bindings=await page.evaluate(async()=>{
  const {Repository}=await import('/src/data/repository.ts'),{Workspace}=await import('/src/services/workspace.ts'),{stamp}=await import('/src/core/models.ts');
  const repository=new Repository(),workspace=new Workspace(repository),persona=await workspace.persona('卡级用户','默认设定');
  const books=['角色测试书','辅助测试书'].map(title=>({...stamp('worldBook'),kind:'worldBook',title,enabled:true,binding:'manual'}));
  await repository.putMany([...books,...books.map(book=>({...stamp('worldEntry'),kind:'worldEntry',bookId:book.id,title:book.title,content:book.title+'正文',category:'setting',enabled:true,mode:'always'}))]);
  const project=await workspace.project('写作回归'),chapter=await workspace.chapter(project.id,'第一章'),next=await workspace.chapter(project.id,'第二章');await repository.close();return {persona:persona.id,books:books.map(book=>book.id),chapter:chapter.id,next:next.id};
 });
 await page.getByRole('button',{name:'查看人物卡',exact:true}).click();const editor=page.getByRole('dialog',{name:'编辑人物卡'});
 await editor.getByRole('button',{name:'绑定用户设定',exact:true}).click();await editor.getByLabel('人物卡默认用户设定').selectOption(bindings.persona);
 await editor.getByRole('button',{name:'绑定角色世界书',exact:true}).click();await editor.getByLabel('角色测试书',{exact:true}).check();
 await editor.getByRole('button',{name:'绑定辅助世界书',exact:true}).click();await editor.getByLabel('辅助测试书',{exact:true}).check();await editor.getByRole('button',{name:'保存修改',exact:true}).click();await editor.waitFor({state:'hidden'});
 const state=await page.evaluate(async id=>{const {Repository}=await import('/src/data/repository.ts'),{resolvePersona}=await import('/src/services/workspace.ts'),{effectiveWorldEntries}=await import('/src/services/world-books.ts');const repository=new Repository(),records=await repository.list(),session=records.find(record=>record.id===id),actor=records.find(record=>record.id===session.characterId);await repository.close();return {persona:resolvePersona(session,records).userName,entries:effectiveWorldEntries(records,session).map(entry=>entry.title),books:actor.worldBookIds,auxiliary:actor.auxiliaryWorldBookIds};},fixture.first);
 assert.equal(state.persona,'卡级用户');assert.deepEqual(state.books,[bindings.books[0]]);assert.deepEqual(state.auxiliary,[bindings.books[1]]);
 await page.getByRole('button',{name:'查看人物卡',exact:true}).click();
 const downloadEvent=page.waitForEvent('download');await page.getByRole('dialog',{name:'编辑人物卡'}).getByRole('button',{name:'导出含角色世界书的人物卡',exact:true}).click();const download=await downloadEvent;
 const {readFile}=await import('node:fs/promises');const exported=JSON.parse(await readFile(await download.path(),'utf8'));assert.equal(exported.data.character_book.entries.length,1);assert.equal(exported.data.character_book.entries[0].name,'角色测试书');await page.getByRole('dialog',{name:'编辑人物卡'}).getByRole('button',{name:'关闭',exact:true}).click();
 await page.locator('.home-nav').getByRole('button',{name:'设置',exact:true}).click();const appearance=page.getByRole('dialog',{name:'外观设置'});await appearance.getByLabel('配色方案').selectOption('sand');await appearance.getByRole('button',{name:'保存外观',exact:true}).click();await page.waitForFunction(()=>document.documentElement.dataset.theme==='sand');
 await page.getByRole('button',{name:'Writing',exact:true}).click();await page.locator('.project-row').filter({hasText:'写作回归'}).click();await page.locator('.chapter-tabs').getByRole('button',{name:'第一章',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="章节名称"]').value==='第一章');await page.getByLabel('章节正文',{exact:true}).fill('保存后切换章节');
 await page.waitForFunction(async id=>{const {Repository}=await import('/src/data/repository.ts');const repository=new Repository(),record=(await repository.list()).find(record=>record.id===id);await repository.close();return record.body==='保存后切换章节';},bindings.chapter);
 await page.getByText('已保存到本机 · 停笔约1.4秒保存，未保存切换仍会提醒。',{exact:true}).waitFor();
 await page.locator('.chapter-tabs').getByRole('button',{name:'第二章',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="章节名称"]').value==='第二章');
 await page.locator('.chapter-tabs').getByRole('button',{name:'第一章',exact:true}).click();await page.waitForFunction(()=>document.querySelector('[aria-label="章节正文"]').value==='保存后切换章节');
 await page.screenshot({path:'audit-phase2-20261111/workbench-writing-fixed.png'});
 await page.getByRole('button',{name:'Chat',exact:true}).click();await page.locator('.session-row').filter({hasText:'长会话甲'}).click();
 await page.screenshot({path:'audit-phase2-20261111/workbench-desktop-fixed.png'});
 await page.getByRole('button',{name:'查看人物卡',exact:true}).click();const reopening=page.getByRole('dialog',{name:'编辑人物卡'});await reopening.getByRole('button',{name:'绑定角色世界书',exact:true}).click();await reopening.getByLabel('角色测试书',{exact:true}).uncheck();await reopening.getByRole('button',{name:'保存修改',exact:true}).click();await reopening.waitFor({state:'hidden'});
 await page.getByRole('button',{name:'查看人物卡',exact:true}).click();await page.getByRole('dialog',{name:'编辑人物卡'}).getByRole('button',{name:'绑定角色世界书',exact:true}).click();assert.equal(await page.getByRole('dialog',{name:'编辑人物卡'}).getByLabel('角色测试书',{exact:true}).isChecked(),false);await page.getByRole('dialog',{name:'编辑人物卡'}).getByRole('button',{name:'关闭',exact:true}).click();
 await page.setViewportSize({width:390,height:844});

 assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,metrics,errors}));
}finally{response?.destroy();server.closeAllConnections();await browser.close();await new Promise(resolve=>server.close(resolve));}
