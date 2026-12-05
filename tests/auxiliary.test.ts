import {test} from 'node:test';import assert from 'node:assert/strict';import 'fake-indexeddb/auto';
import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';
import {parsePreset} from '../src/services/preset';import {prepareContext} from '../src/services/request-context';
import {createGenerationCheckpoint} from '../src/services/generation-checkpoint';import {saveCheckpointReply} from '../src/services/reply-recovery';
import {variableRuntime,jsonValue} from '../src/services/auxiliary/variables';
import {beginAuxiliary,chainDigestSourcesFromMessages,globalState,saveVariableBaseline,validSources,commitAuxiliary,boundVariableHistory,variableHistoryLimits} from '../src/services/auxiliary/state';
import {stateTranscript} from '../src/services/state-evidence';
import {exportSnapshot,parseSnapshot,restoreCopies} from '../src/services/snapshot';import {selectBackup} from '../src/services/backup-selection';
import {buildSyncPackage,parseSyncPackage,planSync} from '../src/services/sync';import {branchSession} from '../src/services/branches';
import {exportChat,parseChat,importChat} from '../src/services/st-chat';import {stamp,type Message,type Session} from '../src/core/models';
import {confirmAllRecoveryBaselines} from '../src/services/recovery-actions';

const code='{{incvar::s}}';
async function fixture(){const r=new Repository(crypto.randomUUID()),w=new Workspace(r),actor=await w.character('测试',''),session=await w.session(actor.id,'辅助',''),user=await w.message(session.id,'你好');return {r,w,actor,session,user};}
async function prepare(f:Awaited<ReturnType<typeof fixture>>,text=code,mode='normal'){
 const records=await f.r.list(),session=records.find(r=>r.id===f.session.id) as Session;
 let messages=records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===session.id&&!r.deletedAt&&!r.contextExcluded).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));
 const target=mode==='regenerate'?messages.at(-1):undefined;
 if(mode==='regenerate')messages=messages.slice(0,-1);
 const p=parsePreset({prompts:[{identifier:'main',content:text},{identifier:'chatHistory',marker:true}]});
 const ctx=await prepareContext(f.r,f.actor,session,p,records,messages,undefined,mode);
 if(text===code){
  const plan=ctx.auxiliaryPlan??beginAuxiliary(session,records,{},target);
  plan.after.sources=chainDigestSourcesFromMessages(stateTranscript(records,session.id).filter(m=>m.id!==target?.id));
  const vr=variableRuntime({local:plan.after.local,message:plan.after.message,global:plan.globalAfter});
  vr.incvar('count',1,{inscope:'local',outscope:'local'});
  vr.setvar('mood','calm',{scope:'message'});
  vr.incvar('total',1,{inscope:'global',outscope:'global'});
  plan.after.local=vr.scopes.local;plan.after.message=vr.scopes.message;plan.globalAfter=vr.scopes.global;
  ctx.auxiliaryPlan=plan;
 }
 return ctx;
}
async function save(f:Awaited<ReturnType<typeof fixture>>,context:Awaited<ReturnType<typeof prepare>>,mode?:'continue'|'regenerate',text='回复',incomplete=false){
 const records=await f.r.list(),messages=records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===f.session.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)),target=mode?messages.at(-1):undefined;
 const checkpoint=createGenerationCheckpoint(f.session.id,'mock',messages.at(-1),target,mode);checkpoint.text=text;checkpoint.auxiliaryPlan=context.auxiliaryPlan;
 await saveCheckpointReply(f.w,checkpoint,incomplete);return checkpoint;
}
const current=async(f:Awaited<ReturnType<typeof fixture>>)=>(await f.r.list()).find(r=>r.id===f.session.id) as Session;

test('future domain policy uses the same atomic contract and cannot bypass CAS or leak into EJS',async()=>{
 const f=await fixture();try{const context=await prepare(f),plan=structuredClone(context.auxiliaryPlan!);plan.after.message.stat_data={mood:'calm'};const message:Message={...stamp('message'),kind:'message',sessionId:f.session.id,role:'assistant',text:'领域结果'};
 await assert.rejects(()=>f.r.command(records=>commitAuxiliary(records,plan,message,'domain-test')),/心理命名空间/);
 let called=0;await f.r.command(records=>commitAuxiliary(records,plan,message,'domain-test','new',(scope,_before,after)=>{called++;if(scope==='message')assert.deepEqual(after.stat_data,{mood:'calm'});}));assert.equal(called,3);assert.deepEqual((await current(f)).auxiliary?.message.stat_data,{mood:'calm'});
 await assert.rejects(()=>f.r.command(records=>commitAuxiliary(records,plan,{...message,...stamp('message'),kind:'message'},'stale','new',()=>{})),/版本已变化/);
 }finally{await f.r.close();}
});

test('JSON runtime preserves false/zero/null; safe copies, paths and deterministic ordering',()=>{
 const r=variableRuntime({local:{x:{a:[0,false,null]},n:0}});r.setvar('x.a[0]',2,'local');r.incvar('n',2,{inscope:'local',outscope:'local'});r.decvar('n',1,'local');
 assert.deepEqual(r.scopes.local,{x:{a:[2,false,null]},n:1});r.insvar('x.a','new',1,'local');r.delvar('x.a',false,'local');assert.deepEqual(r.scopes.local.x,{a:[2,'new',null]});
 assert.throws(()=>r.setvar('__proto__.x',1),/禁止/);assert.throws(()=>r.setvar('x.a[999]',1,'local'),/越界/);assert.throws(()=>r.setvar('x.a[999999999].x',1,'local'),/越界/);assert.throws(()=>r.incvar('x.a',1,'local'),/有限数值/);
 assert.throws(()=>jsonValue({x:NaN}),/仅支持/);const cycle:any={};cycle.x=cycle;assert.throws(()=>jsonValue(cycle),/限制/);
 assert.throws(()=>r.setvar('stat_data.x',1,'message'),/心理命名空间/);assert.throws(()=>r.delvar('stat_data'),/心理命名空间/);assert.throws(()=>r.setvar('x',1,{merge:true} as any),/未支持/);
});
test('ST compatible numeric options and insertion/deletion signatures',()=>{
 const r=variableRuntime({local:{n:3,arr:[1,2],object:{a:1}}});assert.equal(r.incvar('n',4,{inscope:'local',outscope:'message',max:5,results:'new'}),5);assert.equal(r.scopes.local.n,3);assert.equal(r.scopes.message.n,5);
 r.insvar('arr',3,undefined,'local');r.delvar('arr',2,'local');r.insvar('object',false,'b','local');assert.deepEqual(r.scopes.local.arr,[1,3]);assert.deepEqual(r.scopes.local.object,{a:1,b:false});
 const overlay=variableRuntime({local:{same:1},message:{same:2}});overlay.setvar('same',4,'local');assert.equal(overlay.cache().same,4);assert.equal(overlay.scopes.message.same,2);assert.equal(overlay.incvar('same',1,{scope:'local',flags:'nx',results:'old'}),undefined);overlay.setvar('same',7,'global');assert.equal(overlay.cache().same,7);
 assert.throws(()=>r.incvar('n',1,{noCache:true} as any),/未支持/);assert.throws(()=>r.incvar('n',1,{flags:'nxs'} as any),/选项无效/);assert.throws(()=>r.incvar('n',1,{results:'fullcache'} as any),/选项无效/);assert.throws(()=>r.setvar('x["a.b"]',1),/不支持/);assert.throws(()=>r.insvar('n',1),/仅支持/);
});
test('preview does not write, auxiliary plan is atomic and replay idempotent',async()=>{
 const f=await fixture();try{const before=JSON.stringify(await f.r.list()),c=await prepare(f);assert.equal(c.auxiliaryPlan?.after.local.count,1);assert.equal(c.auxiliaryPlan?.after.message.mood,'calm');assert.equal(JSON.stringify(await f.r.list()),before);assert.ok(c.auxiliaryPlan);
 const cp=await save(f,c);assert.equal((await current(f)).auxiliary?.local.count,1);assert.equal(globalState(await f.r.list())?.variables.total,1);const count=(await f.r.list()).length;await saveCheckpointReply(f.w,cp,false);assert.equal((await f.r.list()).length,count);assert.equal((await current(f)).auxiliary?.local.count,1);
 }finally{await f.r.close();}
});
test('no-output failure and protected variable errors never mutate variables',async()=>{
 const f=await fixture();try{const c=await prepare(f);await assert.rejects(()=>save(f,c,undefined,''),/草稿为空/);assert.throws(()=>variableRuntime({}).setvar('stat_data.x',1,'message'),/心理命名空间/);assert.equal((await current(f)).auxiliary,undefined);assert.equal(globalState(await f.r.list()),undefined);
 }finally{await f.r.close();}
});
test('partial reply recovery and serialized checkpoint replay commit exactly once',async()=>{
 const f=await fixture();try{const c=await prepare(f),cp=await save(f,c,undefined,'半段',true);await saveCheckpointReply(f.w,JSON.parse(JSON.stringify(cp)),true);assert.equal((await current(f)).auxiliary?.local.count,1);assert.equal((await f.r.list()).filter(r=>r.kind==='message'&&r.incomplete).length,1);
 }finally{await f.r.close();}
});
test('session or global CAS conflicts reject reply and state together',async()=>{
 const f=await fixture();try{const c=await prepare(f);await f.w.save({...f.session,title:'其他窗口修改'});await assert.rejects(()=>save(f,c),/版本已变化/);assert.equal((await f.r.list()).filter(r=>r.kind==='message').length,1);
 const c2=await prepare(f);await saveVariableBaseline(f.r,await current(f),{},{},{other:1},null,'人工');await assert.rejects(()=>save(f,c2),/版本已变化/);assert.deepEqual(globalState(await f.r.list())?.variables,{other:1});
 }finally{await f.r.close();}
});
test('changed source or a new message during generation rejects the whole transaction',async()=>{
 const f=await fixture();try{const c=await prepare(f);await f.w.editMessage(f.user,'编辑');await assert.rejects(()=>save(f,c),/基线或消息范围|来源/);assert.equal((await current(f)).auxiliary,undefined);
 const c2=await prepare(f);await f.w.message(f.session.id,'并发追加');await assert.rejects(()=>save(f,c2),/消息范围/);
 }finally{await f.r.close();}
});
test('regeneration starts at original pre-reply state; continuation increments once; histories survive',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));await save(f,await prepare(f,code,'regenerate'),'regenerate','新回复');assert.equal((await current(f)).auxiliary?.local.count,1);assert.equal(globalState(await f.r.list())?.variables.total,1);
 await save(f,await prepare(f,code,'continue'),'continue','接续');assert.equal((await current(f)).auxiliary?.local.count,2);const reply=(await f.r.list()).find(r=>r.kind==='message'&&r.role==='assistant') as Message;assert.equal(reply.text,'新回复接续');assert.equal((reply.sourceData as any).replyAttempts.length,2);
 await save(f,await prepare(f,code,'regenerate'),'regenerate','重生成整段');assert.equal((await current(f)).auxiliary?.local.count,1);assert.equal(globalState(await f.r.list())?.variables.total,1);
 }finally{await f.r.close();}
});
test('global updates from another session prevent destructive regeneration rollback',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));const second=await f.w.session(f.actor.id,'另一个会话','');await f.w.message(second.id,'你好');const f2={...f,session:second};await save(f2,await prepare(f2));await assert.rejects(()=>prepare(f,code,'regenerate'),/全局变量已有其他更新/);assert.equal(globalState(await f.r.list())?.variables.total,2);
 }finally{await f.r.close();}
});
test('edit/delete/exclude/swipe changes invalidate dependencies; manual baseline recovers explicitly',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));await f.w.editMessage(f.user,'新原文');await assert.rejects(()=>prepare(f),/来源消息已编辑/);const state=(await current(f)).auxiliary!;assert.equal(validSources(state.sources,await f.r.list(),f.session.id),false);
 const g=globalState(await f.r.list());await saveVariableBaseline(f.r,await current(f),state.local,state.message,g?.variables??{},g?.revision??null,'已核对原文');await prepare(f);
 const reply=(await f.r.list()).find(r=>r.kind==='message'&&r.role==='assistant') as Message;await f.w.save({...reply,sourceData:{...reply.sourceData as any,st:{swipe_id:1}}}); // confirmations bind the current candidate; later switches require confirmation again
 await assert.rejects(()=>prepare(f),/来源消息已编辑/);const confirmed=await current(f),gg=globalState(await f.r.list());await saveVariableBaseline(f.r,confirmed,confirmed.auxiliary!.local,confirmed.auxiliary!.message,gg!.variables,gg!.revision,'确认新候选');
 await f.w.message(f.session.id,'下一轮');await save(f,await prepare(f));await f.w.save({...await f.r.list().then(rs=>rs.find(r=>r.id===reply.id)) as Message,contextExcluded:true});await assert.rejects(()=>prepare(f),/来源消息已编辑/);
 }finally{await f.r.close();}
});
test('branch inherits point state, not future state; sources remap and local writes remain isolated',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));const first=(await f.r.list()).find(r=>r.kind==='message'&&r.role==='assistant') as Message;await f.w.message(f.session.id,'第二轮');await save(f,await prepare(f));assert.equal((await current(f)).auxiliary?.local.count,2);
 const early=await branchSession(f.r,await current(f),f.user.id,'尚无快照');assert.equal(early.auxiliary,undefined);
 const branch=await branchSession(f.r,await current(f),first.id,'分支');assert.equal(branch.auxiliary?.local.count,1);assert.equal(validSources(branch.auxiliary!.sources,await f.r.list(),branch.id),true);assert.ok(branch.auxiliary!.sources.every(s=>s.id!==first.id&&s.id!==f.user.id));const b={...f,session:branch};await f.w.message(branch.id,'分支轮');await save(b,await prepare(b));assert.equal((await current(f)).auxiliary?.local.count,2);assert.equal((await current(b)).auxiliary?.local.count,2);
 }finally{await f.r.close();}
});
test('native backup, selection, sync parsing, restore remapping and ST roundtrip preserve snapshots',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));const records=await f.r.list(),snapshot=parseSnapshot(await exportSnapshot(f.r));assert.ok(selectBackup(snapshot,['settings']).snapshot.records.some(r=>r.kind==='auxiliaryState'));assert.ok(selectBackup(snapshot,['chat']).snapshot.records.some(r=>r.kind==='session'&&r.auxiliary));
 const changes=await f.r.changes(),pkg=parseSyncPackage(buildSyncPackage(await f.r.deviceId(),changes));assert.ok(pkg.changes.some(c=>c.record.kind==='auxiliaryState'));
 const receiver=new Repository(crypto.randomUUID());try{const sync=planSync(pkg,[],0);await receiver.applySyncChanges(pkg.sourceDeviceId,sync.applied,sync.result.nextCursor);assert.equal(globalState(await receiver.list())?.variables.total,1);assert.equal((await receiver.list()).find(r=>r.kind==='session')?.kind,'session');}finally{await receiver.close();}
 const restored=restoreCopies(snapshot,[]);assert.ok(restored.records.some(r=>r.kind==='auxiliaryState'&&r.archive));const rs=restored.records.find(r=>r.kind==='session') as Session;assert.equal(validSources(rs.auxiliary!.sources,restored.records,rs.id),true);assert.equal(restoreCopies(snapshot,restored.records).records.length,0);
 const roundtrip=await importChat(f.r,parseChat(exportChat(await current(f),f.actor,records.filter((r):r is Message=>r.kind==='message'))),f.actor,'导入');assert.deepEqual(roundtrip.auxiliary?.local,{count:1});assert.equal(validSources(roundtrip.auxiliary!.sources,await f.r.list(),roundtrip.id),true);
 }finally{await f.r.close();}
});
test('delete and swipe switches each block stale state; wrong-session plans cannot save replies',async()=>{
 for(const operation of ['delete','swipe'] as const){const f=await fixture();try{await save(f,await prepare(f));const user=(await f.r.list()).find(r=>r.id===f.user.id) as Message;if(operation==='delete')await f.w.deleteMessage(user);else await f.w.save({...user,sourceData:{st:{swipe_id:1}}});await assert.rejects(()=>prepare(f),/来源消息已编辑/);}finally{await f.r.close();}}
 const f=await fixture();try{const plan=await prepare(f),other=await f.w.session(f.actor.id,'其他会话','');await f.w.message(other.id,'另一条');await assert.rejects(()=>save({...f,session:other},plan),/目标不匹配/);assert.equal((await f.r.list()).filter(r=>r.kind==='message'&&r.role==='assistant').length,0);}finally{await f.r.close();}
});
test('read-only regeneration clears replaced effects and manual baseline branches at the latest point',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));await save(f,await prepare(f,'只读新模板','regenerate'),'regenerate','无写入新回复');assert.deepEqual((await current(f)).auxiliary?.local,{});assert.deepEqual(globalState(await f.r.list())?.variables,{});
 const s=await current(f),g=globalState(await f.r.list());await saveVariableBaseline(f.r,s,{manual:3},{},{},g?.revision??null,'手工基线');const last=(await f.r.list()).filter((r):r is Message=>r.kind==='message').sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)).at(-1)!;const branch=await branchSession(f.r,await current(f),last.id,'基线分支');assert.deepEqual(branch.auxiliary?.local,{manual:3});
 }finally{await f.r.close();}
});
test('malformed backup variables and unsupported writers fail before persistence',async()=>{
 const f=await fixture();try{const snapshot=await exportSnapshot(f.r);(snapshot.records.find(r=>r.kind==='session') as any).auxiliary={version:1,local:{x:Infinity},message:{},sources:[]};assert.throws(()=>parseSnapshot(snapshot),/仅支持/);assert.throws(()=>variableRuntime({}).setvar('x',1,{withMsg:{id:0}} as any),/未支持/);assert.equal((await current(f)).auxiliary,undefined);
 }finally{await f.r.close();}
});


test('manual baseline permits continuation with human state, while regenerate always rewinds to pre-turn baseline',async()=>{
 const f=await fixture();try{
  await save(f,await prepare(f));let state=await current(f),global=globalState(await f.r.list());
  await saveVariableBaseline(f.r,state,{count:10},{mood:'calm'},global!.variables,global!.revision,'人工校正');
  const preview=await prepare(f,code,'regenerate');assert.equal(preview.auxiliaryPlan?.before.local.count,undefined);await save(f,preview,'regenerate','重生成回退前轮基线');assert.equal((await current(f)).auxiliary?.local.count,1);
  state=await current(f);global=globalState(await f.r.list());await saveVariableBaseline(f.r,state,{count:20},state.auxiliary!.message,global!.variables,global!.revision,'继续前校正');await save(f,await prepare(f,code,'continue'),'continue','接续');assert.equal((await current(f)).auxiliary?.local.count,21);
 }finally{await f.r.close();}
});

test('confirmed historical baseline survives later messages, but never leaks to earlier branch points',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));const a1=(await f.r.list()).find(r=>r.kind==='message'&&r.role==='assistant') as Message;await f.w.editMessage(f.user,'已校正原文');let s=await current(f),g=globalState(await f.r.list());await saveVariableBaseline(f.r,s,{count:5},s.auxiliary!.message,g!.variables,g!.revision,'确认历史基线');await f.w.message(f.session.id,'后续消息');
  s=await current(f);const branch=await branchSession(f.r,s,a1.id,'确认点分支');assert.equal(branch.auxiliary?.local.count,5);assert.equal(validSources(branch.auxiliary!.sources,await f.r.list(),branch.id),true);
  const early=await branchSession(f.r,s,f.user.id,'更早点');assert.equal(early.auxiliary,undefined);
  const sf={...f,session:branch};await f.w.message(branch.id,'分支继续');await save(sf,await prepare(sf));assert.equal((await current(sf)).auxiliary?.local.count,6);
  // Editing again after confirmation must invalidate it, not silently clear provenance.
  const u=(await f.r.list()).find(r=>r.id===f.user.id) as Message;await f.w.editMessage(u,'再次修改');const reset=await branchSession(f.r,await current(f),a1.id,'失效点分支');assert.deepEqual(reset.auxiliary?.local,{});assert.ok((reset.sourceData as any).auxiliaryBranchRecovery);assert.equal((await current(f)).auxiliary?.local.count,5);
 }finally{await f.r.close();}
});

test('manual baseline identity survives backup, sync and ST roundtrip; empty-write continuation reanchors provenance',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));let s=await current(f),g=globalState(await f.r.list());await saveVariableBaseline(f.r,s,{count:4},s.auxiliary!.message,g!.variables,g!.revision,'持久确认');s=await current(f);
  const snapshot=parseSnapshot(await exportSnapshot(f.r)),copies=restoreCopies(snapshot,[]),restored=copies.records.find(r=>r.kind==='session') as Session;assert.equal(validSources(restored.auxiliary!.sources,copies.records,restored.id),true);assert.ok(copies.records.some(r=>r.kind==='message'&&r.auxiliaryBaseline&&r.auxiliaryBaseline.anchor.id===r.id));assert.equal(restoreCopies(snapshot,copies.records).records.length,0);
  const receiver=new Repository(crypto.randomUUID());try{const pkg=parseSyncPackage(buildSyncPackage(await f.r.deviceId(),await f.r.changes())),sync=planSync(pkg,[],0);await receiver.applySyncChanges(pkg.sourceDeviceId,sync.applied,sync.result.nextCursor);const sf={...f,r:receiver,w:new Workspace(receiver)};await save(sf,await prepare(sf,code,'continue'),'continue','同步后接续');assert.equal((await current(sf)).auxiliary?.local.count,5);}finally{await receiver.close();}
  const chat=await importChat(f.r,parseChat(exportChat(s,f.actor,(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===s.id))),f.actor,'往返');const cf={...f,session:chat};await save(cf,await prepare(cf,code,'continue'),'continue','往返后接续');assert.equal((await current(cf)).auxiliary?.local.count,5);
  await save(f,await prepare(f,'无写入接续','continue'),'continue','只读接续');assert.equal(validSources((await current(f)).auxiliary!.sources,await f.r.list(),s.id),true);await prepare(f);
 }finally{await f.r.close();}
});

test('manual history is bounded by UTF-8 bytes and count; oversized snapshots are visibly summarized',()=>{
 const entry={reason:'校正',before:{text:'文'.repeat(200000)},after:{text:'文'.repeat(200000)}};const history=boundVariableHistory(Array.from({length:70},(_,i)=>({...entry,at:String(i)})));assert.ok(history.length<=variableHistoryLimits.entries);assert.ok(new TextEncoder().encode(JSON.stringify(history)).length<=variableHistoryLimits.bytes);assert.equal((history.at(-1) as any).at,'69');
 const large=boundVariableHistory([{reason:'很大',before:{text:'文'.repeat(900000)}}]);assert.equal((large[0] as any).omittedSnapshots,true);assert.equal((large[0] as any).before,undefined);
});

test('invalidated manual-only history resets visibly even before the first assistant snapshot',async()=>{
 const f=await fixture();try{await saveVariableBaseline(f.r,f.session,{count:5},{},{},null,'开场前确认');const user=(await f.r.list()).find(r=>r.id===f.user.id) as Message;await f.w.editMessage(user,'改动后的开场');const branch=await branchSession(f.r,await current(f),user.id,'失效人工节点');assert.deepEqual(branch.auxiliary?.local,{});assert.ok((branch.sourceData as any).auxiliaryBranchRecovery);}finally{await f.r.close();}
});


test('legacy unanchored manual baselines remain recoverable, and panel confirmations reject unseen messages',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));let s=await current(f);await f.w.save({...s,auxiliary:{version:1,local:{count:8},message:{mood:'calm'},sources:[],reason:'旧版人工基线'}});await save(f,await prepare(f,code,'continue'),'continue','兼容恢复接续');assert.equal((await current(f)).auxiliary?.local.count,9);
  s=await current(f);const records=await f.r.list(),g=globalState(records),expected=records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===s.id&&!r.deletedAt&&!r.contextExcluded).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)).map(m=>({id:m.id,revision:m.revision}));await f.w.message(s.id,'别处新增');await assert.rejects(()=>saveVariableBaseline(f.r,s,{count:99},s.auxiliary!.message,g!.variables,g!.revision,'过时确认',expected),/确认期间消息已变化/);assert.equal((await current(f)).auxiliary?.local.count,9);
 }finally{await f.r.close();}
});

test('plain preset still reanchors continuation and removes replaced side effects on regeneration',async()=>{
 const f=await fixture();try{await save(f,await prepare(f));const plain=parsePreset({prompts:[{identifier:'main',content:'纯文本'},{identifier:'chatHistory',marker:true}]});
  const request=async(mode:string)=>{const rs=await f.r.list(),s=await current(f),messages=rs.filter((r):r is Message=>r.kind==='message'&&r.sessionId===s.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));return prepareContext(f.r,f.actor,s,plain,rs,mode==='regenerate'?messages.slice(0,-1):messages,undefined,mode);};
  await save(f,await request('continue'),'continue','停用模板后接续');assert.equal(validSources((await current(f)).auxiliary!.sources,await f.r.list(),f.session.id),true);await save(f,await request('regenerate'),'regenerate','不再写变量');assert.deepEqual((await current(f)).auxiliary?.local,{});assert.deepEqual(globalState(await f.r.list())?.variables,{});
 }finally{await f.r.close();}
});

test('empty auxiliary auto-rebases after message edits while non-empty variables allow one-click confirmAllRecoveryBaselines',async()=>{
 const f=await fixture();
 try{
  await save(f,await prepare(f));
  const plain=parsePreset({prompts:[{identifier:'main',content:'纯文本'},{identifier:'chatHistory',marker:true}]});
  const runPlain=async(mode='normal')=>{
   const rs=await f.r.list(),s=await current(f),messages=rs.filter((r):r is Message=>r.kind==='message'&&r.sessionId===s.id&&!r.deletedAt&&!r.contextExcluded).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));
   return prepareContext(f.r,f.actor,s,plain,rs,mode==='regenerate'?messages.slice(0,-1):messages,undefined,mode);
  };
  await save(f,await runPlain('regenerate'),'regenerate','清零变量');
  assert.deepEqual((await current(f)).auxiliary?.local,{});
  assert.deepEqual((await current(f)).auxiliary?.message,{});
  assert.ok((await current(f)).auxiliary!.sources.length>0);
  const userMsg=(await f.r.list()).find(r=>r.id===f.user.id) as Message;
  await f.w.editMessage(userMsg,'改了错别字');
  // Empty auxiliary auto-rebases on regenerate without throwing
  await save(f,await runPlain('regenerate'),'regenerate','重生成自动放行');

  // Non-empty auxiliary still requires confirmation, and confirmAllRecoveryBaselines clears stale sources even without candidateRecovery
  await save(f,await prepare(f));
  const user2=(await f.r.list()).find(r=>r.id===f.user.id) as Message;
  await f.w.editMessage(user2,'改动了剧情');
  assert.equal((await current(f)).candidateRecovery,undefined);
  await assert.rejects(()=>prepare(f),/来源消息已编辑/);
  await confirmAllRecoveryBaselines(f.r,f.session.id,'一键确认');
  await prepare(f);
 }finally{await f.r.close();}
});

test('variable mutated after regenerate target rewinds cleanly to pre-turn baseline without carrying post-turn edits',async()=>{
 const f=await fixture();
 try{
  const first=await prepare(f);
  await save(f,first);
  const reply1=(await f.r.list()).find(r=>r.kind==='message'&&r.role==='assistant') as Message;
  const s=await current(f);
  await f.w.save({...s,auxiliary:{...s.auxiliary!,local:{...s.auxiliary!.local,count:99}}});
  await confirmAllRecoveryBaselines(f.r,f.session.id,'一键确认后重Roll仍回退前轮基线',{forceAuxiliary:true});
  const regenCtx=await prepare(f,code,'regenerate');
  assert.equal(regenCtx.auxiliaryPlan?.before.local.count,undefined);
  await save(f,regenCtx,'regenerate',`重试:${reply1.id}`);
  assert.equal((await current(f)).auxiliary?.local.count,1);
 }finally{await f.r.close();}
});
