import {readFile,readdir,writeFile} from 'node:fs/promises';
import {resolve,dirname,join,relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),manifest=join(root,'交付内容清单.json');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
if(process.argv.includes('--refresh')){
 const files=[];async function walk(directory){for(const item of await readdir(directory,{withFileTypes:true})){const path=join(directory,item.name);if(path===manifest)continue;if(item.isDirectory())await walk(path);else if(item.isFile()){const bytes=await readFile(path);files.push({path:relative(root,path).replaceAll('\\','/'),bytes:bytes.length,sha256:digest(bytes)});}else throw Error('Unsupported entry: '+path);}}
 await walk(root);const previous=JSON.parse(await readFile(manifest,'utf8'));await writeFile(manifest,JSON.stringify({...previous,verifiedAt:new Date().toISOString(),files:files.sort((a,b)=>a.path.localeCompare(b.path))},null,2));console.log('Manifest refreshed: '+files.length+' files.');
}else{
 const {files}=JSON.parse(await readFile(manifest,'utf8'));let count=0;for(const item of files){const path=resolve(root,item.path);if(!path.startsWith(root+'\\')&&!path.startsWith(root+'/'))throw Error('Manifest path outside package');const bytes=await readFile(path);if(bytes.length!==item.bytes||digest(bytes)!==item.sha256)throw Error('Mismatch: '+item.path);count++;}console.log('Verified '+count+' files.');
}
