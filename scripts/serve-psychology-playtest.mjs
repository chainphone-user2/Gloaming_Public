import http from 'node:http';import {readFile,stat} from 'node:fs/promises';import {resolve,extname,sep} from 'node:path';import {fileURLToPath} from 'node:url';
const directory=resolve(process.env.PSYCHOLOGY_TEST_DIRECTORY??fileURLToPath(new URL('../psychology-test-20261115/',import.meta.url))),port=Number(process.env.PSYCHOLOGY_TEST_PORT??8935);
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon','.webmanifest':'application/manifest+json'};
http.createServer(async(req,res)=>{try{
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/psychology-demo/v1/chat/completions'&&req.method==='POST'){
  let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>2_000_000)throw Error('request too large');}const input=JSON.parse(raw),last=input.messages?.filter(m=>m.role==='user').at(-1)?.content??'';
  const command=last.includes('[[PSY_RANGE]]')?`_.set('Elias.trust',999);//错误越界 | evidence:访客归还了钥匙`:last.includes('[[PSY_FROZEN]]')?`_.set('Elias.family_belief',20);//错误更改冻结字段`:last.includes('[[PSY_CANDIDATE]]')?`_.set('Elias.autonomy_acceptance',26);//本次表现独立选择`:last.includes('[[PSY_NONE]]')?'':`_.set('Elias.current_emotion','放松');//归还钥匙后放松\n_.add('Elias.trust',1);//信任略增 | evidence:访客归还了钥匙`;
  const content='本机心理演练回复。访客归还了钥匙。'+(command?'\n<UpdateVariable>\n'+command+'\n</UpdateVariable>':'');res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({choices:[{message:{role:'assistant',content},finish_reason:'stop'}]}));return;
 }
 const path=resolve(directory,'.'+decodeURIComponent(url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname));if(path!==directory&&!path.startsWith(directory+sep)){res.writeHead(403);res.end();return;}const info=await stat(path);if(!info.isFile())throw Error('not a file');res.writeHead(200,{'Content-Type':mime[extname(path)]??'application/octet-stream','Cache-Control':'no-store'});res.end(await readFile(path));
}catch(error){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});res.end('心理隔离测试：未找到文件或请求格式无效');}}).listen(port,'127.0.0.1',()=>console.log('心理模块隔离测试：http://127.0.0.1:'+port));
