import {test} from 'node:test';import assert from 'node:assert/strict';import 'fake-indexeddb/auto';
import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';
import {prepareContext} from '../src/services/request-context';import {parsePreset} from '../src/services/preset';import {variableRuntime} from '../src/services/auxiliary/variables';
import {createGenerationCheckpoint} from '../src/services/generation-checkpoint';import {saveCheckpointReply} from '../src/services/reply-recovery';
import {replyCandidates,selectReplyCandidate,pruneOldFloorCandidates} from '../src/services/reply-candidates';import {logicalIdentity} from '../src/services/state-identity';
import {confirmAllRecoveryBaselines} from '../src/services/recovery-actions';
import {savePsychologyConfig,savePsychologyBaseline,demoPsychologyConfig} from '../src/services/psychology';
import {loadMacroState,saveStringMacroBaseline} from '../src/services/preset-macro-state';import {beginAuxiliary,chainDigestSourcesFromMessages,globalState,validSources,saveVariableBaseline} from '../src/services/auxiliary/state';
import {stateTranscript} from '../src/services/state-evidence';
import {exportSnapshot,parseSnapshot,restoreCopies} from '../src/services/snapshot';import {exportChat,parseChat,importChat} from '../src/services/st-chat';
import {branchSession} from '../src/services/branches';import type {Message,Session} from '../src/core/models';
import {createConversation} from '../src/services/memory/conversations';import {writeMemory} from '../src/services/memory/records';import {readableMemory} from '../src/services/memory/frame';
const code='{{incvar::stringCount}}';
async function fixture(psychology=false){const name=crypto.randomUUID(),r=new Repository(name),w=new Workspace(r),actor=await w.character('测试',''),session=await createConversation(r,actor.id,'测试','',{type:'main'});if(psychology)await savePsychologyConfig(r,session,{...demoPsychologyConfig(),enabled:true});await w.message(session.id,'访客归还了钥匙');return {name,r,w,actor,session};}
type Fixture=Awaited<ReturnType<typeof fixture>>;
const current=async(f:Fixture)=>(await f.r.list()).find(r=>r.id===f.session.id) as Session;
const messages=async(f:Fixture)=>(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===f.session.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));
const latest=async(f:Fixture)=>(await messages(f)).at(-1)!;
async function save(f:Fixture,text:string,mode?:'continue'|'regenerate',globalStep=1,localStep=1){const records=await f.r.list(),s=await current(f),rows=await messages(f),p=parsePreset({prompts:[{identifier:'main',content:code},{identifier:'chatHistory',marker:true}]});const c=await prepareContext(f.r,f.actor,s,p,records,mode==='regenerate'?rows.slice(0,-1):rows,undefined,mode??'normal');const target=mode==='regenerate'?rows.at(-1):undefined;const plan=c.auxiliaryPlan??beginAuxiliary(s,records,{},target);plan.after.sources=chainDigestSourcesFromMessages(stateTranscript(records,s.id).filter(m=>m.id!==target?.id));const vr=variableRuntime({local:plan.after.local,message:plan.after.message,global:plan.globalAfter});if(localStep)vr.incvar('jsonCount',localStep,{inscope:'local',outscope:'local'});if(globalStep)vr.incvar('jsonGlobal',globalStep,{inscope:'global',outscope:'global'});plan.after.local=vr.scopes.local;plan.after.message=vr.scopes.message;plan.globalAfter=vr.scopes.global;const cp=createGenerationCheckpoint(s.id,'mock',rows.at(-1),mode?rows.at(-1):undefined,mode);cp.text=text;cp.auxiliaryPlan=plan;cp.macroChanges=c.macroChanges;await saveCheckpointReply(f.w,cp,false);return latest(f);}
test('B03 A to B to A selects exact text and local/psychology snapshots without accumulating effects',async()=>{
 const f=await fixture(true);try{const a=await save(f,"A：归还了钥匙。<UpdateVariable>_.add('Elias.trust',2);//信任 | evidence:归还了钥匙</UpdateVariable>"),aid=logicalIdentity(a).candidateId,astate=(await current(f)).auxiliary;
 const b=await save(f,'B：没有更新。','regenerate'),bid=logicalIdentity(b).candidateId;assert.notEqual(aid,bid);assert.equal(replyCandidates(b,await current(f),await f.r.list()).length,2);
 await selectReplyCandidate(f.r,await current(f),b,aid);assert.equal((await latest(f)).text,a.text);assert.deepEqual((await current(f)).auxiliary,astate);assert.equal((await loadMacroState(f.r,f.session.id)).local.value.variables.stringCount,'1');
 await selectReplyCandidate(f.r,await current(f),await latest(f),bid);assert.equal((await latest(f)).text,b.text);assert.equal((await current(f)).auxiliary?.local.jsonCount,1);
 await selectReplyCandidate(f.r,await current(f),await latest(f),aid);assert.deepEqual((await current(f)).auxiliary,astate);assert.equal((await current(f)).candidateRecovery,undefined);assert.equal(globalState(await f.r.list())?.variables.jsonGlobal,1);
 const reopened=new Repository(f.name);try{assert.equal((await reopened.list()).find(r=>r.id===a.id&&r.kind==='message')?.kind,'message');assert.equal((await loadMacroState(reopened,f.session.id)).local.value.variables.stringCount,'1');}finally{await reopened.close();}
 }finally{await f.r.close();}
});
test('B03 same text candidates remain distinct; returning to exact A restores A memory visibility',async()=>{
 const f=await fixture();try{const a=await save(f,'相同正文'),aid=logicalIdentity(a).candidateId;await writeMemory(f.r,await current(f),{text:'A的事实',sourceIds:[a.id],recallMode:'verbatim',status:'committed'});
 const b=await save(f,'相同正文','regenerate');assert.notEqual(logicalIdentity(b).candidateId,aid);assert.equal(readableMemory(await f.r.list(),f.session.id).length,0);
 await selectReplyCandidate(f.r,await current(f),b,aid);assert.equal(readableMemory(await f.r.list(),f.session.id).length,1);
 }finally{await f.r.close();}
});
test('B03 switching a historical floor invalidates downstream memory, auto-follows candidate state without recovery lock, and keeps later text',async()=>{
 const f=await fixture();try{const a=await save(f,'A'),aid=logicalIdentity(a).candidateId,b=await save(f,'B','regenerate');assert.equal(b.replyCandidates?.length,1);await f.w.message(f.session.id,'后续');const later=await save(f,'未来回复');await writeMemory(f.r,await current(f),{text:'未来事实',sourceIds:[later.id],recallMode:'verbatim',status:'committed'});
 const prunedTarget=(await messages(f)).find(m=>m.id===b.id)!;assert.equal(prunedTarget.replyCandidates,undefined);assert.equal((prunedTarget.sourceData as any)?.replyAttempts,undefined);assert.equal(prunedTarget.replyIdentity?.candidateId,logicalIdentity(b).candidateId);
 const seeded:Message={...prunedTarget,replyCandidates:b.replyCandidates};await f.r.put(seeded);
 const target=(await messages(f)).find(m=>m.id===b.id)!;await selectReplyCandidate(f.r,await current(f),target,aid);const s=await current(f);assert.equal(s.candidateRecovery,undefined);assert.equal((await messages(f)).find(m=>m.id===later.id)?.text,'未来回复');assert.ok((await messages(f)).find(m=>m.id===later.id)?.replyDependencyInvalidated);assert.equal(readableMemory(await f.r.list(),s.id).length,0);
 await prepareContext(f.r,f.actor,s,parsePreset({prompts:[{identifier:'main',content:'普通'}]}),await f.r.list(),[]);
 }finally{await f.r.close();}
});
test('B03 other-session global changes are preserved and selection auto-follows without recovery lock',async()=>{
 const f=await fixture();try{const a=await save(f,'A'),aid=logicalIdentity(a).candidateId;const b=await save(f,'B','regenerate',3,0);
 const other=await f.w.session(f.actor.id,'其他',''),otherF={...f,session:other};await f.w.message(other.id,'其他');await save(otherF,'其他回复');const before=globalState(await f.r.list())!.variables;
 await selectReplyCandidate(f.r,await current(f),b,aid);assert.deepEqual(globalState(await f.r.list())!.variables,before);const s=await current(f);assert.equal(s.candidateRecovery,undefined);assert.equal(s.auxiliary?.local.jsonCount,1);
 }finally{await f.r.close();}
});
test('B03 imported ST versions without snapshots are selectable cleanly without recovery lock',async()=>{
 const f=await fixture();try{const imported=await importChat(f.r,parseChat(JSON.stringify([{user_name:'用户',character_name:'角色',chat_metadata:{}},{is_user:false,mes:'A',swipes:['A','B'],swipe_id:0}])),f.actor,'外部');const row=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.sessionId===imported.id)!;await selectReplyCandidate(f.r,imported,row,'st:1');const s=(await f.r.list()).find(r=>r.id===imported.id) as Session;assert.equal(s.candidateRecovery,undefined);assert.equal((await f.r.list()).find(r=>r.id===row.id&&r.kind==='message')?.kind,'message');
 }finally{await f.r.close();}
});
test('B03 stale source and active generation reject the entire switch; snapshots survive backup and ST remapping',async()=>{
 const f=await fixture();try{const a=await save(f,'A'),aid=logicalIdentity(a).candidateId,b=await save(f,'B','regenerate'),base=await current(f);
 await f.r.beginGeneration(base.id,'live');const before=await f.r.list();await assert.rejects(()=>selectReplyCandidate(f.r,base,b,aid),/仍在生成/);assert.deepEqual(await f.r.list(),before);await f.r.endGeneration(base.id,'live');
 const copies=restoreCopies(parseSnapshot(await exportSnapshot(f.r)),[]),copied=copies.records.find(r=>r.kind==='session') as Session,reply=copies.records.find((r):r is Message=>r.kind==='message'&&r.id!==b.id&&r.text==='B')!;assert.ok(reply.replyCandidates?.length);for(const candidate of reply.replyCandidates!)if(candidate.auxiliary)assert.equal(validSources(candidate.auxiliary.after.sources,copies.records.map(r=>r.id===reply.id?{...reply,text:candidate.text,replyIdentity:candidate.identity}:r),copied.id),true);
 const rows=await messages(f),roundtrip=await importChat(f.r,parseChat(exportChat(base,f.actor,rows)),f.actor,'往返'),imported=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.sessionId===roundtrip.id&&r.role==='assistant')!;await selectReplyCandidate(f.r,roundtrip,imported,aid);assert.equal((await f.r.list()).find((r):r is Session=>r.kind==='session'&&r.id===roundtrip.id)?.candidateRecovery,undefined);
 }finally{await f.r.close();}
});
test('B03 selected version supports continuation, regeneration and exact-point branch; stale selection cannot overwrite',async()=>{
 const f=await fixture();try{const a=await save(f,'A'),aid=logicalIdentity(a).candidateId;await save(f,'B','regenerate');await selectReplyCandidate(f.r,await current(f),await latest(f),aid);
 const selected=await latest(f),oldSession=await current(f),continued=await save(f,'+接续','continue');assert.equal(continued.text,'A+接续');assert.equal(logicalIdentity(continued).candidateId,aid);assert.equal((await loadMacroState(f.r,f.session.id)).local.value.variables.stringCount,'2');
 await assert.rejects(()=>selectReplyCandidate(f.r,oldSession,selected,logicalIdentity(a).candidateId+'unknown'),/已变化/);
 const branch=await branchSession(f.r,await current(f),continued.id,'分支');assert.equal(branch.presetMacros?.variables.stringCount,'2');assert.equal(validSources(branch.auxiliary!.sources,await f.r.list(),branch.id),true);
 await save(f,'重生成后','regenerate');assert.equal((await loadMacroState(f.r,f.session.id)).local.value.variables.stringCount,'1');
 const receiver=new Repository(crypto.randomUUID());try{const changes=await f.r.changes();await receiver.applySyncChanges(await f.r.deviceId(),changes.map(c=>({sequence:c.sequence!,record:c.record!,operation:c.operation})),changes.at(-1)!.sequence!);const replicaList=await receiver.list(),replicaSession=replicaList.find((r):r is Session=>r.kind==='session'&&r.id===f.session.id)!,replica=replicaList.find((r):r is Message=>r.kind==='message'&&r.id===a.id)!;assert.ok(replica.replyCandidates!.length>=2);assert.ok(replyCandidates(replica,replicaSession,replicaList).length>=3);}finally{await receiver.close();}
 }finally{await f.r.close();}
});
test('B03 candidate switch seamlessly clears recovery while confirmAllRecoveryBaselines stays idempotent',async()=>{
 const f=await fixture(true);try{const a=await save(f,'A'),aid=logicalIdentity(a).candidateId,b=await save(f,'B','regenerate');await f.w.message(f.session.id,'后续');const future=await save(f,'未来');await writeMemory(f.r,await current(f),{text:'后续事实',sourceIds:[future.id],status:'committed'});const prunedOld=(await messages(f)).find(m=>m.id===a.id)!;assert.equal(prunedOld.replyCandidates,undefined);const old:Message={...prunedOld,replyCandidates:b.replyCandidates};await f.r.put(old);await selectReplyCandidate(f.r,await current(f),(await messages(f)).find(m=>m.id===a.id)!,aid);
 const s=await current(f);assert.equal(s.candidateRecovery,undefined);assert.equal(readableMemory(await f.r.list(),s.id).length,0);assert.ok((await messages(f)).find(m=>m.id===future.id)?.replyDependencyInvalidated);
 await savePsychologyBaseline(f.r,s,s.auxiliary!.message.stat_data,'手动核对心理');
 const s2=await current(f);const global=globalState(await f.r.list());await saveVariableBaseline(f.r,s2,s2.auxiliary!.local,s2.auxiliary!.message,global?.variables??{},global?.revision??null,'手动核对辅助');
 const s3=await current(f);const macros=await loadMacroState(f.r,s3.id,'normal',true);await saveStringMacroBaseline(f.r,s3.id,macros,macros.local.value.variables,macros.global.value.variables,'手动核对ST宏');
 assert.equal((await current(f)).candidateRecovery,undefined);
 }finally{await f.r.close();}
});
test('selectReplyCandidate auto-adopts ST imported swipes stat_data and variables without confirmation lock',async()=>{
 const f=await fixture();try{
  const imported=await importChat(f.r,parseChat(JSON.stringify([
   {user_name:'用户',character_name:'角色',chat_metadata:{variables:{localFlag:'keep'}}},
   {is_user:false,mes:'A',swipes:['A','B'],swipe_id:0,variables:[{stat_data:{trust:50},mood:'calm'},{stat_data:{trust:70},mood:'warm'}]},
  ])),f.actor,'外部ST含stat_data');
  const row=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.sessionId===imported.id)!;
  await selectReplyCandidate(f.r,imported,row,'st:1');
  const updated=(await f.r.list()).find((r):r is Session=>r.kind==='session'&&r.id===imported.id)!;
  assert.equal(updated.candidateRecovery,undefined);
  assert.deepEqual(updated.auxiliary?.message?.stat_data,{trust:70});
  assert.equal(updated.auxiliary?.message?.mood,'warm');
  assert.equal(updated.auxiliary?.local?.localFlag,'keep');
  await confirmAllRecoveryBaselines(f.r,imported.id);
  const confirmed=(await f.r.list()).find((r):r is Session=>r.kind==='session'&&r.id===imported.id)!;
  assert.equal(confirmed.candidateRecovery,undefined);
 }finally{await f.r.close();}
});

test('selectReplyCandidate preserves baseAux when target candidate has no auxiliary snapshot and no ST variables',async()=>{
 const f=await fixture();try{
  await save(f,'A含变量');
  await f.w.message(f.session.id,'下一句');
  const plainRecords=await f.r.list(),plainSession=await current(f);
  const cpPlain=createGenerationCheckpoint(plainSession.id,'mock',plainRecords.filter((r):r is Message=>r.kind==='message').at(-1));
  cpPlain.text='B无辅助快照';
  await saveCheckpointReply(f.w,cpPlain,false);
  const latestMsg=await latest(f);
  assert.equal(latestMsg.auxiliary,undefined);
  await save(f,'C含变量','regenerate');
  const latestWithCand=await latest(f);
  const bCandidate=replyCandidates(latestWithCand,await current(f),await f.r.list()).find(c=>c.text==='B无辅助快照');
  assert.ok(bCandidate);
  await selectReplyCandidate(f.r,await current(f),latestWithCand,bCandidate.identity.candidateId);
  const s=await current(f);
  assert.equal(s.auxiliary?.local.jsonCount,1);
  assert.equal(s.candidateRecovery,undefined);
 }finally{await f.r.close();}
});

test('P1.4 replyCandidates sort stably by variant and pruneOldFloorCandidates cleans discarded candidates and multi-swipe ST arrays while preserving active state',async()=>{
 const f=await fixture(true);try{
  const a=await save(f,'候选0');
  const b=await save(f,'候选1','regenerate');
  const c=await save(f,'候选2','regenerate');
  const list0=replyCandidates(c,await current(f),await f.r.list());
  assert.deepEqual(list0.map(x=>x.identity.variant),[0,1,2]);
  assert.deepEqual(list0.map(x=>x.text),['候选0','候选1','候选2']);
  // Cyclic switch 2 -> 0 -> 1 -> 2 must keep stable candidate ordering at all times.
  await selectReplyCandidate(f.r,await current(f),await latest(f),list0[0].identity.candidateId);
  const after0=await latest(f);
  assert.equal(after0.text,'候选0');
  assert.deepEqual(replyCandidates(after0,await current(f),await f.r.list()).map(x=>x.identity.variant),[0,1,2]);
  await selectReplyCandidate(f.r,await current(f),after0,list0[1].identity.candidateId);
  const after1=await latest(f);
  assert.equal(after1.text,'候选1');
  assert.deepEqual(replyCandidates(after1,await current(f),await f.r.list()).map(x=>x.identity.variant),[0,1,2]);
  await selectReplyCandidate(f.r,await current(f),after1,list0[2].identity.candidateId);
  assert.equal((await latest(f)).text,'候选2');

  // New floor automatically prunes old floor candidates, preserving identity and snapshot.
  await f.w.message(f.session.id,'继续下一轮');
  const floor2=await save(f,'第二楼正文');
  assert.equal(floor2.text,'第二楼正文');
  const floor1After=(await messages(f)).find(m=>m.id===a.id)!;
  assert.equal(floor1After.text,'候选2');
  assert.equal(floor1After.replyCandidates,undefined);
  assert.equal((floor1After.sourceData as any)?.replyAttempts,undefined);
  assert.equal(floor1After.replyIdentity?.candidateId,list0[2].identity.candidateId);

  // Direct pruneOldFloorCandidates collapses ST swipes & variables to the active swipe only.
  const imported=await importChat(f.r,parseChat(JSON.stringify([
   {user_name:'用户',character_name:'角色',chat_metadata:{}},
   {is_user:false,mes:'ST1',swipes:['ST0','ST1','ST2'],swipe_id:1,variables:[{v:0},{v:1},{v:2}]},
  ])),f.actor,'ST清理测试');
  const stRecs=await f.r.list();
  const stMsg=stRecs.find((r):r is Message=>r.kind==='message'&&r.sessionId===imported.id&&r.role==='assistant')!;
  const pruned=pruneOldFloorCandidates(stRecs,imported.id);
  assert.equal(pruned.length,1);
  assert.equal(pruned[0].id,stMsg.id);
  assert.equal(pruned[0].replyIdentity?.candidateId,'st:1');
  const prunedSt=(pruned[0].sourceData as any).st;
  assert.deepEqual(prunedSt.swipes,['ST1']);
  assert.equal(prunedSt.swipe_id,0);
  assert.deepEqual(prunedSt.variables,[{v:1}]);
  // Critical P0-1 check: replyCandidates() after pruning must NOT synthesize a ghost st:0!
  const candsAfterPrune=replyCandidates(pruned[0],imported,[imported,pruned[0]]);
  assert.equal(candsAfterPrune.length,1);
  assert.equal(candsAfterPrune[0].identity.candidateId,'st:1');
  assert.equal(candsAfterPrune[0].text,'ST1');

  // P0-1 path 2: sparse st.variables where active swipe_id=1 has undefined variable must delete nextSt.variables
  const importedSparse=await importChat(f.r,parseChat(JSON.stringify([
   {user_name:'用户',character_name:'角色',chat_metadata:{}},
   {is_user:false,mes:'ST1稀疏',swipes:['ST0','ST1'],swipe_id:1,variables:[{stat_data:{trust:99}}]},
  ])),f.actor,'稀疏变量清理测试');
  const sparseRecs=await f.r.list();
  const prunedSparse=pruneOldFloorCandidates(sparseRecs,importedSparse.id);
  assert.equal(prunedSparse.length,1);
  assert.equal('variables' in (prunedSparse[0].sourceData as any).st,false);

  // P0-1 path 3: unmaterialized ST swipe pinned by a theatre snapshot is materialized before swipes trim
  const importedPinned=await importChat(f.r,parseChat(JSON.stringify([
   {user_name:'用户',character_name:'角色',chat_metadata:{}},
   {is_user:false,mes:'ST1当前',swipes:['ST0被锚定','ST1当前'],swipe_id:1},
  ])),f.actor,'未物化锚定测试');
  const pinRecs=await f.r.list();
  const pinSess=pinRecs.find((r):r is Session=>r.kind==='session'&&r.id===importedPinned.id)!;
  const pinMsg=pinRecs.find((r):r is Message=>r.kind==='message'&&r.sessionId===importedPinned.id&&r.role==='assistant')!;
  const st0Cand=replyCandidates(pinMsg,pinSess,pinRecs).find(c=>c.identity.candidateId==='st:0')!;
  assert.equal(pinMsg.replyCandidates,undefined);
  const syntheticTheatre:Session={
   ...pinSess,
   id:'theatre-pin-'+crypto.randomUUID(),
   conversationType:'theatre',
   memoryReadMode:'snapshot',
   mainlineEpoch:undefined,
   memorySnapshot:{
    version:2,
    state:'ready',
    capturedAt:Date.now(),
    base:{
     sessionId:pinSess.id,
     sessionRevision:pinSess.revision,
     atMessageId:pinMsg.id,
     storySequence:1,
     candidateId:st0Cand.identity.candidateId,
     contentVersion:st0Cand.contentVersion,
    },
    memories:[],
   },
  };
  const pinPruned=pruneOldFloorCandidates([...pinRecs,syntheticTheatre],importedPinned.id);
  assert.equal(pinPruned.length,1);
  assert.ok(pinPruned[0].replyCandidates?.some(c=>c.identity.candidateId==='st:0'&&c.text==='ST0被锚定'));
  assert.deepEqual((pinPruned[0].sourceData as any).st.swipes,['ST1当前']);
  assert.equal((pinPruned[0].sourceData as any).st.swipe_id,0);
  const postPinChoices=replyCandidates(pinPruned[0],pinSess,[pinSess,pinPruned[0],syntheticTheatre]);
  assert.deepEqual(postPinChoices.map(c=>c.identity.candidateId),['st:0','st:1']);

  // P2-2 carry-over: manually editing active text on an already-pruned single-swipe ST floor must NOT synthesize ghost st:0
  const editedSingleSwipe:Message={...pruned[0],text:'手工微调后的ST1正文'};
  const choicesAfterEdit=replyCandidates(editedSingleSwipe,imported,[imported,editedSingleSwipe]);
  assert.equal(choicesAfterEdit.length,1);
  assert.equal(choicesAfterEdit[0].identity.candidateId,'st:1');
  assert.equal(choicesAfterEdit[0].text,'手工微调后的ST1正文');
 }finally{await f.r.close();}
});
