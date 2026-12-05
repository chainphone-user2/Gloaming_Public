import {test} from 'node:test';import assert from 'node:assert/strict';import 'fake-indexeddb/auto';
import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';
import {createConversation} from '../src/services/memory/conversations';import {branchSession} from '../src/services/branches';
import {prepareContext} from '../src/services/request-context';import {parsePreset} from '../src/services/preset';import {variableRuntime} from '../src/services/auxiliary/variables';
import {createGenerationCheckpoint} from '../src/services/generation-checkpoint';import {saveCheckpointReply} from '../src/services/reply-recovery';
import {savePsychologyConfig,demoPsychologyConfig,replayPsychology} from '../src/services/psychology';import {logicalIdentity} from '../src/services/state-identity';
import {loadMacroState} from '../src/services/preset-macro-state';import {beginAuxiliary,validSources,globalState} from '../src/services/auxiliary/state';
import {exportSnapshot,parseSnapshot,restoreCopies} from '../src/services/snapshot';import {exportChat,parseChat,importChat} from '../src/services/st-chat';
import {writeMemory} from '../src/services/memory/records';import {readableMemory} from '../src/services/memory/frame';import {stateTranscript} from '../src/services/state-evidence';
import {stamp,type Session,type Message,type WorldBook,type WorldEntry} from '../src/core/models';
import {selectReplyCandidate} from '../src/services/reply-candidates';
const code='{{incvar::count}}';
async function fixture(){const r=new Repository(crypto.randomUUID()),w=new Workspace(r),actor=await w.character('底本测试',''),session=await createConversation(r,actor.id,'主线','',{type:'main'});await savePsychologyConfig(r,session,{...demoPsychologyConfig(),enabled:true});await w.message(session.id,'访客归还了钥匙');return {r,w,actor,session};}
type Fixture=Awaited<ReturnType<typeof fixture>>;
const fresh=async(f:Fixture)=>(await f.r.list()).find(r=>r.id===f.session.id) as Session;
const messages=async(f:Fixture)=>(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===f.session.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));
async function context(f:Fixture,mode='normal'){const records=await f.r.list(),s=await fresh(f),rows=await messages(f),p=parsePreset({prompts:[{identifier:'main',content:code},{identifier:'chatHistory',marker:true}]});const ctx=await prepareContext(f.r,f.actor,s,p,records,mode==='regenerate'?rows.slice(0,-1):rows,undefined,mode);if(ctx.auxiliaryPlan){const vr=variableRuntime({local:ctx.auxiliaryPlan.after.local,message:ctx.auxiliaryPlan.after.message,global:ctx.auxiliaryPlan.globalAfter});vr.incvar('json',1,{inscope:'local',outscope:'local'});ctx.auxiliaryPlan.after.local=vr.scopes.local;ctx.auxiliaryPlan.after.message=vr.scopes.message;ctx.auxiliaryPlan.globalAfter=vr.scopes.global;}return ctx;}
async function save(f:Fixture,text='普通回复',mode?:'regenerate'){const c=await context(f,mode),rows=await messages(f),cp=createGenerationCheckpoint(f.session.id,'mock',rows.at(-1),mode?rows.at(-1):undefined,mode);cp.text=text;cp.auxiliaryPlan=c.auxiliaryPlan;cp.macroChanges=c.macroChanges;await saveCheckpointReply(f.w,cp,false);return (await messages(f)).at(-1)!;}
const relaxed="归还了钥匙。\n<UpdateVariable>\n_.add('Elias.trust',2);//信任 | evidence:归还了钥匙\n</UpdateVariable>";
test('B04 custom and message branch inherit the same cutoff state, while custom evidence is not visible chat history',async()=>{
 const f=await fixture();try{const first=await save(f,relaxed);await f.w.message(f.session.id,'未来');await save(f);const s=await fresh(f),theatre=await createConversation(f.r,f.actor.id,'故事','新前提',{type:'theatre',baseSessionId:s.id,atMessageId:first.id}),branch=await branchSession(f.r,s,first.id,'分支');
 assert.deepEqual(theatre.psychology,branch.psychology);assert.deepEqual(theatre.auxiliary?.message.stat_data,branch.auxiliary?.message.stat_data);assert.equal(theatre.auxiliary?.local.json,1);assert.equal(theatre.presetMacros?.variables.count,'1');assert.equal((await messages({...f,session:theatre})).length,0);assert.equal(theatre.stateBase?.evidence.length,2);assert.equal(validSources(theatre.auxiliary!.sources,await f.r.list(),theatre.id),true);
 const tf={...f,session:theatre},preview=await context(tf);assert.ok(!preview.turns.some(t=>t.text.includes('未来')));assert.ok(!preview.turns.some(t=>t.role==='user'&&t.text.includes('访客归还')));await f.w.message(theatre.id,'故事继续');await save(tf);assert.equal((await fresh(tf)).presetMacros?.variables.count,'2');assert.equal((await fresh(f)).presetMacros?.variables.count,'2');
 await replayPsychology(f.r,await fresh(tf),'从固定心理底本重算');assert.equal(((await fresh(tf)).auxiliary!.message.stat_data as any).Elias.trust[0],77);
 }finally{await f.r.close();}
});
test('B04 selecting retained A as a base pins A memory and psychology without changing active parent B',async()=>{
 const f=await fixture();try{const a=await save(f,relaxed),aid=logicalIdentity(a).candidateId;await writeMemory(f.r,await fresh(f),{text:'A来源事实',sourceIds:[a.id],status:'committed',recallMode:'verbatim'});const b=await save(f,'B没有更新','regenerate'),parent=await fresh(f),before=await f.r.list();
 const child=await createConversation(f.r,f.actor.id,'A底本','',{type:'theatre',baseSessionId:parent.id,atMessageId:b.id,candidateId:aid});assert.equal(((child.auxiliary!.message.stat_data as any).Elias.trust[0]),77);assert.equal((await messages(f)).at(-1)?.text,'B没有更新');assert.equal(readableMemory(await f.r.list(),child.id).length,1);assert.equal(readableMemory(await f.r.list(),parent.id).length,0);
 await f.w.message(parent.id,'主线未来');await save(f);assert.equal(child.presetMacros?.variables.count,'1');assert.equal(readableMemory(await f.r.list(),child.id).length,1);assert.equal(child.stateBase?.evidence.at(-1)?.text,a.text);
 }finally{await f.r.close();}
});
test('B04 frozen state evidence and its dependencies survive copy restore, ST roundtrip and sync',async()=>{
 const f=await fixture();try{const a=await save(f,relaxed),child=await createConversation(f.r,f.actor.id,'故事','',{type:'theatre',baseSessionId:f.session.id,atMessageId:a.id}),records=await f.r.list(),copies=restoreCopies(parseSnapshot(await exportSnapshot(f.r)),[]),copy=copies.records.find((r):r is Session=>r.kind==='session'&&r.restoredFrom===child.id)!;
 assert.equal(validSources(copy.auxiliary!.sources,copies.records,copy.id),true);assert.equal(restoreCopies(parseSnapshot(await exportSnapshot(f.r)),copies.records).records.length,0);
 const target=new Repository(crypto.randomUUID());try{await target.restoreBatch(copies.records,copies.history);const cf={...f,r:target,w:new Workspace(target),session:copy,actor:copies.records.find(r=>r.id===copy.characterId) as typeof f.actor};await cf.w.message(copy.id,'恢复后');await save(cf);assert.equal((await fresh(cf)).presetMacros?.variables.count,'2');}finally{await target.close();}
 const imported=await importChat(f.r,parseChat(exportChat(child,f.actor,[])),f.actor,'ST证据往返');assert.equal(validSources(imported.auxiliary!.sources,await f.r.list(),imported.id),true);
 const receiver=new Repository(crypto.randomUUID());try{const changes=await f.r.changes();await receiver.applySyncChanges(await f.r.deviceId(),changes.map(c=>({sequence:c.sequence!,record:c.record!,operation:c.operation})),changes.at(-1)!.sequence!);assert.equal(validSources((await receiver.list()).find((r):r is Session=>r.kind==='session'&&r.id===child.id)!.auxiliary!.sources,await receiver.list(),child.id),true);}finally{await receiver.close();}
 }finally{await f.r.close();}
});
test('B04 arbitrary-node CAS rejects stale choices atomically and an empty base remains truly independent',async()=>{
 const f=await fixture();try{const a=await save(f),s=await fresh(f);await f.w.editMessage(a,'编辑过');const before=await f.r.list();await assert.rejects(()=>createConversation(f.r,f.actor.id,'不得创建','',{type:'theatre',baseSessionId:s.id,atMessageId:a.id,expectedMessageRevision:a.revision}),/消息已变化/);assert.deepEqual(await f.r.list(),before);
 const empty=await createConversation(f.r,f.actor.id,'空底本','',{type:'theatre'});assert.equal(empty.stateBase,undefined);assert.equal(empty.psychology,undefined);assert.equal(empty.auxiliary,undefined);assert.deepEqual(empty.memorySnapshot?.memories,[]);
 }finally{await f.r.close();}
});
test('B04 unresolved native descendants keep the gate across custom and message branch generations',async()=>{
 const f=await fixture();try{const a=await save(f,'A'),aid=logicalIdentity(a).candidateId,b=await save(f,'B','regenerate');await f.w.message(f.session.id,'未来');await save(f);const pruned=(await messages(f)).find(m=>m.id===a.id)!;assert.equal(pruned.replyCandidates,undefined);await f.r.put({...pruned,replyCandidates:b.replyCandidates});const target=(await messages(f)).find(m=>m.id===a.id)!;await selectReplyCandidate(f.r,await fresh(f),target,aid);
 assert.equal((await fresh(f)).candidateRecovery,undefined);
 await f.w.save({...await fresh(f),candidateRecovery:{messageId:target.id,candidateId:aid,reason:'测试未恢复门控继承',auxiliary:true}});
 const child=await createConversation(f.r,f.actor.id,'未恢复故事','',{type:'theatre',baseSessionId:f.session.id}),cf={...f,session:child};assert.ok(child.candidateRecovery);await assert.rejects(()=>context(cf),/待恢复/);
 const source=(await messages(f)).at(-1)!,branch=await branchSession(f.r,await fresh(f),source.id,'未恢复分支'),last=(await messages({...f,session:branch})).at(-1)!,grandchild=await branchSession(f.r,branch,last.id,'第三代');assert.ok(grandchild.candidateRecovery);await assert.rejects(()=>context({...f,session:grandchild}),/待恢复/);
 }finally{await f.r.close();}
});
test('B04 session-scoped initialization books are copied once with config and state source mappings',async()=>{
 const f=await fixture();try{const book:WorldBook={...stamp('worldBook'),kind:'worldBook',title:'专属初始状态',binding:'session',targetId:f.session.id,enabled:true},entry:WorldEntry={...stamp('worldEntry'),kind:'worldEntry',bookId:book.id,sessionId:f.session.id,title:'[InitVar]测试',category:'setting',content:JSON.stringify({stat_data:{Elias:{trust:[76,'信任']}}}),enabled:false};await f.r.putMany([book,entry]);const s=await fresh(f);await f.w.save({...s,worldBookIds:[book.id]});await savePsychologyConfig(f.r,await fresh(f),{...s.psychology!,initialEntryIds:[entry.id]});const a=await save(f),child=await createConversation(f.r,f.actor.id,'新故事','',{type:'theatre',baseSessionId:f.session.id,atMessageId:a.id}),all=await f.r.list();
 assert.equal((child.auxiliary!.message.stat_data as any).Elias.trust[0],76);assert.notEqual(child.psychology!.initialEntryIds[0],entry.id);assert.ok(all.some(r=>r.kind==='worldEntry'&&r.id===child.psychology!.initialEntryIds[0]&&r.sessionId===child.id));assert.ok(child.auxiliary!.psychology!.initialization.some(s=>s.sourceId===child.psychology!.initialEntryIds[0]));
 }finally{await f.r.close();}
});
