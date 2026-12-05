import {createServer} from 'vite';import {execFile} from 'node:child_process';import {promisify} from 'node:util';import {mkdir,writeFile} from 'node:fs/promises';
const directory='audit-auxiliary-fix-20261115';await mkdir(directory,{recursive:true});const server=await createServer({server:{host:'127.0.0.1',port:0,strictPort:false},logLevel:'error'});
try{await server.listen();const address=server.httpServer.address();console.log(`Owned test listener: http://127.0.0.1:${address.port}`);for(const script of ['browser-preset-template.mjs','browser-auxiliary.mjs']){
 try{const {stdout,stderr}=await promisify(execFile)(process.execPath,['tests/'+script],{env:{...process.env,PRESET_TEST_URL:`http://127.0.0.1:${address.port}`,PRESET_AUDIT_DIR:`../${directory}/preset-browser/`,AUXILIARY_AUDIT_DIR:`${directory}/browser`},maxBuffer:10*1024*1024});await writeFile(`${directory}/${script}.log`,stdout+stderr);console.log(stdout);}
 catch(error){await writeFile(`${directory}/${script}.log`,String(error.stdout??'')+String(error.stderr??'')+String(error));throw error;}
}}finally{await server.close();}
