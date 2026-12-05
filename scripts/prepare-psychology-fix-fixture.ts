import 'fake-indexeddb/auto';import {readFile,writeFile} from 'node:fs/promises';
import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';import type {Session} from '../src/core/models';
import {parseSnapshot,exportSnapshot} from '../src/services/snapshot';import {savePsychologyConfig} from '../src/services/psychology';import {parsePreset} from '../src/services/preset';import {prepareContext} from '../src/services/request-context';import {createGenerationCheckpoint} from '../src/services/generation-checkpoint';import {saveCheckpointReply} from '../src/services/reply-recovery';import {branchSession} from '../src/services/branches';
const directory=process.env.PSYCHOLOGY_TEST_DIRECTORY??'psychology-fix-test-20261115',path=directory+'/psychology-fixture.json',snapshot=parseSnapshot(JSON.parse(await readFile(path,'utf8'))),repository=new Repository('psychology-fix-fixture-'+crypto.randomUUID()),workspace=new Workspace(repository);
try{
 await repository.restoreBatch(snapshot.records,snapshot.history,snapshot.settings);
 const original=snapshot.records.find((r):r is Session=>r.kind==='session'&&r.title.startsWith('01'))!,actor=snapshot.records.find(r=>r.id===original.characterId);if(actor?.kind!=='character')throw Error('fixture character missing');
 let session=await workspace.session(actor.id,'04 失效来源原会话','用于制造真实历史失效分支');session=await workspace.save({...session,worldBookIds:original.worldBookIds});await savePsychologyConfig(repository,session,original.psychology);
 const user=await workspace.message(session.id,'访客归还了钥匙');session=(await repository.list()).find(r=>r.id===session.id) as Session;
 const c=await prepareContext(repository,actor,session,parsePreset({prompts:[{identifier:'main',content:'分支合成测试'},{identifier:'chatHistory',marker:true}]}),await repository.list(),[user]);
 const cp=createGenerationCheckpoint(session.id,'local-fixture',user);cp.auxiliaryPlan=c.auxiliaryPlan;cp.text='访客归还了钥匙。\n<UpdateVariable>\n_.add("Elias.trust",2);//归还钥匙 | evidence:钥匙\n</UpdateVariable>';await saveCheckpointReply(workspace,cp,false);
 const reply=(await repository.list()).find(r=>r.kind==='message'&&r.sessionId===session.id&&r.role==='assistant')!;await workspace.editMessage(user,'历史正文已改写，需要核对状态');session=(await repository.list()).find(r=>r.id===session.id) as Session;await branchSession(repository,session,reply.id,'05 失效分支待恢复');
 const result=parseSnapshot(await exportSnapshot(repository));await writeFile(path,JSON.stringify(result,null,2));console.log(JSON.stringify({records:result.records.length,sessions:result.records.filter(r=>r.kind==='session').length,pendingBranch:'05'}));
}finally{await repository.close();}
