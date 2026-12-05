import {readFileSync,existsSync,mkdirSync,writeFileSync,renameSync,openSync,closeSync,unlinkSync} from 'node:fs';
import {spawn,execFileSync} from 'node:child_process';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {networkInterfaces} from 'node:os';
import {randomUUID,X509Certificate} from 'node:crypto';
import https from 'node:https';
import net from 'node:net';

const project=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const home=process.env.WORKBENCH_SERVICE_HOME??join(process.env.LOCALAPPDATA??'', 'NarrativeWorkbench','offline-https');
const recordPath=join(home,'service.json'),lockPath=join(home,'service.lock');
const runtime=join(project,'server','runtime.ts');
const defaults={address:'192.168.1.21',port:8791,cert:join(home,'server.crt'),key:join(home,'server.key'),ca:join(home,'root-ca.crt'),secretFile:join(home,'admin-secret.txt'),store:join(home,'transfer-store')};
function publishPublicCA(c){const destination=process.env.WORKBENCH_SERVICE_HOME?join(home,'public-ca.crt'):join(project,'dist','workbench-offline-ca.crt');writeFileSync(destination,readFileSync(c.ca));}
function config(){const value=existsSync(join(home,'service-config.json'))?{...defaults,...JSON.parse(readFileSync(join(home,'service-config.json'),'utf8'))}:defaults;
 if(!net.isIP(value.address)||!Number.isInteger(value.port)||value.port<1024||value.port>65535)throw Error('Invalid address or port in service-config.json');
 for(const name of ['cert','key','ca','secretFile','store'])if(typeof value[name]!=='string'||!value[name])throw Error('Invalid configuration: '+name);
 return value;}
function record(){return existsSync(recordPath)?JSON.parse(readFileSync(recordPath,'utf8')):null;}
function identity(item,action='inspect'){if(!item||!Number.isInteger(item.pid)||typeof item.marker!=='string'||!/^--workbench-managed=[a-f0-9-]{36}$/.test(item.marker)||item.runtime!==runtime||item.executable!==process.execPath)throw Error('Invalid service identity record. No process was stopped.');
 return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',join(project,'scripts','service-process.ps1'),'-Action',action,'-TargetProcessId',String(item.pid),'-ExpectedExecutable',item.executable,'-RuntimePath',runtime,'-Marker',item.marker,...(item.created?['-Created',item.created]:[])],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim());}
function listening(port){return new Promise(resolve=>{const socket=net.connect({host:'127.0.0.1',port});socket.setTimeout(1500);socket.once('connect',()=>{socket.destroy();resolve(true);});socket.once('error',()=>resolve(false));socket.once('timeout',()=>{socket.destroy();resolve(false);});});}
function health(c){return new Promise((resolve,reject)=>{const request=https.get({hostname:c.address,port:c.port,path:'/',ca:readFileSync(c.ca),rejectUnauthorized:true,agent:false},response=>{response.resume();response.once('end',()=>response.statusCode===200?resolve():reject(Error('HTTP '+response.statusCode)));});request.setTimeout(2500,()=>request.destroy(Error('HTTPS timeout')));request.once('error',reject);});}
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function save(item){const temp=recordPath+'.'+randomUUID()+'.tmp';writeFileSync(temp,JSON.stringify(item,null,2));renameSync(temp,recordPath);}
function prepare(c){
 for(const name of ['cert','key','ca','secretFile'])if(!existsSync(c[name]))throw Error('Missing '+name+'. Run scripts/start-offline-https.ps1 for initial setup.');
 if(!Object.values(networkInterfaces()).flat().some(item=>item?.address===c.address))throw Error('Configured LAN IP is not present. No address was changed. See deployment guide.');
 const certificate=new X509Certificate(readFileSync(c.cert)),ca=new X509Certificate(readFileSync(c.ca));
 if(!certificate.checkIP(c.address)||!certificate.verify(ca.publicKey)||!ca.ca)throw Error('Certificate CA or IP mismatch');
 const now=Date.now();for(const cert of [certificate,ca])if(now<Date.parse(cert.validFrom)||now>=Date.parse(cert.validTo))throw Error('Certificate is not valid at current time');
 const secret=readFileSync(c.secretFile,'utf8').trim();if(secret.length<24)throw Error('Pairing administrator secret is missing or too short');
 return secret;
}
async function status(c){
 const item=record();const owner=item?identity(item):null;const portOpen=await listening(c.port);
 console.log('URL: https://'+c.address+':'+c.port+'/');
 console.log('Port: '+(portOpen?'listening':'not listening'));
 console.log('Managed process: '+(owner?.exists&&owner.matches?item.pid:owner?.exists?'identity mismatch':'none'));
 if(portOpen){try{await health(c);console.log('HTTPS / CA / hostname: OK');}catch{console.log('HTTPS / CA / hostname: FAILED');}}
 if(portOpen&&!(owner?.exists&&owner.matches))console.log('Existing service is not managed by this launcher. It will not be stopped automatically.');
 if(existsSync(c.cert)){const cert=new X509Certificate(readFileSync(c.cert));console.log('Server certificate expires: '+cert.validTo);if(Date.parse(cert.validTo)-Date.now()<30*86400000)console.log('WARNING: certificate expires within 30 days.');}
 console.log('Logs: '+home);
}
async function start(c){
 const item=record();if(item){const owner=identity(item);if(owner.exists&&!owner.matches)throw Error('Service identity mismatch. No process was started or stopped.');if(owner.exists){if(item.port!==c.port||item.address!==c.address)throw Error('Configuration changed since startup. Restore configuration before managing the service.');await health(c);publishPublicCA(c);console.log('Already running: '+item.pid);return;}}
 if(await listening(c.port)){await health(c);publishPublicCA(c);console.log('Existing HTTPS service is healthy; no second process started. This older process has no matching management record; stop it manually after verifying its identity when convenient.');return;}
 const secret=prepare(c);if(!existsSync(join(project,'dist','sw.js')))throw Error('Missing build: run npm run build.');
 publishPublicCA(c);
 const marker='--workbench-managed='+randomUUID();let stdout,stderr;
 try{stdout=openSync(join(home,'stdout.log'),'a');stderr=openSync(join(home,'stderr.log'),'a');writeFileSync(stdout,'\n['+new Date().toISOString()+'] Starting managed HTTPS service\n');
 const child=spawn(process.execPath,['--import','tsx',runtime,marker],{cwd:project,detached:true,windowsHide:true,stdio:['ignore',stdout,stderr],env:{...process.env,MOBILE_PORT:String(c.port),MOBILE_TLS_CERT:c.cert,MOBILE_TLS_KEY:c.key,MOBILE_TRANSFER_DIR:c.store,MOBILE_PAIRING_SECRET:secret}});
 let spawnError;child.on('error',error=>{spawnError=error;});child.unref();
 await new Promise(resolve=>setImmediate(resolve));if(spawnError||!child.pid)throw Error('Could not launch Node process');
 const owned={pid:child.pid,marker,runtime,executable:process.execPath,port:c.port,address:c.address};const first=identity(owned);if(!first.exists||!first.matches)throw Error('Could not verify launched process');owned.created=first.created;save(owned);
 for(let attempt=0;attempt<15;attempt++){if(spawnError)throw spawnError;const check=identity(owned);if(!check.exists||!check.matches)throw Error('Service exited during startup. Check stderr.log.');try{await health(c);console.log('Started and verified: https://'+c.address+':'+c.port+'/ PID '+child.pid);return;}catch{await delay(200);}}
 throw Error('Startup was not confirmed. A verified process may still be running; use status/logs before retrying.');
 }finally{if(stdout!==undefined)closeSync(stdout);if(stderr!==undefined)closeSync(stderr);}
}
async function stop(c){const item=record();if(!item)throw Error('No management record. No process was stopped. Use status and verify any older service manually.');if(item.port!==c.port||item.address!==c.address)throw Error('Configuration changed since startup. Restore configuration before stopping.');const owner=identity(item);if(!owner.exists){console.log('Recorded process is already stopped.');return;}if(!owner.matches)throw Error('Process identity mismatch. No process was stopped.');identity(item,'stop');for(let n=0;n<20;n++){const current=identity(item);if(!current.exists||!current.matches){if(await listening(c.port))throw Error('Managed process stopped, but the port is occupied. No other process was stopped.');console.log('Stopped verified process '+item.pid);return;}await delay(150);}throw Error('Stop not confirmed; inspect status.');}
function logs(){for(const name of ['stdout.log','stderr.log']){console.log('--- '+name+' (last 40 lines) ---');console.log(existsSync(join(home,name))?readFileSync(join(home,name),'utf8').split(/\r?\n/).slice(-40).join('\n'):'No log file');}}
let descriptor;
try{const action=process.argv[2]??'status';if(!['start','stop','status','logs'].includes(action))throw Error('Use start, stop, status or logs');const c=config();
 if(action==='start'||action==='stop'){mkdirSync(home,{recursive:true});try{descriptor=openSync(lockPath,'wx');writeFileSync(descriptor,JSON.stringify({pid:process.pid,action}));}catch(error){if(error.code==='EEXIST')throw Error('Another management command is running or service.lock remains after an interrupted command. Inspect it before removing it.');throw error;}}
 if(action==='start')await start(c);else if(action==='stop')await stop(c);else if(action==='status')await status(c);else logs();
}catch(error){console.error('Service operation failed: '+error.message);process.exitCode=1;}finally{if(descriptor!==undefined){closeSync(descriptor);unlinkSync(lockPath);}}
