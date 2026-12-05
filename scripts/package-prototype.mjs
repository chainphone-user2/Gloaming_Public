import {cp,mkdir,readFile,writeFile,readdir,stat} from 'node:fs/promises';
import {resolve,dirname,join,relative,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const source=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const destination=resolve(source,'..','小手机prototype');
try{await stat(destination);throw Error('Target already exists; no files were overwritten: '+destination);}catch(error){if(error.code!=='ENOENT')throw error;}
await mkdir(destination);
const folders=['src','server','public','scripts','node_modules'];
for(const folder of folders)await cp(join(source,folder),join(destination,folder),{recursive:true,dereference:false});
await cp(join(source,'dist'),join(destination,'dist'),{recursive:true,filter:path=>!path.endsWith('workbench-offline-ca.crt')});
await mkdir(join(destination,'tests'));
for(const item of await readdir(join(source,'tests'),{withFileTypes:true}))if(item.isFile()&&['.ts','.mjs'].includes(extname(item.name))&&!item.name.startsWith('independent-r2-'))await cp(join(source,'tests',item.name),join(destination,'tests',item.name));
for(const name of ['package.json','package-lock.json','index.html','tsconfig.json','vite.config.ts','.gitignore','启动工作台.cmd','停止工作台.cmd','检查工作台状态.cmd','查看服务日志.cmd'])await cp(join(source,name),join(destination,name));
await mkdir(join(destination,'docs'));
for(const name of ['正式使用与维护指南_2026-11-14.md','手机离线现场指南_2026-11-14_小米Chrome.md','验收文件_2026-11-14_手机离线HTTPS现场准备.md','验收文件_2026-11-14_正式部署收尾与服务管理.md','项目进度总览_2026-11-14.md'])await cp(join(source,name),join(destination,'docs',name));
const files=[];
async function visit(directory){for(const item of await readdir(directory,{withFileTypes:true})){const path=join(directory,item.name);if(item.isDirectory())await visit(path);else if(item.isFile()){const bytes=await readFile(path);files.push({path:relative(destination,path).replaceAll('\\','/'),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}else throw Error('Unsupported non-file entry: '+path);}}
await visit(destination);
await writeFile(join(destination,'交付内容清单.json'),JSON.stringify({createdAt:new Date().toISOString(),source,destination,excludes:['.git','.transfer-tmp','private certificates','personal browser databases','audit screenshots and logs','historical independent probes'],files:files.sort((a,b)=>a.path.localeCompare(b.path))},null,2));
console.log(JSON.stringify({destination,files:files.length,bytes:files.reduce((sum,item)=>sum+item.bytes,0)}));
