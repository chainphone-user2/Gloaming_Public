import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
const context=await browser.newContext({viewport:{width:1600,height:1000}}),page=await context.newPage();
page.on('dialog',dialog=>dialog.accept());
try{
 await page.goto('http://localhost:8790');
 const fixture=await page.evaluate(async()=>{
  const {Repository}=await import('/src/data/repository.ts'),{Workspace}=await import('/src/services/workspace.ts'),checkpoints=await import('/src/services/generation-checkpoint.ts');
  const repository=new Repository(),workspace=new Workspace(repository),actor=await workspace.character('恢复回归人物',''),first=await workspace.session(actor.id,'恢复回归A',''),second=await workspace.session(actor.id,'恢复回归B',''),source=await workspace.message(first.id,'测试问题');
  const checkpoint=checkpoints.createGenerationCheckpoint(first.id,'mock',source);checkpoint.text='隔离恢复测试文字';checkpoint.state='draft';checkpoints.saveGenerationCheckpoint(checkpoint);await repository.close();return {first:first.id,second:second.id};
 });
 await page.reload();await page.locator('.character-filter button').filter({hasText:'恢复回归人物'}).click();await page.locator('.session-row').filter({hasText:'恢复回归A'}).click();
 await page.getByRole('button',{name:'保存为未完成回复',exact:true}).waitFor();
 await page.locator('.session-row').filter({hasText:'恢复回归B'}).click();assert.equal(await page.getByText('隔离恢复测试文字',{exact:true}).count(),0);
 await page.locator('.session-row').filter({hasText:'恢复回归A'}).click();await page.getByRole('button',{name:'保存为未完成回复',exact:true}).click();await page.getByRole('button',{name:'输入区更多',exact:true}).click();await page.getByRole('menuitem',{name:'继续回复',exact:true}).waitFor();await page.keyboard.press('Escape');
 assert.equal(await page.getByRole('button',{name:'保存为未完成回复',exact:true}).count(),0);
 await page.evaluate(async({first})=>{const checkpoints=await import('/src/services/generation-checkpoint.ts');const checkpoint=checkpoints.createGenerationCheckpoint(first,'mock');checkpoint.state='draft';checkpoint.text='丢弃测试文字';checkpoints.saveGenerationCheckpoint(checkpoint);},fixture);
 await page.getByRole('button',{name:'丢弃草稿',exact:true}).waitFor();await page.getByRole('button',{name:'丢弃草稿',exact:true}).click();assert.equal(await page.getByText('丢弃测试文字',{exact:true}).count(),0);
 const result=await page.evaluate(async({first})=>{const {Repository}=await import('/src/data/repository.ts'),checkpoints=await import('/src/services/generation-checkpoint.ts');const repository=new Repository(),messages=await repository.query({kind:'message',sessionId:first});await repository.close();return {assistant:messages.filter(message=>message.role==='assistant').length,remaining:checkpoints.loadGenerationCheckpoints(first).length};},fixture);
 assert.deepEqual(result,{assistant:1,remaining:0});console.log('PASS: recovered draft saves once, supports continuation, isolates sessions and discards cleanly');
}finally{await context.close();await browser.close();}
