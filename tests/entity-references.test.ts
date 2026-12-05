import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {entityParentRefs, visitSelectionReferences} from '../src/core/entity-references';
import type {RecordEntity, Session} from '../src/core/models';
import {Repository} from '../src/data/repository';
import {backupParts, selectBackup} from '../src/services/backup-selection';
import {selectSnapshot} from '../src/services/snapshot';
import {dependencyIssues, syncParentRefs} from '../src/services/sync-dependencies';
import {Workspace} from '../src/services/workspace';
import {referenceFixture} from './helpers/entity-reference-fixture';

const golden = JSON.parse(readFileSync(new URL('./fixtures/entity-reference-golden.json',import.meta.url),'utf8')) as {
  baseline:string; backup:string[]; snapshot:{kinds:string[];digest:string}[];
};
const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('all 1024 backup range combinations exactly match the pre-refactor output, order and counts', () => {
  const fixture=referenceFixture(), before=JSON.stringify(fixture);
  const legacyBackupParts=backupParts.filter(p=>!['guide','arc','presets','workshop','workshopNotes','models'].includes(p.id));
  assert.equal(golden.baseline,'17a10b6');
  assert.equal(golden.backup.length,1<<legacyBackupParts.length);
  for(let mask=0;mask<golden.backup.length;mask++){
    const parts=legacyBackupParts.filter((_,i)=>mask&(1<<i)).map(p=>p.id);
    assert.equal(digest(selectBackup(fixture,parts)),golden.backup[mask],'backup parts: '+parts.join(','));
  }
  assert.equal(JSON.stringify(fixture),before,'projections must not mutate source records');
});

test('all 80 kind-based snapshot selections match the pre-refactor output, including tombstones and history', () => {
  const fixture=referenceFixture();
  for(const expected of golden.snapshot) assert.equal(digest(selectSnapshot(fixture,expected.kinds)),expected.digest,expected.kinds.join(','));
});

test('shared parent identities preserve write/sync differences and optional links', () => {
  const fixture=referenceFixture();
  const expected:Record<string,[string,string][]>={
    s1:[['c1','character']],s2:[['c1','character']],m1:[['s1','session']],m2:[['s2','session']],
    sum1:[['s1','session']],mem1:[['c1','character']],ch1:[['pr1','project']],n1:[['pr1','project']],
    am1:[['pr1','project']],mm1:[['pr1','project']]
  };
  for(const record of fixture.records){
    assert.deepEqual(entityParentRefs(record),expected[record.id]??[]);
    const sync=record.id==='c1'?[['s1','session']]:expected[record.id]??[];
    assert.deepEqual(syncParentRefs(record),sync);
    assert.deepEqual(entityParentRefs({...record,deletedAt:'deleted'}),[]);
  }
  const session=fixture.records.find(r=>r.id==='s1') as Session;
  assert.deepEqual(entityParentRefs({...session,characterId:undefined} as unknown as Session),[[undefined,'character']],'missing required parent must not silently disappear');
  for(const kind of ['toString','constructor','__proto__']) assert.deepEqual(entityParentRefs({...session,kind} as unknown as RecordEntity),[]);
});

test('sync retains its special tombstone exceptions and reports kind/missing errors', () => {
  const fixture=referenceFixture();
  const actor=fixture.records.find(r=>r.id==='c1')!;
  const session=fixture.records.find(r=>r.id==='s1') as Session;
  const deleted={...session,conversationType:'main' as const,deletedAt:'deleted'};
  assert.deepEqual(dependencyIssues([actor,deleted]),[]);
  assert.equal(dependencyIssues([actor]).at(0)?.reason,'missing');
  assert.equal(dependencyIssues([actor,{...deleted,kind:'persona'} as unknown as RecordEntity]).at(0)?.reason,'kind');
  const memory=fixture.records.find(r=>r.id==='mem1')!;
  assert.deepEqual(dependencyIssues([{...actor,deletedAt:'deleted'},memory]),[]);
});

test('ordinary bindings never become mandatory parents or gain group authorization', () => {
  const fixture=referenceFixture();
  const actor=fixture.records.find(r=>r.id==='c2')!;
  assert.deepEqual(entityParentRefs(actor),[]);
  const links:(string|null|undefined)[]=[];visitSelectionReferences(actor,id=>links.push(id));
  assert.deepEqual(links,['missing-persona','missing-book']);
  const session={...(fixture.records.find(r=>r.id==='s1') as Session),isGroup:true,groupConfig:{version:1 as const,members:[{characterId:'unknown',knownFromSequence:1}],activationStrategy:'manual' as const,generationMode:'swap' as const}};
  assert.deepEqual(entityParentRefs(session),[['c1','character']],'this refactor does not enable new group permissions');
});

test('iterative selectors handle 5000 linked conversations without recursive stack growth', () => {
  const fixture=referenceFixture();
  const actor={...fixture.records[0],mainSessionId:'chain:0'} as RecordEntity;
  const template=fixture.records.find(r=>r.id==='s1') as Session;
  const sessions=Array.from({length:5000},(_,i)=>({...template,id:'chain:'+i,presetMacros:undefined,sceneState:undefined,
    memorySnapshot:{version:2 as const,state:'ready' as const,capturedAt:1,memories:[],...(i<4999?{base:{sessionId:'chain:'+(i+1),sessionRevision:'r',storySequence:0}}:{})}}));
  const input={...fixture,records:[actor,...sessions],history:[]};
  assert.equal(selectSnapshot(input,['character']).records.length,5001);
  assert.equal(selectBackup(input,['character','chat','memory']).snapshot.records.length,5001);
});

test('Repository still rejects orphan writes atomically while optional bindings remain optional', async () => {
  const repo=new Repository('entity-refs-'+crypto.randomUUID()),workspace=new Workspace(repo);
  try{
    const actor=await workspace.character('合成人物','');
    const session=await workspace.session(actor.id,'合成会话','');
    await workspace.save({...actor,personaId:'missing-persona',worldBookIds:['missing-book']});
    const before=await repo.list(), changes=(await repo.changes()).length;
    await assert.rejects(()=>repo.put({...session,id:'orphan',parentRevision:null,characterId:'missing-character'}),/关联/);
    assert.deepEqual(await repo.list(),before);
    assert.equal((await repo.changes()).length,changes);
  } finally {await repo.close();}
});
