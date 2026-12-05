import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {fileURLToPath} from 'node:url';
const svg=await readFile(new URL('../public/app-icon.svg',import.meta.url),'utf8'),browser=await chromium.launch({channel:'chrome',headless:true});
try{for(const size of [192,512]){const page=await browser.newPage({viewport:{width:size,height:size},deviceScaleFactor:1});await page.setContent('<style>html,body{margin:0;background:#536653}svg{width:100vw;height:100vh;display:block}</style>'+svg);await page.screenshot({path:fileURLToPath(new URL('../public/app-icon-'+size+'.png',import.meta.url))});await page.close();}}finally{await browser.close();}
