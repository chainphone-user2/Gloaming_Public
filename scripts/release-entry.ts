import {createRuntime} from '../server/runtime';
import {ensureCertificate,lanAddresses} from './release-certificates.mjs';
import {createServer} from 'node:http';
import {readFile,mkdir,appendFile} from 'node:fs/promises';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
const base=resolve(dirname(fileURLToPath(import.meta.url)),'..'),home=resolve(process.env.WORKBENCH_V1_HOME??resolve(process.env.LOCALAPPDATA??base,'NarrativeWorkbench','V2.0-Arc-Candidate'));
await mkdir(home,{recursive:true});
const log=async(message:string)=>{console.log(message);await appendFile(resolve(home,'startup.log'),new Date().toISOString()+' '+message+'\n');};
try{
 const mode=process.argv[2],tls=await ensureCertificate(home,{force:mode==='--repair',importFrom:mode==='--reuse-old'?resolve(process.env.LOCALAPPDATA??'','NarrativeWorkbench','offline-https'):undefined});
 if(tls.warning)await log(tls.warning);
 if(mode==='--repair'||mode==='--reuse-old'){await log('证书已校验。请重新启动工作台使现有服务使用新证书。');process.exit(0);}
 if(mode==='--trust'){const child=spawn('certutil.exe',['-user','-addstore','Root',resolve(home,'certificates','authority','root-ca.crt')],{stdio:'inherit'});child.on('exit',code=>process.exit(code??1));}
 else{
  process.env.MOBILE_TRANSFER_DIR=resolve(home,'sync-store');delete process.env.MOBILE_ALLOW_LAN_HTTP_SYNC;
  const port=Number(process.env.WORKBENCH_V1_PORT??8891),setupPort=Number(process.env.WORKBENCH_V1_SETUP_PORT??8890);
  if([port,setupPort].some(p=>!Number.isInteger(p)||p<1024||p>65535)||port===setupPort)throw Error('两个服务端口须不同，且为1024至65535的整数');
  const server=createRuntime(resolve(base,'app'),tls);
  server.on('error',async error=>{await log('HTTPS启动失败：'+error.message+'。请关闭占用端口的旧程序后重试。');process.exitCode=1;setup.close();server.close();});
  server.listen(port,'0.0.0.0',()=>{void log(`电脑：https://localhost:${port}/；手机：${lanAddresses().map(ip=>`https://${ip}:${port}/`).join(' 或 ')}；首次安装说明：http://localhost:${setupPort}/`);if(process.platform==='win32'&&process.env.WORKBENCH_V1_NO_BROWSER!=='1'){const opener=spawn('explorer.exe',[`https://localhost:${port}/`],{windowsHide:true,stdio:'ignore'});opener.on('error',()=>{});opener.unref();}});
  const setup=createServer(async(req,res)=>{try{const path=new URL(req.url??'/','http://localhost').pathname;if(req.method!=='GET'&&req.method!=='HEAD'){res.writeHead(405);res.end();return;}if(path==='/root-ca.crt'){res.writeHead(200,{'Content-Type':'application/x-x509-ca-cert','Content-Disposition':'attachment; filename="workbench-personal-ca.crt"','Cache-Control':'no-store'});res.end(tls.ca);return;}if(path!=='/'){res.writeHead(404);res.end();return;}res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>小手机安装</title><style>body{max-width:760px;margin:32px auto;padding:20px;font:16px/1.8 system-ui}a{display:block;margin:12px 0}</style><h1>小手机 V2.0 人物弧光候选</h1><p>电脑首次使用：运行文件夹中的「安装本机证书.cmd」，然后打开下面的 HTTPS 地址。</p><p>安卓手机与电脑连接同一 Wi-Fi。下载本机生成的根证书，在系统设置中安装为 CA 证书；随后打开 HTTPS 地址，并在浏览器菜单中安装应用。只安装你信任的电脑所生成的证书。客户手册介绍了删除证书的方法。</p><a href="/root-ca.crt">下载本机公开根证书</a>${['localhost',...lanAddresses()].map(ip=>`<a href="https://${ip}:${port}/">https://${ip}:${port}/</a>`).join('')}<p>配对入口在应用的同步面板。HTTP 页面只提供安装说明和公开证书，不处理聊天、密钥或同步资料。</p>`);}catch{res.writeHead(500);res.end('安装页暂不可用，请查看客户手册');}});
  setup.on('error',error=>void log('安装说明端口不可用：'+error.message));setup.listen(setupPort,'0.0.0.0');
  let checking=false;const timer=setInterval(async()=>{if(checking)return;checking=true;try{const next=await ensureCertificate(home);if(next.changed){(server as any).setSecureContext(next);await log('服务器证书已自动续签并热更新');}if(next.warning)await log(next.warning);}catch(error){await log('自动续签失败，保留原证书：'+String(error));}finally{checking=false;}},6*60*60*1000);timer.unref();
  const stop=()=>{clearInterval(timer);setup.close();server.close();};process.on('SIGINT',stop);process.on('SIGTERM',stop);
 }
}catch(error){await log('启动失败：'+String(error));process.exitCode=1;}
