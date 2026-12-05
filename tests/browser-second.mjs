import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const page=await browser.newPage({viewport:{width:1280,height:800}}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto('http://localhost:8790');
 await page.getByRole('button',{name:/进入人物卡/}).click();
 async function importCard(){
  await page.getByRole('button',{name:'导入人物卡',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'导入人物卡'}),card={spec:'chara_card_v2',data:{name:'内嵌角色',description:'测试角色',character_book:{name:'随卡资料',entries:[{name:'茶馆',keys:['茶馆'],content:'青石桥头的茶馆',enabled:true}]}}};
  await dialog.locator('input[accept*="application/json"]').setInputFiles({name:'card.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(card))});
  await dialog.getByText(/已读取：card.json/).waitFor();
  await dialog.getByRole('button',{name:'保存人物卡',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
 }
 await importCard();await importCard();
 await page.getByRole('button',{name:'世界书',exact:true}).click();
 let dialog=page.getByRole('dialog',{name:'世界书',exact:true});
 assert.equal(await dialog.getByLabel('世界书选择').locator('option').count(),2);
 await dialog.getByRole('button',{name:'关闭',exact:true}).click();
 await page.locator('.character-tile').filter({has:page.getByRole('heading',{name:'内嵌角色',exact:true})}).getByRole('button').first().click();
 await page.getByRole('button',{name:'＋ 新建会话'}).click();dialog=page.getByRole('dialog');
 await dialog.getByLabel('会话名称').fill('迁移测试');await dialog.getByRole('button',{name:/创建|保存/}).click();
 await page.getByRole('button',{name:'对话功能',exact:true}).click();await page.getByRole('menuitem',{name:'导入ST对话',exact:true}).click();
 dialog=page.getByRole('dialog',{name:'导入ST对话'});
 const rows=[{user_name:'我',character_name:'多人',chat_metadata:{}},{mes:'系统资料',is_system:true,is_user:false},{mes:'茶馆见',is_user:false,name:'另一角色'},{mes:'我到了',is_user:true,name:'我'},{extension_only:{preserve:true}}];
 await dialog.locator('input[type=file]').setInputFiles({name:'mixed.jsonl',mimeType:'application/json',buffer:Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n'))});
 await dialog.getByRole('button',{name:'确认导入新会话'}).click();
 await page.locator('.messages article').nth(3).waitFor();assert.equal(await page.locator('.messages article').count(),4);
 assert.ok((await page.locator('.messages').innerText()).includes('另一角色'));
 await page.getByRole('button',{name:'对话功能',exact:true}).click();await page.getByRole('menuitem',{name:'从最新楼建立分支'}).click();
 dialog=page.getByRole('dialog',{name:'建立对话分支'});await dialog.getByLabel('分支名称').fill('分线');await dialog.getByRole('button',{name:'确认建立分支'}).click();await dialog.waitFor({state:'hidden'});
 assert.equal(await page.locator('.messages article').count(),4);assert.ok((await page.locator('.chat-title').innerText()).includes('分线'));
 await page.getByRole('button',{name:'备份恢复',exact:true}).click();dialog=page.getByRole('dialog',{name:'资料导出与恢复'});
 await dialog.getByRole('button',{name:'全不选',exact:true}).click();assert.equal(await dialog.getByRole('button',{name:'预览备份范围'}).isDisabled(),true);
 await dialog.getByLabel('人物卡与头像',{exact:true}).check();await dialog.getByRole('button',{name:'预览备份范围'}).click();
 assert.ok((await dialog.getByText(/；历史/).innerText()).includes('人物卡 2'));assert.ok(!(await dialog.getByText(/；历史/).innerText()).includes('消息'));
 await dialog.getByRole('button',{name:'恢复默认',exact:true}).click();await dialog.getByRole('button',{name:'关闭',exact:true}).click();
 await page.getByRole('button',{name:'首页',exact:true}).click();await page.getByRole('button',{name:/进入人物卡/}).click();
 const tile=page.locator('.character-tile').filter({has:page.getByRole('heading',{name:'内嵌角色',exact:true})});
 await tile.getByRole('button',{name:'删除人物',exact:true}).click();assert.ok((await tile.innerText()).includes('3个会话'));
 assert.equal(await tile.getByRole('button',{name:'确认删除人物'}).isDisabled(),true);await tile.getByRole('button',{name:'取消',exact:true}).click();
 await tile.getByRole('button',{name:'删除人物',exact:true}).click();await tile.getByRole('combobox').selectOption({label:'内嵌角色_(1)'});await tile.getByRole('button',{name:'确认删除人物'}).click();await tile.waitFor({state:'hidden'});
 await page.getByRole('button',{name:'世界书',exact:true}).click();dialog=page.getByRole('dialog',{name:'世界书',exact:true});assert.equal(await dialog.getByLabel('世界书选择').locator('option').count(),2);await dialog.getByRole('button',{name:'关闭',exact:true}).click();
 await page.getByRole('button',{name:/内嵌角色_\(1\).*3 个会话/}).click();assert.ok((await page.locator('main').innerText()).includes('分线'));
 assert.deepEqual(errors,[]);console.log('Round 2 browser checks passed: embedded book dedup, mixed ST messages, branch, custom backup, safe character transfer/deletion.');
}finally{await browser.close();}
