import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {stamp,type Message,type Session,type Summary} from '../src/core/models';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {anchorSourceOf,chainDigestSourcesFromMessages,globalState,globalVariableId,sourceMatches,sourceOf,validateAuxiliaryRecord,validSources} from '../src/services/auxiliary/state';
import {createSummary,sceneValid,sourceRefOf,sourcesValid} from '../src/services/continuity';
import {historyEntryValid,historySummaryRecords} from '../src/services/history-book';
import {readableEpisodes} from '../src/services/memory/episodes';
import {replyCandidates,selectReplyCandidate} from '../src/services/reply-candidates';
import {loadMacroState,macroWrites} from '../src/services/preset-macro-state';
import {isChainDigestSource,logicalIdentity} from '../src/services/state-identity';
import {compactRecordSources,ensureStorageCompacted,STORAGE_COMPACTION_VERSION} from '../src/services/storage-compaction';
import {exportChat,importChat,parseChat} from '../src/services/st-chat';
import {exportSnapshot,parseSnapshot,restoreCopies,type Snapshot} from '../src/services/snapshot';
import {summaryValid} from '../src/services/summary-valid';
import {buildSyncPackage,parseSyncPackage,planSync} from '../src/services/sync';
import {validateMemoryRecord} from '../src/services/memory/validation';
import {createConversation} from '../src/services/memory/conversations';
import {writeMemory} from '../src/services/memory/records';
import {memoryGraph,messageSources,readableMemory} from '../src/services/memory/frame';

test('sourceOf omits redundant full text while sourceMatches enforces contentVersion and legacy fallback',()=>{
 const m:Message={...stamp('message'),kind:'message',sessionId:'s1',role:'assistant',text:'一段很长的正文内容'.repeat(200)};
 const compact=sourceOf(m);
 assert.equal(compact.text,'');
 assert.ok(compact.contentVersion?.startsWith('sha256:'));
 assert.equal(sourceMatches(compact,m),true);
 assert.equal(sourceMatches(compact,{...m,text:'被篡改的正文'}),false);
 assert.equal(sourceMatches(compact,{...m,replyIdentity:{version:1,candidateId:'other',variant:0}}),false);
 const anchor=anchorSourceOf(m);
 assert.equal(anchor.text,m.text);
 assert.equal(sourceMatches(anchor,m),true);
 const legacy={id:m.id,text:m.text,variant:0};
 assert.equal(sourceMatches(legacy,m),true);
 assert.equal(sourceMatches(legacy,{...m,text:'被篡改的正文'}),false);
});

test('compactRecordSources losslessly shrinks bloated message/session snapshots and ST export while keeping validation intact',async()=>{
 const r=new Repository('compact-unit-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('角色','设定');
  const session=await w.session(actor.id,'测试对话','');
  const bigText='这是一些很长的剧情正文。'.repeat(400);
  const m1=await w.message(session.id,bigText,'user');
  const m2=await w.message(session.id,'最新回复正文','assistant');
  const candIdentity={version:1 as const,candidateId:'cand-1',variant:0};
  const m2WithCand:Message={...m2,replyIdentity:candIdentity};
  const bloatedSources=[
   {id:m1.id,text:m1.text,variant:0,...logicalIdentity(m1)},
   {id:m2.id,text:m2.text,variant:0,...logicalIdentity(m2WithCand)},
  ];
  const auxState={version:1 as const,local:{a:1},message:{},sources:bloatedSources};
  const macroState={variables:{k:'v'},applied:['g1'],sources:bloatedSources};
  const auxMsg={version:1 as const,generationId:'g1',before:auxState,after:auxState,globalBefore:{},globalAfter:{}};
  const macroReply={version:1 as const,generationId:'g1',before:macroState,after:macroState,globalBefore:{variables:{},applied:[]},globalAfter:{variables:{},applied:[]}};
  const bloatedMsg:Message={
   ...m2WithCand,
   auxiliary:auxMsg,
   presetMacroReply:macroReply,
   replyCandidates:[
    {version:1,identity:candIdentity,speakerIdentityVersion:1,contentVersion:logicalIdentity(m2WithCand).contentVersion,text:m2.text,capturedAt:m2.updatedAt,availability:'complete',auxiliary:auxMsg,presetMacroReply:macroReply},
   ],
   sourceData:{
    replyAttempts:[
     {text:'旧版本文本',revision:'r0',mode:'regenerate',at:m2.updatedAt,replyIdentity:candIdentity,auxiliary:auxMsg,presetMacroReply:macroReply},
    ],
   },
  };
  const beforeBytes=JSON.stringify(bloatedMsg).length;
  const {record:compacted,changed}=compactRecordSources(bloatedMsg);
  const afterBytes=JSON.stringify(compacted).length;
  assert.equal(changed,true);
  assert.ok(afterBytes<beforeBytes*0.25,`expected >75% reduction, got ${beforeBytes} -> ${afterBytes}`);
  assert.equal(compacted.text,m2.text);
  // Active duplicate in replyCandidates is stripped in storage/compaction, then synthesized cleanly on read
  assert.equal(compacted.replyCandidates,undefined);
  assert.equal(compacted.presetMacroReply?.after.applied.length,0);
  const resolvedCands=replyCandidates(compacted,session,[m1,compacted]);
  assert.equal(resolvedCands.length,1);
  assert.equal(resolvedCands[0].text,m2.text);
  assert.equal((compacted.sourceData as any).replyAttempts[0].text,'旧版本文本');
  assert.equal((compacted.sourceData as any).replyAttempts[0].auxiliary,undefined);
  validateAuxiliaryRecord(compacted);
  validateMemoryRecord(compacted);
  assert.equal(validSources(compacted.auxiliary!.after.sources,[m1,compacted],session.id),true);
  // Idempotent on second pass
  assert.equal(compactRecordSources(compacted).changed,false);
  // ST export automatically compacts bloated input
  const exported=exportChat(session,actor,[m1,bloatedMsg],true);
  assert.ok(exported.length<beforeBytes*0.6,'ST export must strip bloated VariableSource text copies');
  const imported=await importChat(r,parseChat(exported),actor,'重导入');
  assert.equal(imported.kind,'session');
 }finally{
  await r.close();
 }
});

test('ensureStorageCompacted compacts active, soft-deleted tombstones, sourceData.st, changes store, and cloud conflicts in-place without changing revisions',async()=>{
 const r=new Repository('compact-db-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('角色','设定');
  const session=await w.session(actor.id,'测试','');
  const bigText='冗余聊天历史文本'.repeat(500);
  const m1=await w.message(session.id,bigText,'user');
  const bloatedSources=[{id:m1.id,text:m1.text,variant:0,...logicalIdentity(m1)}];
  const auxMsg={version:1 as const,generationId:'g',before:{version:1 as const,local:{},message:{},sources:bloatedSources},after:{version:1 as const,local:{},message:{},sources:bloatedSources},globalBefore:{},globalAfter:{}};
  const savedSession=await w.save({
   ...session,
   auxiliary:{version:1,local:{x:1},message:{},sources:bloatedSources},
  } as Session);
  const activeWithSt=await w.message(session.id,'带ST镜像的活跃消息','assistant');
  const savedActiveWithSt=await w.save({
   ...activeWithSt,
   auxiliary:auxMsg,
   sourceData:{
    st:{mes:activeWithSt.text,extra:{narrative_workbench:{id:activeWithSt.id,auxiliary:auxMsg,replyCandidates:[{text:'dup'}]}}},
   },
  });
  const deletedMsg=await w.message(session.id,'将被删消息','assistant');
  const savedDeleted=await w.save({
   ...deletedMsg,
   deletedAt:new Date().toISOString(),
   auxiliary:auxMsg,
   sourceData:{st:{mes:'将被删消息',extra:{narrative_workbench:{auxiliary:auxMsg}}}},
  });
  await r.setSetting('cloudSyncConflicts:https://example.test',[{at:new Date().toISOString(),entityId:savedSession.id,kind:'session',winner:'local',localRecord:savedSession,remoteRecord:savedSession}],false,true);

  const firstRun=await ensureStorageCompacted(r);
  assert.equal(firstRun.ran,true);
  assert.equal(firstRun.compactedRecords,3);
  assert.equal(firstRun.compactedConflicts,1);
  assert.ok(firstRun.compactedChanges>=3,'expected changes store records to be compacted in-place');
  assert.ok(firstRun.savedBytes>10000);

  const after=await r.list();
  const sAfter=after.find(x=>x.id===savedSession.id) as Session;
  const aAfter=after.find(x=>x.id===savedActiveWithSt.id) as Message;
  const dAfter=after.find(x=>x.id===savedDeleted.id) as Message;
  // Revisions preserved (no spurious cloud sync conflicts)
  assert.equal(sAfter.revision,savedSession.revision);
  assert.equal(aAfter.revision,savedActiveWithSt.revision);
  assert.equal(dAfter.revision,savedDeleted.revision);
  assert.equal(sAfter.auxiliary!.sources[0].text,'');
  assert.equal(aAfter.auxiliary!.after.sources[0].text,'');
  assert.equal((aAfter.sourceData as any)?.st?.extra?.narrative_workbench?.auxiliary,undefined);
  assert.equal((aAfter.sourceData as any)?.st?.extra?.narrative_workbench?.replyCandidates,undefined);
  // Soft-deleted tombstone strips dead body/state/sourceData while keeping tombstone identity and revision
  assert.equal(dAfter.text,'');
  assert.equal(dAfter.deletedAt,savedDeleted.deletedAt);
  assert.equal(dAfter.auxiliary,undefined);
  assert.equal(dAfter.sourceData,undefined);
  assert.equal(sAfter.auxiliary!.sources.length,1);
  assert.equal(isChainDigestSource(sAfter.auxiliary!.sources[0]),true);
  assert.equal(validSources(sAfter.auxiliary!.sources,after,session.id),true);

  // Changes store has no remaining bloated sources[].text
  const changesAfter=await r.changes();
  const sessionChange=changesAfter.filter(c=>c.record?.id===savedSession.id&&c.record.kind==='session').at(-1);
  assert.equal((sessionChange?.record as Session|undefined)?.auxiliary?.sources[0].text,'');
  const deletedChange=changesAfter.filter(c=>c.record?.id===savedDeleted.id&&c.record.kind==='message').at(-1);
  assert.equal((deletedChange?.record as Message|undefined)?.auxiliary,undefined);

  // Second run is a no-op
  const secondRun=await ensureStorageCompacted(r);
  assert.equal(secondRun.ran,false);
 }finally{
  await r.close();
 }
});

test('pruneChangesForCloudMode trims old changes, short-circuits idempotently, preserves monotonic syncSequence, and streams storageStats',async()=>{
 const r=new Repository('prune-cloud-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('角色','');
  const session=await w.session(actor.id,'会话','');
  for(let i=0;i<30;i++){
   await w.message(session.id,'消息 '+i,'user');
  }
  const beforeSeq=await r.currentSyncSequence();
  const beforeChanges=(await r.changes()).length;
  assert.ok(beforeChanges>=32);
  const removed=await r.pruneChangesForCloudMode(10);
  assert.ok(removed>=20);
  // Second consecutive call without new writes short-circuits immediately
  const secondRemoved=await r.pruneChangesForCloudMode(10);
  assert.equal(secondRemoved,0);
  const afterChanges=(await r.changes()).length;
  assert.ok(afterChanges<=10);
  assert.equal(await r.currentSyncSequence(),beforeSeq);
  assert.equal(await r.prunedThroughSequence(),beforeSeq-10);
  // Subsequent write strictly continues sequence > beforeSeq
  await w.message(session.id,'新消息','user');
  assert.equal(await r.currentSyncSequence(),beforeSeq+1);
  // storageStats returns valid streaming metrics
  const stats=await r.storageStats();
  assert.ok(stats.recordsCount>=33);
  assert.ok(stats.recordsBytes>0);
  assert.ok(stats.changesCount<=11);
  assert.ok(stats.changesBytes>0);
 }finally{
  await r.close();
 }
});

test('P0-1 regression: theatre session with pinned retained candidate passes memorySnapshot validation and memoryGraph lookup',async()=>{
 const r=new Repository('theatre-pinned-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('角色','设定');
  const main=await createConversation(r,actor.id,'主线','',{type:'main'});
  const candA={version:1 as const,candidateId:'cand-a',variant:0};
  const candB={version:1 as const,candidateId:'cand-b',variant:1};
  const rawMsg=await w.message(main.id,'初版灯塔约定','assistant');
  const msgA:Message={...rawMsg,replyIdentity:candA};
  const msgB:Message={...rawMsg,text:'改写后的第二候选',replyIdentity:candB};
  const savedA=await w.save({
   ...msgA,
   replyCandidates:[
    {version:1,identity:candA,speakerIdentityVersion:1,contentVersion:logicalIdentity(msgA).contentVersion,text:msgA.text,capturedAt:rawMsg.updatedAt,availability:'complete'},
    {version:1,identity:candB,speakerIdentityVersion:1,contentVersion:logicalIdentity(msgB).contentVersion,text:msgB.text,capturedAt:rawMsg.updatedAt,availability:'complete'},
   ],
  });
  const memId=await writeMemory(r,main,{text:'记住初版灯塔约定',sourceIds:[savedA.id],status:'committed',recallMode:'summary'});
  const theatre=await createConversation(r,actor.id,'小剧场','',{type:'theatre',baseSessionId:main.id});
  assert.equal(theatre.memorySnapshot?.state,'ready');
  assert.deepEqual(readableMemory(await r.list(),theatre.id).map(m=>m.id),[memId]);

  // Switch active candidate in main session to cand-b while keeping cand-a retained in replyCandidates
  await w.save({...savedA,text:msgB.text,replyIdentity:candB});

  // Updating theatre.memorySnapshot triggers validateMemoryChanges snapshot check; pinnedRecords MUST resolve cand-a
  const updatedTheatre=await w.save({
   ...theatre,
   memorySnapshot:{...theatre.memorySnapshot!,capturedAt:theatre.memorySnapshot!.capturedAt+1},
  });
  assert.equal(updatedTheatre.memorySnapshot?.state,'ready');
  const allAfter=await r.list();
  assert.deepEqual(readableMemory(allAfter,updatedTheatre.id).map(m=>m.id),[memId]);
  // Direct memoryGraph(records, readerId) also honors pinnedRecords
  const graph=memoryGraph(allAfter,updatedTheatre.id);
  assert.equal(graph.messages.find(s=>s.id===savedA.id)?.candidateId,'cand-a');
 }finally{
  await r.close();
 }
});

test('P1-1 regression: restoring legacy uncompacted snapshot into compacted DB deduplicates without duplicate copies',async()=>{
 const r=new Repository('legacy-restore-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('角色','设定');
  const session=await w.session(actor.id,'测试对话','');
  const m1=await w.message(session.id,'一段原始正文内容'.repeat(80),'user');
  const bloatedSources=[{id:m1.id,text:m1.text,variant:0,...logicalIdentity(m1)}];
  await w.save({
   ...session,
   auxiliary:{version:1,local:{score:10},message:{},sources:bloatedSources},
  } as Session);

  // Build a legacy uncompacted snapshot (as exported before v1/v2 compaction)
  const rawRecords=await r.list();
  const legacySnapshot:Snapshot={
   format:'narrative-workbench-snapshot',
   version:1,
   records:structuredClone(rawRecords),
   history:[],
  };
  // Verify the legacy snapshot actually still contains full text in sources[]
  const legacySession=legacySnapshot.records.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;
  assert.equal(legacySession.auxiliary!.sources[0].text,m1.text);

  // Now compact the live DB
  await ensureStorageCompacted(r);
  const compactedCurrent=await r.list();
  const liveSession=compactedCurrent.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;
  assert.equal(liveSession.auxiliary!.sources[0].text,'');

  // 1) Through parseSnapshot + restoreCopies -> zero duplicate copies
  const parsed=parseSnapshot(structuredClone(legacySnapshot));
  const parsedSession=parsed.records.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;
  assert.equal(parsedSession.auxiliary!.sources[0].text,'');
  const restoredViaParse=restoreCopies(parsed,compactedCurrent);
  assert.equal(restoredViaParse.records.length,0);
  assert.equal(restoredViaParse.identical,compactedCurrent.filter(x=>!x.deletedAt).length);

  // 2) Even direct restoreCopies(legacySnapshot, compactedCurrent) -> zero duplicate copies
  const restoredDirect=restoreCopies(legacySnapshot,compactedCurrent);
  assert.equal(restoredDirect.records.length,0);
  assert.equal(restoredDirect.identical,compactedCurrent.filter(x=>!x.deletedAt).length);

  // 3) Exported snapshot is already compacted
  const exported=await exportSnapshot(r);
  const expSession=exported.records.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;
  assert.equal(expSession.auxiliary!.sources[0].text,'');
  assert.equal(isChainDigestSource(expSession.auxiliary!.sources[0]),true);
 }finally{
  await r.close();
 }
});

test('v3 O(1) chain digest catches edits/deletes/candidate switches and survives ID remapping on restore and import',async()=>{
 const r=new Repository('v3-chain-digest-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('林深','角色');
  const session=await w.session(actor.id,'长对话','');
  const msgs:Message[]=[];
  for(let i=0;i<20;i++){
   msgs.push(await w.message(session.id,`第${i+1}楼剧情内容。`.repeat(15),i%2===0?'user':'assistant'));
  }
  const digestSources=chainDigestSourcesFromMessages(msgs);
  assert.equal(digestSources.length,1);
  assert.equal(isChainDigestSource(digestSources[0]),true);
  assert.equal(digestSources[0].variant,20);
  assert.ok(JSON.stringify(digestSources).length<220,'O(1) chain digest must stay tiny regardless of floor count');

  const savedSession=await w.save({
   ...session,
   auxiliary:{version:1,local:{trust:5},message:{},sources:digestSources},
  } as Session);
  const all=await r.list();
  assert.equal(validSources(savedSession.auxiliary!.sources,all,session.id),true);

  // 1) Appending a newer floor still validates earlier digest slice
  await w.message(session.id,'第21楼新增内容','user');
  assert.equal(validSources(savedSession.auxiliary!.sources,await r.list(),session.id),true);

  // 2) Tampering with an earlier floor invalidates the chain digest
  const editedRecords=(await r.list()).map(x=>x.id===msgs[5].id?{...x,text:'被篡改的第6楼'}:x);
  assert.equal(validSources(savedSession.auxiliary!.sources,editedRecords,session.id),false);

  // 3) Deleting an earlier floor invalidates the chain digest
  const deletedRecords=(await r.list()).map(x=>x.id===msgs[3].id?{...x,deletedAt:new Date().toISOString()}:x);
  assert.equal(validSources(savedSession.auxiliary!.sources,deletedRecords,session.id),false);

  // 4) Switching candidate on an earlier floor invalidates the chain digest
  const switchedRecords=(await r.list()).map(x=>x.id===msgs[1].id?{...x,replyIdentity:{version:1 as const,candidateId:'alt-cand',variant:1}}:x);
  assert.equal(validSources(savedSession.auxiliary!.sources,switchedRecords,session.id),false);

  // 5) Restore copies remaps all message IDs and chain digest remains valid without ID coupling
  const snap=parseSnapshot(await exportSnapshot(r));
  const copied=restoreCopies(snap,[]);
  const restoredSession=copied.records.find((x):x is Session=>x.kind==='session')!;
  assert.notEqual(restoredSession.id,session.id);
  assert.equal(validSources(restoredSession.auxiliary!.sources,copied.records,restoredSession.id),true);
  assert.equal(restoreCopies(snap,copied.records).records.length,0);
 }finally{
  await r.close();
 }
});

test('v3 all-kind soft-deleted tombstones shrink cleanly, skip deleted blob avatar inlining, and pass parseSnapshot',async()=>{
 const r=new Repository('v3-tombstones-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const liveActor=await w.character('活跃角色','活跃设定');
  const deadActor=await w.character('已删角色','超长设定'.repeat(500));
  const deadTheatre=await createConversation(r,liveActor.id,'已删剧场','背景'.repeat(300),{type:'theatre'});
  const deadPersona=await w.save({...stamp('persona'),kind:'persona',name:'已删人设',description:'人设'.repeat(500),avatar:'blob:sha256:'+'f'.repeat(64),deletedAt:new Date().toISOString()});
  const deadBook=await w.save({...stamp('worldBook'),kind:'worldBook',title:'已删世界书',binding:'manual',enabled:true,sourceData:{raw:'X'.repeat(5000)},deletedAt:new Date().toISOString()});
  const deadEntry=await w.save({...stamp('worldEntry'),kind:'worldEntry',bookId:deadBook.id,title:'已删条目',category:'setting',enabled:true,content:'世界观正文'.repeat(1000),keywords:['甲','乙'],deletedAt:new Date().toISOString()});
  const deadSummary=await w.save({...stamp('summary'),kind:'summary',sessionId:deadTheatre.id,from:1,to:10,model:'demo',text:'长摘要'.repeat(800),sources:[{id:'m1',revision:'r1',text:'原话'.repeat(400)}],deletedAt:new Date().toISOString()});
  await w.save({...deadActor,avatar:'blob:sha256:'+'e'.repeat(64),personality:'性格'.repeat(500),sourceData:{heavy:'A'.repeat(20000)},deletedAt:new Date().toISOString()});
  await w.save({...deadTheatre,userAvatar:'blob:sha256:'+'d'.repeat(64),sourceData:{stHeader:{huge:'B'.repeat(20000)}},deletedAt:new Date().toISOString()});

  const beforeStats=await r.storageStats();
  const compactRes=await ensureStorageCompacted(r);
  assert.equal(compactRes.ran,true);
  assert.ok(compactRes.compactedRecords>=6);
  const afterStats=await r.storageStats();
  assert.ok(afterStats.recordsBytes<beforeStats.recordsBytes*0.2,`expected >80% tombstone reduction, got ${beforeStats.recordsBytes} -> ${afterStats.recordsBytes}`);

  // exportSnapshot must NOT throw on missing deleted blob avatars, and parseSnapshot must validate every tombstone
  const exported=await exportSnapshot(r);
  const parsed=parseSnapshot(structuredClone(exported));
  const cDead=parsed.records.find(x=>x.id===deadActor.id) as any;
  const pDead=parsed.records.find(x=>x.id===deadPersona.id) as any;
  const eDead=parsed.records.find(x=>x.id===deadEntry.id) as any;
  const sDead=parsed.records.find(x=>x.id===deadSummary.id) as any;
  const tDead=parsed.records.find(x=>x.id===deadTheatre.id) as any;
  assert.equal(cDead.avatar,undefined);
  assert.equal(cDead.description,'');
  assert.equal(pDead.avatar,undefined);
  assert.equal(eDead.content,'');
  assert.equal(sDead.text,'');
  assert.deepEqual(sDead.sources,[]);
  assert.equal(tDead.userAvatar,undefined);
  assert.equal(tDead.memorySnapshot?.state,'needs-recovery');

  // Verify subsequent memory-graph write succeeds against compacted deadTheatre tombstone
  const liveMain=await createConversation(r,liveActor.id,'活跃主线','',{type:'main'});
  const liveMsg=await w.message(liveMain.id,'压缩后写入触发完整记忆图校验','user');
  assert.equal(liveMsg.kind,'message');
 }finally{
  await r.close();
 }
});

test('v3 pureTextOnly ST export outputs clean standard ST JSONL without narrative_workbench bloat and re-imports cleanly',async()=>{
 const r=new Repository('v3-pure-st-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('沈砚','角色');
  const session=await w.session(actor.id,'纯正文导出测试','背景');
  const m1=await w.message(session.id,'用户第一句话','user');
  const m2=await w.message(session.id,'角色第一句回复','assistant');
  const auxSources=chainDigestSourcesFromMessages([m1,m2]);
  const heavyAux={version:1 as const,generationId:'g1',before:{version:1 as const,local:{a:'x'.repeat(2000)},message:{},sources:auxSources},after:{version:1 as const,local:{a:'x'.repeat(2000)},message:{},sources:auxSources},globalBefore:{},globalAfter:{}};
  const richM2=await w.save({
   ...m2,
   auxiliary:heavyAux,
   sourceData:{st:{mes:m2.text,swipes:['a','b'],extra:{narrative_workbench:{id:m2.id,auxiliary:heavyAux}}}},
  });
  const excluded=await w.save({...stamp('message'),kind:'message',sessionId:session.id,role:'system',text:'{"junk":true}',contextExcluded:true});

  const fullExport=exportChat(session,actor,[m1,richM2,excluded],true,{pureTextOnly:false});
  const pureExport=exportChat(session,actor,[m1,richM2,excluded],true,{pureTextOnly:true});
  assert.ok(pureExport.length<fullExport.length*0.25,`expected pureTextOnly much smaller: ${fullExport.length} -> ${pureExport.length}`);
  assert.equal(pureExport.includes('narrative_workbench'),false);
  assert.equal(pureExport.includes('"extra"'),false);
  assert.equal(pureExport.includes('junk'),false);

  const lines=pureExport.split('\n').map(l=>JSON.parse(l));
  assert.equal(lines.length,3); // 1 header + 2 messages
  assert.deepEqual(Object.keys(lines[0]).sort(),['character_name','create_date','user_name']);
  assert.deepEqual(Object.keys(lines[1]).sort(),['is_system','is_user','mes','name','send_date']);
  assert.equal(lines[1].mes,'用户第一句话');
  assert.equal(lines[2].mes,'角色第一句回复');

  const reimported=await importChat(r,parseChat(pureExport),actor,'纯正文重导');
  assert.equal(reimported.kind,'session');
  const reimportedMsgs=(await r.list()).filter((x):x is Message=>x.kind==='message'&&x.sessionId===reimported.id).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));
  assert.equal(reimportedMsgs.length,2);
  assert.equal(reimportedMsgs[0].text,'用户第一句话');
  assert.equal(reimportedMsgs[1].text,'角色第一句回复');
 }finally{
  await r.close();
 }
});

test('v4 strips historical presetMacroReply applied UUIDs while keeping live session applied idempotency and global rollback',async()=>{
 const r=new Repository('v4-macro-applied-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('角色','设定');
  const session=await w.session(actor.id,'宏测试','');
  await w.message(session.id,'第一句','user');
  const reply1=await w.message(session.id,'AI第一轮','assistant');
  const manyApplied=Array.from({length:128},(_,i)=>`gen-old-${i}`);
  const loaded1=await loadMacroState(r,session.id);
  loaded1.local.value={variables:{mood:'calm'},applied:manyApplied};
  loaded1.global.value={variables:{worldTurn:'1'},applied:manyApplied};
  const changes1={local:loaded1.local,global:loaded1.global,nextLocal:{mood:'happy'},nextGlobal:{worldTurn:'2'}};
  const writes1=macroWrites(await r.list(),changes1,'gen-new-1',[],undefined,reply1,'new');
  const writtenMsg=writes1.find((x):x is Message=>x.kind==='message'&&x.id===reply1.id)!;
  const writtenSess=writes1.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;

  assert.equal(writtenSess.presetMacros!.applied.includes('gen-new-1'),true);
  assert.equal(writtenSess.presetMacros!.applied.length,128);
  assert.deepEqual(writtenMsg.presetMacroReply!.before.applied,[]);
  assert.deepEqual(writtenMsg.presetMacroReply!.after.applied,[]);
  assert.deepEqual(writtenMsg.presetMacroReply!.globalBefore.applied,[]);
  assert.deepEqual(writtenMsg.presetMacroReply!.globalAfter.applied,[]);

  // Persist into DB and verify loadMacroState regenerate rollback succeeds despite empty applied[] on message snapshot
  await r.command(()=>writes1);
  const regen=await loadMacroState(r,session.id,'regenerate');
  assert.deepEqual(regen.local.input?.variables,{mood:'calm'});
  assert.deepEqual(regen.global.input?.variables,{worldTurn:'1'});
  assert.equal(regen.global.input?.applied.includes('gen-new-1'),true);

  // Also verify compactRecordSources strips legacy bloated applied[] on message/session macro history while preserving session.presetMacros.applied
  const legacyBloated={
   ...writtenMsg,
   presetMacroReply:{
    version:1 as const,
    generationId:'gen-new-1',
    before:{variables:{mood:'calm'},applied:manyApplied},
    after:{variables:{mood:'happy'},applied:manyApplied},
    globalBefore:{variables:{worldTurn:'1'},applied:manyApplied},
    globalAfter:{variables:{worldTurn:'2'},applied:manyApplied},
   },
  };
  const {record:compactedMsg,changed}=compactRecordSources(legacyBloated);
  assert.equal(changed,true);
  assert.deepEqual(compactedMsg.presetMacroReply!.before.applied,[]);
  assert.deepEqual(compactedMsg.presetMacroReply!.after.applied,[]);
  assert.deepEqual(compactedMsg.presetMacroReply!.globalBefore.applied,[]);
  assert.deepEqual(compactedMsg.presetMacroReply!.globalAfter.applied,[]);
  assert.equal(compactRecordSources(compactedMsg).changed,false);

  // Compaction never strips live session.presetMacros.applied
  assert.equal(compactRecordSources(writtenSess).changed,false);
  assert.equal(writtenSess.presetMacros!.applied.length,128);
 }finally{
  await r.close();
 }
});

test('v4 deduplicates redundant active replyCandidates while preserving alternates and lifting missing characterStateSnapshot',()=>{
 const m:Message={
  ...stamp('message'),
  kind:'message',
  sessionId:'s1',
  role:'assistant',
  text:'当前正文'.repeat(100),
  replyIdentity:{version:1,candidateId:'cand-active',variant:1},
 };
 const alt:Message={
  ...m,
  text:'备用候选正文',
  replyIdentity:{version:1,candidateId:'cand-alt',variant:0},
 };
 const activeId=logicalIdentity(m);
 const altId=logicalIdentity(alt);
 const msgWithDup:Message={
  ...m,
  replyCandidates:[
   {
    version:1,
    identity:{version:1,candidateId:'cand-alt',variant:0},
    speakerIdentityVersion:1,
    contentVersion:altId.contentVersion,
    text:alt.text,
    capturedAt:m.updatedAt,
    availability:'complete',
   },
   {
    version:1,
    identity:{version:1,candidateId:'cand-active',variant:1},
    speakerIdentityVersion:1,
    contentVersion:activeId.contentVersion,
    text:m.text,
    capturedAt:m.updatedAt,
    availability:'complete',
    characterStateSnapshot:{
     before:{version:1,turn:0,values:{},tags:{},activeRules:[],tagChangedAt:{},intimacyActive:false,intimacyLowStreak:0,intimacySuggested:false,intimacyCloseSuggested:false,pending:[]},
     after:{version:1,turn:1,values:{},tags:{},activeRules:[],tagChangedAt:{},intimacyActive:false,intimacyLowStreak:0,intimacySuggested:false,intimacyCloseSuggested:false,pending:[]},
    },
   },
  ],
 };
 const {record:compacted,changed}=compactRecordSources(msgWithDup);
 assert.equal(changed,true);
 assert.equal(compacted.replyCandidates?.length,1);
 assert.equal(compacted.replyCandidates![0].identity.candidateId,'cand-alt');
 assert.ok(compacted.characterStateSnapshot,'characterStateSnapshot lifted onto message when missing outside');
 assert.equal(compactRecordSources(compacted).changed,false);
});

test('v4 folds Summary.sources, Summary.memorySources, and SceneState.sources with SHA-256 tamper detection and sync equivalence',async()=>{
 const r=new Repository('v4-summary-scene-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('林深','角色');
  let session=await createConversation(r,actor.id,'主线','',{type:'main'});
  const msgs:Message[]=[];
  for(let i=0;i<6;i++){
   msgs.push(await w.message(session.id,`第${i+1}楼长对话剧情：`.repeat(60),i%2===0?'user':'assistant'));
  }
  const legacySummary:Summary={
   ...stamp('summary'),
   kind:'summary',
   sessionId:session.id,
   text:'阶段总结内容',
   sources:msgs.map(m=>({id:m.id,text:m.text})),
   memorySources:messageSources(await r.list()).filter(s=>msgs.some(m=>m.id===s.id)),
   from:1,
   to:6,
   model:'demo',
  };
  const savedSummary=await r.put(legacySummary);
  session=await w.save({
   ...session,
   sceneState:{lineageVersion:1,text:'地点：雨夜咖啡馆',sources:msgs.map(m=>({id:m.id,text:m.text})),updatedAt:new Date().toISOString()},
  });

  const compactRes=await ensureStorageCompacted(r);
  assert.equal(compactRes.ran,true);
  assert.equal(await r.setting<number>('storageCompactionVersion'),STORAGE_COMPACTION_VERSION);

  const allAfter=await r.list();
  const sAfter=allAfter.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;
  const sumAfter=allAfter.find((x):x is Summary=>x.kind==='summary'&&x.id===savedSummary.id)!;
  const msgsAfter=allAfter.filter((x):x is Message=>x.kind==='message'&&x.sessionId===session.id);

  assert.equal(sAfter.revision,session.revision);
  assert.equal(sumAfter.revision,savedSummary.revision);
  assert.ok(sumAfter.sources.every(s=>s.text===''&&s.textHash?.startsWith('sha256:')));
  assert.ok(sumAfter.memorySources!.every(s=>s.text===''));
  assert.ok(sAfter.sceneState!.sources.every(s=>s.text===''&&s.textHash?.startsWith('sha256:')));

  // Validation, history book write, episodes, and snapshot roundtrip all pass
  assert.equal(sourcesValid(sumAfter.sources,msgsAfter),true);
  assert.equal(sceneValid(sAfter.sceneState!,msgsAfter),true);
  assert.equal(summaryValid(sumAfter,msgsAfter),true);
  assert.ok(readableEpisodes(allAfter,sAfter).some(e=>e.id===sumAfter.id));
  const historyWrites=historySummaryRecords(allAfter,sAfter.id,sumAfter);
  assert.ok(historyWrites.some(u=>u.kind==='worldEntry'&&u.historySourceChecks?.length===6));
  parseSnapshot(await exportSnapshot(r));

  // Tampering a single character invalidates sourcesValid, sceneValid, summaryValid, and episodes
  const tamperedMsgs=msgsAfter.map((m,i)=>i===2?{...m,text:m.text+'!'}:m);
  assert.equal(sourcesValid(sumAfter.sources,tamperedMsgs),false);
  assert.equal(sceneValid(sAfter.sceneState!,tamperedMsgs),false);
  assert.equal(summaryValid(sumAfter,tamperedMsgs),false);

  // createSummary and sourceRefOf produce compact sources directly
  const freshSummary=createSummary(session.id,'新总结',msgsAfter,1,3,'demo');
  assert.ok(freshSummary.sources.every(s=>s.text===''&&s.textHash?.startsWith('sha256:')));
  assert.equal(sourcesValid(freshSummary.sources,msgsAfter),true);
  assert.equal(sourceRefOf(msgsAfter[0]).text,'');

  // LAN sync treats uncompacted v3 remote record vs v4 local compacted record with identical revision as identical
  const pkg=parseSyncPackage(buildSyncPackage('remote-dev',[{id:'c1',sequence:1,entityId:sumAfter.id,deviceId:'remote-dev',revision:sumAfter.revision,parentRevision:sumAfter.parentRevision,changedAt:sumAfter.updatedAt,operation:'put',record:savedSummary}],0));
  const plan=planSync(pkg,allAfter,0);
  assert.equal(plan.result.identical,1);
  assert.equal(plan.result.conflicts.length,0);

  // P2-2 regression: parseSyncPackage returns compacted record so incoming legacy sync never re-bloats local store
  const parsedPkg=parseSyncPackage(buildSyncPackage('remote-dev',[{id:'c1',sequence:1,entityId:sumAfter.id,deviceId:'remote-dev',revision:sumAfter.revision,parentRevision:sumAfter.parentRevision,changedAt:sumAfter.updatedAt,operation:'put',record:savedSummary}],0));
  assert.ok((parsedPkg.changes[0].record as Summary).sources.every(s=>s.text===''&&s.textHash?.startsWith('sha256:')));

  // P1-2 regression: historySummaryRecords must never launder tampered/edited source text into a fresh valid fingerprint
  const tamperedRecords=allAfter.map(x=>x.id===msgsAfter[2].id?{...x,text:'已被悄然篡改的楼层原文'}:x);
  const tamperedWrites=historySummaryRecords(tamperedRecords,sAfter.id,sumAfter);
  const tamperedEntry=tamperedWrites.find((x):x is import('../src/core/models').WorldEntry=>x.kind==='worldEntry'&&Boolean(x.historySourceChecks));
  assert.ok(tamperedEntry);
  assert.equal(historyEntryValid(tamperedEntry!,tamperedRecords),false);
 }finally{
  await r.close();
 }
});

test('P0-1 regression: selectReplyCandidate switches global macro candidates cleanly without false conflict and preserves live applied[]',async()=>{
 const r=new Repository('v4-global-cand-switch-'+crypto.randomUUID());
 const w=new Workspace(r);
 try{
  const actor=await w.character('林深','角色');
  const session=await w.session(actor.id,'全局宏候选测试','');
  const userMsg=await w.message(session.id,'用户发言','user');
  const reply1=await w.message(session.id,'候选A回复','assistant');

  const candAId={version:1 as const,candidateId:'gen-A',variant:0};
  const candBId={version:1 as const,candidateId:'gen-B',variant:1};
  const baseMacroSources=chainDigestSourcesFromMessages([userMsg]);
  const reply1A:Message={...reply1,replyIdentity:candAId};
  const msgAWithSources=chainDigestSourcesFromMessages([userMsg,reply1A]);

  // Write Candidate A with global var = 'vA', plus accumulated applied[] history on live session + global
  const liveLocalA={variables:{localVar:'A'},applied:['g-prev-1','gen-A'],sources:msgAWithSources};
  const liveGlobalA={variables:{worldState:'vA'},applied:['g-prev-1','gen-A']};
  const macroReplyA={
   version:1 as const,
   generationId:'gen-A',
   before:{variables:{localVar:'0'},applied:[],sources:baseMacroSources},
   after:{variables:{localVar:'A'},applied:[],sources:msgAWithSources},
   globalBefore:{variables:{worldState:'0'},applied:[]},
   globalAfter:{variables:{worldState:'vA'},applied:[]},
  };
  await r.command(records=>{
   const curSess=records.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;
   const candARec:Message={
    ...reply1A,
    presetMacroReply:macroReplyA,
   };
   const candBText='候选B回复';
   const reply1B:Message={...reply1,text:candBText,replyIdentity:candBId};
   const msgBWithSources=chainDigestSourcesFromMessages([userMsg,reply1B]);
   const macroReplyB={
    version:1 as const,
    generationId:'gen-B',
    before:{variables:{localVar:'0'},applied:[],sources:baseMacroSources},
    after:{variables:{localVar:'B'},applied:[],sources:msgBWithSources},
    globalBefore:{variables:{worldState:'0'},applied:[]},
    globalAfter:{variables:{worldState:'vB'},applied:[]},
   };
   const liveLocalB={variables:{localVar:'B'},applied:['g-prev-1','gen-A','gen-B'],sources:msgBWithSources};
   const liveGlobalB={variables:{worldState:'vB'},applied:['g-prev-1','gen-A','gen-B']};
   const msgB:Message={
    ...reply1B,
    presetMacroReply:macroReplyB,
    replyCandidates:[
     {
      version:1,
      identity:candAId,
      speakerIdentityVersion:1,
      contentVersion:logicalIdentity(reply1A).contentVersion,
      text:reply1A.text,
      capturedAt:reply1.updatedAt,
      availability:'complete',
      presetMacroReply:macroReplyA,
     },
    ],
   };
   const gRec={...stamp('auxiliaryState'),id:globalVariableId,kind:'auxiliaryState' as const,variables:{},presetMacros:liveGlobalB};
   return [
    {...curSess,presetMacros:liveLocalB},
    msgB,
    gRec,
   ];
  });

  // Switch back to Candidate A: must NOT raise false macroGlobalConflict, must roll global var back to vA, and MUST preserve applied[]
  const beforeSwitchList=await r.list();
  const sBefore=beforeSwitchList.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;
  const mBefore=beforeSwitchList.find((x):x is Message=>x.kind==='message'&&x.id===reply1.id)!;
  await selectReplyCandidate(r,sBefore,mBefore,'gen-A');

  const afterSwitchList=await r.list();
  const sAfter=afterSwitchList.find((x):x is Session=>x.kind==='session'&&x.id===session.id)!;
  const gAfter=globalState(afterSwitchList)!;
  const mAfter=afterSwitchList.find((x):x is Message=>x.kind==='message'&&x.id===reply1.id)!;

  assert.equal(mAfter.text,'候选A回复');
  assert.equal(sAfter.candidateRecovery,undefined);
  assert.equal(sAfter.presetMacros?.variables.localVar,'A');
  assert.equal(gAfter.presetMacros?.variables.worldState,'vA');
  assert.deepEqual(sAfter.presetMacros?.applied,['g-prev-1','gen-A','gen-B']);
  assert.deepEqual(gAfter.presetMacros?.applied,['g-prev-1','gen-A','gen-B']);
  // Also preserve reference to liveLocalA/liveGlobalA variables check
  assert.equal(liveLocalA.variables.localVar,'A');
  assert.equal(liveGlobalA.variables.worldState,'vA');
 }finally{
  await r.close();
 }
});

test('P2-1 regression: compactRecordSources strips embedded st replyCandidates even when the only native snapshot was a self-duplicated active candidate',()=>{
 const msg:Message={
  ...stamp('message'),
  kind:'message',
  sessionId:'s1',
  role:'assistant',
  text:'回复正文',
  replyIdentity:{version:1,candidateId:'cand-1',variant:0},
 };
 const activeId=logicalIdentity(msg);
 const withOnlyDupCandAndSt:Message={
  ...msg,
  replyCandidates:[
   {
    version:1,
    identity:{version:1,candidateId:'cand-1',variant:0},
    speakerIdentityVersion:1,
    contentVersion:activeId.contentVersion,
    text:msg.text,
    capturedAt:msg.updatedAt,
    availability:'complete',
   },
  ],
  sourceData:{
   st:{
    mes:msg.text,
    extra:{narrative_workbench:{id:msg.id,replyCandidates:[{text:'dup-st'}]}},
   },
  },
 };
 const {record:compacted,changed}=compactRecordSources(withOnlyDupCandAndSt);
 assert.equal(changed,true);
 assert.equal(compacted.replyCandidates,undefined);
 assert.equal((compacted.sourceData as any)?.st?.extra?.narrative_workbench?.replyCandidates,undefined);
 assert.equal(compactRecordSources(compacted).changed,false);
});
