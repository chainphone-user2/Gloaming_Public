import {test} from 'node:test';import assert from 'node:assert/strict';import 'fake-indexeddb/auto';
import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';
import {loadMacroState,saveStringMacroBaseline} from '../src/services/preset-macro-state';
import {saveCheckpointReply} from '../src/services/reply-recovery';import {createGenerationCheckpoint} from '../src/services/generation-checkpoint';
import {prepareContext} from '../src/services/request-context';import {parsePreset} from '../src/services/preset';
import {exportSnapshot,parseSnapshot,restoreCopies} from '../src/services/snapshot';import {selectBackup} from '../src/services/backup-selection';
import {branchSession} from '../src/services/branches';import {beginAuxiliary,chainDigestSourcesFromMessages,validSources} from '../src/services/auxiliary/state';
import {stateTranscript} from '../src/services/state-evidence';
import {exportChat,parseChat,importChat} from '../src/services/st-chat';
import type {Session,Message} from '../src/core/models';
const code='{{incvar::count}}|{{incglobalvar::shared}}';
async function fixture(){const name=crypto.randomUUID(),r=new Repository(name),w=new Workspace(r),actor=await w.character('测试',''),session=await w.session(actor.id,'测试','');await w.message(session.id,'开始');return {r,w,actor,session,name};}
type Fixture=Awaited<ReturnType<typeof fixture>>;
const fresh=async(f:Fixture)=>(await f.r.list()).find(r=>r.id===f.session.id) as Session;
async function prepare(f:Fixture,mode='normal',text=code){const records=await f.r.list(),session=await fresh(f),messages=records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===session.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));return prepareContext(f.r,f.actor,session,parsePreset({prompts:[{identifier:'main',content:text},{identifier:'chatHistory',marker:true}]}),records,(mode==='regenerate'?messages.slice(0,-1):messages).map(m=>({id:m.id,role:m.role,text:m.text})),undefined,mode);}
async function save(f:Fixture,mode?:'regenerate'|'continue',text=code){const context=await prepare(f,mode??'normal',text),rows=(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===f.session.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)),target=mode?rows.at(-1):undefined,checkpoint=createGenerationCheckpoint(f.session.id,'mock',rows.at(-1),target,mode);checkpoint.text='回复';checkpoint.macroChanges=context.macroChanges;await saveCheckpointReply(f.w,checkpoint,false);return checkpoint;}
test('B02 legacy export is read-only, native reply migrates string values atomically, reopen/backup/sync retain them',async()=>{
 const f=await fixture();try{const values={spaced:' false ',off:'off',zero:'0',array:'[1,2]',quoted:'"<&'};
 await f.r.setSetting('presetMacroLocal:'+f.session.id,{variables:values,applied:[]});await f.r.setSetting('presetMacroGlobal',{variables:{old:'global'},applied:[]});
 const before=await f.r.list(),changes=await f.r.changes(),snapshot=await exportSnapshot(f.r);assert.deepEqual(await f.r.list(),before);assert.deepEqual(await f.r.changes(),changes);assert.deepEqual((snapshot.records.find(r=>r.id===f.session.id) as Session).presetMacros?.variables,values);
 const preview=await prepare(f);assert.equal(preview.macroChanges?.nextLocal.count,'1');assert.deepEqual(await f.r.list(),before);
 const checkpoint=await save(f);assert.deepEqual((await loadMacroState(f.r,f.session.id)).local.value.variables,{...values,count:'1'});await saveCheckpointReply(f.w,checkpoint,false);
 assert.equal((await f.r.list()).filter(r=>r.kind==='message'&&r.role==='assistant').length,1);
 const backup=parseSnapshot(await exportSnapshot(f.r)),chat=selectBackup(backup,['chat']).snapshot;assert.ok(chat.records.some(r=>r.kind==='auxiliaryState'&&r.presetMacros));
 const copies=restoreCopies(backup,[]),copy=copies.records.find(r=>r.kind==='session') as Session;assert.deepEqual(copy.presetMacros?.variables,{...values,count:'1'});assert.equal(validSources(copy.presetMacros!.sources!,copies.records,copy.id),true);assert.ok(copies.records.some(r=>r.kind==='auxiliaryState'&&r.archive&&r.presetMacros));
 const receiver=new Repository(crypto.randomUUID());try{const all=await f.r.changes();await receiver.applySyncChanges(await f.r.deviceId(),all.map(c=>({sequence:c.sequence!,record:c.record!,operation:c.operation})),all.at(-1)!.sequence!);assert.deepEqual((await loadMacroState(receiver,f.session.id)).local.value.variables,{...values,count:'1'});}finally{await receiver.close();}
 const db=new Repository(f.name);
 assert.deepEqual((await loadMacroState(db,f.session.id)).local.value.variables,{...values,count:'1'});await db.close();
 }finally{await f.r.close();}
});
test('B02 legacy meta conflict or source edit rolls back reply, variables and sync changes together',async()=>{
 const f=await fixture();try{const context=await prepare(f),m=(await f.r.list()).find((r):r is Message=>r.kind==='message')!,cp=createGenerationCheckpoint(f.session.id,'mock',m);cp.text='不能保存';cp.macroChanges=context.macroChanges;
 await f.r.setSetting('presetMacroGlobal',{variables:{external:'new'},applied:[]});const before=await f.r.list(),changes=await f.r.changes();await assert.rejects(()=>saveCheckpointReply(f.w,cp,false),/旧状态已变化/);assert.deepEqual(await f.r.list(),before);assert.deepEqual(await f.r.changes(),changes);
 }finally{await f.r.close();}
});
test('B02 historical branch inherits local node, regeneration does not accumulate, global concurrent change blocks rewind',async()=>{
 const f=await fixture();try{await save(f);const first=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.role==='assistant')!;await save(f);assert.equal((await loadMacroState(f.r,f.session.id)).local.value.variables.count,'2');
 const branch=await branchSession(f.r,await fresh(f),first.id,'历史');assert.equal((await loadMacroState(f.r,branch.id)).local.value.variables.count,'1');assert.equal((await loadMacroState(f.r,branch.id)).global.value.variables.shared,'2');
 await save(f,'regenerate');assert.equal((await loadMacroState(f.r,f.session.id)).local.value.variables.count,'2');
 const other=await f.w.session(f.actor.id,'其他',''),otherF={...f,session:other};await f.w.message(other.id,'其他会话');await save(otherF);await assert.rejects(()=>prepare(f,'regenerate'),/全局宏.*变化/);assert.equal((await loadMacroState(f.r,f.session.id)).global.value.variables.shared,'3');
 }finally{await f.r.close();}
});
test('B02 disabled macros remove replaced effects; missing old-node snapshot requires explicit manual recovery',async()=>{
 const f=await fixture();try{await save(f);await save(f,'regenerate','纯文本');assert.deepEqual((await loadMacroState(f.r,f.session.id)).local.value.variables,{});
 const current=await fresh(f),messages=(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===current.id);const state=await loadMacroState(f.r,current.id);await saveStringMacroBaseline(f.r,current.id,state,{manual:'5'},state.global.value.variables,'确认宏状态');
 const after=await fresh(f),branch=await branchSession(f.r,after,messages.find(m=>m.role==='user')!.id,'早期');await assert.rejects(()=>loadMacroState(f.r,branch.id),/待恢复/);
 const recover=await loadMacroState(f.r,branch.id,'normal',true);await saveStringMacroBaseline(f.r,branch.id,recover,{manual:'0'},recover.global.value.variables,'恢复早期空基线');assert.equal((await loadMacroState(f.r,branch.id)).local.value.variables.manual,'0');
 }finally{await f.r.close();}
});
test('B02 macro and auxiliary domains compose on the same global record without clobbering',async()=>{
 const f=await fixture();try{const records=await f.r.list(),session=await fresh(f),p=parsePreset({prompts:[{identifier:'main',content:'{{incglobalvar::stringCount}}'},{identifier:'chatHistory',marker:true}]});
 const context=await prepareContext(f.r,f.actor,session,p,records,[],undefined,'normal');const plan=beginAuxiliary(session,records,{});plan.after.sources=chainDigestSourcesFromMessages(stateTranscript(records,session.id));plan.globalAfter.jsonCount=1;const cp=createGenerationCheckpoint(session.id,'mock');cp.text='回复';cp.macroChanges=context.macroChanges;cp.auxiliaryPlan=plan;await saveCheckpointReply(f.w,cp,false);
 const global=(await f.r.list()).find(r=>r.kind==='auxiliaryState'&&!r.archive)!;assert.equal(global.kind==='auxiliaryState'&&global.variables.jsonCount,1);assert.equal((await loadMacroState(f.r,session.id)).global.value.variables.stringCount,'1');
 }finally{await f.r.close();}
});
test('B02 earlier source edits during generation reject all writes; ST roundtrip preserves local macro provenance',async()=>{
 const f=await fixture();try{await save(f);await f.w.message(f.session.id,'第二次');const context=await prepare(f),messages=(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===f.session.id).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));
 const cp=createGenerationCheckpoint(f.session.id,'mock',messages.at(-1));cp.text='草稿';cp.macroChanges=context.macroChanges;
 await f.w.editMessage(messages[0],'修改了第一楼');const before=await f.r.list(),changes=await f.r.changes();await assert.rejects(()=>saveCheckpointReply(f.w,cp,false),/来源消息.*变化/);assert.deepEqual(await f.r.list(),before);assert.deepEqual(await f.r.changes(),changes);
 const manual=await loadMacroState(f.r,f.session.id,'normal',true);await saveStringMacroBaseline(f.r,f.session.id,manual,{confirmed:'true'},manual.global.value.variables,'核对编辑后的状态');
 const current=await fresh(f),rows=(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===current.id),imported=await importChat(f.r,parseChat(exportChat(current,f.actor,rows)),f.actor,'副本');
 assert.equal((await loadMacroState(f.r,imported.id)).local.value.variables.confirmed,'true');assert.equal(validSources(imported.presetMacros!.sources!,await f.r.list(),imported.id),true);
 }finally{await f.r.close();}
});
test('B02 manual baseline survives continuation while regeneration rewinds to the pre-turn baseline',async()=>{
 const f=await fixture();try{await save(f);let state=await loadMacroState(f.r,f.session.id);
 await saveStringMacroBaseline(f.r,f.session.id,state,{count:'5'},state.global.value.variables,'确认当前整楼为5');
 await save(f,'regenerate');assert.equal((await loadMacroState(f.r,f.session.id)).local.value.variables.count,'1');
 state=await loadMacroState(f.r,f.session.id);
 await saveStringMacroBaseline(f.r,f.session.id,state,{count:'5'},state.global.value.variables,'再确认为5');
 await save(f,'continue');assert.equal((await loadMacroState(f.r,f.session.id)).local.value.variables.count,'6');
 }finally{await f.r.close();}
});
test('empty local macro state auto-clears stale sources after message edits while non-empty variables still require baseline check',async()=>{
 const f=await fixture();try{
  await save(f,undefined,'纯文本无宏');
  const first=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.sessionId===f.session.id&&r.role==='user')!;
  await f.w.editMessage(first,'编辑了消息');
  const healed=await loadMacroState(f.r,f.session.id);
  assert.deepEqual(healed.local.value.variables,{});
  assert.equal(healed.local.value.sources,undefined);
  await save(f);
  const edited=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.sessionId===f.session.id&&r.role==='user')!;
  await f.w.editMessage(edited,'再次编辑触发非空宏基线保护');
  await assert.rejects(()=>loadMacroState(f.r,f.session.id),/预设宏来源消息已变化/);
 }finally{await f.r.close();}
});
