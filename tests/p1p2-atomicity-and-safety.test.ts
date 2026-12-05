import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBardBasePreset, buildModularPreset } from '../src/core/modular-preset';
import type { Character } from '../src/core/models';
import type { CompiledWorkshopV2Package } from '../src/core/workshop-v2/types';
import { Repository } from '../src/data/repository';
import { createCoreConfig } from '../src/psychology-core/presets';
import type { CoreTemplate } from '../src/psychology-core';
import { deleteCharacter } from '../src/services/character-delete';
import { expandDisplayMacros } from '../src/services/macros';
import { loadLibraryEditor, saveLibrary } from '../src/services/preset';
import { USER_CORE_TEMPLATES_KEY } from '../src/services/psychology/core-adapter';
import { importCompiledWorkshopV2Package } from '../src/services/workshop';
import { importCompiledBardPackage, type CompiledBardPackage } from '../src/services/workshop-bard';
import { loadWorkshopLibrary, WORKSHOP_LIBRARY_KEY } from '../src/services/workshop-store';
import { Workspace } from '../src/services/workspace';

function createRepo(tag: string, t: { after: (fn: () => unknown) => void }, now?: () => number) {
  const repo = new Repository(`test-atomicity-${tag}-${Date.now()}-${Math.random().toString(36).slice(2)}`, now);
  t.after(() => repo.close());
  return { repo, workspace: new Workspace(repo) };
}

function makeSampleBardPackage(authorName = '博尔赫斯'): CompiledBardPackage {
  return {
    authorName,
    tagline: '迷宫与图书馆的讲述者',
    character: {
      cardRole: 'bard',
      name: authorName,
      description: '阿根廷诗人、小说家，擅长用镜子与迷宫隐喻时间。',
      personality: '博学、克制、善用伪注脚。',
      scenario: '与 {{user}} 在旧图书馆共叙一段虚实难辨的往事。',
      firstMessage: '{{user}}，我在书架深处找到一页未署名的手稿。',
      exampleDialogue: '<START>\n{{user}}: 讲讲迷宫吧\n{{char}}: 每一面镜子都是一座迷宫。',
      creatorNotes: '游吟诗人测试包',
      tags: ['游吟诗人', '魔幻现实'],
    },
    worldBook: {
      title: `${authorName} · 知识面与文风档案`,
      entries: [
        {
          title: '无限图书馆',
          content: '六角形画廊无穷延展，收藏着所有可能的组合。',
          category: 'setting',
          enabled: true,
          mode: 'always',
          keywords: [],
          placement: 'before',
          priority: 10,
        },
      ],
    },
    stylePack: {
      kind: 'stylePack',
      name: `${authorName} · 叙事文风层`,
      description: '克制考据腔与哲思收束',
      blocks: [
        {
          name: '句法与节律',
          content: '偏好精准名词、虚构典籍引述与冷静叙事距离。',
          role: 'system',
          enabled: true,
          injectionPosition: 0,
        },
      ],
    },
  };
}

function makeSampleWorkshopV2Package(): CompiledWorkshopV2Package {
  return {
    blueprint: 'genre: 悬疑情感\nrating: ROMANCE',
    archetypeSummary: {
      genre: '悬疑情感',
      rating: 'ROMANCE',
      enableIntimacyModule: false,
      enableDarkOrCrisisArc: false,
      primaryOverlayTypes: ['overlay_emotional_peak'],
    },
    bundle: {
      characterId: 'lu_chenzhou',
      name: '陆沉舟',
      tags: ['港口', '档案修复'],
      profile: '# L1 · 核心身份\n雨夜港口的旧档案修复师，表面疏离克制，内里执拗守诺。',
      initialScene: {
        time: '雨夜 21:15',
        location: '旧港口书阁',
        environment: '海风拍打窗棂，炭火盆发出轻微噼啪声。',
        charState: '正在桌灯下核对发黄航运单。',
        userState: '刚推门走进书阁。',
        keyObjects: ['旧航运卷宗', '黄铜钢笔'],
      },
      firstMessage: '「{{user}}，外头雨大，进来烤烤火。」',
      dynamicExamples: [
        { id: 'ex_1', tag: 'baseline', context: '初见对话', user: '这份卷宗是真的吗？', char: '“纸页是真的，名字未必。”' },
      ],
      loreFacts: [
        {
          id: 'lore_1',
          title: '旧港档案库',
          group: 'location',
          priority: 80,
          keywords: ['旧港', '档案库', '卷宗'],
          semanticSummary: '存放三十年前航运记录的地下室。',
          content: '潮湿的砖石地下室，存放着三十年前的航运与失踪记录。',
        },
      ],
    },
    fsm: {
      schemaVersion: '3.1',
      characterId: 'lu_chenzhou',
      archetype: {
        genre: '悬疑情感',
        rating: 'ROMANCE',
        enableIntimacyModule: false,
        enableDarkOrCrisisArc: false,
        primaryOverlayTypes: ['overlay_emotional_peak'],
      },
      mode: 'immersive',
      maxActiveDirectives: 4,
      staticProfile: {
        coreDrive: '查明旧港失踪案并守住承诺。',
        psychologicalAnchor: '嘴硬心软，记住关键细节。',
        hardLimits: '尊重对方明确拒绝。',
        interactionStyle: '克制短句、留白。',
      },
      numericFields: [
        {
          key: 'trust',
          label: '信任度',
          min: 0,
          max: 100,
          initial: 35,
          maxDelta: { up: 8, down: 10 },
          decay: { toward: 35, rate: 1 },
          policy: 'auto',
          note: '对互动对象的信任累积',
        },
      ],
      intimacyFields: null,
      flags: [
        { key: 'shared_dossier', label: '共享卷宗', initial: false, policy: 'review', triggerHint: '主动交付核心卷宗时提议' },
      ],
      bondTagProgression: {
        initialTag: '谨慎观察',
        cooldownTurns: 4,
        tiers: [
          { stage: 1, tag: '谨慎观察' },
          { stage: 2, tag: '并肩查案' },
        ],
      },
      stressRules: [
        {
          id: 'rule_peak',
          name: '摊牌边缘',
          group: 'tone',
          priority: 80,
          styleOverlayId: 'overlay_emotional_peak',
          enterAll: [{ kind: 'field', field: 'trust', op: '>=', value: 70 }],
          exitAny: [{ kind: 'field', field: 'trust', op: '<', value: 55 }],
          directive: '收起客套，正面说出关键线索。',
        },
      ],
    },
    style: {
      stylePackId: 'style_lu_chenzhou',
      stylePackName: '港城档案叙事风格包',
      baseStyle: {
        soulAndPriority: '第三人称限知视角，尊重用户自主权。',
        craftAndSpectrum: '短句白描，避免网文套词。',
        pacingRules: '常规推进与关键张力分层。',
      },
      conditionalOverlays: {
        overlay_emotional_peak: {
          triggerCondition: '当摊牌规则激活时挂载',
          content: '聚焦微距动作与沉默停顿。',
        },
      },
      depth0Cue: '保持克制短句与第三人称视角。',
    },
    errors: [],
    repairAttempts: { bundle: 0, fsm: 0, style: 0 },
    sourceRoute: 'c1',
  };
}

test('P2-2: deleteCharacter atomically removes preset & core template, clears dangling refs on sibling characters, and surfaces CAS conflicts', async t => {
  const { repo, workspace } = createRepo('delete-atomic', t);

  const libState = await loadLibraryEditor(repo);
  const sharedPresetId = 'preset-shared-1';
  await saveLibrary(
    repo,
    {
      activeId: libState.library.activeId,
      items: [...libState.library.items, { id: sharedPresetId, preset: buildBardBasePreset('共享预设') }],
    },
    libState.snapshot,
  );

  const cfg = createCoreConfig('共享模板', 'normal', { enabled: true });
  const sharedTemplate: CoreTemplate = {
    id: 'tpl-shared-1',
    name: '共享心境模板',
    description: '测试模板',
    mode: cfg.mode,
    fields: cfg.fields,
    flags: [],
    rules: cfg.rules,
    profile: cfg.profile,
  };
  await repo.setSetting(USER_CORE_TEMPLATES_KEY, [sharedTemplate]);

  const charA = await workspace.createCharacter({
    name: '角色A',
    description: '将被删除',
    personality: '',
    scenario: '',
    firstMessage: '',
    exampleDialogue: '',
    creatorNotes: '',
    tags: [],
    presetId: sharedPresetId,
    defaultCoreTemplateId: sharedTemplate.id,
  });
  const charB = await workspace.createCharacter({
    name: '角色B',
    description: '共享同一预设与心境模板的保留角色',
    personality: '',
    scenario: '',
    firstMessage: '',
    exampleDialogue: '',
    creatorNotes: '',
    tags: [],
    presetId: sharedPresetId,
    defaultCoreTemplateId: sharedTemplate.id,
  });

  // Case 1: Concurrent edit on presetLibrary between pre-read and commit must reject AND roll back character deletion!
  const originalCommand = repo.command.bind(repo);
  let injectedConflict = false;
  repo.command = async (update, meta) => {
    if (!injectedConflict) {
      injectedConflict = true;
      const latest = await loadLibraryEditor(repo);
      await saveLibrary(
        repo,
        {
          activeId: latest.library.activeId,
          items: [...latest.library.items, { id: 'preset-concurrent', preset: buildModularPreset({}, '并发写入预设') }],
        },
        latest.snapshot,
      );
    }
    return originalCommand(update, meta);
  };

  await assert.rejects(
    () =>
      deleteCharacter(repo, charA, {
        deletePresetId: sharedPresetId,
        deleteCoreTemplateId: sharedTemplate.id,
      }),
    /预设库已在其他窗口更新/,
  );

  // Restore original command and verify ZERO partial mutations happened on CAS conflict
  repo.command = originalCommand;
  const afterConflictRecords = await repo.list();
  assert.ok(
    afterConflictRecords.some(r => r.kind === 'character' && r.id === charA.id && !r.deletedAt),
    'character A must still exist after CAS abort',
  );
  const afterConflictLib = await loadLibraryEditor(repo);
  assert.ok(
    afterConflictLib.library.items.some(i => i.id === sharedPresetId),
    'shared preset must still exist after CAS abort',
  );
  const afterConflictTpls = (await repo.setting<CoreTemplate[]>(USER_CORE_TEMPLATES_KEY)) ?? [];
  assert.ok(
    afterConflictTpls.some(tpl => tpl.id === sharedTemplate.id),
    'shared core template must still exist after CAS abort',
  );

  // Case 2: Clean atomic delete succeeds and clears dangling presetId & defaultCoreTemplateId on charB
  await deleteCharacter(repo, charA, {
    deletePresetId: sharedPresetId,
    deleteCoreTemplateId: sharedTemplate.id,
  });

  const finalRecords = await repo.list();
  assert.equal(
    finalRecords.some(r => r.kind === 'character' && r.id === charA.id && !r.deletedAt),
    false,
  );
  const updatedB = finalRecords.find((r): r is Character => r.kind === 'character' && r.id === charB.id && !r.deletedAt);
  assert.ok(updatedB);
  assert.equal(updatedB.presetId, null);
  assert.equal(updatedB.defaultCoreTemplateId, null);

  const finalLib = await loadLibraryEditor(repo);
  assert.equal(finalLib.library.items.some(i => i.id === sharedPresetId), false);
  const finalTpls = (await repo.setting<CoreTemplate[]>(USER_CORE_TEMPLATES_KEY)) ?? [];
  assert.equal(finalTpls.some(tpl => tpl.id === sharedTemplate.id), false);
});

test('P2-2: importCompiledBardPackage rolls back cleanly with zero residue on mid-way failure / CAS conflict', async t => {
  const { repo, workspace } = createRepo('bard-atomic-fail', t);
  const pkg = makeSampleBardPackage();

  const beforeRecords = await repo.list();
  const beforeLib = (await loadLibraryEditor(repo)).library;
  const beforeWorkshopLib = await loadWorkshopLibrary(repo);

  // Inject a concurrent workshopLibrary write right before repository.command commits
  const originalCommand = repo.command.bind(repo);
  repo.command = async (update, meta) => {
    await repo.setSetting(WORKSHOP_LIBRARY_KEY, []);
    return originalCommand(update, meta);
  };

  await assert.rejects(
    () =>
      importCompiledBardPackage(workspace, repo, pkg, {
        createMainSession: true,
        saveToLibrary: true,
      }),
    /工坊资料库已在其他窗口更新/,
  );

  repo.command = originalCommand;

  // Verify ZERO partial character, worldBook, worldEntry, session, preset, or workshop library item was committed
  const afterRecords = await repo.list();
  assert.equal(afterRecords.length, beforeRecords.length);
  const afterLib = (await loadLibraryEditor(repo)).library;
  assert.equal(afterLib.items.length, beforeLib.items.length);
  const afterWorkshopLib = await loadWorkshopLibrary(repo);
  assert.equal(afterWorkshopLib.length, beforeWorkshopLib.length);
});

test('P2-2: importCompiledWorkshopV2Package rolls back cleanly with zero residue when targetSessionId is missing or CAS conflicts', async t => {
  const { repo, workspace } = createRepo('v2-atomic-fail', t);
  const pkg = makeSampleWorkshopV2Package();

  const beforeRecords = await repo.list();
  const beforeLib = (await loadLibraryEditor(repo)).library;
  const beforeWorkshopLib = await loadWorkshopLibrary(repo);

  // Case 1: Invalid targetSessionId fails inside the atomic command -> zero leftover character/worldbook/preset/library
  await assert.rejects(
    () =>
      importCompiledWorkshopV2Package(workspace, repo, pkg, {
        targetSessionId: 'non-existent-session-id',
        overlayPreset: true,
        saveToLibrary: true,
      }),
    /目标会话已不存在/,
  );

  assert.equal((await repo.list()).length, beforeRecords.length);
  assert.equal((await loadLibraryEditor(repo)).library.items.length, beforeLib.items.length);
  assert.equal((await loadWorkshopLibrary(repo)).length, beforeWorkshopLib.length);

  // Case 2: Preset library CAS conflict during commit -> zero leftover character/worldbook/session/preset/library
  const originalCommand = repo.command.bind(repo);
  repo.command = async (update, meta) => {
    const latest = await loadLibraryEditor(repo);
    await saveLibrary(
      repo,
      {
        activeId: latest.library.activeId,
        items: [...latest.library.items, { id: 'preset-race', preset: buildModularPreset({}, '竞态预设') }],
      },
      latest.snapshot,
    );
    return originalCommand(update, meta);
  };

  await assert.rejects(
    () =>
      importCompiledWorkshopV2Package(workspace, repo, pkg, {
        createMainSession: true,
        overlayPreset: true,
        saveToLibrary: true,
      }),
    /预设库已在其他窗口更新/,
  );

  repo.command = originalCommand;

  assert.equal((await repo.list()).length, beforeRecords.length);
  assert.equal((await loadWorkshopLibrary(repo)).length, beforeWorkshopLib.length);

  // Case 3: Clean commit succeeds with character, worldbook, bound preset, main session + psychology, and library items all present
  const imported = await importCompiledWorkshopV2Package(workspace, repo, pkg, {
    createMainSession: true,
    overlayPreset: true,
    saveToLibrary: true,
  });
  assert.equal(imported.character.cardRole, 'standard');
  assert.ok(imported.character.presetId);
  assert.ok(imported.worldBook?.book.id);
  assert.ok(imported.mainSession?.id);
  assert.equal(imported.psychologyAppliedToSessionId, imported.mainSession?.id);
  assert.ok(imported.mainSession?.characterStateConfig?.enabled);
  assert.ok(imported.libraryItems.length >= 3);
});

test('P1-3: display macro expansion adapts dynamically when userName changes without mutating DB text', () => {
  const rawStored = '「{{user}}，{{char}}一直在等你。」';
  assert.equal(expandDisplayMacros(rawStored, '陆沉舟', '林深'), '「林深，陆沉舟一直在等你。」');
  assert.equal(expandDisplayMacros(rawStored, '陆沉舟', '沈清和'), '「沈清和，陆沉舟一直在等你。」');
  // Original stored string remains intact
  assert.equal(rawStored, '「{{user}}，{{char}}一直在等你。」');
});
