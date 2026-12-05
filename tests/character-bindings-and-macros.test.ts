import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MODULAR_BLOCK_IDS,
  buildBardBasePreset,
  buildModularPreset,
  resolveModularPresetForModel,
} from '../src/core/modular-preset';
import { stamp, type Character, type Session, type WorldBook, type WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import { characterImpact, deleteCharacter } from '../src/services/character-delete';
import { compileContext } from '../src/services/context';
import { expandDisplayMacros } from '../src/services/macros';
import { activateProfile, loadModelForCharacter, saveProfile } from '../src/services/model-profiles';
import { loadLibraryEditor, loadPresetForCharacter, saveLibrary } from '../src/services/preset';
import { prepareContext } from '../src/services/request-context';
import {
  findWorkspaceImportDuplicate,
  importWorkshopCharacterBundle,
} from '../src/services/workshop';
import {
  compileBardPackage,
  importCompiledBardPackage,
  parseBardStyleFileContent,
  saveCompiledBardToLibrary,
} from '../src/services/workshop-bard';
import {
  createWorkshopNotebookNote,
  findWorkshopLibraryDuplicate,
  loadWorkshopNotebook,
  saveWorkshopLibraryItem,
  saveWorkshopNotebookNote,
} from '../src/services/workshop-store';
import { Workspace } from '../src/services/workspace';

function createRepo(tag: string, t?: { after: (fn: () => unknown) => void }) {
  const dbName = `test-char-bind-${tag}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const repo = new Repository(dbName);
  t?.after(() => repo.close());
  const workspace = new Workspace(repo);
  return { repo, workspace };
}

test('Workshop notebook preserves empty note title without auto-refilling', async t => {
  const { repo } = createRepo('notebook-empty-title', t);
  const { created } = await createWorkshopNotebookNote(repo, { title: '旧标题', content: '第一行灵感内容' });
  const saved = await saveWorkshopNotebookNote(repo, created.id, { title: '', content: '第一行灵感内容' });
  const note = saved.notes.find(n => n.id === created.id);
  assert.ok(note);
  assert.equal(note.title, '');

  const reloaded = await loadWorkshopNotebook(repo);
  const reloadedNote = reloaded.notes.find(n => n.id === created.id);
  assert.ok(reloadedNote);
  assert.equal(reloadedNote.title, '');
});

test('Workshop library and workspace duplicate detection catches same-name and same-content assets', async t => {
  const { repo, workspace } = createRepo('duplicate-detect', t);
  const payload = JSON.stringify({
    character: { name: '林栖', description: '海边灯塔守望者', firstMessage: '你好 {{user}}' },
  });
  const first = await saveWorkshopLibraryItem(repo, {
    kind: 'character',
    name: '林栖',
    payloadJson: payload,
  });
  const dupByContent = await findWorkshopLibraryDuplicate(repo, {
    kind: 'character',
    name: '林栖（改名测试）',
    payloadJson: payload,
  });
  assert.ok(dupByContent);
  assert.equal(dupByContent.reason, 'same_content');
  assert.equal(dupByContent.item.id, first.id);

  const dupByName = await findWorkshopLibraryDuplicate(repo, {
    kind: 'character',
    name: '林栖',
    payloadJson: JSON.stringify({ character: { name: '林栖', description: '新版设定' } }),
  });
  assert.ok(dupByName);
  assert.equal(dupByName.reason, 'same_name');

  await importWorkshopCharacterBundle(workspace, repo, {
    character: {
      name: '林栖',
      description: '旧版',
      personality: '',
      scenario: '',
      firstMessage: '',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
    },
  });
  const wsDup = await findWorkspaceImportDuplicate(repo, 'character', {
    character: {
      name: '林栖',
      description: '新版',
      personality: '',
      scenario: '',
      firstMessage: '',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
    },
  });
  assert.ok(wsDup);
  assert.equal(wsDup.name, '林栖');
});

test('Macro expansion covers display helper, character/worldbook prompts, and @Depth entries while keeping chatHistory verbatim', async t => {
  assert.equal(
    expandDisplayMacros('{{char}} 对 {{user}} 笑了笑。', '沈知微', '林深'),
    '沈知微 对 林深 笑了笑。',
  );
  assert.equal(expandDisplayMacros('普通文本无宏', '沈知微', '林深'), '普通文本无宏');

  const char: Character = {
    ...stamp('character'),
    id: 'c1',
    kind: 'character',
    name: '沈知微',
    description: '冷峻的档案员，正观察着 {{user}}。',
    personality: '',
    scenario: '{{char}} 与 {{user}} 在雨夜书店相遇。',
    firstMessage: '「{{user}}，你终于来了。」',
    exampleDialogue: '',
  };
  const sessionStub: Session = {
    ...stamp('session'),
    id: 's1',
    kind: 'session',
    characterId: char.id,
    title: '主线',
    background: '',
    userName: '林深',
  };

  const preset = { ...buildModularPreset({}, '测试预设'), userName: '林深' };
  const compiled = compileContext(
    char,
    sessionStub,
    preset,
    [
      { role: 'assistant', text: '「{{user}}，门外还在下雨。」' },
      { role: 'user', text: '你好 {{char}}。' },
    ],
    { before: '', after: '' },
  );
  const allTurnText = compiled.turns.map(t => t.text).join('\n');
  assert.ok(allTurnText.includes('正观察着 林深。'));
  assert.ok(allTurnText.includes('沈知微 与 林深 在雨夜书店相遇。'));
  assert.ok(allTurnText.includes('「{{user}}，门外还在下雨。」'));
  assert.ok(allTurnText.includes('你好 {{char}}。'));

  // @Depth world book entry expansion in prepareContext
  const { repo, workspace } = createRepo('depth-macro', t);
  const savedChar = (await workspace.save({
    ...stamp('character'),
    id: 'char-depth-1',
    kind: 'character',
    name: '沈知微',
    description: '冷峻的档案员，正观察着 {{user}}。',
    personality: '',
    scenario: '{{char}} 与 {{user}} 在雨夜书店相遇。',
    firstMessage: '「{{user}}，你终于来了。」',
    exampleDialogue: '',
    worldBookIds: ['wb-depth-1'],
  })) as Character;
  const session = await workspace.startSession(savedChar, '主线', '');
  const wb: WorldBook = {
    ...stamp('worldBook'),
    id: 'wb-depth-1',
    kind: 'worldBook',
    title: '测试书',
    enabled: true,
    binding: 'character',
    targetId: savedChar.id,
  };
  const we: WorldEntry = {
    ...stamp('worldEntry'),
    id: 'we-depth-1',
    kind: 'worldEntry',
    bookId: 'wb-depth-1',
    title: '深层提醒',
    content: '提醒：{{char}} 始终记得 {{user}} 的来历。',
    category: 'setting',
    enabled: true,
    mode: 'always',
    keywords: [],
    placement: 'depth',
    depth: 1,
    priority: 10,
  };
  await repo.command(() => [wb, we]);
  const records = await repo.list();
  const prepared = await prepareContext(repo, savedChar, session, preset, records, [
    { role: 'assistant', text: '欢迎 {{user}} 来到书店。' },
    { role: 'user', text: '你好 {{char}}。' },
  ]);
  const combined = prepared.system + '\n' + prepared.turns.map(t => t.text).join('\n');
  assert.ok(combined.includes('沈知微 始终记得 林深 的来历'));
  assert.ok(combined.includes('欢迎 {{user}} 来到书店。'));
});

test('Character binds dedicated preset and model profile with graceful fallback', async t => {
  const { repo, workspace } = createRepo('char-bind', t);
  const { library, snapshot } = await loadLibraryEditor(repo);
  const customPreset = buildBardBasePreset('专属绑定预设');
  await saveLibrary(
    repo,
    {
      activeId: library.activeId,
      items: [...library.items, { id: 'preset-bound-1', preset: customPreset }],
    },
    snapshot,
  );

  await saveProfile(
    repo,
    {
      id: 'prof-bound',
      name: '专属模型',
      config: {
        kind: 'openai',
        baseUrl: 'https://example.invalid/v1',
        model: 'gpt-4o-mini',
      },
    },
    'sk-bound-test-key',
    false,
  );
  await saveProfile(
    repo,
    {
      id: 'prof-global',
      name: '全局默认模型',
      config: {
        kind: 'openai',
        baseUrl: 'https://global.invalid/v1',
        model: 'gpt-4.1',
      },
    },
    'sk-global-test-key',
    true,
  );
  await activateProfile(repo, 'prof-global');

  const boundChar = (await workspace.save({
    ...stamp('character'),
    id: 'c-bound',
    kind: 'character',
    name: '博尔赫斯',
    cardRole: 'bard',
    description: '讲述迷宫与图书馆的作家',
    personality: '',
    scenario: '',
    firstMessage: '',
    exampleDialogue: '',
    presetId: 'preset-bound-1',
    modelProfileId: 'prof-bound',
  })) as Character;

  const loadedPreset = await loadPresetForCharacter(repo, boundChar);
  assert.equal(loadedPreset.isCharacterBound, true);
  assert.equal(loadedPreset.preset.name, '专属绑定预设');

  const loadedModel = await loadModelForCharacter(repo, boundChar);
  assert.equal(loadedModel.isCharacterBound, true);
  assert.equal(loadedModel.config?.model, 'gpt-4o-mini');
  assert.equal(loadedModel.key, 'sk-bound-test-key');

  const fallbackPreset = await loadPresetForCharacter(repo, { ...boundChar, presetId: 'missing-id' });
  assert.equal(fallbackPreset.fallbackMissing, true);
  assert.notEqual(fallbackPreset.preset.name, '专属绑定预设');

  const fallbackModel = await loadModelForCharacter(repo, { ...boundChar, modelProfileId: 'missing-id' });
  assert.equal(fallbackModel.isCharacterBound, false);
  assert.equal(fallbackModel.fallbackMissing, true);
  assert.equal(fallbackModel.config?.model, 'gpt-4.1');
});

test('Bard compilation & import naturally binds Bard preset + worldbook, and cascade delete selectively removes them', async t => {
  const { repo, workspace } = createRepo('bard-cascade', t);
  await saveProfile(
    repo,
    {
      id: 'prof-bard-test',
      name: '测试模型',
      config: {
        kind: 'openai',
        baseUrl: 'https://example.invalid/v1',
        model: 'gpt-4.1',
      },
    },
    'sk-bard-test-key',
    true,
  );

  const mockJson = JSON.stringify({
    authorName: '汪曾祺',
    tagline: '冲淡雅致、草木鱼虫皆入文章的散文叙事家',
    character: {
      name: '汪曾祺',
      description: '精通旧京与高邮风物掌故的作家。',
      personality: '从容幽默，短句白描，重日常烟火气。',
      scenario: '与 {{user}} 围炉喝茶，娓娓道来一段人间故事。',
      firstMessage: '{{user}}，茶刚沏好，今天想听哪一段？',
      exampleDialogue: '<START>\n{{user}}: 说说梅雨吧\n{{char}}: 高邮的梅雨下起来不急不躁。',
      tags: ['散文', '市井风物'],
    },
    worldBook: {
      title: '汪曾祺 · 知识面与文风档案',
      entries: [
        {
          title: '草木与风物底色',
          content: '常写咸鸭蛋、栀子花、旧茶馆与昆明西南联大旧事。',
          mode: 'always',
          keywords: [],
          placement: 'before',
          priority: 10,
        },
        {
          title: '饮食掌故',
          content: '写食物不堆砌华丽辞藻，重质地、火候与做菜人的性情。',
          mode: 'keyword',
          keywords: ['食物', '茶', '鸭蛋'],
          placement: 'before',
          priority: 20,
        },
      ],
    },
    stylePack: {
      name: '汪曾祺 · 叙事文风层',
      description: '白描短句与留白克制',
      blocks: [
        { name: '句法与留白', content: '多用简净短句，少用感叹号与说教结语。', position: 'before' },
      ],
    },
  });

  const compiled = await compileBardPackage({
    repository: repo,
    rawInput: '汪曾祺',
    storyTopic: '江南小城雨夜',
    generateFn: async () => mockJson,
  });
  assert.equal(compiled.pkg.authorName, '汪曾祺');
  assert.equal(compiled.pkg.character.cardRole, 'bard');
  assert.equal(compiled.pkg.worldBook.entries.length, 2);

  const imported = await importCompiledBardPackage(workspace, repo, compiled.pkg, {
    createMainSession: true,
    saveToLibrary: true,
  });
  assert.equal(imported.character.cardRole, 'bard');
  assert.ok(imported.character.presetId);
  assert.ok(imported.worldBook?.book.id);
  assert.ok(imported.mainSession?.id);
  assert.equal(imported.mainSession?.characterStateConfig, undefined);

  const savedAgain = await saveCompiledBardToLibrary(repo, compiled.pkg, { overwriteByName: true });
  assert.equal(savedAgain.length, 3);

  const allRecords = await repo.list();
  const { library: beforeLib } = await loadLibraryEditor(repo);
  const impact = characterImpact(allRecords, imported.character.id, { presetLibrary: beforeLib });
  assert.equal(impact.sessions.length, 1);
  assert.equal(impact.worldBooks.length, 1);
  assert.equal(impact.preset?.id, imported.character.presetId);

  await deleteCharacter(repo, imported.character, {
    deleteSessionIds: impact.sessions.map(s => s.id),
    deleteWorldBookIds: impact.worldBooks.map(w => w.id),
    deletePresetId: impact.preset?.id ?? null,
  });

  const remaining = await repo.list();
  assert.equal(
    remaining.some(r => r.kind === 'character' && r.id === imported.character.id && !r.deletedAt),
    false,
  );
  assert.equal(
    remaining.some(r => r.kind === 'session' && r.id === imported.mainSession?.id && !r.deletedAt),
    false,
  );
  assert.equal(
    remaining.some(r => r.kind === 'worldBook' && r.id === imported.worldBook?.book.id && !r.deletedAt),
    false,
  );
  const { library: afterLib } = await loadLibraryEditor(repo);
  assert.equal(
    afterLib.items.some(i => i.id === imported.character.presetId),
    false,
  );
});

test('UI structural contracts: portal session menu, de-duplicated character card/editor icons, clean notes status', () => {
  const homeSrc = readFileSync(join(process.cwd(), 'src/workspace-home.tsx'), 'utf8');
  assert.ok(homeSrc.includes('createPortal'));
  assert.ok(homeSrc.includes('name="preset"'));
  assert.ok(homeSrc.includes('name="api"'));
  assert.ok(homeSrc.includes('onDeleteCharacter'));
  assert.equal(homeSrc.includes('aria-label="人物资料编辑"'), false);

  const uiSrc = readFileSync(join(process.cwd(), 'src/ui.tsx'), 'utf8');
  assert.ok(uiSrc.includes('CharacterDeleteModal'));

  const editorSrc = readFileSync(join(process.cwd(), 'src/character-editor.tsx'), 'utf8');
  assert.ok(editorSrc.includes('name="mask"'));
  assert.ok(editorSrc.includes('name="preset"'));
  assert.ok(editorSrc.includes('name="api"'));
  assert.equal(editorSrc.includes('导出 PNG 卡'), false);

  const workshopSrc = readFileSync(join(process.cwd(), 'src/workshop-panel.tsx'), 'utf8');
  assert.ok(workshopSrc.includes('WorkshopBardView'));
  assert.equal(workshopSrc.includes('仅保存于本机'), false);

  const bardViewSrc = readFileSync(join(process.cwd(), 'src/workshop-bard-view.tsx'), 'utf8');
  assert.ok(bardViewSrc.includes('parseBardStyleFileContent'));
  assert.ok(bardViewSrc.includes('.txt,.md,.markdown,.json'));
  assert.ok(bardViewSrc.includes('文风 Prompt'));
  assert.ok(bardViewSrc.includes('作品节选'));
  assert.ok(bardViewSrc.includes('生平与背景'));
  assert.ok(bardViewSrc.includes('作家姓名'));
});

test('Bard structured compile: file parser, verbatim stylometric prompt mounting, and excerpt preservation', async t => {
  // 1. parseBardStyleFileContent handles JSON prompt, Markdown prompt, and plain excerpt
  const parsedJson = parseBardStyleFileContent(
    JSON.stringify({ stylePrompt: '短句为主，克制白描，禁止现代网络流行语。' }),
    'wang_style.json',
  );
  assert.equal(parsedJson.suggestedMode, 'prompt');
  assert.equal(parsedJson.text, '短句为主，克制白描，禁止现代网络流行语。');

  const parsedMd = parseBardStyleFileContent(
    '# 文风规则\n- 平均句长 12~18 字\n- 禁止使用夸张修辞',
    'notes.md',
  );
  assert.equal(parsedMd.suggestedMode, 'prompt');

  const parsedExcerpt = parseBardStyleFileContent(
    '夏天的雨落下来，院子里的栀子花白得晃眼，檐水滴答成一线。',
    'chapter1.txt',
  );
  assert.equal(parsedExcerpt.suggestedMode, 'excerpt');

  const { repo, workspace } = createRepo('bard-structured', t);
  await saveProfile(
    repo,
    {
      id: 'prof-bard-structured',
      name: '测试模型',
      config: {
        kind: 'openai',
        baseUrl: 'https://example.invalid/v1',
        model: 'gpt-4.1',
      },
    },
    'sk-bard-structured-key',
    true,
  );

  const mockJson = JSON.stringify({
    authorName: '张爱玲',
    tagline: '苍凉华美的都市世相写手',
    character: {
      name: '张爱玲',
      description: '旧上海公寓窗边观照世相的写作者。',
      personality: '冷眼旁观，善用参差对照与衣饰器物映照人心。',
      scenario: '孤岛时期的上海洋房，留声机缓缓转动。',
      firstMessage: '电车叮叮当当驶过公寓楼下，窗帘半卷着。你想从哪一桩旧事听起？',
      exampleDialogue: '{{char}}：“月光照在旧绸子上，总像隔了一层灰。”',
      systemPrompt: '以作家视角展开长篇叙事，避免打破第四面墙。',
      tags: ['游吟诗人', '民国都市'],
    },
    worldBook: {
      title: '张爱玲 · 时代与意象档案',
      entries: [
        {
          title: '旧上海公寓日常',
          content: '写衣料色彩、电车声、月光与亲戚间的微妙算计。',
          mode: 'always',
          keywords: [],
          placement: 'before',
          priority: 10,
        },
      ],
    },
    stylePack: {
      name: '张爱玲 · 叙事文风层',
      description: '参差对照与冷隽意象',
      depth0Cue: '保持冷隽参差的叙述腔调，以器物光影带出心理暗涌。',
      blocks: [
        { name: '叙事视角补充', content: '段尾留一笔冷峭收束。', position: 'before' },
      ],
    },
  });

  // 2. Prompt mode uses bare-mount: ONLY verbatim stylometric prompt block, zero extra style patches/worldBook/personality
  const stylometricPrompt = '【Stylometric Transfer】高频使用色彩通感与冷冽比喻；句子长短交错；禁止廉价鸡汤式总结。';
  let capturedUserPrompt = '';
  const compiledPromptMode = await compileBardPackage({
    repository: repo,
    authorName: '张爱玲',
    biography: '1920年生于上海，成长于没落贵族家庭，善写乱世都市中的男女心事。',
    styleSource: stylometricPrompt,
    styleSourceMode: 'prompt',
    styleFileName: 'eileen_stylometry.md',
    storyTopic: '民国旧上海豪门婚约',
    generateFn: async (_config, _key, system, turns) => {
      capturedUserPrompt = [system, ...turns.map(t => t.text)].join('\n');
      return mockJson;
    },
  });

  assert.equal(compiledPromptMode.pkg.authorName, '张爱玲');
  assert.equal(compiledPromptMode.pkg.styleSourceMode, 'prompt');
  assert.equal(compiledPromptMode.pkg.directPromptMounted, true);
  assert.equal(compiledPromptMode.pkg.stylePack.blocks.length, 1);
  assert.equal(compiledPromptMode.pkg.stylePack.blocks[0]?.content, stylometricPrompt);
  assert.ok(compiledPromptMode.pkg.stylePack.blocks[0]?.name.includes('原文直挂'));
  assert.equal(compiledPromptMode.pkg.worldBook.entries.length, 0);
  assert.equal(compiledPromptMode.pkg.character.personality, '');
  assert.equal(compiledPromptMode.pkg.character.exampleDialogue, '');
  assert.ok(capturedUserPrompt.includes('张爱玲'));
  assert.ok(capturedUserPrompt.includes('没落贵族家庭'));
  assert.ok(capturedUserPrompt.includes('民国旧上海豪门婚约'));

  const importedBare = await importCompiledBardPackage(workspace, repo, compiledPromptMode.pkg);
  assert.equal(importedBare.worldBook, undefined);
  assert.equal(importedBare.libraryItems.length, 2);
  assert.equal(
    importedBare.libraryItems.some(item => item.kind === 'worldbook'),
    false,
  );
  const barePreset = await loadPresetForCharacter(repo, importedBare.character);
  assert.ok(barePreset.preset.blocks.some(b => b.content === stylometricPrompt));
  assert.equal(
    barePreset.preset.blocks.some(
      b =>
        b.sourceIdentifier === MODULAR_BLOCK_IDS.base01 ||
        b.sourceIdentifier === MODULAR_BLOCK_IDS.base02 ||
        b.sourceIdentifier === MODULAR_BLOCK_IDS.base03 ||
        b.sourceIdentifier === MODULAR_BLOCK_IDS.modelPatch ||
        b.sourceIdentifier === MODULAR_BLOCK_IDS.depth0Cue,
    ),
    false,
  );
  assert.ok(barePreset.preset.blocks.some(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base04Output));
  const resolvedBarePreset = resolveModularPresetForModel(barePreset.preset, 'gemini-2.5-pro', 'gemini');
  assert.equal(
    resolvedBarePreset.blocks.some(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.modelPatch),
    false,
  );

  // 3. Excerpt mode preserves lossless always-on excerpt entry, worldBook, personality, extra style blocks, and full Bard base preset
  const excerptText = '三十年前的月亮早已沉下去，三十年前的人也死了，然而三十年前的故事还没完——完不了。';
  const compiledExcerptMode = await compileBardPackage({
    repository: repo,
    authorName: '张爱玲（节选版）',
    styleSource: excerptText,
    styleSourceMode: 'excerpt',
    storyTopic: '民国旧上海',
    generateFn: async () => mockJson,
  });

  assert.equal(compiledExcerptMode.pkg.styleSourceMode, 'excerpt');
  assert.equal(Boolean(compiledExcerptMode.pkg.directPromptMounted), false);
  assert.equal(compiledExcerptMode.pkg.worldBook.entries[0]?.mode, 'always');
  assert.ok(compiledExcerptMode.pkg.worldBook.entries[0]?.content.includes(excerptText));
  assert.ok(compiledExcerptMode.pkg.character.personality.length > 0);
  assert.ok(compiledExcerptMode.pkg.stylePack.blocks.length >= 2);

  const importedExcerpt = await importCompiledBardPackage(workspace, repo, compiledExcerptMode.pkg);
  assert.ok(importedExcerpt.worldBook);
  assert.equal(importedExcerpt.libraryItems.length, 3);
  const fullBardPreset = await loadPresetForCharacter(repo, importedExcerpt.character);
  assert.ok(fullBardPreset.preset.blocks.some(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base01));
});

