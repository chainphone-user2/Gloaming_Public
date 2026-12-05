import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildOpeningGuideTemplate,
  hasActiveGuide,
  summarizeSceneState,
} from '../src/core/guide';
import { MODULAR_BLOCK_IDS } from '../src/core/modular-preset';
import { Repository } from '../src/data/repository';
import {
  applyGuidePipeline,
  getRegisteredGuideTemplates,
  loadCustomGuideTags,
  saveCustomGuideTags,
} from '../src/services/guide';
import type { ChatTurn } from '../src/services/provider';

test('applyGuidePipeline places sceneState at @Depth 2 and Guide tail at @Depth 0', () => {
  const baseTurns: ChatTurn[] = [
    { role: 'system', text: '底座 01', presetBlock: MODULAR_BLOCK_IDS.base01 },
    { role: 'user', text: '第一句输入' },
    { role: 'assistant', text: '[十月初七 · 22:00 · 书房]\n\n旧回复内容。' },
    { role: 'user', text: '最新用户输入' },
    {
      role: 'system',
      text: '# Output Format [Scene Header + Prose]\n首行输出单行方括号场记头',
      presetBlock: MODULAR_BLOCK_IDS.base04Output,
    },
  ];

  const result = applyGuidePipeline({
    turns: baseTurns,
    generationType: 'normal',
    sceneStateText: '时间：十月初七 23:40\n地点：玻璃温室\n手持物：修枝剪',
    guideState: {
      version: 1,
      pacing: 'slow',
      activeTagIds: ['tag-1'],
      nextInstruction: '本轮只写到试探停手为止',
    },
    customTags: [{ id: 'tag-1', label: '精简字数', instruction: '控制在 350 字以内。' }],
  });

  const sceneIdx = result.turns.findIndex(t => t.text.includes('当前场景连续性状态'));
  const latestUserIdx = result.turns.findIndex(t => t.text === '最新用户输入');
  const tailIdx = result.turns.length - 1;

  assert.ok(sceneIdx >= 0 && sceneIdx < latestUserIdx, 'sceneState must appear before latest user turn (@Depth 2)');
  assert.match(result.turns[tailIdx].text, /微距慢放/);
  assert.match(result.turns[tailIdx].text, /精简字数/);
  assert.match(result.turns[tailIdx].text, /本轮只写到试探停手为止/);
});

test('applyGuidePipeline suppresses duplicate scene header on continue and keeps nextInstruction', () => {
  const turns: ChatTurn[] = [
    { role: 'user', text: '你好' },
    { role: 'assistant', text: '[十月初七 · 23:40 · 玻璃温室]\n\n他抬手按住门框，未完待续' },
    { role: 'user', text: '请从断点继续' },
    {
      role: 'system',
      text: '# Output Format [Scene Header + Prose]\n首行输出单行方括号场记头',
      presetBlock: MODULAR_BLOCK_IDS.base04Output,
    },
    {
      role: 'system',
      text: '[Narrative Craft Cue]\n首行输出 [日期 · 时间 · 地点] 单行场记并空一行接正文。',
      presetBlock: MODULAR_BLOCK_IDS.depth0Cue,
    },
  ];

  const res = applyGuidePipeline({
    turns,
    generationType: 'continue',
    guideState: {
      version: 1,
      pacing: 'normal',
      activeTagIds: [],
      nextInstruction: '接着往下写，让对方突然冷笑',
    },
    customTags: [],
  });

  const fullText = res.turns.map(t => t.text).join('\n');
  assert.doesNotMatch(fullText, /首行输出 \[日期 · 时间 · 地点\] 单行场记/);
  assert.match(fullText, /无缝续写模式/);
  assert.match(fullText, /接着往下写，让对方突然冷笑/);
  assert.ok(res.report.some(line => line.includes('续写保护')));
});

test('custom Guide tags default to empty with reserved template interface and persist cleanly', async () => {
  const repo = new Repository('guide-test-' + crypto.randomUUID());
  try {
    assert.equal(getRegisteredGuideTemplates().length, 0);
    const initial = await loadCustomGuideTags(repo);
    assert.deepEqual(initial, []);

    const saved = await saveCustomGuideTags(repo, [
      { id: 't1', label: '去翻译腔', instruction: '避免见鬼、我的朋友等西式译制腔。' },
    ]);
    assert.equal(saved.length, 1);
    const reloaded = await loadCustomGuideTags(repo);
    assert.equal(reloaded[0].label, '去翻译腔');
  } finally {
    await repo.close();
  }
});

test('opening guide template and scene state summarizer match exact product spec', () => {
  const tpl = buildOpeningGuideTemplate('沈砚', '林迟');
  assert.equal(
    tpl,
    '开场场景 -  时间 / 地点 / 环境气氛\n人物状态 -\n沈砚 ：   \n林迟 ：\n对话主题 / 起因 - ',
  );
  assert.equal(summarizeSceneState('时间：深夜 23:40\n地点：玻璃温室\n手持物：修枝剪'), '深夜 23:40 · 玻璃温室');
  assert.equal(hasActiveGuide({ version: 1, pacing: 'normal', activeTagIds: [], nextInstruction: '' }), false);
  assert.equal(hasActiveGuide({ version: 1, pacing: 'transition', activeTagIds: [], nextInstruction: '' }), true);
  // Orphan tag IDs should not falsely trigger active indicator when validTagIds is provided
  assert.equal(
    hasActiveGuide({ version: 1, pacing: 'normal', activeTagIds: ['deleted-tag'], nextInstruction: '' }, false, new Set(['alive-tag'])),
    false,
  );
  assert.equal(
    hasActiveGuide({ version: 1, pacing: 'normal', activeTagIds: ['alive-tag'], nextInstruction: '' }, false, new Set(['alive-tag'])),
    true,
  );
});

test('applyGuidePipeline handles standalone nw_base_04_output and preserves Prose Only output rules on continue', () => {
  const standaloneRes = applyGuidePipeline({
    turns: [
      { role: 'user', text: '继续' },
      {
        role: 'system',
        text: '# Output Format [Scene Header + Prose]\n首行输出单行方括号场记头',
        presetBlock: 'nw_base_04_output',
      },
    ],
    generationType: 'continue',
    customTags: [],
  });
  assert.match(standaloneRes.turns.map(t => t.text).join('\n'), /无缝续写模式/);

  const proseOnlyRes = applyGuidePipeline({
    turns: [
      { role: 'user', text: '继续' },
      {
        role: 'system',
        text: '# Output Format [Prose Only]\n直接输出简体中文小说正文，每段不超过 3 句。',
        presetBlock: MODULAR_BLOCK_IDS.base04Output,
      },
    ],
    generationType: 'continue',
    customTags: [],
  });
  assert.match(proseOnlyRes.turns.map(t => t.text).join('\n'), /每段不超过 3 句/);
});

test('prepareContext keeps static prefix and earlier chat history byte-identical across turns when dynamic memory/scene changes', async () => {
  const { buildModularPreset } = await import('../src/core/modular-preset');
  const { Workspace } = await import('../src/services/workspace');
  const { writeMemory } = await import('../src/services/memory/records');
  const { saveScene } = await import('../src/services/scene');
  const { prepareContext } = await import('../src/services/request-context');

  const repo = new Repository('prefix-cache-test-' + crypto.randomUUID());
  try {
    const w = new Workspace(repo);
    const preset = buildModularPreset({ stylePackId: 'none', modelPatch: 'claude' });
    const char = await w.createCharacter({
      name: '沈砚',
      description: '大理寺卿，沉稳冷峻。',
      personality: '克制敏锐',
      scenario: '旧案专班',
      firstMessage: '',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
    });
    const session = await w.startSession(char, '缓存测试', '雨夜温室', { type: 'main' });
    const m1 = await w.message(session.id, '我们约在灯塔见面。', 'user');
    const m2 = await w.message(session.id, '[十月初七 · 22:00 · 书房]\n\n他点头记下灯塔之约。', 'assistant');
    await writeMemory(repo, session, { text: '灯塔约定：十月初七夜见', sourceIds: [m1.id], status: 'committed' });

    const s1 = await saveScene(repo, session, '时间：22:05\n地点：书房', [{ id: m1.id, text: m1.text }, { id: m2.id, text: m2.text }], 'test');
    const all1 = await repo.list();
    const ctx1 = await prepareContext(
      repo,
      char,
      s1,
      preset,
      all1,
      [
        { role: 'user', text: m1.text, messageId: m1.id },
        { role: 'assistant', text: m2.text, messageId: m2.id },
        { role: 'user', text: '你还记得灯塔的事吗？' },
      ],
    );

    // Turn 2: sceneState changes and query no longer recalls the lighthouse memory
    const s2 = await saveScene(repo, s1, '时间：23:40\n地点：玻璃温室', [{ id: m1.id, text: m1.text }, { id: m2.id, text: m2.text }], 'test');
    const all2 = await repo.list();
    const ctx2 = await prepareContext(
      repo,
      char,
      s2,
      preset,
      all2,
      [
        { role: 'user', text: m1.text, messageId: m1.id },
        { role: 'assistant', text: m2.text, messageId: m2.id },
        { role: 'user', text: '今晚雨下得真大。' },
      ],
    );

    // Every turn from index 0 up through m2 (static prefix + earlier history) must be byte-for-byte identical!
    const m2Idx1 = ctx1.turns.findIndex(t => t.text === m2.text);
    const m2Idx2 = ctx2.turns.findIndex(t => t.text === m2.text);
    assert.ok(m2Idx1 > 0, 'm2 should appear after static preset prefix');
    assert.equal(m2Idx1, m2Idx2, 'static prefix + history length must not shift when dynamic memory/scene changes');
    for (let i = 0; i <= m2Idx1; i++) {
      assert.equal(ctx1.turns[i].role, ctx2.turns[i].role, `role mismatch at index ${i}`);
      assert.equal(ctx1.turns[i].text, ctx2.turns[i].text, `prefix cache broken at index ${i}`);
    }

    // And dynamic memory recall in turn 1 must appear AFTER m2 (before latest user turn), NOT at index 0!
    const memIdx1 = ctx1.turns.findIndex(t => t.text.includes('原生记忆资料'));
    assert.ok(memIdx1 > m2Idx1, 'dynamic nativeMemory must be injected after earlier history (@Depth 2), not unshifted to index 0');
  } finally {
    await repo.close();
  }
});

test('global Director Notes are stored independently of sessions, selected on demand per session, and edits propagate cleanly', async () => {
  const { Workspace } = await import('../src/services/workspace');
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');

  const repo = new Repository('global-director-notes-' + crypto.randomUUID());
  try {
    // 1. Manage global tags with zero characters/sessions
    await saveCustomGuideTags(repo, [
      { id: 'note-concise', label: '精简字数', instruction: '每轮控制在 300 字以内。' },
      { id: 'note-tension', label: '慢热拉扯', instruction: '保持克制试探与留白。' },
    ]);
    const globalTags = await loadCustomGuideTags(repo);
    assert.equal(globalTags.length, 2);

    // 2. Two sessions independently pick and remember their own activeTagIds
    const w = new Workspace(repo);
    const char = await w.createCharacter({
      name: '陆沉',
      description: '冷面法医',
      personality: '理智敏锐',
      scenario: '雨夜解剖室',
      firstMessage: '',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
    });
    const sA = await w.startSession(char, '对话A', '', { type: 'main' });
    const sB = await w.startSession(char, '对话B', '', { type: 'theatre' });

    const savedA = await w.save({
      ...sA,
      guideState: { version: 1, pacing: 'normal', activeTagIds: ['note-concise'], nextInstruction: '' },
    });
    const savedB = await w.save({
      ...sB,
      guideState: { version: 1, pacing: 'normal', activeTagIds: ['note-tension'], nextInstruction: '' },
    });

    // Reload from repo to verify per-session memory
    const records = await repo.list();
    const reloadedA = records.find(r => r.kind === 'session' && r.id === savedA.id);
    const reloadedB = records.find(r => r.kind === 'session' && r.id === savedB.id);
    assert.ok(reloadedA?.kind === 'session' && reloadedB?.kind === 'session');
    assert.deepEqual(reloadedA.guideState?.activeTagIds, ['note-concise']);
    assert.deepEqual(reloadedB.guideState?.activeTagIds, ['note-tension']);

    // 3. Editing a global note automatically propagates to sessions that selected it
    const updatedGlobal = await saveCustomGuideTags(repo, [
      { id: 'note-concise', label: '精简字数', instruction: '每轮控制在 220 字以内，禁止排比总结。' },
      { id: 'note-tension', label: '慢热拉扯', instruction: '保持克制试探与留白。' },
    ]);
    const pipeA = applyGuidePipeline({
      turns: [{ role: 'user', text: '测试' }],
      generationType: 'normal',
      guideState: reloadedA.guideState,
      customTags: updatedGlobal,
    });
    const pipeB = applyGuidePipeline({
      turns: [{ role: 'user', text: '测试' }],
      generationType: 'normal',
      guideState: reloadedB.guideState,
      customTags: updatedGlobal,
    });
    const tailA = pipeA.turns.at(-1)?.text ?? '';
    const tailB = pipeB.turns.at(-1)?.text ?? '';
    assert.match(tailA, /220 字以内/);
    assert.doesNotMatch(tailA, /慢热拉扯/);
    assert.match(tailB, /慢热拉扯/);
    assert.doesNotMatch(tailB, /精简字数/);

    // 4. UI contract: ui.tsx opens DirectorNotesLibrary globally without requiring a session
    const uiSrc = readFileSync(join(process.cwd(), 'src/ui.tsx'), 'utf8');
    assert.ok(uiSrc.includes('onOpenDirectorNotes={()=>DirectorNotesOpen(true)}'));
    assert.ok(uiSrc.includes('<DirectorNotesLibrary'));
    const reconcileSrc = readFileSync(join(process.cwd(), 'src/prompt-reconcile-panel.tsx'), 'utf8');
    assert.ok(reconcileSrc.includes('管理全局库'));
    assert.ok(reconcileSrc.includes('清空勾选'));
  } finally {
    await repo.close();
  }
});

