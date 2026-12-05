import {build} from 'esbuild';
import {mkdir,cp,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {resolve,join,dirname,sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const source=resolve(dirname(fileURLToPath(import.meta.url)),'..'),out=resolve(process.env.WORKBENCH_RELEASE_OUT??resolve(source,'..','客户程序')),runtime=resolve(out,'runtime');
const meta=JSON.parse(await readFile(resolve(source,'package.json'),'utf8'));
if(out===source||!out.startsWith(resolve(source,'..')+sep))throw Error('发布输出必须位于V2项目内的独立目录');
await mkdir(runtime,{recursive:true});await rm(resolve(out,'app'),{recursive:true,force:true});await cp(resolve(source,'dist'),resolve(out,'app'),{recursive:true});
await rm(resolve(out,'app','workbench-offline-ca.crt'),{force:true});
await build({entryPoints:[resolve(source,'scripts/release-entry.ts')],outfile:resolve(runtime,'workbench.mjs'),bundle:true,platform:'node',target:'node24',format:'esm',define:{'process.env.WORKBENCH_RUNTIME_LIBRARY':'"1"','process.env.WORKBENCH_BUILD_VERSION':JSON.stringify(meta.version)},banner:{js:'import {createRequire as __createRequire} from "node:module";const require=__createRequire(import.meta.url);'}});
await cp(process.execPath,resolve(runtime,'node.exe'));
const commands={'启动小手机.cmd':'','安装本机证书.cmd':'--trust','修复服务器证书.cmd':'--repair','复用本机旧证书.cmd':'--reuse-old'};
for(const [name,arg] of Object.entries(commands)){const content=['@echo off','setlocal','cd /d "%~dp0"','if not exist "runtime\\node.exe" (','  echo Missing runtime. Extract the whole ZIP before starting.','  pause','  exit /b 1',')','"%~dp0runtime\\node.exe" "%~dp0runtime\\workbench.mjs" '+arg,'set "WORKBENCH_EXIT=%ERRORLEVEL%"','echo.','echo See the customer guide for setup and troubleshooting.','pause','exit /b %WORKBENCH_EXIT%',''].join('\r\n');await writeFile(resolve(out,name),content,'ascii');}
await mkdir(resolve(out,'licenses'),{recursive:true});
if(process.version!=='v24.21.0')throw Error('Release runtime version changed: review matching licenses before packaging');
try{await readFile(resolve(out,'licenses/Node-v24.21.0-LICENSE.txt'));}catch{const response=await fetch('https://raw.githubusercontent.com/nodejs/node/v24.21.0/LICENSE');if(!response.ok)throw Error('Cannot obtain exact Node license');await writeFile(resolve(out,'licenses/Node-v24.21.0-LICENSE.txt'),await response.text());}
const lock=JSON.parse(await readFile(resolve(source,'package-lock.json'),'utf8'));
const packages=[...new Set(Object.entries(lock.packages).filter(([p,m])=>p.startsWith('node_modules/')&&!m.dev).map(([p])=>p.slice('node_modules/'.length)))];
const notices=[];for(const name of packages){const folder=resolve(source,'node_modules',name),meta=JSON.parse(await readFile(resolve(folder,'package.json'),'utf8'));const files=await readdir(folder);for(const filename of files.filter(n=>/^licen[cs]e|^copying/i.test(n)))await cp(resolve(folder,filename),resolve(out,'licenses',name.replaceAll('/','_').replace('@','')+'-'+filename));notices.push(`${name} ${meta.version} — ${meta.license??'see license file'}`);}
await writeFile(resolve(out,'licenses/DEPENDENCIES.txt'),notices.join('\n')+'\n');
async function hashes(folder,prefix=''){let entries=[];for(const e of await readdir(folder,{withFileTypes:true})){const relative=prefix+e.name;if(e.isDirectory())entries.push(...await hashes(resolve(folder,e.name),relative+'/'));else if(relative!=='program-manifest.json')entries.push({path:relative,bytes:(await readFile(resolve(folder,e.name))).length,sha256:createHash('sha256').update(await readFile(resolve(folder,e.name))).digest('hex')});}return entries;}
await writeFile(resolve(out,'program-manifest.json'),JSON.stringify({name:'小手机',version:meta.version,base:'R4 + Gemini arbitrary-port fix',runtime:process.version,createdAt:new Date().toISOString(),files:await hashes(out)},null,2)+'\n');
console.log('Release ready:',out);
