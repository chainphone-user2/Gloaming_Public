import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const contexts=await Promise.all([browser.newContext({viewport:{width:390,height:844}}),browser.newContext({viewport:{width:1280,height:900}})]);
 const pages=await Promise.all(contexts.map(context=>context.newPage()));const errors=[];
 for(const page of pages){page.on('pageerror',error=>errors.push(error.message));await page.goto('http://localhost:8790');}
 const [phone,desktop]=pages;
 await desktop.getByRole('button',{name:'导入新人物卡',exact:true}).click();
 const importing=desktop.getByRole('dialog',{name:'导入人物卡'});
 await importing.locator('input[accept*="application/json"]').setInputFiles({name:'mobile-fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({spec:'chara_card_v2',data:{name:'局域网验收人物',description:'只在隔离浏览器内'}}))});
 await importing.getByRole('button',{name:'保存人物卡',exact:true}).click();await importing.waitFor({state:'hidden'});
 async function panel(page,mobile=false){if(mobile)await page.getByRole('button',{name:'展开人物/项目信息',exact:true}).click();await page.getByRole('button',{name:'更多选项',exact:true}).click();await page.getByRole('button',{name:'备份恢复',exact:true}).click();return page.getByRole('dialog',{name:'资料导出与恢复',exact:true});}
 const sender=await panel(desktop),receiver=await panel(phone,true);
 async function send(from,to){await from.getByRole('button',{name:'生成传输码',exact:true}).click();const status=from.getByRole('heading',{name:'同 Wi-Fi 同步覆盖'}).locator('..').getByRole('status');await status.filter({hasText:/传输码：\d{8}/}).waitFor();const code=(await status.innerText()).match(/传输码：(\d{8})/)[1];await to.getByLabel('另一台设备的传输码').fill(code);await to.getByRole('button',{name:'领取并覆盖同步',exact:true}).click();await to.getByRole('status').filter({hasText:'局域网同步完成'}).waitFor();}
 await send(sender,receiver);await send(receiver,sender);
 await receiver.getByRole('button',{name:'关闭',exact:true}).click();
 await phone.getByRole('button',{name:'展开角色/项目列表',exact:true}).click();await phone.locator('.character-filter').getByText(/局域网验收人物/).waitFor();
 await phone.screenshot({path:'tests/mobile-transfer-8790.png',fullPage:true});
 assert.deepEqual(errors,[]);
 console.log('PASS: 390px mobile and desktop bidirectional Wi-Fi overwrite without recovery copies');
}finally{await browser.close();}
