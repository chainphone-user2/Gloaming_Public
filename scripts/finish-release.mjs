import {marked} from 'marked';
import {readFile,writeFile,readdir} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
const source=resolve(dirname(fileURLToPath(import.meta.url)),'..'),out=resolve(process.env.WORKBENCH_RELEASE_OUT??resolve(source,'../客户程序'));
const meta=JSON.parse(await readFile(resolve(source,'package.json'),'utf8'));
const md=await readFile(resolve(source,'CUSTOMER_GUIDE.md'),'utf8');
await writeFile(resolve(out,'安装与使用手册.md'),md);
await writeFile(resolve(out,'安装与使用手册.html'),'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>小手机 V2.0人物弧光候选 客户手册</title><style>body{max-width:1000px;margin:32px auto;padding:0 22px;font:16px/1.8 system-ui;color:#182620;background:#fafbf9}h1,h2,h3{line-height:1.4;margin-top:1.5em}table{width:100%;border-collapse:collapse;display:block;overflow:auto}td,th{border:1px solid #cbd4cc;padding:8px 12px;text-align:left}pre,code{background:#eef1ed;overflow-wrap:anywhere}pre{padding:12px;overflow:auto}a{color:#24644c}@media print{body{max-width:none;margin:0;font-size:11pt}h2,h3{break-after:avoid}tr{break-inside:avoid}}</style><body>'+marked.parse(md)+'</body></html>');
await writeFile(resolve(out,'先读我.txt'),'小手机 V2.0人物弧光候选\r\n\r\n1. 完整解压，双击「安装本机证书.cmd」。\r\n2. 双击「启动小手机.cmd」，保留窗口，打开 https://localhost:8891/ 。\r\n3. 手机安装与配对、记忆模块用法、备份和证书维护，详见「安装与使用手册.html」。\r\n\r\n本包不带旧配对、聊天、演练资料、API Key 或私人证书。首次启动在本机单独生成证书。\r\n');
const hashes=[];async function walk(folder,prefix=''){for(const e of (await readdir(folder,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){const p=prefix+e.name;if(e.isDirectory())await walk(resolve(folder,e.name),p+'/');else if(p!=='program-manifest.json'){const bytes=await readFile(resolve(folder,e.name));hashes.push({path:p,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}}}await walk(out);
let sourceCommit=null,sourceTree=null;try{sourceCommit=execFileSync('git',['-C',source,'rev-parse','HEAD'],{encoding:'utf8',windowsHide:true}).trim();sourceTree=execFileSync('git',['-C',source,'rev-parse','HEAD^{tree}'],{encoding:'utf8',windowsHide:true}).trim();}catch{}
await writeFile(resolve(out,'program-manifest.json'),JSON.stringify({name:'小手机',version:meta.version,base:'R4 + included Gemini fix',runtime:'v24.21.0',sourceCommit,sourceTree,files:hashes},null,2)+'\n');console.log('Manual and final program manifest ready;',hashes.length,'files');
