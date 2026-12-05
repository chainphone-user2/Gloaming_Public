import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({channel:'chrome',headless:true});
try{
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto('http://localhost:8790');await page.getByRole('button',{name:'模型/API 配置',exact:true}).click();
 await page.getByRole('button',{name:'Embedding / Rerank 配置',exact:true}).click();
 const panel=page.getByRole('dialog',{name:'Embedding / Rerank 模型',exact:true});await panel.getByRole('button',{name:'读取本机模型',exact:true}).click();
 await panel.getByText(/Ollama 已安装：bge-m3:latest/).waitFor();
 await panel.getByRole('button',{name:'测试Embedding',exact:true}).click();await panel.getByText(/Embedding测试成功：1024维/).waitFor();
 await panel.getByRole('button',{name:'测试Rerank',exact:true}).click();await panel.getByText(/Rerank测试成功/).waitFor();
 await panel.getByRole('button',{name:'使用电脑本机 BGE-M3',exact:true}).click();await panel.getByRole('button',{name:'保存检索模型',exact:true}).click();await panel.getByText(/已保存。更换Embedding/).waitFor();
 await panel.getByRole('button',{name:'关闭',exact:true}).click();await page.getByRole('dialog',{name:'模型连接',exact:true}).getByRole('button',{name:'关闭',exact:true}).click();
 assert.deepEqual(errors,[]);console.log('PASS: mobile-width model management, local inventory, live embedding/rerank tests and saving');
}finally{await browser.close();}
