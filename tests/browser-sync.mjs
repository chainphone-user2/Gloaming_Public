import assert from 'node:assert/strict';
import {chromium} from 'playwright';

const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const contexts=await Promise.all([browser.newContext({viewport:{width:390,height:844}}),browser.newContext({viewport:{width:1280,height:900}})]);
 const pages=await Promise.all(contexts.map(context=>context.newPage()));
 const [phone,desktop]=pages,errors=[];
 for(const page of pages)page.on('pageerror',error=>errors.push(error.message));
 await Promise.all(pages.map(page=>page.goto('http://localhost:8790')));
 await desktop.getByRole('button',{name:'导入新人物卡',exact:true}).click();
 const importing=desktop.getByRole('dialog',{name:'导入人物卡'});
 await importing.locator('input[accept*="application/json"]').setInputFiles({name:'sync-fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({spec:'chara_card_v2',data:{name:'增量同步人物',description:'同步资料'}}))});
 await importing.getByRole('button',{name:'保存人物卡',exact:true}).click();
 await importing.waitFor({state:'hidden'});
 async function panel(page,mobile=false){if(mobile)await page.getByRole('button',{name:'展开人物/项目信息',exact:true}).click();await page.getByRole('button',{name:'更多选项',exact:true}).click();await page.getByRole('button',{name:'备份恢复',exact:true}).click();return page.getByRole('dialog',{name:'资料导出与恢复',exact:true});}
 const sender=await panel(desktop),receiver=await panel(phone,true);
 const sync=sender.getByRole('heading',{name:'一键同步（增量覆盖）',exact:true}).locator('..');
 await sync.getByRole('button',{name:'生成同步码',exact:true}).click();
 const status=sync.getByRole('status');await status.filter({hasText:/同步码：\d{8}/}).waitFor();
 const code=(await status.innerText()).match(/同步码：(\d{8})/)[1];
 const receive=receiver.getByRole('heading',{name:'一键同步（增量覆盖）',exact:true}).locator('..');
 await receive.getByLabel('另一台设备的同步码').fill(code);
 await receive.getByRole('button',{name:'领取并预览同步',exact:true}).click();
 await receive.getByText(/收到\d+条，覆盖\d+条/).waitFor();
 await receive.getByRole('button',{name:'确认覆盖并同步',exact:true}).click();
 await receive.getByRole('status').filter({hasText:'同步完成'}).waitFor();
 await receiver.getByRole('button',{name:'关闭',exact:true}).click();
 await phone.getByRole('button',{name:'展开角色/项目列表',exact:true}).click();
 await phone.locator('.character-filter').getByText(/增量同步人物/).waitFor({timeout:5000});
 assert.deepEqual(errors,[]);
 console.log('PASS: Chrome 390px/desktop manual incremental sync, apply, and received character');
}finally{await browser.close();}
