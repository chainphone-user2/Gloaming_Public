import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Session } from '../src/core/models';
import { Repository } from '../src/data/repository';
import {
  applyCalibration,
  buildCalibrationPrompt,
  compilePrompt,
  createCoreConfig,
  createInitialState,
  extractStateBlock,
  importCoreConfigJson,
  normalizeCoreConfig,
  normalizeCoreState,
  resolveProposal,
  selectActiveStressRules,
  stepTurn,
  stripStateBlock,
} from '../src/psychology-core';
import { branchSession } from '../src/services/branches';
import { replyCandidates, selectReplyCandidate } from '../src/services/reply-candidates';
import { activeArcStates, arcPrompt, emptyArc } from '../src/services/arc/state';
import { extractArc } from '../src/services/arc/extraction';
import { createGenerationCheckpoint } from '../src/services/generation-checkpoint';
import { createConversation } from '../src/services/memory/conversations';
import { batchMessages } from '../src/services/message-actions';
import { createDefaultPreset } from '../src/services/preset';
import {
  calibrateSessionCoreWithAI,
  compileSessionCorePrompt,
  loadUserCoreTemplates,
  readSessionCore,
  resolvePreTurnCoreState,
  saveSessionCore,
  saveUserCoreTemplate,
  setSessionIntimacyActive,
} from '../src/services/psychology/core-adapter';
import { saveCheckpointReply } from '../src/services/reply-recovery';
import { prepareContext } from '../src/services/request-context';
import { Workspace } from '../src/services/workspace';

test('Block A: maxDelta clamping, bounds, frozen guard, and <CharacterState> parsing/stripping', () => {
  const cfg = createCoreConfig('林舟', 'normal', { enabled: true });
  const init = createInitialState(cfg); // sanity=75, trust=35, guardedness=55, bond=20

  const reply = '他沉默地合上日志。\n<CharacterState>{"sanity": 10, "trust": 99, "emotion": "冷峻(6/10) | 眉心微蹙", "subtext": "先观察对方是否知道钥匙的下落", "reason": "对方突然问起灯塔"}</CharacterState>';
  assert.equal(stripStateBlock(reply), '他沉默地合上日志。');
  assert.ok(extractStateBlock(reply));

  const res = stepTurn(init, cfg, reply);
  // sanity maxDelta=15: 75 -> 60 (clamped from 10)
  assert.equal(res.state.values.sanity, 60);
  // trust maxDelta=5: 35 -> 40 (clamped from 99)
  assert.equal(res.state.values.trust, 40);
  assert.equal(res.state.values.emotion, '冷峻(6/10) | 眉心微蹙');
  assert.equal(res.report.clamped.length, 2);
  assert.equal(res.state.subtext?.text, '先观察对方是否知道钥匙的下落');
  assert.equal(res.state.subtext?.turn, 1);

  // Frozen field rejects model edits
  const frozenCfg = { ...cfg, fields: cfg.fields.map(f => (f.key === 'trust' ? { ...f, policy: 'frozen' as const } : f)) };
  const resFrozen = stepTurn(res.state, frozenCfg, { trust: 42 });
  assert.equal(resFrozen.state.values.trust, 40);
  assert.ok(resFrozen.report.rejected.some(line => line.includes('已冻结')));
});

test('Block A: hysteresis stress rules prevent boundary flickering (<40 enter, >=50 exit)', () => {
  const cfg = createCoreConfig('林舟', 'normal', { enabled: true });
  let state = createInitialState(cfg);
  state = applyCalibration(state, cfg, { sanity: 42 });
  assert.deepEqual(state.activeRules, []);

  // Drop to 38 (< 40) -> enters low-sanity
  let r1 = stepTurn(state, cfg, { sanity: 38 });
  assert.deepEqual(r1.report.rulesEntered, ['low-sanity']);
  assert.ok(r1.state.activeRules.includes('low-sanity'));
  const promptActive = compilePrompt(r1.state, cfg);
  assert.ok(promptActive.system.includes('理智防线击穿'));

  // Recover to 45 (>= 40 but < 50) -> MUST STAY ACTIVE (hysteresis!)
  let r2 = stepTurn(r1.state, cfg, { sanity: 45 });
  assert.deepEqual(r2.report.rulesExited, []);
  assert.ok(r2.state.activeRules.includes('low-sanity'));

  // Recover to 50 (>= 50) -> exits cleanly, 0 tokens in prompt
  let r3 = stepTurn(r2.state, cfg, { sanity: 50 });
  assert.deepEqual(r3.report.rulesExited, ['low-sanity']);
  assert.ok(!r3.state.activeRules.includes('low-sanity'));
  const promptInactive = compilePrompt(r3.state, cfg);
  assert.ok(!promptInactive.system.includes('理智防线击穿'));
});

test('Block A: subtext is never pinned in resident system prompt and expires after 1 turn', () => {
  const cfg = createCoreConfig('林舟', 'normal', { enabled: true });
  const init = createInitialState(cfg);

  const t1 = stepTurn(init, cfg, { subtext: '怀疑你在试探我' });
  const p1 = compilePrompt(t1.state, cfg);
  assert.ok(!p1.system.includes('怀疑你在试探我'), 'Subtext must NOT be pinned in resident system prompt');
  assert.ok(p1.subtextNote.includes('怀疑你在试探我'), 'Subtext must appear in one-turn subtextNote');

  // Next turn without new subtext -> expires automatically
  const t2 = stepTurn(t1.state, cfg, { emotion: '平静(1/10) | 放松' });
  assert.equal(t2.state.subtext, undefined);
  const p2 = compilePrompt(t2.state, cfg);
  assert.equal(p2.subtextNote, '');
});

test('Block A: cross-dimension OR tag unlock (high-bond betrayal) + approval in normal mode + 5-turn cooldown in immersive mode', () => {
  // Normal mode: bond stays at 85, trust drops across band 50 -> 45 => unlocks bond_tag into pending approval!
  const normalCfg = createCoreConfig('林舟', 'normal', { enabled: true });
  let state = applyCalibration(createInitialState(normalCfg), normalCfg, {
    bond: 85,
    bond_tag: '深爱依赖',
    trust: 52,
  });
  assert.equal(state.tags.bond, '深爱依赖');

  // Without band crossing -> deferred
  const noCross = stepTurn(state, normalCfg, { trust: 51, bond_tag: '刻骨怨恨' });
  assert.equal(noCross.state.tags.bond, '深爱依赖');
  assert.equal(noCross.state.pending.length, 0);
  assert.ok(noCross.report.deferred.length === 1);

  // Trust drops 51 -> 46 (crosses 50 band!) while bond stays 85 -> unlocks bond_tag for review in normal mode
  const betrayed = stepTurn(noCross.state, normalCfg, { trust: 46, bond_tag: '刻骨怨恨', reason: '发现背叛' });
  assert.equal(betrayed.state.tags.bond, '深爱依赖'); // Still locked until approved
  assert.equal(betrayed.state.pending.length, 1);
  assert.equal(betrayed.state.pending[0].kind, 'tag');
  assert.equal(betrayed.state.pending[0].to, '刻骨怨恨');

  const approved = resolveProposal(betrayed.state, betrayed.state.pending[0].id, true);
  assert.equal(approved.tags.bond, '刻骨怨恨');
  assert.equal(approved.pending.length, 0);

  // Immersive mode: auto-applies on unlock, then enforces 5-turn cooldown!
  const immCfg = createCoreConfig('林舟', 'immersive', { enabled: true, tagCooldownTurns: 5 });
  let immState = applyCalibration(createInitialState(immCfg), immCfg, { bond: 85, bond_tag: '深爱依赖', trust: 52 });
  const imm1 = stepTurn(immState, immCfg, { trust: 47, bond_tag: '由爱生恨' });
  assert.equal(imm1.state.tags.bond, '由爱生恨');
  assert.equal(imm1.state.tagChangedAt.bond, 1);

  // Turn 2 (only 1 turn elapsed < 5): even with another band cross, cooldown blocks tag drift
  const imm2 = stepTurn(imm1.state, immCfg, { trust: 52, bond_tag: '瞬间原谅' });
  assert.equal(imm2.state.tags.bond, '由爱生恨');
  assert.ok(imm2.report.deferred.some(d => d.includes('冷却中')));

  // Advance to turn 6 (elapsed = 5 >= 5): cooldown cleared, cross-band unlocks again
  let cur = imm2.state;
  for (let i = 0; i < 3; i++) cur = stepTurn(cur, immCfg, { emotion: `平稳(${i}/10)` }).state;
  const imm6 = stepTurn(cur, immCfg, { trust: 47, bond_tag: '冷漠疏离' });
  assert.equal(imm6.state.turn, 6);
  assert.equal(imm6.state.tags.bond, '冷漠疏离');
});

test('Block A: NSFW intimacyHint wake-up and 3-turn low-arousal sleep/close suggestion', () => {
  // Immersive mode: auto-activates and auto-sleeps after 3 consecutive turns with arousal < 15
  const immCfg = createCoreConfig('林舟', 'immersive', { enabled: true });
  let s = createInitialState(immCfg);
  assert.equal(s.intimacyActive, false);
  assert.ok(!compilePrompt(s, immCfg).system.includes('心理接纳度'));

  let r = stepTurn(s, immCfg, { intimacyHint: true });
  assert.equal(r.report.intimacy, 'activated');
  assert.equal(r.state.intimacyActive, true);
  assert.ok(compilePrompt(r.state, immCfg).system.includes('心理接纳度'));

  // Turn 1 low arousal (10 < 15) -> streak=1
  r = stepTurn(r.state, immCfg, { arousal: 10 });
  assert.equal(r.state.intimacyLowStreak, 1);
  assert.equal(r.state.intimacyActive, true);

  // Turn 2 high arousal (25 >= 15) -> resets streak to 0!
  r = stepTurn(r.state, immCfg, { arousal: 25 });
  assert.equal(r.state.intimacyLowStreak, 0);

  // 3 consecutive turns below 15 -> sleeps automatically
  r = stepTurn(r.state, immCfg, { arousal: 10 });
  assert.equal(r.state.intimacyLowStreak, 1);
  r = stepTurn(r.state, immCfg, { arousal: 5 });
  assert.equal(r.state.intimacyLowStreak, 2);
  r = stepTurn(r.state, immCfg, { arousal: 0 });
  assert.equal(r.report.intimacy, 'slept');
  assert.equal(r.state.intimacyActive, false);
  assert.equal(r.state.intimacyLowStreak, 0);

  // Normal mode: suggests open & suggests close instead of mutating silently
  const normCfg = createCoreConfig('林舟', 'normal', { enabled: true });
  let ns = createInitialState(normCfg);
  let nr = stepTurn(ns, normCfg, { intimacyHint: true });
  assert.equal(nr.report.intimacy, 'suggested');
  assert.equal(nr.state.intimacyActive, false);
  assert.equal(nr.state.intimacySuggested, true);
});

test('Block A: calibration bypasses maxDelta and fault-tolerant normalizers handle legacy/corrupt data', () => {
  const cfg = createCoreConfig('林舟', 'normal', { enabled: true });
  const init = createInitialState(cfg);
  const calibrated = applyCalibration(init, cfg, {
    sanity: 30,
    bond: 90,
    bond_tag: '生死相依',
    trust: 88,
    guardedness: 10,
    emotion: '疲惫却安心(6/10) | 靠在门框上',
  });
  // Bypassed maxDelta cleanly
  assert.equal(calibrated.values.bond, 90);
  assert.equal(calibrated.values.trust, 88);
  assert.equal(calibrated.tags.bond, '生死相依');
  assert.ok(calibrated.activeRules.includes('low-sanity'));

  // Corrupt / legacy objects never throw
  const safeCfg = normalizeCoreConfig({ legacyElias: true, mode: 'unknown' }, '沈砚');
  assert.equal(safeCfg.characterName, '沈砚');
  assert.equal(safeCfg.mode, 'normal');
  assert.equal(safeCfg.fields.length, 9);

  const safeState = normalizeCoreState({ values: { sanity: 999, trust: 'bad' }, activeRules: ['nonexistent'] }, safeCfg);
  assert.equal(safeState.values.sanity, 100);
  assert.equal(safeState.values.trust, 35);
  assert.deepEqual(safeState.activeRules, []);
});

test('Block B+E: host regenerate rollback prevents maxDelta double-stacking, deleteMessage rolls back, and prepareContext preview is transparent', async () => {
  const repository = new Repository(crypto.randomUUID());
  const workspace = new Workspace(repository);
  const originalFetch = globalThis.fetch;
  try {
    const actor = await workspace.character('林舟', '灯塔看守人');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    const cfg = createCoreConfig('林舟', 'immersive', { enabled: true });
    const initState = createInitialState(cfg); // sanity=75
    await saveSessionCore(repository, session.id, cfg, { ...initState, values: { ...initState.values, sanity: 45 }, intimacyActive: true, intimacyLowStreak: 1 });

    await workspace.message(session.id, '你到底隐瞒了什么？', 'user');

    // Turn 1 reply drops sanity 45 -> 30 (enters low-sanity < 40) and arousal=5 (streak 1 -> 2)
    const cp1 = createGenerationCheckpoint(session.id, 'demo');
    cp1.text = '他眼神一沉。\n<CharacterState>{"sanity": 20, "arousal": 5, "subtext": "绝不能说出钥匙的事", "reason": "被逼问"}</CharacterState>';
    await saveCheckpointReply(workspace, cp1, false);

    let records = await repository.list();
    let liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const reply1 = records.find((r): r is Message => r.kind === 'message' && r.role === 'assistant')!;
    assert.equal(liveSession.characterState!.values.sanity, 30); // 45 - 15 (maxDelta)
    assert.ok(liveSession.characterState!.activeRules.includes('low-sanity'));
    assert.equal(liveSession.characterState!.intimacyLowStreak, 2);

    // PrepareContext preview transparently reports active stress rule, resident state, and separate 1-turn subtext
    const ctx = await prepareContext(repository, actor, liveSession, createDefaultPreset(), records, [{ role: 'user', text: '继续说' }]);
    assert.ok(ctx.report.some(r => r.includes('人物属性引擎：已启用')));
    assert.ok(ctx.report.some(r => r.includes('已激活应激规则：理智防线击穿')));
    assert.ok(ctx.turns.some(t => t.text.includes('上一轮瞬时潜台词') && t.text.includes('绝不能说出钥匙的事')));

    // Regenerate reply1: MUST roll back to before (sanity=45, streak=1, activeRules=[]), NOT stack from 30!
    const cpRegen = createGenerationCheckpoint(session.id, 'demo', undefined, reply1, 'regenerate');
    cpRegen.text = '他深吸一口气。\n<CharacterState>{"sanity": 44, "arousal": 20, "subtext": "先稳住对方", "reason": "重生成更温和的版本"}</CharacterState>';
    await saveCheckpointReply(workspace, cpRegen, false);

    records = await repository.list();
    liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(liveSession.characterState!.values.sanity, 44);
    assert.deepEqual(liveSession.characterState!.activeRules, []); // rolled back cleanly!
    assert.equal(liveSession.characterState!.intimacyLowStreak, 0); // reset by arousal=20

    // Delete assistant message -> rolls back to before snapshot (sanity=45, streak=1)
    const latestReply = records.find((r): r is Message => r.kind === 'message' && r.id === reply1.id)!;
    await workspace.deleteMessage(latestReply);
    records = await repository.list();
    liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(liveSession.characterState!.values.sanity, 45);
    assert.equal(liveSession.characterState!.intimacyLowStreak, 1);

    // AI calibration for legacy session bypasses maxDelta & disables legacy psychology
    await repository.setSetting('modelConfig', { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'fake' });
    await repository.setSetting('modelKey', 'fake-key', true);
    globalThis.fetch = async () => Response.json({
      choices: [{ message: { content: JSON.stringify({ sanity: 32, bond: 88, bond_tag: '生死相依', trust: 85, guardedness: 12, emotion: '决绝(8/10) | 紧握灯塔钥匙' }) } }],
    });
    const calibrated = await calibrateSessionCoreWithAI(repository, liveSession, cfg);
    assert.equal(calibrated.state.values.bond, 88);
    assert.equal(calibrated.state.tags.bond, '生死相依');
    assert.ok(calibrated.state.activeRules.includes('low-sanity'));

    // Block C: Arc prompt allows conflicting active goals & retires completed/abandoned goals
    const withArc: Session = {
      ...calibrated.session,
      arc: {
        ...emptyArc(),
        enabled: true,
        events: [
          { id: 'g1', key: 'k1', topic: '维护家族', title: '守护名声', state: '不惜代价维护家族', behavior: '隐瞒真相', stage: 'decision', author: 'user', status: 'applied', sources: [], sequence: 1, createdAt: new Date().toISOString() },
          { id: 'g2', key: 'k2', topic: '保护对方', title: '冒险救人', state: '保护对方免受家族清算', behavior: '暗中通风报信', stage: 'intention', author: 'user', status: 'applied', sources: [], sequence: 2, createdAt: new Date().toISOString() },
          { id: 'g3', key: 'k3', topic: '找回钥匙', title: '已完成', state: '已找到铜钥匙', behavior: '无需再找', stage: 'completed', author: 'user', status: 'applied', sources: [], sequence: 3, createdAt: new Date().toISOString() },
        ],
      },
    };
    const arcText = arcPrompt(records, withArc);
    assert.ok(arcText.includes('维护家族') && arcText.includes('保护对方'));
    assert.ok(!arcText.includes('找回钥匙'), 'Completed goals must retire out of active arcPrompt');
  } finally {
    globalThis.fetch = originalFetch;
    await repository.close();
  }
});

test('Acceptance regression P1+P2: immersive cooldown >= 5 floor & plain-reply intimacy sleep', () => {
  // P1 #3: tagCooldownTurns=1 in immersive mode must be clamped to >= 5 both in normalizer and engine
  const normalized = normalizeCoreConfig({ enabled: true, mode: 'immersive', tagCooldownTurns: 1 }, '林舟');
  assert.ok(normalized.tagCooldownTurns >= 5);

  const rawWeakCfg = { ...createCoreConfig('林舟', 'immersive', { enabled: true }), tagCooldownTurns: 1 };
  let s = applyCalibration(createInitialState(rawWeakCfg), rawWeakCfg, { trust: 52, bond: 60, bond_tag: '初始' });
  // Turn 1: trust 52 -> 47 (crosses 50) -> tag changes to A
  let r = stepTurn(s, rawWeakCfg, { trust: 47, bond_tag: 'A' });
  assert.equal(r.state.tags.bond, 'A');
  // Turn 2: trust 47 -> 52 (crosses 50 again) -> MUST stay A because cooldown >= 5!
  r = stepTurn(r.state, rawWeakCfg, { trust: 52, bond_tag: 'B' });
  assert.equal(r.state.tags.bond, 'A');
  assert.ok(r.report.deferred.some(d => d.includes('冷却中')));

  // P2 #4: intimacyActive=true & arousal=0 with 3 consecutive plain replies (no <CharacterState>) -> auto-sleep
  let is: ReturnType<typeof createInitialState> = {
    ...createInitialState(normalized),
    intimacyActive: true,
    intimacyLowStreak: 0,
    values: { ...createInitialState(normalized).values, arousal: 0 },
  };
  let ir = stepTurn(is, normalized, '普通纯文本回复 1');
  assert.equal(ir.state.intimacyActive, true);
  assert.equal(ir.state.intimacyLowStreak, 1);
  ir = stepTurn(ir.state, normalized, '普通纯文本回复 2');
  assert.equal(ir.state.intimacyActive, true);
  assert.equal(ir.state.intimacyLowStreak, 2);
  ir = stepTurn(ir.state, normalized, '普通纯文本回复 3');
  assert.equal(ir.state.intimacyActive, false);
  assert.equal(ir.state.intimacyLowStreak, 0);
  assert.equal(ir.report.intimacy, 'slept');
});

test('Acceptance regression P1+P2: regenerate request excludes discarded subtext/stress, batchMessages delete rolls back, and extractArc caps/filters current', async () => {
  const repository = new Repository(crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    const actor = await workspace.character('林舟', '灯塔看守人');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    const cfg = createCoreConfig('林舟', 'immersive', { enabled: true });
    const initState = createInitialState(cfg);
    await saveSessionCore(repository, session.id, cfg, { ...initState, values: { ...initState.values, sanity: 45 } });

    await workspace.message(session.id, '你到底隐瞒了什么？', 'user');
    const cp1 = createGenerationCheckpoint(session.id, 'demo');
    cp1.text = '他眼神一沉。\n<CharacterState>{"sanity": 20, "subtext": "绝不能说出钥匙的事", "reason": "被逼问"}</CharacterState>';
    await saveCheckpointReply(workspace, cp1, false);

    let records = await repository.list();
    let liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const reply1 = records.find((r): r is Message => r.kind === 'message' && r.role === 'assistant')!;
    assert.equal(liveSession.characterState!.values.sanity, 30);

    // P1 #1: prepareContext with generationType='regenerate' MUST compile from reply1's before snapshot (sanity=45, no discarded subtext/stress)
    const regenCtx = await prepareContext(
      repository,
      actor,
      liveSession,
      createDefaultPreset(),
      records,
      [{ role: 'user', text: '你到底隐瞒了什么？' }],
      undefined,
      'regenerate',
    );
    const joinedTurns = regenCtx.turns.map(t => t.text).join('\n');
    assert.ok(!joinedTurns.includes('绝不能说出钥匙的事'), 'Regenerate prompt must NOT leak discarded subtext');
    assert.ok(!joinedTurns.includes('理智防线击穿'), 'Regenerate prompt must NOT leak discarded stress rule');
    assert.ok(joinedTurns.includes('理智与防线(sanity): 45'), 'Regenerate prompt must reflect before sanity=45');

    // Add a 2nd turn so we can test both single-tail and multi-tail batchMessages delete
    await workspace.message(session.id, '再问一次', 'user');
    const cp2 = createGenerationCheckpoint(session.id, 'demo');
    cp2.text = '他后退半步。\n<CharacterState>{"sanity": 28, "reason": "继续施压"}</CharacterState>';
    await saveCheckpointReply(workspace, cp2, false);

    records = await repository.list();
    const reply2 = records.find((r): r is Message => r.kind === 'message' && r.role === 'assistant' && !r.deletedAt && r.id !== reply1.id)!;
    liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(liveSession.characterState!.values.sanity, 28);

    // P1 #2a: batchMessages delete last assistant reply -> rolls back to reply1.after (sanity=30)
    await batchMessages(repository, session.id, [{ id: reply2.id, revision: reply2.revision }], 'delete');
    records = await repository.list();
    liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(liveSession.characterState!.values.sanity, 30);

    // P1 #2b: batchMessages delete remaining assistant reply -> rolls back to reply1.before (sanity=45)
    const liveReply1 = records.find((r): r is Message => r.kind === 'message' && r.id === reply1.id)!;
    await batchMessages(repository, session.id, [{ id: liveReply1.id, revision: liveReply1.revision }], 'delete');
    records = await repository.list();
    liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(liveSession.characterState!.values.sanity, 45);

    // P2 #5: extractArc sends filtered/capped `current` (excludes completed/abandoned & caps ongoing at 5)
    await repository.setSetting('modelConfig', { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'fake' });
    await repository.setSetting('modelKey', 'fake-key', true);
    const now = new Date().toISOString();
    const arcEvents = [
      { id: 'e1', key: 'k1', topic: '目标1', title: 'T1', state: 'S1', behavior: 'B1', stage: 'intention' as const, author: 'user' as const, status: 'applied' as const, sources: [], sequence: 0, createdAt: now },
      { id: 'e2', key: 'k2', topic: '目标2', title: 'T2', state: 'S2', behavior: 'B2', stage: 'decision' as const, author: 'user' as const, status: 'applied' as const, sources: [], sequence: 0, createdAt: now },
      { id: 'e3', key: 'k3', topic: '目标3', title: 'T3', state: 'S3', behavior: 'B3', stage: 'practice' as const, author: 'user' as const, status: 'applied' as const, sources: [], sequence: 0, createdAt: now },
      { id: 'e4', key: 'k4', topic: '目标4', title: 'T4', state: 'S4', behavior: 'B4', stage: 'intention' as const, author: 'user' as const, status: 'applied' as const, sources: [], sequence: 0, createdAt: now },
      { id: 'e5', key: 'k5', topic: '目标5', title: 'T5', state: 'S5', behavior: 'B5', stage: 'decision' as const, author: 'user' as const, status: 'applied' as const, sources: [], sequence: 0, createdAt: now },
      { id: 'e6', key: 'k6', topic: '目标6', title: 'T6', state: 'S6', behavior: 'B6', stage: 'practice' as const, author: 'user' as const, status: 'applied' as const, sources: [], sequence: 0, createdAt: now },
      { id: 'e7', key: 'k7', topic: '已完成目标', title: 'T7', state: 'S7', behavior: 'B7', stage: 'completed' as const, author: 'user' as const, status: 'applied' as const, sources: [], sequence: 0, createdAt: now },
    ];
    assert.deepEqual(activeArcStates(arcEvents).map(e => e.topic), ['目标2', '目标3', '目标4', '目标5', '目标6']);

    await workspace.message(session.id, '我决定守护灯塔。', 'assistant');
    await repository.command(recs => {
      const s = recs.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
      return [{ ...s, arc: { ...emptyArc(), enabled: true, every: 1, events: arcEvents } }];
    });
    let capturedCurrent: Array<{ topic: string; stage: string }> = [];
    await extractArc(repository, session.id, {
      generator: async (_cfg, _key, _sys, turns) => {
        const payload = JSON.parse(turns[0].text) as { current: Array<{ topic: string; stage: string }> };
        capturedCurrent = payload.current;
        return JSON.stringify({ events: [] });
      },
    });
    assert.deepEqual(capturedCurrent.map(c => c.topic), ['目标2', '目标3', '目标4', '目标5', '目标6']);
  } finally {
    await repository.close();
  }
});

test('Batch 1: renewGeneration extends active lease silently, rejects locked/deleted session, and never resurrects ended lease', async () => {
  let clock = Date.now();
  const repository = new Repository(crypto.randomUUID(), () => clock);
  const workspace = new Workspace(repository);
  try {
    const actor = await workspace.character('林舟', '灯塔看守人');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    const genId = 'gen-test-1';
    const leaseKey = `activeGeneration:${session.id}:${genId}`;

    let changeEvents = 0;
    const unsub = repository.onChange(() => { changeEvents++; });

    await repository.beginGeneration(session.id, genId);
    assert.equal(changeEvents, 1, 'beginGeneration should broadcast once');
    const initialLease = await repository.setting<{ expires: number }>(leaseKey);
    assert.equal(initialLease?.expires, clock + 15000);

    // Advance 10s -> renew extends past original 15s expiry without broadcasting
    clock += 10_000;
    await repository.renewGeneration(session.id, genId);
    assert.equal(changeEvents, 1, 'renewGeneration must NOT spam broadcast');
    const renewedLease = await repository.setting<{ expires: number }>(leaseKey);
    assert.equal(renewedLease?.expires, clock + 15000);

    // End generation -> late heartbeat MUST NOT resurrect the deleted lease
    await repository.endGeneration(session.id, genId);
    const afterEnd = await repository.setting<{ expires: number } | undefined>(leaseKey);
    assert.equal(afterEnd, undefined);

    clock += 3_000;
    await repository.renewGeneration(session.id, genId);
    const afterLate = await repository.setting<{ expires: number } | undefined>(leaseKey);
    assert.equal(afterLate, undefined, 'Late renewGeneration must never resurrect ended lease');

    // Natural expiry (>15s without heartbeat) -> late heartbeat MUST NOT resurrect naturally expired lease
    const genExpired = 'gen-test-expired';
    const expiredKey = `activeGeneration:${session.id}:${genExpired}`;
    await repository.beginGeneration(session.id, genExpired);
    const beforeExpire = await repository.setting<{ expires: number }>(expiredKey);
    assert.equal(beforeExpire?.expires, clock + 15000);
    clock += 16_000; // 16s > 15s TTL
    await repository.renewGeneration(session.id, genExpired);
    const afterExpiredRenew = await repository.setting<{ expires: number }>(expiredKey);
    assert.equal(afterExpiredRenew?.expires, beforeExpire?.expires, 'Late renewGeneration must never resurrect naturally expired lease');
    await repository.endGeneration(session.id, genExpired);

    // Mid-generation session lock -> renewGeneration rejects
    const genId2 = 'gen-test-2';
    await repository.beginGeneration(session.id, genId2);
    const liveSess = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    await repository.applyMirrorSnapshot([{ ...liveSess, branchState: 'ended' }]);
    await assert.rejects(
      () => repository.renewGeneration(session.id, genId2),
      /已结束或归档/,
    );

    // Mid-generation session delete -> renewGeneration rejects
    await repository.applyMirrorSnapshot([{ ...liveSess, deletedAt: new Date().toISOString() }]);
    await assert.rejects(
      () => repository.renewGeneration(session.id, genId2),
      /会话已删除/,
    );
    await repository.endGeneration(session.id, genId2);
    unsub();
  } finally {
    await repository.close();
  }
});

test('Batch 1: targetName auto-follows bound persona (session > character > unbind/deleted -> User) and respects manual override', async () => {
  const repository = new Repository(crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    const personaChar = await workspace.persona('沈微', '角色默认绑定的人设');
    const personaSess = await workspace.persona('阿青', '会话专属绑定的人设');
    let actor = await workspace.character('林舟', '灯塔看守人');
    actor = await workspace.save({ ...actor, personaId: personaChar.id });
    let session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });

    const enabledAuto = createCoreConfig('林舟', 'normal', { enabled: true });
    await saveSessionCore(repository, session.id, enabledAuto);

    // 1. Session personaId undefined -> inherits character's bound persona ('沈微')
    let records = await repository.list();
    session = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(readSessionCore(session, records).config.targetName, '沈微');
    assert.ok(compileSessionCorePrompt(session, records).system.includes('面向对象：沈微'));

    // 2. Session explicitly binds personaSess ('阿青') -> session takes precedence over character
    session = await workspace.usePersona(session, personaSess);
    records = await repository.list();
    assert.equal(readSessionCore(session, records).config.targetName, '阿青');
    assert.ok(compileSessionCorePrompt(session, records).system.includes('面向对象：阿青'));

    // 3. Explicit unbind (personaId: '') with stale session.userName -> falls back to 'User'
    session = await workspace.save({ ...session, personaId: '', userName: '残留旧名' });
    records = await repository.list();
    assert.equal(readSessionCore(session, records).config.targetName, 'User');

    // 4. Rebind to personaSess then delete personaSess -> falls back to 'User'
    session = await workspace.usePersona(session, personaSess);
    await workspace.removeRecord(personaSess);
    records = await repository.list();
    assert.equal(readSessionCore(session, records).config.targetName, 'User');

    // 5. Manual override to 'User' (targetNameMode='custom') stays 'User' even when bound to personaChar
    session = await workspace.usePersona(session, personaChar);
    await saveSessionCore(repository, session.id, { ...enabledAuto, targetName: 'User', targetNameMode: 'custom' });
    records = await repository.list();
    session = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(readSessionCore(session, records).config.targetName, 'User');
    assert.equal(readSessionCore(session, records).config.targetNameMode, 'custom');
    assert.ok(compileSessionCorePrompt(session, records).system.includes('面向对象：User'));
  } finally {
    await repository.close();
  }
});

test('V3.1: asymmetric maxDelta ({up, down}) and natural decay toward baseline', () => {
  const base = createCoreConfig('朱利安', 'immersive', { enabled: true });
  const cfg = normalizeCoreConfig({
    ...base,
    fields: [
      ...base.fields.map(f => (f.key === 'trust' ? { ...f, default: 25, maxDelta: { up: 4, down: 18 } } : f)),
      {
        key: 'jealousy',
        label: '瞬时嫉妒',
        kind: 'number',
        group: 'core',
        min: 0,
        max: 100,
        maxDelta: { up: 35, down: 25 },
        decay: { toward: 30, rate: 4 },
        default: 65,
        description: '瞬时嫉妒值，无刺激时自然回落至 30',
        policy: 'auto',
      },
    ],
  }, '朱利安');

  const init = createInitialState(cfg);
  // Upward trust jump 25 -> 90 clamped to +4 => 29; jealousy untouched => decays 65 -> 61
  const r1 = stepTurn(init, cfg, { trust: 90, reason: '温柔安抚' });
  assert.equal(r1.state.values.trust, 29);
  assert.equal(r1.state.values.jealousy, 61);
  assert.ok(r1.report.clamped.some(s => s.includes('+4/-18')));
  assert.ok((r1.report.decayed ?? []).some(s => s.includes('瞬时嫉妒') && s.includes('65 → 61')));

  // Downward trust drop 29 -> 0 clamped to -18 => 11; jealousy explicitly spiked 61 -> 85 (no decay when touched)
  const r2 = stepTurn(r1.state, cfg, { trust: 0, jealousy: 85, reason: '当众羞辱并提及旧人' });
  assert.equal(r2.state.values.trust, 11);
  assert.equal(r2.state.values.jealousy, 85);
  assert.equal((r2.report.decayed ?? []).length, 0);

  // Empty turn (no <CharacterState>) still decays jealousy 85 -> 81
  const r3 = stepTurn(r2.state, cfg, '他只是安静地替她披上外套。');
  assert.equal(r3.state.values.jealousy, 81);
});

test('V3.1: compound StressRule (enterAll/exitAny), mutual-exclusion group, priority Top-N, flags & requiredFlags tag gate', () => {
  const base = createCoreConfig('朱利安', 'normal', { enabled: true });
  const cfg = normalizeCoreConfig({
    ...base,
    maxActiveDirectives: 2,
    fields: base.fields.map(f => (f.key === 'bond'
      ? { ...f, default: 70, tag: { default: '旧识执念', bands: [25, 50, 75], requiredFlags: ['sincerity_confirmed'] } }
      : f)),
    flags: [
      { key: 'non_virgin_shock', label: '洁癖反噬开关', default: false, policy: 'review', triggerHint: '明确发现非完璧事实时' },
      { key: 'sincerity_confirmed', label: '确认真心', default: false, policy: 'auto', triggerHint: '确认女主真心时' },
    ],
    rules: [
      {
        id: 'intimacy_blackening',
        label: '洁癖反噬黑化',
        field: 'trust',
        direction: 'below',
        enter: 75,
        exit: 80,
        enterAll: [
          { kind: 'flag', flag: 'non_virgin_shock', op: '==', value: true },
          { kind: 'field', field: 'trust', op: '<', value: 75 },
        ],
        exitAny: [
          { kind: 'field', field: 'trust', op: '>=', value: 80 },
          { kind: 'flag', flag: 'non_virgin_shock', op: '==', value: false },
        ],
        group: 'intimacy_drive',
        priority: 100,
        instruction: '【洁癖反噬黑化】冰冷审讯与花瓣冷水清洗执念。',
        enabled: true,
      },
      {
        id: 'intimacy_dark_devotion',
        label: '花匠强势侍奉',
        field: 'trust',
        direction: 'below',
        enter: 65,
        exit: 75,
        enterAll: [
          { kind: 'flag', flag: 'sincerity_confirmed', op: '==', value: true },
          { kind: 'field', field: 'trust', op: '<', value: 65 },
        ],
        group: 'intimacy_drive',
        priority: 80,
        instruction: '【花匠强势侍奉】强势主导并低伏乞求。',
        enabled: true,
      },
    ],
  }, '朱利安');

  let state = createInitialState(cfg);
  // 1. bond crosses 75 -> 75 without sincerity_confirmed -> tag deferred by requiredFlags!
  const t1 = stepTurn(state, cfg, { bond: 75, bond_tag: '深爱沉溺', flagUpdates: { non_virgin_shock: true }, reason: '黑化触发' });
  assert.ok(t1.report.deferred.some(s => s.includes('尚未满足前置标记')));
  assert.equal(t1.state.flags?.non_virgin_shock, false); // policy=review in normal mode
  assert.equal(t1.state.pending.length, 1);
  assert.equal(t1.state.pending[0].kind, 'flag');

  // Approve flag proposal -> non_virgin_shock becomes true
  state = resolveProposal(t1.state, t1.state.pending[0].id, true);
  assert.equal(state.flags?.non_virgin_shock, true);

  // 2. Also activate sincerity_confirmed (auto) -> BOTH rules in group 'intimacy_drive' enter,
  //    but priority 100 ('intimacy_blackening') suppresses priority 80 ('intimacy_dark_devotion')!
  const t2 = stepTurn(state, cfg, { flagUpdates: { sincerity_confirmed: true }, bond: 76, bond_tag: '偏执挚爱', reason: '确认真心' });
  assert.ok(t2.state.activeRules.includes('intimacy_blackening'));
  assert.ok(t2.state.activeRules.includes('intimacy_dark_devotion'));
  const sel = selectActiveStressRules(cfg.rules, t2.state.activeRules, cfg.maxActiveDirectives);
  assert.deepEqual(sel.selected.map(r => r.id), ['intimacy_blackening']);
  assert.equal(sel.suppressedBy.intimacy_dark_devotion, 'intimacy_blackening');

  const compiled = compilePrompt(t2.state, cfg);
  assert.ok(compiled.dynamicTail.includes('洁癖反噬黑化'));
  assert.ok(!compiled.dynamicTail.includes('花匠强势侍奉'));
  assert.equal(compiled.suppressedRules.intimacy_dark_devotion, 'intimacy_blackening');
});

test('V3.1: 3-slot prompt separation preserves top Prefix Cache + candidate switch & branch rollback', async () => {
  const repository = new Repository('psych-core-v31-' + crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    const actor = await workspace.character('朱利安', '庄园新贵');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    const cfg = createCoreConfig('朱利安', 'immersive', {
      enabled: true,
      profile: {
        coreWound: '十九岁园丁旧伤',
        coreFear: '被居高临下怜悯',
        hardLimits: '严守明确拒绝',
        preferences: '花枝侍奉',
      },
    });
    await saveSessionCore(repository, session.id, cfg);

    // Turn 1: user + assistant (sanity 75 -> 62, subtext set)
    await workspace.message(session.id, '你还记得那年的温室吗？', 'user');
    const cp1 = createGenerationCheckpoint(session.id, 'demo');
    cp1.text = '他垂眸轻笑。\n<CharacterState>{"sanity": 62, "subtext": "她在试探我是否记仇", "reason": "提及温室"}</CharacterState>';
    await saveCheckpointReply(workspace, cp1, false);

    let records = await repository.list();
    let liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const msg1 = records.find((r): r is Message => r.kind === 'message' && r.role === 'assistant')!;
    assert.equal(liveSession.characterState!.values.sanity, 62);

    // Verify 3-slot separation in prepareContext:
    // - Static profile + immutable <CharacterState> output contract stay in top system turn (no dynamic turn numbers)
    // - Dynamic state & short reminder are in the final @Depth 0 tail turn
    // - Subtext is before the latest user message (@Depth 1)
    const ctx = await prepareContext(repository, actor, liveSession, createDefaultPreset(), records, [{ role: 'user', text: '我来道歉的' }]);
    const staticTurnIdx = ctx.turns.findIndex(t => t.role === 'system' && t.text.includes('十九岁园丁旧伤'));
    const lastUserIdx = ctx.turns.map(t => t.role).lastIndexOf('user');
    const subtextIdx = ctx.turns.findIndex(t => t.role === 'system' && t.text.includes('她在试探我是否记仇'));
    const tailTurn = ctx.turns[ctx.turns.length - 1];
    assert.ok(staticTurnIdx >= 0 && staticTurnIdx < lastUserIdx, 'Static profile must stay before chat history');
    assert.ok(ctx.turns[staticTurnIdx].text.includes('<CharacterState>') && ctx.turns[staticTurnIdx].text.includes('可用字段说明'), 'Static turn must host immutable output contract for Prefix Cache');
    assert.ok(!ctx.turns[staticTurnIdx].text.includes('当前状态（'), 'Static profile turn must NOT contain dynamic turn numbers');
    assert.ok(subtextIdx >= 0 && subtextIdx < lastUserIdx, 'Subtext must appear before latest user turn (@Depth 1)');
    assert.equal(tailTurn.role, 'system');
    assert.ok(tailTurn.text.includes('人物动态心理状态') && tailTurn.text.includes('<CharacterState>') && !tailTurn.text.includes('可用字段说明'), 'Dynamic state & short reminder must stay compact in @Depth 0 tail');

    // Candidate B (regenerate msg1): sanity 75 -> 70
    const cp1b = createGenerationCheckpoint(session.id, 'demo', undefined, msg1, 'regenerate');
    cp1b.text = '他神色如常。\n<CharacterState>{"sanity": 70, "reason": "克制回应"}</CharacterState>';
    await saveCheckpointReply(workspace, cp1b, false);

    records = await repository.list();
    liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const msg1AfterRegen = records.find((r): r is Message => r.kind === 'message' && r.id === msg1.id)!;
    assert.equal(liveSession.characterState!.values.sanity, 70);

    // Switch candidate back to Candidate A -> MUST restore sanity=62!
    const choices = replyCandidates(msg1AfterRegen, liveSession, records);
    const candA = choices.find(c => c.text.includes('他垂眸轻笑'))!;
    assert.ok(candA, 'Candidate A should be preserved');
    await selectReplyCandidate(repository, liveSession, msg1AfterRegen, candA.identity.candidateId);

    records = await repository.list();
    liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(liveSession.characterState!.values.sanity, 62, 'Switching back to Candidate A must restore its characterStateSnapshot.after');

    // Turn 2: advance sanity 62 -> 50 on parent mainline
    await workspace.message(session.id, '我们重新开始吧', 'user');
    const cp2 = createGenerationCheckpoint(session.id, 'demo');
    cp2.text = '他指节收紧。\n<CharacterState>{"sanity": 50, "reason": "情绪波动"}</CharacterState>';
    await saveCheckpointReply(workspace, cp2, false);

    records = await repository.list();
    liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(liveSession.characterState!.values.sanity, 50);

    // Branch from msg1 (where sanity was 62, NOT 50!) -> child session MUST inherit sanity=62!
    const branched = await branchSession(repository, liveSession, msg1.id, '温室平行线');
    assert.equal(branched.characterState?.values.sanity, 62, 'Branch created at msg1 must inherit msg1 snapshot.after (62), not parent latest (50)');
  } finally {
    await repository.close();
  }
});

test('V3.1 Audit Regression P0-1/P0-2/P0-3/P0-4/P1-1/P1-2/P1-4/P2', async () => {
  // 1. P0-2: extractStateBlock takes LAST valid block & stripStateBlock removes ALL blocks
  const multiBlock = '第一段。\n<CharacterState>{"sanity": 70}</CharacterState>\n第二段。\n<CharacterState>{"sanity": 60, "reason": "续写更新"}</CharacterState>';
  assert.equal(extractStateBlock(multiBlock)?.sanity, 60);
  assert.ok(!stripStateBlock(multiBlock).includes('<CharacterState>'));
  assert.equal(stripStateBlock(multiBlock), '第一段。\n\n第二段。');

  // 2. P0-3 + P2: same-turn intimacyHint activates intimacyActive==true rule immediately, and echoing unchanged numeric value skips decay
  const jCfg = importCoreConfigJson({
    schemaVersion: '3.1',
    mode: 'immersive',
    maxActiveDirectives: 4,
    staticProfile: { coreWound: '园丁旧伤', coreFear: '被怜悯', hardLimits: '不强迫', preferences: '花枝侍奉' },
    numericFields: [
      { key: 'bond', label: '情感羁绊', min: 0, max: 100, initial: 88, maxDelta: { up: 4, down: 4 }, policy: 'auto' },
      { key: 'trust', label: '真心信任', min: 0, max: 100, initial: 22, maxDelta: { up: 5, down: 18 }, policy: 'auto' },
      { key: 'sanity', label: '理智防线', min: 0, max: 100, initial: 78, maxDelta: { up: 10, down: 22 }, policy: 'auto' },
      { key: 'identity_security', label: '身份安全感', min: 0, max: 100, initial: 35, maxDelta: { up: 4, down: 15 }, policy: 'auto' },
      { key: 'jealousy', label: '瞬时嫉妒', min: 0, max: 100, initial: 65, maxDelta: { up: 30, down: 20 }, decay: { toward: 30, rate: 4 }, policy: 'auto' },
    ],
    intimacyFields: {
      arousal: { initial: 0, min: 0, max: 100, maxDelta: { up: 20, down: 18 } },
      acceptance: { initial: 25, min: 0, max: 100, maxDelta: { up: 6, down: 12 } },
      stamina: { initial: 100, min: 0, max: 100, maxDelta: { up: 15, down: 15 } },
    },
    flags: [
      { key: 'sincerity_confirmed', label: '确认真心', initial: true, policy: 'review', triggerHint: '明确坦白真心' },
    ],
    bondTagProgression: { initialTag: '执念深藏的旧识', cooldownTurns: 5 },
    stressRules: [
      {
        id: 'rule_dark_devotion_service',
        name: '花匠强势侍奉',
        group: 'intimacy_drive',
        priority: 85,
        enterAll: [
          { kind: 'intimacyActive', op: '==', value: true },
          { kind: 'flag', flag: 'sincerity_confirmed', op: '==', value: true },
          { kind: 'field', field: 'identity_security', op: '<', value: 60 },
        ],
        exitAny: [{ kind: 'intimacyActive', op: '==', value: false }],
        directive: '【亲密驱动：强势侍奉】',
      },
    ],
  }, '朱利安');

  assert.equal(jCfg.fields.find(f => f.key === 'bond')?.tag?.default, '执念深藏的旧识');
  const jInit = createInitialState(jCfg);
  // Same-turn intimacyHint:true activates rule_dark_devotion_service immediately, and echoing jealousy:65 prevents false decay
  const jStep = stepTurn(jInit, jCfg, { intimacyHint: true, jealousy: 65, reason: '进温室且嫉妒未退' });
  assert.equal(jStep.state.intimacyActive, true);
  assert.ok(jStep.state.activeRules.includes('rule_dark_devotion_service'), 'Intimacy rule must activate on the SAME turn intimacyHint fires');
  assert.equal(jStep.state.values.jealousy, 65, 'Explicitly echoed numeric value must NOT be decayed');

  // P1-4: balanced parentheses in prompt contract + flags included in buildCalibrationPrompt
  const jCompiled = compilePrompt(jStep.state, jCfg);
  assert.ok(!jCompiled.staticSystem.includes('（0~100，单轮上限 +5/-18（'), 'Schema hints must not have unclosed nested parentheses');
  assert.ok(!jCompiled.dynamicTail.includes('（0~100，单轮上限 +5/-18（'), 'Dynamic tail must not have unclosed nested parentheses');
  assert.ok(jCompiled.dynamicTail.includes('花匠强势侍奉'));
  const calibPrompt = buildCalibrationPrompt(jCfg, '第1条 [用户]: 你好');
  assert.ok(calibPrompt.system.includes('flagUpdates') && calibPrompt.system.includes('sincerity_confirmed'));

  // Host integration checks: P0-1 history strip, P0-2 continue, P0-3 setSessionIntimacyActive, P0-4 template flags, P1-1/P1-2
  const repository = new Repository('psych-audit-v31-' + crypto.randomUUID());
  const workspace = new Workspace(repository);
  try {
    // P0-4: template round-trip preserves flags & maxActiveDirectives
    await saveUserCoreTemplate(repository, {
      id: 'user:julian',
      name: '朱利安模板',
      description: '含4个flags',
      mode: jCfg.mode,
      fields: jCfg.fields,
      flags: jCfg.flags,
      rules: jCfg.rules,
      maxActiveDirectives: jCfg.maxActiveDirectives,
      profile: jCfg.profile,
    });
    const loadedTemplates = await loadUserCoreTemplates(repository);
    const tpl = loadedTemplates.find(t => t.id === 'user:julian')!;
    assert.equal(tpl.flags?.length, 1);
    assert.equal(tpl.maxActiveDirectives, 4);

    const actor = await workspace.character('朱利安', '庄园新贵');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    // Manually adjust initial trust=22 before any assistant turn
    await saveSessionCore(repository, session.id, jCfg, { ...jInit, values: { ...jInit.values, trust: 22 } });

    // P0-3: setSessionIntimacyActive immediately evaluates rules
    const afterManualIntimacy = await setSessionIntimacyActive(repository, session.id, true);
    assert.ok(afterManualIntimacy.characterState?.activeRules.includes('rule_dark_devotion_service'));
    await setSessionIntimacyActive(repository, session.id, false);

    // User msg 1 + Assistant msg 1 (with <CharacterState>)
    const u1 = await workspace.message(session.id, '你好', 'user');
    const cp1 = createGenerationCheckpoint(session.id, 'demo');
    cp1.text = '他微微颔首。\n<CharacterState>{"sanity": 66, "reason": "初见克制"}</CharacterState>';
    await saveCheckpointReply(workspace, cp1, false);

    let records = await repository.list();
    let live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const a1 = records.find((r): r is Message => r.kind === 'message' && r.role === 'assistant')!;
    assert.equal(live.characterState!.values.sanity, 66);
    assert.equal(live.characterState!.turn, 1);

    // P0-1: Legacy V1 psychology is disabled, yet prepareContext MUST strip <CharacterState> from historical assistant turn!
    assert.ok(!live.psychology?.enabled);
    const ctx = await prepareContext(repository, actor, live, createDefaultPreset(), records, [
      { role: 'user', text: u1.text, messageId: u1.id },
      { role: 'assistant', text: a1.text, messageId: a1.id },
      { role: 'user', text: '继续' },
    ]);
    const histAssistant = ctx.turns.find(t => t.role === 'assistant')!;
    assert.ok(!histAssistant.text.includes('<CharacterState>'), 'Historical assistant turn MUST strip <CharacterState> even when legacy V1 psychology is disabled');
    // P2: staticSystem stays at index 0
    assert.ok(ctx.turns[0].text.includes('静态心理底档'), 'staticSystem must remain at index 0 for Prefix Cache');

    // P0-2: Continue WITHOUT new <CharacterState> -> does NOT double-increment turn or decay jealousy again
    const jealousyBeforeCont = live.characterState!.values.jealousy;
    const cpContPlain = createGenerationCheckpoint(session.id, 'demo', undefined, a1, 'continue');
    cpContPlain.text = '雨声淅沥。';
    await saveCheckpointReply(workspace, cpContPlain, false);
    records = await repository.list();
    live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(live.characterState!.turn, 1, 'Plain continue without new <CharacterState> must not double-step turn');
    assert.equal(live.characterState!.values.jealousy, jealousyBeforeCont, 'Plain continue must not double-decay');

    // P0-2: Continue WITH new <CharacterState> -> applies new delta and preserves original before (sanity=78)
    const a1AfterPlain = records.find((r): r is Message => r.kind === 'message' && r.id === a1.id)!;
    const cpContNew = createGenerationCheckpoint(session.id, 'demo', undefined, a1AfterPlain, 'continue');
    cpContNew.text = '他眸色微暗。\n<CharacterState>{"sanity": 60, "reason": "续写情绪下沉"}</CharacterState>';
    await saveCheckpointReply(workspace, cpContNew, false);
    records = await repository.list();
    live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const a1AfterNew = records.find((r): r is Message => r.kind === 'message' && r.id === a1.id)!;
    assert.equal(live.characterState!.values.sanity, 60);
    assert.equal(a1AfterNew.characterStateSnapshot?.before.values.sanity, 78, 'Continue must preserve original before snapshot');

    // P1-2: Branch at u1 (BEFORE first assistant message) -> inherits a1's before snapshot (trust=22), NOT default!
    const preBranch = await branchSession(repository, live, u1.id, '开场前分支');
    assert.equal(preBranch.characterState?.values.trust, 22, 'Branch before first assistant message must inherit its before snapshot');

    // P1-1: Switch candidate on historical (non-latest) floor -> must NOT silently overwrite latest session.characterState and auto-prunes old floor on new turn
    const cp1Alt = createGenerationCheckpoint(session.id, 'demo', undefined, a1AfterNew, 'regenerate');
    cp1Alt.text = '他转身望向雨幕。\n<CharacterState>{"sanity": 72, "reason": "另一版本"}</CharacterState>';
    await saveCheckpointReply(workspace, cp1Alt, false);
    const a1WithCands = (await repository.list()).find((r): r is Message => r.kind === 'message' && r.id === a1.id)!;
    await workspace.message(session.id, '第二轮提问', 'user');
    const cp2 = createGenerationCheckpoint(session.id, 'demo');
    cp2.text = '他轻声答道。\n<CharacterState>{"sanity": 55, "reason": "第二轮推进"}</CharacterState>';
    await saveCheckpointReply(workspace, cp2, false);

    records = await repository.list();
    live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const a1Pruned = records.find((r): r is Message => r.kind === 'message' && r.id === a1.id)!;
    assert.equal(a1Pruned.replyCandidates, undefined, 'New floor commit must prune discarded candidates from older floor');
    await repository.put({ ...a1Pruned, replyCandidates: a1WithCands.replyCandidates });
    records = await repository.list();
    const a1Hist = records.find((r): r is Message => r.kind === 'message' && r.id === a1.id)!;
    assert.equal(live.characterState!.values.sanity, 55);
    const oldCand = replyCandidates(a1Hist, live, records).find(c => c.text.includes('他微微颔首'))!;
    await selectReplyCandidate(repository, live, a1Hist, oldCand.identity.candidateId);
    records = await repository.list();
    live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(live.characterState!.values.sanity, 55, 'Switching non-latest floor must NOT silently rewind latest session.characterState');
    assert.equal(live.candidateRecovery, undefined, 'Switching candidate seamlessly adopts current state without recovery lock');

    // Issue 2: Regenerating latest assistant reply ALWAYS rewinds to its pre-turn baseline even after manual edits to session.characterState
    const a2Latest = records.find((r): r is Message => r.kind === 'message' && r.sessionId === session.id && r.role === 'assistant' && r.text.includes('轻声答道'))!;
    const a2BeforeSanity = a2Latest.characterStateSnapshot!.before.values.sanity;
    await saveSessionCore(repository, session.id, jCfg, { ...live.characterState!, values: { ...live.characterState!.values, sanity: 92 } });
    records = await repository.list();
    live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const coreRewound = resolvePreTurnCoreState(live, records, a2Latest, jCfg);
    assert.equal(coreRewound.values.sanity, a2BeforeSanity, 'Regenerate must rewind core sanity to pre-turn baseline');
    assert.notEqual(coreRewound.values.sanity, 92, 'Regenerate must NOT leak latest-floor manual edit 92');
    const coreCompiled = compileSessionCorePrompt(live, records, { generationType: 'regenerate', target: a2Latest });
    assert.ok(coreCompiled.dynamicTail.includes(String(a2BeforeSanity)), 'Compiled prompt must reflect rewound pre-turn sanity');
    const regenCtx = await prepareContext(repository, actor, live, createDefaultPreset(), records, [{ role: 'user', text: u1.text, messageId: u1.id }], undefined, 'regenerate');
    assert.ok(regenCtx.turns.some(t => t.text.includes(String(a2BeforeSanity))));
    const cp2Regen = createGenerationCheckpoint(session.id, 'demo', undefined, a2Latest, 'regenerate');
    cp2Regen.text = '他抬眸看着她，指节轻叩桌面。\n<CharacterState>{"sanity": 64, "reason": "重生成回归前轮基线"}</CharacterState>';
    await saveCheckpointReply(workspace, cp2Regen, false);
    const afterRegenSession = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const afterRegenMsg = (await repository.list()).find((r): r is Message => r.kind === 'message' && r.id === a2Latest.id)!;
    assert.equal(afterRegenMsg.characterStateSnapshot?.before.values.sanity, a2BeforeSanity, 'Regenerate must preserve pre-turn before snapshot');
    assert.notEqual(afterRegenMsg.characterStateSnapshot?.before.values.sanity, 92, 'Regenerate must NOT use latest-floor manual edit as pre-turn baseline');
    assert.equal(afterRegenSession.characterState?.values.sanity, 64);
  } finally {
    await repository.close();
  }
});

test('P2.1 importCoreConfigJson preserves decay on intimacyFields and stepTurn decays untouched arousal while active', () => {
  const cfg = importCoreConfigJson({
    schemaVersion: '3.1',
    characterId: 'p21_test',
    mode: 'immersive',
    staticProfile: {
      coreWound: '旧伤',
      coreFear: '被丢下',
      hardLimits: '失控伤害',
      preferences: '克制引导、重视前戏铺垫',
    },
    numericFields: [
      { key: 'bond', label: '情感羁绊', min: 0, max: 100, initial: 40, maxDelta: { up: 5, down: 5 }, policy: 'auto', note: '羁绊' },
      { key: 'trust', label: '真心信任', min: 0, max: 100, initial: 35, maxDelta: { up: 5, down: 5 }, policy: 'auto', note: '信任' },
      { key: 'guardedness', label: '心理戒备', min: 0, max: 100, initial: 60, maxDelta: { up: 8, down: 8 }, policy: 'auto', note: '戒备' },
      { key: 'sanity', label: '理智防线', min: 0, max: 100, initial: 80, maxDelta: { up: 10, down: 12 }, policy: 'auto', note: '理智' },
    ],
    intimacyFields: {
      arousal: { initial: 48, min: 0, max: 100, maxDelta: { up: 18, down: 18 }, decay: { toward: 0, rate: 12 } },
      acceptance: { initial: 30, min: 0, max: 100, maxDelta: { up: 10, down: 10 } },
      stamina: { initial: 90, min: 0, max: 100, maxDelta: { up: 10, down: 20 }, decay: { toward: 100, rate: 8 } },
    },
    flags: [],
    stressRules: [
      {
        id: 'intimacy_pref_drive',
        label: '亲密引导偏好',
        field: 'arousal',
        direction: 'above',
        enter: 10,
        exit: 0,
        priority: 80,
        enterAll: [{ kind: 'intimacyActive', op: '==', value: true }],
        exitAny: [{ kind: 'intimacyActive', op: '==', value: false }],
        instruction: '亲密期间保持主导却克制的节奏把控。',
      },
    ],
  }, '测试角色');

  const arousalSpec = cfg.fields.find(f => f.key === 'arousal');
  const staminaSpec = cfg.fields.find(f => f.key === 'stamina');
  assert.deepEqual(arousalSpec?.decay, { toward: 0, rate: 12 });
  assert.deepEqual(staminaSpec?.decay, { toward: 100, rate: 8 });

  const s0 = { ...createInitialState(cfg), intimacyActive: true };
  // Untouched arousal=48 & stamina=90 should decay toward target; non-zero acceptance delta prevents sleep/non-zero change
  const step1 = stepTurn(s0, cfg, { acceptance: 36, subtext: '心跳未定' });
  assert.equal(step1.state.values.arousal, 36, 'arousal (48) should decay -12 toward 0 when untouched');
  assert.equal(step1.state.values.stamina, 98, 'stamina (90) should decay +8 toward 100 when untouched');
  assert.ok(step1.state.activeRules.includes('intimacy_pref_drive'), 'intimacyActive rule activates when intimacyActive is true');

  const compiled = compilePrompt(step1.state, cfg);
  assert.ok(compiled.staticSystem.includes('克制引导、重视前戏铺垫'));
  assert.ok(compiled.dynamicTail.includes('亲密期间保持主导却克制的节奏把控'));
});

test('P2.1 importCoreConfigJson deduplicates duplicate field keys and shields reserved/intimacy keys', () => {
  const cfg = importCoreConfigJson({
    schemaVersion: '3.1',
    staticProfile: { coreWound: '', coreFear: '', hardLimits: '', preferences: '' },
    numericFields: [
      { key: 'emotion', label: '误覆盖情绪', initial: 50 },
      { key: 'subtext', label: '误覆盖潜台词', initial: 50 },
      { key: 'arousal', label: '重复唤起', initial: 99 },
      { key: 'bad_int', label: '自定义假亲密', initial: 45 },
      { key: 'possessiveness', label: '占有欲1', initial: 40 },
      { key: 'possessiveness', label: '占有欲2', initial: 60 },
    ],
    intimacyFields: {
      arousal: { initial: 12, decay: { toward: 0, rate: 10 } },
      bad_int: 'not-an-object',
      emotion: { initial: 88 },
    },
  }, '去重角色');

  const keys = cfg.fields.map(f => f.key);
  assert.equal(keys.length, new Set(keys).size, 'fields keys must be unique');
  assert.equal(cfg.fields.find(f => f.key === 'emotion')?.kind, 'text');
  assert.equal(cfg.fields.find(f => f.key === 'subtext')?.transient, true);
  assert.equal(cfg.fields.find(f => f.key === 'arousal')?.group, 'intimacy');
  assert.equal(cfg.fields.find(f => f.key === 'arousal')?.default, 12);
  assert.equal(cfg.fields.find(f => f.key === 'bad_int')?.group, 'custom');
  assert.equal(cfg.fields.find(f => f.key === 'possessiveness')?.default, 60);

  const normalized = normalizeCoreConfig({
    fields: [
      { key: 'sanity', label: '旧理智', kind: 'number', group: 'core', default: 50, description: '', policy: 'auto' },
      { key: 'sanity', label: '新理智', kind: 'number', group: 'core', default: 80, description: '', policy: 'auto' },
    ],
  }, '去重归一化');
  assert.equal(normalized.fields.length, 1);
  assert.equal(normalized.fields[0].default, 80);
});
