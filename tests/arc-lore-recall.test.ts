import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { stamp, type Character, type Message, type RecordEntity, type Session, type WorldEntry } from '../src/core/models';
import { activeArcStates, arcProjection, arcPrompt, emptyArc, recalledArcCandidates, sanitizeKeywords } from '../src/services/arc/state';
import { addArcCandidates, decideArcEvent, manualArcEvent, promoteArcEventToCharacterWorldBook, setArcPersistent, skipStuckArcBatch, updateArcEventMeta, type ArcCandidate } from '../src/services/arc/actions';
import { extractArc, normalizeExtractedDraft, normalizeQuoteToSource } from '../src/services/arc/extraction';
import { isArcCanonEntry, isFloorSummaryEntry } from '../src/services/history-book';
import { markSpecialMemory, promoteSpecialMemoryToCharacterWorldBook, specialMemoryView, updateSpecialMemoryMeta, validateSpecialMemory } from '../src/services/special-memory';
import { buildIndex } from '../src/services/rag';
import { stageUserSend } from '../src/services/presend';
import { prepareContext } from '../src/services/request-context';
import { buildConversationBase } from '../src/services/conversation-base';
import { createDefaultPreset, parsePreset } from '../src/services/preset';
import { createSummary } from '../src/services/continuity';
import { historySummaryRecords } from '../src/services/history-book';
import { indexSources } from '../src/services/index-sources';

async function setup() {
  const repository = new Repository('arc-lore-' + crypto.randomUUID());
  const w = new Workspace(repository);
  const actor: Character = {
    ...stamp('character'),
    kind: 'character',
    name: '林雾',
    description: '冷静克制的调查员。',
    personality: '寡言、谨慎',
    scenario: '雨夜旧宅',
    mainlineEpoch: 0,
  };
  const session: Session = {
    ...stamp('session'),
    kind: 'session',
    characterId: actor.id,
    title: '主线剧情',
    background: '',
    conversationType: 'main',
    mainlineEpoch: 1,
    arc: { ...emptyArc(), every: 1, enabled: true },
  };
  actor.mainlineEpoch = 1;
  actor.mainSessionId = session.id;
  await repository.putMany([actor, session]);
  await repository.setSetting('modelConfig', { kind: 'openai', model: 'test', baseUrl: 'https://example.invalid/v1', stream: false });
  await repository.setSetting('modelKey', 'test-key', true);
  const rows = () => repository.list();
  const current = async () => (await rows()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
  return { repository, w, actor, session, rows, current };
}

test('persistent goal stays always-injected outside ongoing cap and rejects system completed proposals', async () => {
  const f = await setup();
  try {
    const msgs: Message[] = [];
    for (let i = 1; i <= 7; i++) {
      const m: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: `第${i}轮剧情：决意行动${i}。`, storySequence: i };
      msgs.push(m);
    }
    await f.repository.putMany(msgs);

    // 1 persistent established goal + 6 ongoing goals (>5 ongoing cap)
    await manualArcEvent(f.repository, await f.current(), {
      topic: 'guardian', title: '守护旧怀表', state: '绝不离身携带旧怀表', behavior: '时刻确认怀表安全', stage: 'decision', quotes: [{ messageId: msgs[0].id, quote: msgs[0].text }],
    }, '初始目标');
    let s = await f.current();
    await setArcPersistent(f.repository, s, s.arc!.events[0].id, true, '转为长期持续');

    for (let i = 1; i <= 6; i++) {
      await manualArcEvent(f.repository, await f.current(), {
        topic: `tmp_${i}`, title: `短期任务${i}`, state: `执行短期任务${i}`, behavior: '', stage: 'practice', quotes: [],
      }, '短期');
    }

    s = await f.current();
    const active = activeArcStates(arcProjection(await f.rows(), s).states);
    assert.ok(active.some(e => e.topic === 'guardian' && e.persistent === true));
    assert.equal(active.filter(e => !e.persistent && e.stage !== 'established').length, 5);
    assert.match(arcPrompt(await f.rows(), s), /"persistent":true/);

    // System tries to mark persistent goal completed -> silently ignored
    const afterSys = addArcCandidates(await f.rows(), s, [{
      topic: 'guardian', title: '守护旧怀表', state: '已完成守护', behavior: '', stage: 'completed',
      quotes: [{ messageId: msgs[6].id, quote: msgs[6].text }],
    }], 'system');
    assert.equal(afterSys.events.filter(e => e.topic === 'guardian').length, 1);

    // Pending completed proposal -> setArcPersistent rejects pending & locks previous base
    await f.repository.put({
      ...s,
      arc: addArcCandidates(await f.rows(), s, [{
        topic: 'tmp_6', title: '短期任务6', state: '短期任务6收尾', behavior: '', stage: 'completed',
        quotes: [{ messageId: msgs[6].id, quote: msgs[6].text }],
      }], 'system'),
    });
    // Temporarily put review mode so completed stays pending
    s = await f.current();
    await f.repository.put({
      ...s,
      arc: addArcCandidates(await f.rows(), { ...s, arc: { ...s.arc!, review: true } }, [{
        topic: 'tmp_5', title: '短期任务5', state: '短期任务5完成提议', behavior: '', stage: 'completed',
        quotes: [{ messageId: msgs[5].id, quote: msgs[5].text }],
      }], 'system'),
    });
    s = await f.current();
    const pendingCompleted = s.arc!.events.find(e => e.topic === 'tmp_5' && e.status === 'pending' && e.stage === 'completed')!;
    assert.ok(pendingCompleted);
    await setArcPersistent(f.repository, s, pendingCompleted.id, true, '拒绝完结并锁定');
    s = await f.current();
    assert.equal(s.arc!.events.find(e => e.id === pendingCompleted.id)!.status, 'rejected');
    const tmp5Live = arcProjection(await f.rows(), s).states.find(e => e.topic === 'tmp_5')!;
    assert.equal(tmp5Live.persistent, true);
    assert.equal(tmp5Live.stage, 'established');
  } finally { await f.repository.close(); }
});

test('attribute inheritance (R1) preserves persistent/kind/mode and unions keywords without setting author=user', async () => {
  const f = await setup();
  try {
    const m1: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '我左肩有个旧伤疤，一到阴雨天就疼。', storySequence: 1 };
    const m2: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '刚才冷风吹得左肩旧伤又抽痛起来。', storySequence: 2 };
    await f.repository.putMany([m1, m2]);
    let s = await f.current();
    s = {
      ...s,
      arc: addArcCandidates(await f.rows(), s, [{
        topic: 'lore:左肩旧伤', title: '左肩旧伤', state: '左肩有旧伤疤，阴雨天会痛', behavior: '护住左肩',
        stage: 'established', kind: 'lore', injectionMode: 'recall', keywords: ['左肩', '旧伤'], quotes: [{ messageId: m1.id, quote: m1.text }],
      }], 'system'),
    };
    await f.repository.put(s);
    await decideArcEvent(f.repository, await f.current(), (await f.current()).arc!.events[0].id, 'approve', '确认');
    s = await f.current();

    // Update metadata must keep author === 'system'
    await updateArcEventMeta(f.repository, s, s.arc!.events[0].id, { keywords: ['左肩', '旧伤', '阴雨'] });
    s = await f.current();
    assert.equal(s.arc!.events[0].author, 'system');

    // Next system event on same topic inherits kind, injectionMode, keywords union
    const nextArc = addArcCandidates(await f.rows(), s, [{
      topic: 'lore:左肩旧伤', title: '左肩旧伤', state: '左肩旧伤遇到冷风也会抽痛', behavior: '避开冷风',
      stage: 'established', keywords: ['冷风'], quotes: [{ messageId: m2.id, quote: m2.text }],
    }], 'system');
    const added = nextArc.events.at(-1)!;
    assert.equal(added.kind, 'lore');
    assert.equal(added.injectionMode, 'recall');
    assert.deepEqual(added.keywords, ['左肩', '旧伤', '阴雨', '冷风']);
  } finally { await f.repository.close(); }
});

test('extraction tolerance layer repairs minor glitches, skips stuck batch, and rejects forged quotes', async () => {
  const f = await setup();
  try {
    const m1: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '他望向窗外，\u3000叹了口气：\n“我从不吃带壳的海鲜，会起红疹。”', storySequence: 1 };
    const m2: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '第二段剧情没有任何变化。', storySequence: 2 };
    await f.repository.putMany([m1, m2]);

    // normalizeQuoteToSource maps whitespace glitches back to exact original slice when stripped len >= 4
    const resolved = normalizeQuoteToSource('他望向窗外， 叹了口气： “我从不吃带壳的海鲜，会起红疹。”', m1.text);
    assert.ok(resolved && m1.text.includes(resolved));
    assert.equal(normalizeQuoteToSource('太短', m1.text), null);

    // Missing behavior/title & Chinese stage alias repaired by normalizeExtractedDraft
    const rowMap = new Map([[m1.id, m1.text]]);
    const repaired = normalizeExtractedDraft({
      topic: '饮食习惯',
      state: '只喝黑咖啡',
      stage: '尝试中',
      quotes: [{ messageId: m1.id, quote: '他望向窗外， 叹了口气： “我从不吃带壳的海鲜，会起红疹。”' }],
    }, rowMap, false)!;
    assert.equal(repaired.title, '饮食习惯');
    assert.equal(repaired.behavior, '');
    assert.equal(repaired.stage, 'practice');
    assert.equal(repaired.quotes[0].quote, resolved);

    // Faulty batch sets lastError -> skipStuckArcBatch clears it and advances processed
    await assert.rejects(extractArc(f.repository, f.session.id, {
      sourceIds: [m1.id],
      generator: async () => '{bad json',
    }));
    let s = await f.current();
    assert.ok(s.arc!.lastError);
    await skipStuckArcBatch(f.repository, s);
    s = await f.current();
    assert.equal(s.arc!.lastError, undefined);
    assert.ok(s.arc!.processed.some(p => p.messageId === m1.id));
  } finally { await f.repository.close(); }
});

test('dual-track extraction gates lore by user approval, isolates memory book & epochs, and projects zero-tombstone updates', async () => {
  const f = await setup();
  try {
    const m1: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '林雾卷起袖口，露出右腕内侧一道月牙形烫伤，“十六岁在福利院留下的，平时不喜欢别人碰这里。”', storySequence: 1 };
    const m2: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '“对了，我对芒果严重过敏，闻到味就喘不上气。”', storySequence: 2 };
    await f.repository.putMany([m1, m2]);

    // Pre-existing archived epoch entry in the same main character book must NEVER be touched
    const foreignEpochId = 'archived-epoch-0';

    // Extract with arc.review === false -> normal events auto-apply, but loreFacts MUST stay pending!
    await extractArc(f.repository, f.session.id, {
      generator: async () => JSON.stringify({
        events: [],
        loreFacts: [
          {
            topic: '身体特征',
            title: '右腕月牙烫伤',
            state: '右腕内侧有月牙形烫伤，不喜欢他人触碰',
            keywords: ['烫伤', '月牙', '右腕', '我'], // '我' should be stripped by sanitizeKeywords
            claimLevel: 'fact',
            quotes: [{ messageId: m1.id, quote: '右腕内侧一道月牙形烫伤，“十六岁在福利院留下的，平时不喜欢别人碰这里。”' }],
          },
          {
            topic: '身体特征',
            title: '芒果严重过敏',
            state: '对芒果严重过敏，闻到味道会呼吸困难',
            keywords: ['芒果', '过敏'],
            claimLevel: 'claimed',
            quotes: [{ messageId: m2.id, quote: '我对芒果严重过敏，闻到味就喘不上气。' }],
          },
          {
            topic: '伪造自设',
            title: '假设定',
            state: '不存在的话',
            keywords: ['假的'],
            quotes: [{ messageId: m1.id, quote: '模型编造的假引文绝对不入库' }],
          },
        ],
      }),
    });

    let s = await f.current();
    assert.equal(s.arc!.events.length, 2); // Forged lore dropped cleanly!
    assert.ok(s.arc!.events.every(e => e.status === 'pending' && e.kind === 'lore'));
    // Disambiguated broad topics so both stay separate
    assert.notEqual(s.arc!.events[0].topic, s.arc!.events[1].topic);
    // Before confirmation, NOTHING enters memory book
    assert.equal((await f.rows()).filter(r => r.kind === 'worldEntry' && isArcCanonEntry(r)).length, 0);

    // Plant an archived-epoch entry in the shared main book after confirmation to verify R2 isolation
    await decideArcEvent(f.repository, s, s.arc!.events[0].id, 'approve', '确认烫伤自设');
    await decideArcEvent(f.repository, await f.current(), (await f.current()).arc!.events[1].id, 'approve', '确认过敏自设');
    s = await f.current();

    const bookId = s.historyBookId!;
    assert.ok(bookId);
    const foreignEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId,
      historySessionId: foreignEpochId,
      title: '【自设】旧周目设定',
      content: '旧周目内容',
      category: 'memory',
      enabled: false,
      mode: 'keyword',
      sourceData: { arcCanonEntry: { version: 1, eventId: 'old', topic: 'old', kind: 'lore', persistent: false, injectionMode: 'recall', fingerprint: 'abc' } },
    };
    await f.repository.put(foreignEntry);

    const canonEntries = (await f.rows()).filter((r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && isArcCanonEntry(r) && r.historySessionId === f.session.id);
    assert.equal(canonEntries.length, 2);
    assert.ok(canonEntries.every(e => !e.enabled && !isFloorSummaryEntry(e)));
    const canon0 = canonEntries.find(e => (e.sourceData as any)?.arcCanonEntry?.eventId === s.arc!.events[0].id)!;
    assert.ok(canon0);
    assert.ok(canon0.keywords && !canon0.keywords.includes('我'));
    assert.ok(indexSources(await f.rows()).some(src => src.id === canon0.id));

    // Re-sync unchanged produces 0 revisions / no-op
    const revBefore = canon0.revision;
    await updateArcEventMeta(f.repository, await f.current(), s.arc!.events[0].id, { keywords: s.arc!.events[0].keywords });
    const afterNoop = (await f.rows()).find(r => r.id === canon0.id)!;
    assert.equal(afterNoop.revision, revBefore);

    // Revoking deletes session entry & compacts tombstone, leaving foreign epoch entry untouched
    await decideArcEvent(f.repository, await f.current(), s.arc!.events[0].id, 'revoke', '误录撤销');
    const rowsAfterRevoke = await f.rows();
    const revokedCanon = rowsAfterRevoke.find(r => r.id === canon0.id) as WorldEntry;
    assert.ok(revokedCanon.deletedAt);
    assert.equal(revokedCanon.content, '');
    assert.ok(rowsAfterRevoke.some(r => r.id === foreignEntry.id && !r.deletedAt));
  } finally { await f.repository.close(); }
});

test('@Depth 2 on-demand recall, zero idle token, chatHistory dedup, WorldBook promotion, and branch isolation', async () => {
  const f = await setup();
  try {
    const m1: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '我左肩有一枚银杏叶胎记，从来不让外人看见。', storySequence: 1 };
    const m2: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'user', text: '好的，我们聊聊今天的天气吧。', storySequence: 2 };
    const m3: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '今天下了点小雨，空气很凉。', storySequence: 3 };
    const mSpecial: Message = markSpecialMemory(
      { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '这把铜钥匙能打开地下室暗门，我把它缝在风衣夹层里，万一失踪就去翻找。' },
      '林雾',
      { injectMode: 'recall', excerpt: '铜钥匙缝在风衣夹层里，能开地下室暗门', keywords: ['铜钥匙', '风衣夹层', '地下室'] },
    );
    await f.repository.putMany([m1, m2, m3, { ...mSpecial, storySequence: 4 }]);
    validateSpecialMemory(mSpecial);

    let s = await f.current();
    s = {
      ...s,
      arc: addArcCandidates(await f.rows(), s, [{
        topic: 'lore:银杏叶胎记', title: '左肩银杏胎记', state: '左肩有银杏叶胎记', behavior: '', stage: 'established',
        kind: 'lore', injectionMode: 'recall', keywords: ['银杏', '胎记', '左肩'], quotes: [{ messageId: m1.id, quote: m1.text }],
      }], 'system'),
    };
    await f.repository.put(s);
    await decideArcEvent(f.repository, await f.current(), (await f.current()).arc!.events[0].id, 'approve', '确认');

    // Add summary covering m1..mSpecial and set summaryKeepRecent=0 so they are outside chatHistory!
    s = await f.current();
    const sum = createSummary(s.id, '早期在旧宅的简短对话总结', [m1, m2, m3, mSpecial], 1, 4, 'test');
    const sumUpdates = historySummaryRecords(await f.rows(), s.id, sum, { enableNewBook: true, attachToSession: true });
    await f.repository.putMany(sumUpdates);
    s = { ...(await f.current()), summaryKeepRecent: 0 };
    await f.repository.put(s);
    s = await f.current();

    const preset = createDefaultPreset();
    // 1) Unrelated topic -> 0 token injection (neither Tier 2 nor Tier 4 contains lore or special memory)
    const idleCtx = await prepareContext(f.repository, f.actor, s, preset, await f.rows(), [{ role: 'user', text: '晚上吃点清粥小菜好不好？' }]);
    const idleJoined = idleCtx.turns.map(t => t.text).join('\n');
    assert.ok(!idleJoined.includes('人物已确立自设与相关原话'));
    assert.ok(!idleJoined.includes('左肩有银杏叶胎记'));
    assert.ok(!idleJoined.includes('铜钥匙'));

    // Also verify validFloorEntries did not include arcCanonEntry
    assert.ok(!idleJoined.includes('【自设】'));

    // 2) Keyword hit on recent turn -> BOTH lore and specialMemory injected at @Depth 2 right before latest user turn!
    const hitCtx = await prepareContext(f.repository, f.actor, s, preset, await f.rows(), [
      { role: 'user', text: '你风衣夹层里好像掉出了什么东西，顺便我想看看你左肩的胎记。' },
    ]);
    const latestUserIdx = hitCtx.turns.map(t => t.text).lastIndexOf('你风衣夹层里好像掉出了什么东西，顺便我想看看你左肩的胎记。');
    assert.ok(latestUserIdx > 0);
    const depth2Text = hitCtx.turns[latestUserIdx - 1].text;
    assert.ok(depth2Text.includes('人物已确立自设与相关原话'));
    assert.ok(depth2Text.includes('铜钥匙缝在风衣夹层里'));
    assert.ok(depth2Text.includes('左肩有银杏叶胎记'));

    // 3) When source floor IS in chatHistory, registry deduplicates & protects it
    const sNoSummary: Session = { ...s, summaryKeepRecent: 10 };
    const dedupCtx = await prepareContext(f.repository, f.actor, sNoSummary, preset, await f.rows(), [
      { role: 'assistant', text: m1.text, messageId: m1.id },
      { role: 'user', text: '我看一眼你左肩的银杏胎记。' },
    ]);
    const injectedCanonTurns = dedupCtx.turns.filter(t => t.role === 'system' && t.text.includes('人物已确立自设与相关原话'));
    assert.equal(injectedCanonTurns.length, 0);
    assert.ok(dedupCtx.report.some(r => r.includes('按需自设/特别原文去重')));

    // 4) Promote lore & special memory to Character WorldBook -> idempotent & deduplicated when matched
    const promo1 = await promoteArcEventToCharacterWorldBook(f.repository, await f.current(), (await f.current()).arc!.events[0].id);
    const promo2 = await promoteArcEventToCharacterWorldBook(f.repository, await f.current(), (await f.current()).arc!.events[0].id);
    assert.equal(promo1.entryId, promo2.entryId);
    const spPromo = await promoteSpecialMemoryToCharacterWorldBook(f.repository, s.id, mSpecial.id);
    assert.ok(spPromo.entryId);

    // 5) Branch cutoff isolation: lore at sequence 1 must NOT leak to emptyNode branch
    const branch: Session = { ...stamp('session'), kind: 'session', characterId: f.actor.id, title: '早分叉', background: '' };
    const built = buildConversationBase(await f.rows(), await f.current(), branch, { emptyNode: true }, 'evidence');
    assert.equal(built.session.arc!.events.length, 0);
    assert.equal(built.records.filter(r => r.kind === 'worldEntry' && isArcCanonEntry(r)).length, 0);

    // 6) Unclassified session still recalls injectMode:'recall' special memory on keyword hit (R3)
    const legacySession = await f.w.session(f.actor.id, '未分类旧会话', '');
    const legacyMsg = markSpecialMemory(
      await f.w.message(legacySession.id, '我讨厌喝加冰的可乐。', 'assistant'),
      '林雾',
      { injectMode: 'recall', keywords: ['可乐', '加冰'] },
    );
    await f.w.save(legacyMsg);
    const legacyHit = await prepareContext(f.repository, f.actor, legacySession, parsePreset({ prompts: [{ identifier: 'chatHistory', marker: true }] }), await f.rows(), [{ role: 'user', text: '要来一杯加冰可乐吗？' }]);
    assert.ok(legacyHit.turns.some(t => t.text.includes('我讨厌喝加冰的可乐')));
    const legacyIdle = await prepareContext(f.repository, f.actor, legacySession, parsePreset({ prompts: [{ identifier: 'chatHistory', marker: true }] }), await f.rows(), [{ role: 'user', text: '天色不早了。' }]);
    assert.ok(!legacyIdle.turns.some(t => t.text.includes('我讨厌喝加冰的可乐')));

    // 7) stageUserSend disables reminderTarget auto-mark by default
    const msgPrev = await f.w.message(legacySession.id, '别忘了山顶的约定', 'assistant');
    const staged = await stageUserSend(f.repository, await f.rows(), legacySession.id, '记住你刚才说过的话');
    await staged.commit();
    assert.equal((await f.rows()).find(r => r.id === msgPrev.id && (r as Message).specialMemory), undefined);
  } finally { await f.repository.close(); }
});

test('P1-1: updateSpecialMemoryMeta preserves legacy memoryText hash and rejects missing memoryText', async () => {
  const f = await setup();
  try {
    const mWithLegacy: Message = {
      ...stamp('message'),
      kind: 'message',
      sessionId: f.session.id,
      role: 'assistant',
      text: '后来被编辑的正文',
      specialMemory: true,
      memoryText: '最初的承诺原话',
      storySequence: 1,
    };
    const mMissingRef: Message = {
      ...stamp('message'),
      kind: 'message',
      sessionId: f.session.id,
      role: 'assistant',
      text: '现在正文',
      specialMemory: true,
      storySequence: 2,
    };
    await f.repository.putMany([mWithLegacy, mMissingRef]);

    await assert.rejects(
      () => updateSpecialMemoryMeta(f.repository, f.session.id, mMissingRef.id, { injectMode: 'recall' }),
      /原始引用缺失/,
    );

    await updateSpecialMemoryMeta(f.repository, f.session.id, mWithLegacy.id, {
      injectMode: 'recall',
      excerpt: '最初的承诺',
      keywords: ['承诺'],
    });
    const updated = (await f.rows()).find(r => r.id === mWithLegacy.id) as Message;
    assert.equal(updated.memoryText, '最初的承诺原话');
    assert.equal(updated.specialMemorySnapshot?.text, '最初的承诺原话');
    assert.equal(specialMemoryView(updated).text, '最初的承诺');
    validateSpecialMemory(updated);
  } finally { await f.repository.close(); }
});

test('P1-2 & P2-2 & P2-5: classified RAG includes recall special memory, promoted always dedups, and single-candidate BM25 + report cap log work', async () => {
  const f = await setup();
  const origFetch = globalThis.fetch;
  try {
    const ragCfg = { enabled: true, rerank: false, embedUrl: 'https://embed.invalid/v1/embeddings', rerankUrl: '', model: 'mock-embed', topK: 4, embedFormat: 'openai' as const };
    await f.repository.setSetting('ragConfig', ragCfg);

    const m1: Message = markSpecialMemory(
      { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '密室暗格里藏着一枚生锈的银色怀表，背刻着缩写L.W。', storySequence: 1 },
      '林雾',
      { injectMode: 'recall', excerpt: '密室暗格藏有刻着L.W的银色怀表' }, // no keywords
    );
    const mAlways: Message = markSpecialMemory(
      { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '永远随身携带黑色钢笔。', storySequence: 2 },
      '林雾',
      { injectMode: 'always' },
    );
    await f.repository.putMany([m1, mAlways]);
    const sum = createSummary(f.session.id, '旧宅调查简报', [m1, mAlways], 1, 2, 'test');
    const sumUpdates = historySummaryRecords(await f.rows(), f.session.id, sum, { enableNewBook: true, attachToSession: true });
    await f.repository.putMany(sumUpdates);
    let s: Session = { ...(await f.current()), summaryKeepRecent: 0 };
    await f.repository.put(s);
    s = await f.current();

    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      const inputs: string[] = Array.isArray(body.input) ? body.input : [String(body.input ?? '')];
      return Response.json({
        data: inputs.map((text, index) => ({
          index,
          embedding: text.includes('银色怀表') || text.includes('一点关键词都不重叠的语义提问') ? [1, 0] : [0, 1],
        })),
      });
    }) as typeof fetch;

    const allIdx = indexSources(await f.rows());
    await buildIndex(f.repository, ragCfg, allIdx);
    const ctxSem = await prepareContext(f.repository, f.actor, s, createDefaultPreset(), await f.rows(), [
      { role: 'user', text: '一点关键词都不重叠的语义提问' },
    ]);
    const depth2Sem = ctxSem.turns[ctxSem.turns.map(t => t.text).lastIndexOf('一点关键词都不重叠的语义提问') - 1]?.text ?? '';
    assert.ok(depth2Sem.includes('密室暗格藏有刻着L.W的银色怀表'));

    // Single candidate BM25 bigram match without keywords and without RAG
    await f.repository.setSetting('ragConfig', { ...ragCfg, enabled: false });
    const ctxBm = await prepareContext(f.repository, f.actor, s, createDefaultPreset(), await f.rows(), [
      { role: 'user', text: '还记得那个银色怀表吗？' },
    ]);
    const depth2Bm = ctxBm.turns[ctxBm.turns.map(t => t.text).lastIndexOf('还记得那个银色怀表吗？') - 1]?.text ?? '';
    assert.ok(depth2Bm.includes('密室暗格藏有刻着L.W的银色怀表'));

    // P2-2b: Promote always special memory to Character WorldBook -> deduplicated from Tier 2 when world entry matches
    await promoteSpecialMemoryToCharacterWorldBook(f.repository, s.id, mAlways.id);
    const rowsAfterPromo = await f.rows();
    const promotedEntry = rowsAfterPromo.find(r => r.kind === 'worldEntry' && (r.sourceData as any)?.promotedSpecialMemory?.messageId === mAlways.id)!;
    assert.ok(promotedEntry);
    const sLive = { ...(await f.current()), worldIds: [...((await f.current()).worldIds ?? []), promotedEntry.id] };
    const ctxPromo = await prepareContext(f.repository, f.actor, sLive, createDefaultPreset(), rowsAfterPromo, [{ role: 'user', text: '看看钢笔' }]);
    assert.ok(!ctxPromo.turns.some(t => t.text.includes('特别记忆：以下原话来自本会话')));

    // P2-5: More than 5 matching recall items emit skip report log
    for (let i = 1; i <= 6; i++) {
      await manualArcEvent(f.repository, await f.current(), {
        topic: `cap_${i}`, title: `自设${i}`, state: `暗格秘密条款${i}`, behavior: '', stage: 'established',
        kind: 'lore', injectionMode: 'recall', keywords: ['暗格'], quotes: [],
      }, '测试上限');
    }
    const ctxCap = await prepareContext(f.repository, f.actor, { ...(await f.current()), summaryKeepRecent: 0 }, createDefaultPreset(), await f.rows(), [
      { role: 'user', text: '暗格到底怎么回事' },
    ]);
    assert.ok(ctxCap.report.some(r => r.includes('单轮5条上限')));
  } finally {
    globalThis.fetch = origFetch;
    await f.repository.close();
  }
});

test('P1-3 & P2-1: persistent goal abandon enters pending in auto mode, and disabled parent memory book produces no duplicate WorldBook ID on branch', async () => {
  const f = await setup();
  try {
    const m1: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '我发誓要一直守护灯塔。', storySequence: 1 };
    const m2: Message = { ...stamp('message'), kind: 'message', sessionId: f.session.id, role: 'assistant', text: '也许我可以不再管灯塔了。', storySequence: 2 };
    await f.repository.putMany([m1, m2]);

    await manualArcEvent(f.repository, await f.current(), {
      topic: 'lighthouse', title: '守护灯塔', state: '持续守护灯塔', behavior: '', stage: 'decision',
      quotes: [{ messageId: m1.id, quote: m1.text }],
    }, '立誓');
    let s = await f.current();
    await setArcPersistent(f.repository, s, s.arc!.events[0].id, true, '锁定');

    // System proposes abandoned while arc.review === false -> MUST enter pending, NOT auto-apply!
    s = await f.current();
    const afterAbandon = addArcCandidates(await f.rows(), { ...s, arc: { ...s.arc!, review: false } }, [{
      topic: 'lighthouse', title: '守护灯塔', state: '放弃守护灯塔', behavior: '', stage: 'abandoned',
      quotes: [{ messageId: m2.id, quote: m2.text }],
    }], 'system');
    const abandonEv = afterAbandon.events.find(e => e.topic === 'lighthouse' && e.stage === 'abandoned')!;
    assert.equal(abandonEv.status, 'pending');
    assert.match(arcPrompt(await f.rows(), { ...s, arc: afterAbandon }), /持续守护灯塔/);

    // P2-1: Parent memory book disabled + summary -> branch inherits lore & floor summary without duplicate book IDs
    s = await f.current();
    const sum = createSummary(s.id, '灯塔摘要', [m1], 1, 1, 'test');
    const sumUpdates = historySummaryRecords(await f.rows(), s.id, sum, { enableNewBook: true, attachToSession: true });
    await f.repository.putMany(sumUpdates);
    const curBookId = (await f.current()).historyBookId;
    const parentBook = (await f.rows()).find(r => r.kind === 'worldBook' && r.id === curBookId)!;
    await f.repository.put({ ...parentBook, enabled: false });

    const branch = buildConversationBase(await f.rows(), await f.current(), { ...stamp('session'), kind: 'session', characterId: f.actor.id, title: '无重名分叉', background: '' }, { atMessageId: m1.id }, 'transcript');
    const bookIds = branch.records.filter(r => r.kind === 'worldBook').map(r => r.id);
    assert.equal(bookIds.length, new Set(bookIds).size);
  } finally { await f.repository.close(); }
});
