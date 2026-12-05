import {test} from 'node:test';import assert from 'node:assert/strict';import 'fake-indexeddb/auto';
import {saveVariableBaseline,globalState} from '../src/services/auxiliary/state';
import {hasUnresolvedPsychologyRecovery,needsPsychologyRecovery} from '../src/services/psychology/runtime';
import {Repository} from '../src/data/repository';import {Workspace} from '../src/services/workspace';import {stamp,type Session,type Message,type WorldBook,type WorldEntry} from '../src/core/models';
import {demoPsychologyConfig,parseStateData,parseUpdates,savePsychologyConfig,savePsychologyBaseline,resolveProposal,replayPsychology} from '../src/services/psychology';import {evaluateUpdates} from '../src/services/psychology/engine';
import {prepareContext} from '../src/services/request-context';import {parsePreset} from '../src/services/preset';import {createGenerationCheckpoint} from '../src/services/generation-checkpoint';import {saveCheckpointReply} from '../src/services/reply-recovery';import {validSources} from '../src/services/auxiliary';import {branchSession} from '../src/services/branches';import {parseSnapshot,exportSnapshot,restoreCopies} from '../src/services/snapshot';import {exportChat,parseChat,importChat} from '../src/services/st-chat';import {buildSyncPackage,parseSyncPackage,planSync} from '../src/services/sync';

const update=(body:string)=>'角色感到放松，访客归还了钥匙。\n<UpdateVariable>\n'+body+'\n</UpdateVariable>';
const calm=()=>update("_.set('Elias.current_emotion','平静','放松');//访客归还钥匙后放松\n_.add('Elias.trust',2);//信任略增 | evidence:访客归还了钥匙");
async function fixture(){const r=new Repository(crypto.randomUUID()),w=new Workspace(r),actor=await w.character('心理测试角色','基础人物卡不变'),session=await w.session(actor.id,'心理线',''),config={...demoPsychologyConfig(),enabled:true};await savePsychologyConfig(r,session,config);await w.message(session.id,'访客归还了钥匙');return {r,w,actor,session};}
async function current(f:Awaited<ReturnType<typeof fixture>>){return (await f.r.list()).find(r=>r.id===f.session.id) as Session;}
async function context(f:Awaited<ReturnType<typeof fixture>>,mode='normal',template=true){const records=await f.r.list(),session=await current(f),messages=records.filter((r):r is Message=>r.kind==='message'&&r.sessionId===session.id&&!r.deletedAt&&!r.contextExcluded).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)),p=parsePreset({prompts:[{identifier:'main',content:template?'{{get_message_variable::stat_data.Elias.current_emotion[0]}}':'plain'},{identifier:'chatHistory',marker:true}]});return prepareContext(f.r,f.actor,session,p,records,mode==='regenerate'?messages.slice(0,-1):messages,undefined,mode);}
async function save(f:Awaited<ReturnType<typeof fixture>>,text=calm(),mode?:'continue'|'regenerate',partial=false){const c=await context(f,mode??'normal'),messages=(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===f.session.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt)),cp=createGenerationCheckpoint(f.session.id,'mock',messages.at(-1),mode?messages.at(-1):undefined,mode);cp.text=text;cp.auxiliaryPlan=c.auxiliaryPlan;await saveCheckpointReply(f.w,cp,partial);return cp;}
async function data(f:Awaited<ReturnType<typeof fixture>>){return (await current(f)).auxiliary!.message.stat_data as any;}
const metadata={version:1 as const,initialized:true as const,ruleVersion:'test',initialization:[],proposals:[]};

test('literal closing tags in strings are data; strictOld is optional; two-string arrays remain arrays',()=>{
 const c={...demoPsychologyConfig(),enabled:true};
 const text=update(`_.set('Elias.current_emotion','wrong','含</UpdateVariable>的文本');//理由`);
 assert.equal(evaluateUpdates(c.initial,metadata,text,c,'g','').report.status,'applied');
 assert.equal(evaluateUpdates(c.initial,metadata,text,{...c,strictOld:true},'g','').report.status,'rejected');
 const arrayConfig={...c,initial:{list:['a','b']},rules:[{path:'list',kind:'array' as const,category:'other' as const,allowInsert:true,allowDelete:true}]};
 assert.deepEqual(evaluateUpdates(arrayConfig.initial,metadata,update("_.insert('list',1,'c');//插入"),arrayConfig,'g','').data.list,['a','c','b']);
});

test('candidate limits reject atomically and never discard older pending proposals',()=>{
 const c={...demoPsychologyConfig(),enabled:true,rules:demoPsychologyConfig().rules.map(r=>({...r,frozen:false}))};
 const first=evaluateUpdates(c.initial,metadata,update("_.set('Elias.autonomy_acceptance',26);//新判断"),c,'old','');
 const full={...first.metadata,proposals:Array.from({length:128},(_,i)=>({...first.metadata.proposals[0],id:String(i)}))};
 const result=evaluateUpdates(c.initial,full,update("_.set('Elias.autonomy_acceptance',27);//另一判断"),c,'new','');
 assert.equal(result.report.status,'rejected');assert.deepEqual(result.metadata.proposals,full.proposals);assert.deepEqual(result.data,c.initial);
});

test('nullable/enum restrictions and scalar tuple child paths enforce the same limits',()=>{
 const c={...demoPsychologyConfig(),enabled:true};
 c.rules=c.rules.map(r=>r.path==='Elias.current_emotion'?{...r,nullable:true,enum:['平静','放松',null]}:r);
 assert.equal(evaluateUpdates(c.initial,metadata,update("_.set('Elias.current_emotion',null);//未知"),c,'n','').report.status,'applied');
 assert.equal(evaluateUpdates(c.initial,metadata,update("_.set('Elias.current_emotion','不在枚举');//x"),c,'n','').report.status,'rejected');
 assert.equal(evaluateUpdates(c.initial,metadata,update("_.set('Elias.trust[0]',80);//超过增量 | evidence:钥匙"),c,'n','钥匙').report.status,'rejected');
});

test('proposal rejection and frozen-after-proposal approval cannot alter confirmed state',async()=>{
 const f=await fixture();try{
  let s=await current(f);await savePsychologyConfig(f.r,s,{...s.psychology!,rules:s.psychology!.rules.map(r=>({...r,frozen:false}))});
  await save(f,update("_.set('Elias.autonomy_acceptance',26);//一次判断"));s=await current(f);let p=s.auxiliary!.psychology!.proposals[0];
  await resolveProposal(f.r,s,p.id,false,'依据不足');assert.equal((await data(f)).Elias.autonomy_acceptance[0],25);assert.equal((await current(f)).auxiliary!.psychology!.proposals.length,0);
  await f.w.message(f.session.id,'新轮次');await save(f,update("_.set('Elias.autonomy_acceptance',26);//再次判断"));s=await current(f);p=s.auxiliary!.psychology!.proposals[0];
  await savePsychologyConfig(f.r,s,{...s.psychology!,rules:s.psychology!.rules.map(r=>r.path==='Elias.autonomy_acceptance'?{...r,frozen:true}:r)});
  s=await current(f);await assert.rejects(()=>resolveProposal(f.r,s,p.id,true,'确认'),/冻结/);assert.equal((await data(f)).Elias.autonomy_acceptance[0],25);
 }finally{await f.r.close();}
});

test('in-flight config and initialization changes reject without saving a reply or state',async()=>{
 const f=await fixture();try{
  const book=await f.r.put({...stamp('worldBook'),kind:'worldBook',title:'初始书',enabled:true,binding:'manual'} as WorldBook);
  let entry=await f.r.put({...stamp('worldEntry'),kind:'worldEntry',title:'[InitVar]状态',content:'Elias: {trust: [70, "说明"]}',category:'setting',enabled:false,bookId:book.id} as WorldEntry);
  let s=await current(f);await f.w.save({...s,worldBookIds:[book.id],psychology:{...s.psychology!,initialEntryIds:[entry.id]}});
  const c=await context(f),user=(await f.r.list()).find((r):r is Message=>r.kind==='message')!,cp=createGenerationCheckpoint(f.session.id,'mock',user);cp.text=calm();cp.auxiliaryPlan=c.auxiliaryPlan;
  entry=await f.w.save({...entry,content:'Elias: {trust: [60, "说明"]}'});
  await assert.rejects(()=>saveCheckpointReply(f.w,cp,false),/初始化快照|来源|不能绕过心理规则/);
  assert.equal((await current(f)).auxiliary,undefined);assert.equal((await f.r.list()).filter(r=>r.kind==='message'&&r.role==='assistant').length,0);
  const fresh=await context(f);cp.auxiliaryPlan=fresh.auxiliaryPlan;s=await current(f);await savePsychologyConfig(f.r,s,{...s.psychology!,ruleVersion:'changed'});
  await assert.rejects(()=>saveCheckpointReply(f.w,cp,false),/版本|变化/);assert.equal((await current(f)).auxiliary,undefined);
 }finally{await f.r.close();}
});

test('manual baseline, frozen fields and new rules can be corrected explicitly; continue uses manual baseline',async()=>{
 const f=await fixture();try{
  await save(f);let s=await current(f);const manual=await data(f);manual.Elias.trust[0]=80;
  await savePsychologyBaseline(f.r,s,manual,'核对后改为80');await save(f,'\n补充文字','continue');assert.equal((await data(f)).Elias.trust[0],80);
  s=await current(f);const bad=await data(f);bad.Elias.family_belief[0]=80;await assert.rejects(()=>savePsychologyBaseline(f.r,s,bad,'更改冻结值'),/冻结/);
  await savePsychologyConfig(f.r,s,{...s.psychology!,rules:s.psychology!.rules.map(r=>r.path==='Elias.trust'?{...r,max:78}:r)});
  await assert.rejects(()=>context(f),/越界/);const fixed=await data(f);fixed.Elias.trust[0]=78;await savePsychologyBaseline(f.r,await current(f),fixed,'修复新范围');assert.equal((await data(f)).Elias.trust[0],78);
 }finally{await f.r.close();}
});

test('replay rejects self-asserted evidence in update blocks and stale pending candidates cannot be approved',async()=>{
 const f=await fixture();try{
  await save(f,'正文无该事实。\n<UpdateVariable>\n_.add("Elias.trust",1);//声称 | evidence:不存在的原文\n</UpdateVariable>');
  assert.equal((await data(f)).Elias.trust[0],75);await replayPsychology(f.r,await current(f),'复算依据');assert.equal((await data(f)).Elias.trust[0],75);
  let s=await current(f);await savePsychologyConfig(f.r,s,{...s.psychology!,rules:s.psychology!.rules.map(r=>({...r,frozen:false}))});await f.w.message(f.session.id,'新的判断');await save(f,update("_.set('Elias.autonomy_acceptance',26);//新判断"));
  s=await current(f);const p=s.auxiliary!.psychology!.proposals[0];const owner=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.psychologyReport?.generationId===p.generationId)!;
  await f.w.editMessage(owner,'已改写原文');await assert.rejects(()=>resolveProposal(f.r,s,p.id,true,'确认'),/来源失效|变化/);
 }finally{await f.r.close();}
});

test('psychology data parsers preserve JSON5/YAML types and reject unsafe values, aliases and paths',()=>{
 assert.deepEqual(parseStateData("{x:0, yes:false, nil:null, list:['a','b'],}"),{x:0,yes:false,nil:null,list:['a','b']});assert.deepEqual(parseStateData('x: 0\nyes: false\nlist:\n - a\n - b'),{x:0,yes:false,list:['a','b']});assert.throws(()=>parseStateData('{x:Infinity}'));assert.throws(()=>parseStateData('{"__proto__":{"x":1}}'));assert.throws(()=>parseStateData('x: &x {a: 1}\ny: *x'));
});
test('model text is data only: fenced examples and thinking ignored, values never executed, unsupported syntax rejected',()=>{
 assert.equal(parseUpdates('```js\n'+update("_.set('a',1);//x")+'\n```').operations.length,0);assert.equal(parseUpdates('<think>\n'+update("_.set('a',1);//x")+'\n</think>').operations.length,0);
 const parsed=parseUpdates(update("_.set('a', {x:'_.set(\"bad\",1)', flag:false, nil:null});//reason"));assert.equal(parsed.operations.length,1);assert.deepEqual(parsed.operations[0].value,{x:'_.set("bad",1)',flag:false,nil:null});assert.ok(parseUpdates(update("globalThis.x=1;_.set('a',1);")).diagnostics.length);assert.equal((globalThis as any).x,undefined);
 assert.equal(parseUpdates('<UpdateVariable>\n_.set("a",1);').incomplete,true);assert.ok(parseUpdates(update('[{"op":"copy","path":"/x"}]')).diagnostics.length);
});
test('field rules enforce tuple explanations, cumulative delta, freeze, enum/type/evidence, and batch rollback',()=>{
 const config={...demoPsychologyConfig(),enabled:true},initial=config.initial;let result=evaluateUpdates(initial,metadata,calm(),config,'g','访客归还了钥匙');assert.equal((result.data.Elias as any).trust[0],77);assert.equal((result.data.Elias as any).current_emotion[0],'放松');assert.equal((result.data.Elias as any).trust[1],(initial.Elias as any).trust[1]);
 for(const text of [update("_.add('Elias.trust',2);//a | evidence:钥匙\n_.add('Elias.trust',2);//b | evidence:钥匙"),update("_.set('Elias.family_belief',20);//x"),update("_.set('Elias.trust','bad');//x | evidence:钥匙"),update("_.set('Elias.trust',77);//无原文"),update("_.set('Elias.current_emotion[1]','改说明');//x")]){result=evaluateUpdates(initial,metadata,text,config,'bad','钥匙');assert.equal(result.report.status,'rejected');assert.deepEqual(result.data,initial);}
 result=evaluateUpdates(initial,metadata,update("_.set('__proto__.x',1);//x"),config,'bad','');assert.equal(result.report.status,'rejected');assert.equal(({} as any).x,undefined);
});
test('JSONPatch subset supports arrays, insertion/removal/move and refuses unknown-field or frozen-descendant bypasses',()=>{
 const config={...demoPsychologyConfig(),enabled:true,initial:{list:['a','b'],box:{fixed:1}},rules:[{path:'list',kind:'array' as const,category:'other' as const,allowInsert:true,allowDelete:true},{path:'box',kind:'object' as const,category:'other' as const,allowInsert:true,allowDelete:true},{path:'box.fixed',kind:'number' as const,category:'other' as const,frozen:true}]};
 const ops=[{op:'add',path:'/list/-',value:'c',reason:'追加'},{op:'move',from:'/list/0',path:'/list/2',reason:'移动'},{op:'remove',path:'/list/0',reason:'删除'}],result=evaluateUpdates(config.initial,metadata,update(JSON.stringify(ops)),config,'g','');assert.equal(result.report.status,'applied');assert.deepEqual(result.data.list,['c','a']);
 assert.equal(evaluateUpdates(config.initial,metadata,update('[{op:"replace",path:"/box",value:{fixed:2},reason:"绕过"}]'),config,'x','').report.status,'rejected');
});
test('initialization is read-only in previews and accepted state reaches EJS/macros and next payload after atomic save',async()=>{
 const f=await fixture();try{const before=JSON.stringify(await f.r.list()),c=await context(f);assert.ok(c.turns.some(t=>t.text==='平静'));assert.ok(c.turns.some(t=>t.text.includes('心理模块状态与更新合同')));assert.equal(JSON.stringify(await f.r.list()),before);const cp=await save(f);assert.equal((await data(f)).Elias.trust[0],77);assert.equal((await data(f)).Elias.current_emotion[0],'放松');await saveCheckpointReply(f.w,cp,false);assert.equal((await data(f)).Elias.trust[0],77);assert.ok((await context(f)).turns.some(t=>t.text==='放松'));assert.equal((await f.r.list()).find(r=>r.kind==='character')?.kind,'character');assert.equal(f.actor.description,'基础人物卡不变');}finally{await f.r.close();}
});
test('explicit disabled InitVar sources initialize once, support YAML, and change during flight rejects stale result',async()=>{
 const f=await fixture();try{const book=await f.r.put({...stamp('worldBook'),kind:'worldBook',title:'初始书',enabled:true,binding:'manual'} as WorldBook),entry=await f.r.put({...stamp('worldEntry'),kind:'worldEntry',title:'[InitVar]状态',content:'Elias:\n  trust: [70, "说明"]',category:'setting',enabled:false,bookId:book.id} as WorldEntry);let s=await current(f);await f.w.save({...s,worldBookIds:[book.id],psychology:{...s.psychology!,initialEntryIds:[entry.id]}});const c=await context(f);assert.equal(((c.auxiliaryPlan!.after.message.stat_data as any).Elias.trust[0]),70);assert.ok(!c.turns.some(t=>t.text.includes('[InitVar]状态')));await save(f,update("_.add('Elias.trust',1);//明确依据 | evidence:钥匙"));assert.equal((await data(f)).Elias.trust[0],71);await f.w.save({...entry,content:'Elias:\n  trust: [10, "更改"]'});await f.w.message(f.session.id,'后续事件');await save(f,'没有状态变化。');assert.equal((await data(f)).Elias.trust[0],71);
 }finally{await f.r.close();}
});
test('regenerate replaces updates, continuation re-evaluates full text once and respects whole-reply maxDelta',async()=>{
 const f=await fixture();try{await save(f);await save(f,calm(),'regenerate');assert.equal((await data(f)).Elias.trust[0],77);await save(f,'\n继续描写，没有新更新。','continue');assert.equal((await data(f)).Elias.trust[0],77);await save(f,'\n'+update("_.add('Elias.trust',1);//再次增加 | evidence:钥匙"),'continue');assert.equal((await data(f)).Elias.trust[0],75);const last=(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.role==='assistant').at(-1)!;assert.equal(last.psychologyReport?.status,'rejected');}finally{await f.r.close();}
});
test('partial unclosed update does not execute, closed update applies once; no-output failures do not initialize',async()=>{
 const f=await fixture();try{await assert.rejects(()=>save(f,''),/草稿为空/);assert.equal((await current(f)).auxiliary,undefined);await save(f,'正文。\n<UpdateVariable>\n_.add("Elias.trust",1);//依据 | evidence:钥匙',undefined,true);assert.equal((await data(f)).Elias.trust[0],75);await save(f,'\n</UpdateVariable>','continue');assert.equal((await data(f)).Elias.trust[0],76);}finally{await f.r.close();}
});

test('backup validates psychology metadata, preserves rejected-path diagnostics, and remaps initialization IDs',async()=>{
 const f=await fixture();try{
  await save(f,update("_.set('__proto__.x',1);//拒绝"));const snapshot=parseSnapshot(await exportSnapshot(f.r));
  const broken=structuredClone(snapshot),s=broken.records.find((r):r is Session=>r.kind==='session')!;s.auxiliary!.psychology!.replayReports=[{messageId:'x',report:null as never}];assert.throws(()=>parseSnapshot(broken),/心理消息报告/);
  const book=await f.r.put({...stamp('worldBook'),kind:'worldBook',title:'源书',enabled:true,binding:'manual'} as WorldBook),entry=await f.r.put({...stamp('worldEntry'),kind:'worldEntry',bookId:book.id,title:'[InitVar]源',content:'{}',enabled:false,category:'setting'} as WorldEntry);
  const currentSession=await current(f);await f.w.save({...currentSession,worldBookIds:[book.id],psychology:{...currentSession.psychology!,initialEntryIds:[entry.id]}});
  const copies=restoreCopies(parseSnapshot(await exportSnapshot(f.r)),[]),copy=copies.records.find((r):r is Session=>r.kind==='session')!;assert.equal(copy.psychology!.initialEntryIds[0],copies.identityMap.get(entry.id));
 }finally{await f.r.close();}
});
test('cognition is proposed not confirmed; approval/rejection are explicit, guarded and frozen rules still win',async()=>{
 const f=await fixture();try{let s=await current(f);await savePsychologyConfig(f.r,s,{...s.psychology!,rules:s.psychology!.rules.map(r=>r.path==='Elias.autonomy_acceptance'?{...r,frozen:false}:r)});await save(f,update("_.set('Elias.autonomy_acceptance',25,26);//本轮体现独立选择"));assert.equal((await data(f)).Elias.autonomy_acceptance[0],25);s=await current(f);const p=s.auxiliary!.psychology!.proposals[0];assert.ok(p);await resolveProposal(f.r,s,p.id,true,'人工确认该变化');assert.equal((await data(f)).Elias.autonomy_acceptance[0],26);await assert.rejects(()=>resolveProposal(f.r,s,p.id,true,'重复'),/变化|不存在/);
 }finally{await f.r.close();}
});
test('editing/deleting sources invalidates state; current-baseline replay repairs psychology without executing EJS',async()=>{
 const f=await fixture();try{await save(f);const user=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.role==='user')!;await f.w.editMessage(user,'访客并未归还物品');await assert.rejects(()=>context(f),/来源消息/);await replayPsychology(f.r,await current(f),'人工确认当前正文重算');assert.equal((await data(f)).Elias.trust[0],77);assert.equal(validSources((await current(f)).auxiliary!.sources,await f.r.list(),f.session.id),true);assert.ok((await current(f)).auxiliary!.psychology!.replayReports?.length);await context(f);}finally{await f.r.close();}
});
test('branch, native backup, sync and ST roundtrip share stat_data and keep psychological sources/config',async()=>{
 const f=await fixture();try{await save(f);const records=await f.r.list(),reply=records.find((r):r is Message=>r.kind==='message'&&r.role==='assistant')!;await f.w.message(f.session.id,'下一条');await save(f,update("_.add('Elias.trust',1);//后续事件 | evidence:钥匙"));assert.equal((await data(f)).Elias.trust[0],78);const branch=await branchSession(f.r,await current(f),reply.id,'心理分支');assert.equal((branch.auxiliary!.message.stat_data as any).Elias.trust[0],77);assert.equal(validSources(branch.auxiliary!.sources,await f.r.list(),branch.id),true);
 const snapshot=parseSnapshot(await exportSnapshot(f.r)),copies=restoreCopies(snapshot,[]);assert.ok(copies.records.some(r=>r.kind==='session'&&r.psychology?.enabled));const receiver=new Repository(crypto.randomUUID());try{const pkg=parseSyncPackage(buildSyncPackage(await f.r.deviceId(),await f.r.changes())),sync=planSync(pkg,[],0);await receiver.applySyncChanges(pkg.sourceDeviceId,sync.applied,sync.result.nextCursor);assert.equal(((await receiver.list()).find(r=>r.id===f.session.id) as Session).auxiliary!.psychology!.initialized,true);}finally{await receiver.close();}
 const imported=await importChat(f.r,parseChat(exportChat(await current(f),f.actor,records.filter((r):r is Message=>r.kind==='message'))),f.actor,'心理往返');assert.equal(imported.psychology?.enabled,true);assert.equal((imported.auxiliary!.message.stat_data as any).Elias.trust[0],78);
 }finally{await f.r.close();}
});

 test('evidence belongs to the operation changing a field, while maxDelta remains cumulative',()=>{
 const c={...demoPsychologyConfig(),enabled:true};const result=evaluateUpdates(c.initial,metadata,calm()+'\n'+calm().replace("trust',2","trust',0"),c,'g','访客归还了钥匙');assert.equal(result.report.status,'applied');assert.equal((result.data.Elias as any).trust[0],77);
 });

test('Analysis prose with apostrophes and unmatched quotes is ignored without swallowing update closure',()=>{
 const text=update(`<Analysis>The character's thought includes an unmatched \" quotation.\nIt is prose, not JavaScript.</Analysis>\n_.set('Elias.current_emotion','放松');//理由`);const parsed=parseUpdates(text);assert.equal(parsed.incomplete,false);assert.equal(parsed.operations.length,1);assert.deepEqual(parsed.diagnostics,[]);
});

test('fix-1 auxiliary panel baseline preserves initialization, proposals and replay metadata even after InitVar deletion',async()=>{
 const f=await fixture();try{
  const book=await f.r.put({...stamp('worldBook'),kind:'worldBook',title:'初始书',binding:'manual',enabled:true} as WorldBook),entry=await f.r.put({...stamp('worldEntry'),kind:'worldEntry',bookId:book.id,title:'[InitVar]状态',content:'{}',category:'setting',enabled:false} as WorldEntry);
  let s=await current(f);await f.w.save({...s,worldBookIds:[book.id],psychology:{...s.psychology!,initialEntryIds:[entry.id],rules:s.psychology!.rules.map(r=>({...r,frozen:false}))}});
  await save(f,update("_.set('Elias.autonomy_acceptance',26);//独立选择"));await replayPsychology(f.r,await current(f),'核对重算');
  await f.w.save({...entry,deletedAt:new Date().toISOString()});s=await current(f);const md=structuredClone(s.auxiliary!.psychology),g=globalState(await f.r.list());
  await saveVariableBaseline(f.r,s,{ordinary:99},s.auxiliary!.message,g?.variables??{},g?.revision??null,'仅改普通变量');
  const next=await current(f);assert.deepEqual(next.auxiliary!.psychology,md);assert.equal(next.auxiliary!.local.ordinary,99);assert.equal(md!.proposals.length,1);assert.ok(md!.replayReports?.length);await context(f);
 }finally{await f.r.close();}
});

test('fix-2 consecutive plain continues preserve the manual boundary across repository reload',async()=>{
 const f=await fixture();try{
  await save(f);const manual=await data(f);manual.Elias.trust[0]=80;await savePsychologyBaseline(f.r,await current(f),manual,'人工80');
  await save(f,'\n续写一','continue');await save(f,'\n续写二','continue');await save(f,'\n续写三','continue');assert.equal((await data(f)).Elias.trust[0],80);
  const reply=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.role==='assistant')!;assert.ok(reply.auxiliary?.psychologyBoundary?.prefix.includes('UpdateVariable'));
  assert.equal((reply.auxiliary!.before.message.stat_data as any).Elias.trust[0],80);
 }finally{await f.r.close();}
});

test('fix-2 post-baseline updates are cumulative, idempotent, and partial closures still work',async()=>{
 const f=await fixture();try{
  await save(f);const manual=await data(f);manual.Elias.trust[0]=80;await savePsychologyBaseline(f.r,await current(f),manual,'人工80');
  await save(f,'\n<UpdateVariable>\n_.add("Elias.trust",1);//原因 | evidence:钥匙','continue',true);assert.equal((await data(f)).Elias.trust[0],80);
  const cp=await save(f,'\n</UpdateVariable>','continue');assert.equal((await data(f)).Elias.trust[0],81);await saveCheckpointReply(f.w,cp,false);assert.equal((await data(f)).Elias.trust[0],81);
  await save(f,'\n'+update("_.add('Elias.trust',1);//再次 | evidence:钥匙"),'continue');assert.equal((await data(f)).Elias.trust[0],82);
  await save(f,'\n'+update("_.add('Elias.trust',1);//超出 | evidence:钥匙"),'continue');assert.equal((await data(f)).Elias.trust[0],80);
 }finally{await f.r.close();}
});

test('fix-2 backup/ST/branch preserve continuation boundary; regeneration and a later manual baseline reset it',async()=>{
 const f=await fixture();try{
  await save(f);let manual=await data(f);manual.Elias.trust[0]=80;await savePsychologyBaseline(f.r,await current(f),manual,'人工80');await save(f,'\n续写一','continue');
  let records=await f.r.list();const reply=records.find((r):r is Message=>r.kind==='message'&&r.role==='assistant')!;
  const branch=await branchSession(f.r,await current(f),reply.id,'边界分支');const bf={...f,session:branch};await save(bf,'\n分支继续','continue');assert.equal((await data(bf)).Elias.trust[0],80);
  const imported=await importChat(f.r,parseChat(exportChat(await current(f),f.actor,records.filter((r):r is Message=>r.kind==='message'))),f.actor,'边界ST往返');await save({...f,session:imported},'\n往返继续','continue');assert.equal((await data({...f,session:imported})).Elias.trust[0],80);
  const copies=restoreCopies(parseSnapshot(await exportSnapshot(f.r)),[]),receiver=new Repository(crypto.randomUUID());try{
   await receiver.restoreBatch(copies.records,copies.history);const sessionCopy=copies.records.find((r):r is Session=>r.kind==='session'&&r.restoredFrom===f.session.id)!;const rf={r:receiver,w:new Workspace(receiver),session:sessionCopy,actor:copies.records.find(r=>r.id===sessionCopy.characterId) as typeof f.actor};await save(rf,'\n恢复继续','continue');assert.equal((await data(rf)).Elias.trust[0],80);
  }finally{await receiver.close();}
  await save(f,calm(),'regenerate');assert.equal((await data(f)).Elias.trust[0],82);await save(f,'\n重生成后继续','continue');assert.equal((await data(f)).Elias.trust[0],82);
  manual=await data(f);manual.Elias.trust[0]=90;await savePsychologyBaseline(f.r,await current(f),manual,'再次人工90');await save(f,'\n新基线继续','continue');await save(f,'\n再继续','continue');assert.equal((await data(f)).Elias.trust[0],90);
 }finally{await f.r.close();}
});

test('fix-3 parent replacements cannot strip/change tuple descriptions but may preserve them',()=>{
 const config={...demoPsychologyConfig(),enabled:true,initial:{box:{trust:[75,'说明']}},rules:[{path:'box',kind:'object' as const,category:'other' as const,allowInsert:true},{path:'box.trust',kind:'number' as const,category:'relationship' as const,maxDelta:2}]};
 for(const value of [{trust:76},{trust:[76,'改说明']},{trust:[75]}]){const result=evaluateUpdates(config.initial,metadata,update(`_.set('box',${JSON.stringify(value)});//替换`),config,'g','');assert.equal(result.report.status,'rejected');assert.deepEqual(result.data,config.initial);}
 const good=evaluateUpdates(config.initial,metadata,update("_.set('box',{trust:[76,'说明']});//保留说明"),config,'g','');assert.equal(good.report.status,'applied');
});

test('fix-4 invalid branch blocks preview/send until explicit recovery, which does not repair old snapshots',async()=>{
 const f=await fixture();try{
  await save(f);const records=await f.r.list(),user=records.find((r):r is Message=>r.kind==='message'&&r.role==='user')!,reply=records.find((r):r is Message=>r.kind==='message'&&r.role==='assistant')!;
  await f.w.editMessage(user,'改写历史');const branch=await branchSession(f.r,await current(f),reply.id,'失效分支'),bf={...f,session:branch},before=JSON.stringify(await f.r.list());
  await assert.rejects(()=>context(bf),/分支心理状态待人工恢复/);await assert.rejects(()=>save(bf,'正文'),/待人工恢复/);assert.equal(JSON.stringify(await f.r.list()),before);
  await savePsychologyBaseline(f.r,await current(bf),undefined,'人工确认从初始值恢复');assert.equal((await data(bf)).Elias.trust[0],75);await context(bf);
  const oldReply=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.sessionId===branch.id&&r.role==='assistant')!;assert.equal(validSources(oldReply.auxiliary!.after.sources,await f.r.list(),branch.id),false);
 }finally{await f.r.close();}
});

test('fix-2 legacy first-continue archive recovers the manual prefix instead of replaying old updates',async()=>{
 const f=await fixture();try{await save(f);const manual=await data(f);manual.Elias.trust[0]=80;await savePsychologyBaseline(f.r,await current(f),manual,'旧基线80');await save(f,'\n旧版本续写一','continue');const reply=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.role==='assistant')!;await f.w.save({...reply,auxiliary:{...reply.auxiliary!,psychologyBoundary:undefined}});await save(f,'\n升级后继续','continue');assert.equal((await data(f)).Elias.trust[0],80);
 }finally{await f.r.close();}
});

async function invalidBranch(f:Awaited<ReturnType<typeof fixture>>){
 await save(f);const records=await f.r.list(),user=records.find((r):r is Message=>r.kind==='message'&&r.role==='user')!,reply=records.find((r):r is Message=>r.kind==='message'&&r.role==='assistant')!;
 await f.w.editMessage(user,'来源已改写');return branchSession(f.r,await current(f),reply.id,'待恢复父分支');
}
async function childAtEnd(f:Awaited<ReturnType<typeof fixture>>,parent:Session,title:string){const messages=(await f.r.list()).filter((r):r is Message=>r.kind==='message'&&r.sessionId===parent.id&&!r.deletedAt).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));return branchSession(f.r,parent,messages.at(-1)!.id,title);}

test('subbranch direct, auxiliary-confirmed and third-generation children keep unresolved recovery; restoring one child leaves siblings blocked',async()=>{
 const f=await fixture();try{
  let parent=await invalidBranch(f);assert.equal(needsPsychologyRecovery(parent),true);const direct=await childAtEnd(f,parent,'直接子分支');assert.equal(needsPsychologyRecovery(direct),true);await assert.rejects(()=>context({...f,session:direct}),/待人工恢复/);
  const g=globalState(await f.r.list());await saveVariableBaseline(f.r,parent,{ordinary:99},parent.auxiliary!.message,g?.variables??{},g?.revision??null,'仅确认普通变量');parent=await current({...f,session:parent});
  const afterAux=await childAtEnd(f,parent,'保存辅助后子分支');assert.equal(needsPsychologyRecovery(afterAux),true);assert.equal(afterAux.auxiliary!.local.ordinary,99);await assert.rejects(()=>context({...f,session:afterAux}),/待人工恢复/);
  const grandchild=await childAtEnd(f,afterAux,'第三代');assert.equal(needsPsychologyRecovery(grandchild),true);await assert.rejects(()=>save({...f,session:grandchild},'不得自动发送'),/待人工恢复/);
  await savePsychologyBaseline(f.r,grandchild,undefined,'明确恢复第三代');const recovered=await current({...f,session:grandchild}),next=await childAtEnd(f,recovered,'恢复后新分支');assert.equal(needsPsychologyRecovery(next),false);await context({...f,session:next});assert.equal(needsPsychologyRecovery(await current({...f,session:direct})),true);assert.equal(needsPsychologyRecovery(await current({...f,session:parent})),true);
 }finally{await f.r.close();}
});

test('pending parent can still branch from an actually valid initialized historical snapshot without inheriting future state',async()=>{
 const f=await fixture();try{
  await save(f);const first=(await f.r.list()).find((r):r is Message=>r.kind==='message'&&r.role==='assistant')!;await f.w.message(f.session.id,'后续');await save(f);assert.equal((await data(f)).Elias.trust[0],79);
  const s=await current(f);const pending=await f.w.save({...s,auxiliary:{version:1,local:{},message:{},sources:[],reason:'待恢复占位'},sourceData:{...(s.sourceData as object),auxiliaryBranchRecovery:{reason:'旧资料待恢复'}}});assert.equal(needsPsychologyRecovery(pending),true);
  const child=await branchSession(f.r,pending,first.id,'有效历史分支');assert.equal(needsPsychologyRecovery(child),false);assert.equal((child.auxiliary!.message.stat_data as any).Elias.trust[0],77);await context({...f,session:child});
 }finally{await f.r.close();}
});

test('temporarily disabling psychology does not erase unresolved lineage on a new branch',async()=>{
 const f=await fixture();try{
  const pending=await invalidBranch(f);await savePsychologyConfig(f.r,pending,{...pending.psychology!,enabled:false});const disabled=await current({...f,session:pending});assert.equal(needsPsychologyRecovery(disabled),false);assert.equal(hasUnresolvedPsychologyRecovery(disabled),true);
  const child=await childAtEnd(f,disabled,'关闭期间分支');assert.equal(hasUnresolvedPsychologyRecovery(child),true);await savePsychologyConfig(f.r,child,{...child.psychology!,enabled:true});await assert.rejects(()=>context({...f,session:child}),/待人工恢复/);
 }finally{await f.r.close();}
});

test('native backup restores pending descendants as pending and refuses silent initialization',async()=>{
 const f=await fixture();try{
  const parent=await invalidBranch(f),child=await childAtEnd(f,parent,'备份待恢复子分支'),copies=restoreCopies(parseSnapshot(await exportSnapshot(f.r)),[]),receiver=new Repository(crypto.randomUUID());try{
   await receiver.restoreBatch(copies.records,copies.history);const restored=copies.records.find((r):r is Session=>r.kind==='session'&&r.restoredFrom===child.id)!;assert.equal(needsPsychologyRecovery(restored),true);const rf={r:receiver,w:new Workspace(receiver),session:restored,actor:copies.records.find(r=>r.id===restored.characterId) as typeof f.actor};await assert.rejects(()=>context(rf),/待人工恢复/);
  }finally{await receiver.close();}
 }finally{await f.r.close();}
});
