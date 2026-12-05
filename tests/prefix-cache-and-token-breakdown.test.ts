import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { stamp, type WorldBook, type WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import { stepTurn } from '../src/psychology-core/engine';
import { createCoreConfig, createInitialState } from '../src/psychology-core/presets';
import { saveSessionCore } from '../src/services/psychology/core-adapter';
import { createConversation } from '../src/services/memory/conversations';
import { formatPreview } from '../src/services/context';
import { saveGlobalRoleProfiles } from '../src/services/model-profiles';
import { createDefaultPreset, parsePreset } from '../src/services/preset';
import { providerPayload, supportsExplicitCacheControl } from '../src/services/provider-payload';
import { prepareContext } from '../src/services/request-context';
import { estimateTokens } from '../src/services/token-budget';
import { Workspace } from '../src/services/workspace';

test('Prefix-cache layout keeps Tier 1 + prior history byte-identical across keyword/summary/psychology updates', async () => {
  const repository = new Repository('prefix-cache-' + crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    const actor = await workspace.character('沈砚', '海港灯塔守望者');
    const session = await createConversation(repository, actor.id, '主线', '暴雨夜的灯塔', { type: 'main' });

    const psychCfg = createCoreConfig('沈砚', 'normal', {
      enabled: true,
      profile: {
        coreWound: '失去旧船员',
        coreFear: '再次被抛下',
        hardLimits: '不伤害无辜者',
        preferences: '偏爱克制试探',
      },
    });
    await saveSessionCore(repository, session.id, psychCfg);

    const book: WorldBook = {
      ...stamp('worldBook'),
      kind: 'worldBook',
      title: '灯塔设定集',
      enabled: true,
      binding: 'character',
      targetId: actor.id,
    };
    const staticEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '灯塔常驻公理',
      content: '灯塔顶层铁门夜间从内反锁。',
      category: 'setting',
      enabled: true,
      mode: 'always',
      placement: 'before',
    };
    const keywordEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '暗门暗语',
      content: '面对 {{user}} 时若提起铜钥匙，暗门机关才会解锁。',
      category: 'setting',
      enabled: true,
      mode: 'keyword',
      keywords: ['铜钥匙'],
      placement: 'before',
    };
    await repository.putMany([book, staticEntry, keywordEntry]);

    const u1 = await workspace.message(session.id, '你好，今晚风好大。', 'user');
    const a1 = await workspace.message(session.id, '他点亮煤油灯，示意你先烤火。', 'assistant');

    const preset = parsePreset({
      prompts: [
        { identifier: 'main', content: '你扮演 {{char}}，保持电影感叙事。' },
        { identifier: 'worldInfoBefore', marker: true },
        { identifier: 'charDescription', marker: true },
        { identifier: 'chatHistory', marker: true },
      ],
    });
    const config = {
      kind: 'openai' as const,
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'anthropic/claude-sonnet-4',
      stream: false,
      contextTokens: 32768,
      maxTokens: 1024,
    };
    await repository.setSetting('modelConfig', config);

    // Turn 2a: no keyword match, initial sanity=75
    const records1 = await repository.list();
    const liveSess1 = records1.find(r => r.kind === 'session' && r.id === session.id) as typeof session;
    const ctx1 = await prepareContext(repository, actor, liveSess1, preset, records1, [
      { role: 'user', text: u1.text, messageId: u1.id },
      { role: 'assistant', text: a1.text, messageId: a1.id },
      { role: 'user', text: '炉火很暖和。' },
    ]);

    // Turn 2b: advance psychology state + trigger keyword world entry + scene state
    const stepped = stepTurn(liveSess1.characterState!, psychCfg, {
      sanity: 58,
      subtext: '必须试探她为何知道灯塔',
      reason: '试探反应',
    });
    await saveSessionCore(repository, session.id, psychCfg, stepped.state);
    const records2 = await repository.list();
    const liveSess2 = records2.find(r => r.kind === 'session' && r.id === session.id) as typeof session;

    const ctx2 = await prepareContext(repository, actor, liveSess2, preset, records2, [
      { role: 'user', text: u1.text, messageId: u1.id },
      { role: 'assistant', text: a1.text, messageId: a1.id },
      { role: 'user', text: '我在找那把铜钥匙。' },
    ]);

    // Verify prefix up through a1 is 100% byte-identical between ctx1 and ctx2!
    const a1Idx1 = ctx1.turns.findIndex(t => t.messageId === a1.id);
    const a1Idx2 = ctx2.turns.findIndex(t => t.messageId === a1.id);
    assert.ok(a1Idx1 > 0 && a1Idx1 === a1Idx2, 'History prefix index through a1 should be identical');
    assert.deepEqual(
      ctx2.turns.slice(0, a1Idx2 + 1).map(t => ({ role: t.role, text: t.text, cacheBreakpoint: t.cacheBreakpoint })),
      ctx1.turns.slice(0, a1Idx1 + 1).map(t => ({ role: t.role, text: t.text, cacheBreakpoint: t.cacheBreakpoint })),
    );

    // Static world entry stays in Tier 1 (before chat history), keyword world entry demoted to @Depth 2 (after a1, before latest user turn)
    const staticIdx = ctx2.turns.findIndex(t => t.text.includes('灯塔顶层铁门'));
    const keywordIdx = ctx2.turns.findIndex(t => t.text.includes('暗门机关才会解锁'));
    const lastUserIdx = ctx2.turns.map(t => t.role).lastIndexOf('user');
    assert.ok(staticIdx >= 0 && staticIdx < a1Idx2, 'always world entry stays in Tier 1 prefix');
    assert.ok(keywordIdx > a1Idx2 && keywordIdx < lastUserIdx, 'keyword world entry must be injected at @Depth 2');
    assert.ok(!ctx2.turns[keywordIdx].text.includes('{{user}}'), 'Macros in @Depth 2 dynamic world entries must still expand');

    // Verify cacheBreakpoint tags & OpenRouter Claude cache_control emission
    const bpStaticCount = ctx2.turns.filter(t => t.cacheBreakpoint === 'static').length;
    const bpHistCount = ctx2.turns.filter(t => t.cacheBreakpoint === 'history').length;
    assert.equal(bpStaticCount, 1);
    assert.equal(bpHistCount, 1);
    assert.equal(ctx2.turns[a1Idx2].cacheBreakpoint, 'history');

    const payload = providerPayload(config, ctx2.system, ctx2.turns, false) as any;
    const cachedMsgs = payload.messages.filter((m: any) => Array.isArray(m.content) && m.content[0]?.cache_control?.type === 'ephemeral');
    assert.equal(cachedMsgs.length, 2, 'Should emit exactly 2 ephemeral cache_control breakpoints for OpenRouter Claude');

    // Verify plain OpenAI endpoint stays plain string content
    assert.equal(supportsExplicitCacheControl({ kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' }), false);
    const plainPayload = providerPayload({ ...config, baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o' }, ctx2.system, ctx2.turns, false) as any;
    assert.ok(plainPayload.messages.every((m: any) => typeof m.content === 'string'));
  } finally {
    await repository.close();
  }
});

test('Dynamic world entries still respect worldPlacementAllowed marker gating', async () => {
  const repository = new Repository('dynamic-wi-gate-' + crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    const actor = await workspace.character('门禁角色', '');
    const session = await workspace.session(actor.id, '门禁测试', '');
    const book: WorldBook = {
      ...stamp('worldBook'),
      kind: 'worldBook',
      title: '关键词书',
      enabled: true,
      binding: 'character',
      targetId: actor.id,
    };
    const kwEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '密室词条',
      content: '密室机关密码是 0421。',
      category: 'setting',
      enabled: true,
      mode: 'keyword',
      keywords: ['密室'],
      placement: 'before',
    };
    await repository.putMany([book, kwEntry]);
    const u = await workspace.message(session.id, '看看密室怎么开');
    const noBeforePreset = parsePreset({
      prompts: [
        { identifier: 'main', content: '测试' },
        { identifier: 'chatHistory', marker: true },
      ],
    });
    const ctxBlocked = await prepareContext(repository, actor, session, noBeforePreset, await repository.list(), [u]);
    assert.ok(!ctxBlocked.turns.some(t => t.text.includes('0421')));
    assert.ok(ctxBlocked.report.some(r => r.startsWith('未加入 · 密室词条')));
  } finally {
    await repository.close();
  }
});

test('Calibrated estimateTokens, TokenBreakdown, formatPreview, and cost hints work together cleanly', async () => {
  const zhSample = '一'.repeat(1000);
  const enSample = 'a'.repeat(350);
  assert.equal(estimateTokens(zhSample), 950);
  assert.equal(estimateTokens(enSample), 100);

  const repository = new Repository('token-breakdown-' + crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    const actor = await workspace.character('算力侦探', '擅长推断线索的顾问。'.repeat(20));
    const s0 = await workspace.session(actor.id, '开销诊断', '阴雨的事务所');
    const session = await workspace.save({ ...s0, autoSummary: true, autoScene: true });
    await workspace.message(session.id, '帮我看下最近的案卷', 'user');
    await workspace.message(session.id, '他把案卷推到台灯下。', 'assistant');

    const config = {
      kind: 'openai' as const,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-5',
      reasoningEffort: 'xhigh' as const,
      contextTokens: 32768,
      maxTokens: 1024,
    };
    await repository.setSetting('modelConfig', config);

    const ctx = await prepareContext(
      repository,
      actor,
      session,
      createDefaultPreset(),
      await repository.list(),
      [
        ...(await repository.list()).filter((r): r is any => r.kind === 'message' && r.sessionId === session.id),
        { role: 'user', text: '继续分析下一条线索。' },
      ],
    );

    assert.ok(ctx.tokenBreakdown, 'PreparedRequestContext must include tokenBreakdown');
    assert.ok(ctx.tokenBreakdown!.totalEstimatedTokens > 0);
    assert.ok(ctx.tokenBreakdown!.cacheablePrefixTokens > 0);
    assert.ok(ctx.tokenBreakdown!.cacheableRatio > 0 && ctx.tokenBreakdown!.cacheableRatio <= 1);
    assert.ok(ctx.tokenBreakdown!.items.some(i => i.category === 'history'));
    assert.ok(ctx.tokenBreakdown!.hints.some(h => h.includes('xhigh')));
    assert.ok(ctx.tokenBreakdown!.hints.some(h => h.includes('自动总结') && h.includes('自动场景提取')));

    const preview = formatPreview(config.model, config.kind, ctx);
    assert.ok(preview.includes('Token 构成估算：'));
    assert.ok(preview.includes('可缓存前缀约'));

    // Once dedicated background profiles are configured, the unsplit warning clears
    await saveGlobalRoleProfiles(repository, { summaryProfileId: 'sum-mini', sceneProfileId: 'scene-mini' });
    const ctxSplit = await prepareContext(
      repository,
      actor,
      session,
      createDefaultPreset(),
      await repository.list(),
      [{ role: 'user', text: '测试分流提示' }],
    );
    assert.ok(!ctxSplit.tokenBreakdown!.hints.some(h => h.includes('自动总结')));
  } finally {
    await repository.close();
  }
});

test('Dead code cleanup contracts: conversation-menu.tsx and OneShotParameterDialog are removed', () => {
  const root = process.cwd();
  assert.equal(fs.existsSync(path.join(root, 'src/conversation-menu.tsx')), false);
  const homeSrc = fs.readFileSync(path.join(root, 'src/workspace-home.tsx'), 'utf8');
  assert.equal(homeSrc.includes('conversation-menu'), false);
  const paramEditorSrc = fs.readFileSync(path.join(root, 'src/generation-parameter-editor.tsx'), 'utf8');
  assert.equal(paramEditorSrc.includes('OneShotParameterDialog'), false);
  assert.equal(paramEditorSrc.includes('→ 本次'), false);
  const composerSrc = fs.readFileSync(path.join(root, 'src/chat-composer.tsx'), 'utf8');
  assert.equal(composerSrc.includes('hasOnceParams'), false);
  const uiSrc = fs.readFileSync(path.join(root, 'src/ui.tsx'), 'utf8');
  assert.ok(uiSrc.includes('token-breakdown-card'));
});
