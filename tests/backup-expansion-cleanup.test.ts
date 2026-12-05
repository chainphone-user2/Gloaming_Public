import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import test from 'node:test';
import {Repository} from '../src/data/repository';
import {backupParts,selectBackup} from '../src/services/backup-selection';
import {readSyncTransportMode} from '../src/services/cloud-sync';
import {applyRestoreReview,inspectRestore} from '../src/services/restore-review';
import {exportSnapshot,parseSnapshot} from '../src/services/snapshot';
import {parsePreset} from '../src/services/preset';
import {DEFAULT_CHARACTER_DRAFT_TEMPLATE} from '../src/core/workshop';
import type {WorkshopCharacterDraftState,WorkshopLibraryItem,WorkshopNotebook} from '../src/services/workshop-store';

function dbName(tag:string){
  return `backup-expansion-${tag}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

test('expanded backup parts isolate presets, workshop, workshopNotes, models, and general settings with zero API key leakage', async t => {
  const repo=new Repository(dbName('export'));
  t.after(()=>repo.close());

  const presetLib={
    activeId:'p-main',
    items:[{
      id:'p-main',
      preset:{
        name:'主预设',
        blocks:[{id:'b1',name:'系统',role:'system',content:'保持克制',enabled:true,order:0}],
        temperature:0.8,
        maxTokens:2000,
      },
    }],
  };
  const workshopItems:WorkshopLibraryItem[]=[{
    id:'wk-1',
    kind:'preset',
    name:'冷冽文风包',
    description:'测试风格',
    summary:'风格摘要',
    payloadJson:JSON.stringify({name:'冷冽文风包',writingStyle:'短句克制'}),
    createdAt:'2026-11-30T10:00:00.000Z',
    updatedAt:'2026-11-30T10:00:00.000Z',
  }];
  const notebook:WorkshopNotebook={
    version:2,
    activeNoteId:'n-1',
    notes:[{
      id:'n-1',
      title:'世界设定灵感',
      content:'旧港区每逢起雾便响起铜钟。',
      createdAt:'2026-11-30T10:00:00.000Z',
      updatedAt:'2026-11-30T10:00:00.000Z',
    }],
  };
  const charDraft:WorkshopCharacterDraftState={
    version:1,
    content:'姓名-林雾\n性格-冷静克制',
    finalized:false,
    updatedAt:'2026-11-30T10:00:00.000Z',
  };

  await repo.setSetting('presetLibrary',presetLib);
  await repo.setSetting('workshopLibrary',workshopItems);
  await repo.setSetting('workshopScratchpad',notebook);
  await repo.setSetting('workshopCharacterDraft',charDraft);
  await repo.setSetting('modelProfiles',[{
    id:'prof-1',
    name:'主力连接',
    config:{kind:'openai',baseUrl:'https://api.example.com/v1',model:'gpt-test',temperature:0.7,maxTokens:2048},
  }]);
  await repo.setSetting('uiSettings',{theme:'sage',fontSize:16});
  // Secrets that MUST NEVER appear in exported snapshots
  await repo.setSetting('modelKey','sk-secret-root',true);
  await repo.setSetting('profile:prof-1','sk-secret-profile',true);
  await repo.setSetting('retrievalKey:prof-1','sk-secret-retrieval',true);

  const snapshot=await exportSnapshot(repo);
  const serialized=JSON.stringify(snapshot);
  assert.equal(serialized.includes('sk-secret-root'),false,'root API key must not leak');
  assert.equal(serialized.includes('sk-secret-profile'),false,'profile API key must not leak');
  assert.equal(serialized.includes('sk-secret-retrieval'),false,'retrieval API key must not leak');
  assert.equal(snapshot.vectorIndexBackup,undefined,'default export omits vector index');

  const onlyPresets=selectBackup(snapshot,['presets']).snapshot;
  assert.ok(onlyPresets.settings?.presetLibrary);
  assert.equal(onlyPresets.settings?.workshopLibrary,undefined);
  assert.equal(onlyPresets.settings?.modelProfiles,undefined);
  assert.equal(onlyPresets.settings?.uiSettings,undefined);

  const onlyWorkshop=selectBackup(snapshot,['workshop']).snapshot;
  assert.ok(Array.isArray(onlyWorkshop.settings?.workshopLibrary));
  assert.equal(onlyWorkshop.settings?.workshopScratchpad,undefined);
  assert.equal(onlyWorkshop.settings?.presetLibrary,undefined);

  const onlyNotes=selectBackup(snapshot,['workshopNotes']).snapshot;
  assert.ok(onlyNotes.settings?.workshopScratchpad);
  assert.ok(onlyNotes.settings?.workshopCharacterDraft);
  assert.equal(onlyNotes.settings?.workshopLibrary,undefined);

  const onlyModels=selectBackup(snapshot,['models']).snapshot;
  assert.ok(Array.isArray(onlyModels.settings?.modelProfiles));
  assert.equal(onlyModels.settings?.uiSettings,undefined);
  assert.equal(onlyModels.settings?.presetLibrary,undefined);

  const onlySettings=selectBackup(snapshot,['settings']).snapshot;
  assert.deepEqual(onlySettings.settings?.uiSettings,{theme:'sage',fontSize:16});
  assert.equal(onlySettings.settings?.presetLibrary,undefined);
  assert.equal(onlySettings.settings?.workshopLibrary,undefined);
  assert.equal(onlySettings.settings?.workshopScratchpad,undefined);
  assert.equal(onlySettings.settings?.modelProfiles,undefined);

  // Confirm backupParts advertises all 4 new categories
  const ids=new Set(backupParts.map(p=>p.id));
  for(const required of ['presets','workshop','workshopNotes','models'] as const){
    assert.ok(ids.has(required),`missing backup part: ${required}`);
  }
});

test('workshop library, notebook, and character draft restore conflict-safely and idempotently', async t => {
  const src=new Repository(dbName('src'));
  const dst=new Repository(dbName('dst'));
  t.after(async ()=>{await src.close();await dst.close();});

  const sharedIdItemSrc:WorkshopLibraryItem={
    id:'wk-same',
    kind:'character',
    name:'白夜',
    description:'备份版',
    summary:'摘要B',
    payloadJson:JSON.stringify({name:'白夜',description:'来自备份'}),
    createdAt:'2026-11-30T10:00:00.000Z',
    updatedAt:'2026-11-30T10:00:00.000Z',
  };
  const sharedIdItemLocal:WorkshopLibraryItem={
    ...sharedIdItemSrc,
    description:'本地版',
    payloadJson:JSON.stringify({name:'白夜',description:'本地已有修改'}),
  };
  const srcNotebook:WorkshopNotebook={
    version:2,
    activeNoteId:'note-conflict',
    notes:[{
      id:'note-conflict',
      title:'大纲',
      content:'备份版大纲内容',
      createdAt:'2026-11-30T10:00:00.000Z',
      updatedAt:'2026-11-30T10:00:00.000Z',
    }],
  };
  const localNotebook:WorkshopNotebook={
    version:2,
    activeNoteId:'note-conflict',
    notes:[{
      id:'note-conflict',
      title:'大纲',
      content:'本地版大纲内容',
      createdAt:'2026-11-30T09:00:00.000Z',
      updatedAt:'2026-11-30T09:00:00.000Z',
    }],
  };

  await src.setSetting('workshopLibrary',[sharedIdItemSrc]);
  await src.setSetting('workshopScratchpad',srcNotebook);
  await src.setSetting('workshopCharacterDraft',{version:1,content:'备份草稿',finalized:false,updatedAt:'2026-11-30T10:00:00.000Z'});

  await dst.setSetting('workshopLibrary',[sharedIdItemLocal]);
  await dst.setSetting('workshopScratchpad',localNotebook);
  await dst.setSetting('workshopCharacterDraft',{version:1,content:'本地未完成草稿',finalized:false,updatedAt:'2026-11-30T11:00:00.000Z'});

  const raw=await exportSnapshot(src);
  const parsed=parseSnapshot(JSON.parse(JSON.stringify(raw)));
  const selected=selectBackup(parsed,['workshop','workshopNotes']).snapshot;

  // First restore: creates conflict copies without overwriting local items or local non-empty draft
  const review1=await inspectRestore(dst,selected,{includeVectorIndex:false});
  assert.equal(review1.canApply,true);
  assert.ok(review1.mapping.some(m=>m.name.includes('工坊资料')));
  assert.ok(review1.mapping.some(m=>m.name.includes('工坊标签')));
  await applyRestoreReview(dst,review1,true);

  const itemsAfter1=await dst.setting<WorkshopLibraryItem[]>('workshopLibrary');
  assert.equal(itemsAfter1?.length,2);
  assert.equal(itemsAfter1?.[0].description,'本地版');
  assert.equal(itemsAfter1?.[1].name,'白夜（恢复）');

  const nbAfter1=await dst.setting<WorkshopNotebook>('workshopScratchpad');
  assert.equal(nbAfter1?.notes.length,2);
  assert.equal(nbAfter1?.notes[0].content,'本地版大纲内容');
  assert.equal(nbAfter1?.notes[1].title,'大纲（恢复）');

  const draftAfter1=await dst.setting<WorkshopCharacterDraftState>('workshopCharacterDraft');
  assert.equal(draftAfter1?.content,'本地未完成草稿','non-empty local draft must not be clobbered');

  // Second restore of the same snapshot is strictly idempotent (no duplicate copies)
  const review2=await inspectRestore(dst,selected,{includeVectorIndex:false});
  await applyRestoreReview(dst,review2,true);
  const itemsAfter2=await dst.setting<WorkshopLibraryItem[]>('workshopLibrary');
  const nbAfter2=await dst.setting<WorkshopNotebook>('workshopScratchpad');
  assert.equal(itemsAfter2?.length,2,'re-importing workshopLibrary must be idempotent');
  assert.equal(nbAfter2?.notes.length,2,'re-importing workshopScratchpad must be idempotent');

  // Restoring draft into an empty destination populates workshopCharacterDraft
  const emptyDst=new Repository(dbName('empty-dst'));
  t.after(()=>emptyDst.close());
  const reviewEmpty=await inspectRestore(emptyDst,selected,{includeVectorIndex:false});
  await applyRestoreReview(emptyDst,reviewEmpty,true);
  const restoredDraft=await emptyDst.setting<WorkshopCharacterDraftState>('workshopCharacterDraft');
  assert.equal(restoredDraft?.content,'备份草稿');
});

test('legacy sync/migration UI files are removed, LogPanel mounts CloudSyncPanel directly, and DataPanel omits vector backup UI', () => {
  const root=process.cwd();
  for(const obsolete of [
    'src/device-pairing.tsx',
    'src/lan-transfer.tsx',
    'src/sync-transfer.tsx',
    'src/auto-sync-panel.tsx',
    'src/memory-migration-panel.tsx',
  ]){
    assert.equal(existsSync(resolve(root,obsolete)),false,`${obsolete} should be deleted`);
  }

  const logPanel=readFileSync(resolve(root,'src/log-panel.tsx'),'utf8');
  assert.ok(logPanel.includes('CloudSyncPanel'),'LogPanel should mount CloudSyncPanel directly');
  assert.equal(logPanel.includes('DevicePairing'),false);
  assert.equal(logPanel.includes('AutoSyncPanel'),false);
  assert.equal(logPanel.includes('SyncTransfer'),false);

  const dataPanel=readFileSync(resolve(root,'src/data-panel.tsx'),'utf8');
  assert.equal(dataPanel.includes('LanTransfer'),false);
  assert.equal(dataPanel.includes('SyncTransfer'),false);
  assert.equal(dataPanel.includes('MemoryMigrationPanel'),false);
  assert.equal(dataPanel.includes('includeVectorIndex:true'),false);
  assert.equal(dataPanel.includes('vector-transfer'),false);
  assert.ok(dataPanel.includes('includeVectorIndex:false'),'DataPanel restore must skip vector index import');

  assert.equal(readSyncTransportMode(),'cloud','sync transport mode defaults to cloud when unset');
});

test('same-repo restore avoids cloning identical modelProfiles/presetLibrary, reports settingsCounts, replaces default draft template, and accepts guide tag IDs in temporaryPreset', async t => {
  const repo=new Repository(dbName('same-repo-idempotent'));
  t.after(()=>repo.close());

  const presetLib={
    activeId:'p-main',
    items:[{
      id:'p-main',
      preset:{
        ...parsePreset({
          prompts:[{identifier:'main',name:'系统',role:'system',content:'保持克制'}],
          prompt_order:[{character_id:100001,order:[{identifier:'main',enabled:true}]}],
        }),
        name:'主预设',
      },
    }],
  };
  await repo.setSetting('presetLibrary',presetLib);
  await repo.setSetting('modelProfiles',[{
    id:'prof-1',
    name:'主力连接',
    config:{kind:'openai',baseUrl:'https://api.example.com/v1',model:'gpt-test',temperature:0.7,maxTokens:2048},
  }]);
  await repo.setSetting('userGuideTags',[{
    id:'guide-note-1',
    label:'慢节奏',
    instruction:'放慢叙事节奏，多描摹氛围。',
  }]);
  await repo.put({
    id:'char-1',
    kind:'character',
    revision:'r1',
    parentRevision:null,
    updatedAt:'2026-11-30T10:00:00.000Z',
    deletedAt:null,
    name:'林雾',
    description:'测试角色',
  });
  await repo.put({
    id:'sess-1',
    kind:'session',
    revision:'r2',
    parentRevision:null,
    updatedAt:'2026-11-30T10:00:00.000Z',
    deletedAt:null,
    characterId:'char-1',
    title:'主线',
    background:'',
    temporaryPreset:{
      version:1,
      enabled:true,
      selectedPreferenceIds:['guide-note-1'],
      customNote:'',
      conflicts:[],
      adjustments:[],
      reconciledPrompt:'',
      sourcePresetName:'主预设',
      modelLabel:'gpt-test',
      updatedAt:'2026-11-30T10:00:00.000Z',
    },
  });

  const exported=await exportSnapshot(repo);
  const parsed=parseSnapshot(JSON.parse(JSON.stringify(exported)));

  // Re-importing into the SAME repository must NOT clone prof-1 or p-main, and must emit no missing preference tag warning
  const reviewSame=await inspectRestore(repo,parsed,{includeVectorIndex:false});
  assert.equal(reviewSame.canApply,true);
  assert.equal(reviewSame.diagnostics.some(d=>d.message.includes('偏好标签')),false,'guide tag ID in temporaryPreset must not trigger missing-tag diagnostic');
  assert.ok((reviewSame.settingsCounts?.reuse ?? 0) >= 2,'reused modelProfile and presetLibrary should be counted in settingsCounts');
  const applySame=await applyRestoreReview(repo,reviewSame,true);
  assert.ok((applySame.settingsReused ?? 0) >= 2);
  const profilesAfter=await repo.setting<Array<{id:string}>>('modelProfiles');
  const presetsAfter=await repo.setting<{items:Array<{id:string}>}>('presetLibrary');
  assert.equal(profilesAfter?.length,1,'same-repo restore must not duplicate modelProfiles');
  assert.equal(profilesAfter?.[0].id,'prof-1');
  assert.equal(presetsAfter?.items.length,1,'same-repo restore must not duplicate presetLibrary');
  assert.equal(presetsAfter?.items[0].id,'p-main');

  // Restoring a non-empty workshopCharacterDraft over local DEFAULT_CHARACTER_DRAFT_TEMPLATE replaces the blank template
  const srcDraftRepo=new Repository(dbName('draft-src'));
  const dstTemplateRepo=new Repository(dbName('draft-dst-tpl'));
  t.after(async ()=>{await srcDraftRepo.close();await dstTemplateRepo.close();});
  await srcDraftRepo.setSetting('workshopCharacterDraft',{
    version:1,
    content:'姓名-苏砚\n性格-外冷内热',
    finalized:false,
    updatedAt:'2026-11-30T12:00:00.000Z',
  });
  await dstTemplateRepo.setSetting('workshopCharacterDraft',{
    version:1,
    content:DEFAULT_CHARACTER_DRAFT_TEMPLATE,
    finalized:false,
    updatedAt:'2026-11-30T12:05:00.000Z',
  });
  const draftSnap=selectBackup(parseSnapshot(JSON.parse(JSON.stringify(await exportSnapshot(srcDraftRepo)))),['workshopNotes']).snapshot;
  const draftReview=await inspectRestore(dstTemplateRepo,draftSnap,{includeVectorIndex:false});
  assert.equal(draftReview.settingsCounts?.copy,1,'settings-only draft restore should report settingsCounts.copy === 1');
  const draftApplied=await applyRestoreReview(dstTemplateRepo,draftReview,true);
  assert.equal(draftApplied.settingsCreated,1);
  const restoredDraft=await dstTemplateRepo.setting<WorkshopCharacterDraftState>('workshopCharacterDraft');
  assert.equal(restoredDraft?.content,'姓名-苏砚\n性格-外冷内热');
});
