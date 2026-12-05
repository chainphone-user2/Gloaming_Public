import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { assertGroupConfig, createDefaultGroupConfig } from '../src/core/group';
import { stamp, type Character, type Message, type Session, type Summary, type WorldBook, type WorldEntry } from '../src/core/models';
import { Repository } from '../src/data/repository';
import { sourceRefOf } from '../src/services/continuity';
import { createGenerationCheckpoint } from '../src/services/generation-checkpoint';
import {
  buildGroupContextFragments,
  createGroupSession,
  extractUserMentions,
  findActiveMentionQuery,
  findMessageSpeaker,
  forkSessionToGroup,
  getPresentGroupMembers,
  getRoundRobinGroupMembers,
  inspectForkableSessionSummary,
  isGroupSession,
  parseCharacterRelayMention,
  projectGroupTurnsForSpeaker,
  resolveGroupMemberModel,
  resolveGroupMemberPreset,
  scopeSessionForGroupSpeaker,
  stripHiddenRelayTags,
  updateGroupConfig,
} from '../src/services/group-chat';
import { attachHistoryBook, historyEntryUnmodified, historySummaryRecords } from '../src/services/history-book';
import { validateMemoryRecord } from '../src/services/memory/validation';
import { saveProfile } from '../src/services/model-profiles';
import { createDefaultPreset, type PresetLibrary } from '../src/services/preset';
import { saveCheckpointReply } from '../src/services/reply-recovery';
import { prepareContext } from '../src/services/request-context';
import { markSpecialMemory } from '../src/services/special-memory';
import { effectiveWorldEntries } from '../src/services/world-books';
import { Workspace } from '../src/services/workspace';

function makeChar(id: string, name: string, extra: Partial<Character> = {}): Character {
  return {
    ...stamp('character'),
    id,
    kind: 'character',
    name,
    description: `${name}的设定`,
    personality: `${name}性格沉稳`,
    ...extra,
  };
}

function makeGroupSession(memberIds: string[], opts: { allowCharacterMentions?: boolean; maxAutoRelayHops?: number } = {}): Session {
  return {
    ...stamp('session'),
    kind: 'session',
    characterId: memberIds[0],
    title: '雨夜书店',
    background: '暴雨夜里的旧书店',
    conversationType: 'theatre',
    branchState: 'active',
    memoryReadMode: 'snapshot',
    memorySnapshot: { version: 2, state: 'ready', capturedAt: Date.now(), memories: [] },
    isGroup: true,
    groupConfig: createDefaultGroupConfig(memberIds, opts),
  };
}

test('createDefaultGroupConfig & assertGroupConfig validate temporary overrides and @ relay settings', () => {
  const cfg = createDefaultGroupConfig(['a', 'b'], { allowCharacterMentions: true, maxAutoRelayHops: 3 });
  assertGroupConfig(cfg);
  assert.equal(cfg.allowCharacterMentions, true);
  assert.equal(cfg.maxAutoRelayHops, 3);
  assert.equal(cfg.members.length, 2);

  // Valid member overrides
  cfg.members[0].overrideModelProfileId = 'prof-1';
  cfg.members[0].overridePresetId = 'preset-1';
  cfg.members[1].overrideModelProfileId = null;
  cfg.members[1].overridePresetId = null;
  assertGroupConfig(cfg);

  // Invalid bounds
  assert.throws(() => assertGroupConfig({ ...cfg, maxAutoRelayHops: 0 }));
  assert.throws(() => assertGroupConfig({ ...cfg, maxAutoRelayHops: 5 }));
  assert.throws(() => assertGroupConfig({ ...cfg, maxAutoRelayHops: 1.5 }));
  assert.throws(() => assertGroupConfig({ ...cfg, allowCharacterMentions: 'yes' }));
  assert.throws(() => assertGroupConfig({
    ...cfg,
    members: [{ ...cfg.members[0], overrideModelProfileId: 123 as unknown as string }, cfg.members[1]],
  }));
});

test('createGroupSession attaches history book, disables psychology, and updateGroupConfig preserves valid anchor', async () => {
  const repo = new Repository('group-session-' + crypto.randomUUID());
  try {
    const ws = new Workspace(repo);
    const a = await ws.character('沈砚', '侦探');
    const b = await ws.character('林夏', '书店老板');
    const cBase = await ws.character('旁白', '叙事');
    const c = await ws.save({ ...cBase, cardRole: 'bard' });

    await assert.rejects(() => createGroupSession(ws, { title: '一人', memberIds: [a.id] }), /至少需要选择 2 位/);

    const session = await createGroupSession(ws, {
      title: '雨夜茶话会',
      background: '旧书店二楼',
      memberIds: [a.id, b.id, c.id],
      allowCharacterMentions: true,
      maxAutoRelayHops: 2,
    });
    assert.equal(isGroupSession(session), true);
    assert.equal(session.conversationType, 'theatre');
    assert.equal(session.psychology, undefined);
    assert.ok(session.historyBookId);
    assert.equal(session.groupConfig?.members.length, 3);

    // Removing anchor member re-anchors characterId to first remaining member
    const updated = updateGroupConfig(session, {
      ...session.groupConfig!,
      members: session.groupConfig!.members.filter(m => m.characterId !== a.id),
    });
    assert.equal(updated.characterId, b.id);
    assert.equal(updated.psychology, undefined);
  } finally {
    await repo.close();
  }
});

test('resolveGroupMemberPreset & resolveGroupMemberModel follow group_override > character > global with graceful missing-override fallback', async () => {
  const repo = new Repository('group-resolve-' + crypto.randomUUID());
  try {
    const globalPreset = { ...createDefaultPreset(), name: '全局预设' };
    const charPreset = { ...createDefaultPreset(), name: '角色专属预设' };
    const groupPreset = { ...createDefaultPreset(), name: '群内临时预设' };
    const library: PresetLibrary = {
      activeId: 'p-global',
      items: [
        { id: 'p-global', preset: globalPreset },
        { id: 'p-char', preset: charPreset },
        { id: 'p-group', preset: groupPreset },
      ],
    };

    const pGlobal = await saveProfile(repo, {
      id: 'm-global',
      name: '全局模型',
      config: { kind: 'openai', baseUrl: 'https://api.example.com/v1', model: 'gpt-global' },
    }, 'k-global', true);
    const pChar = await saveProfile(repo, {
      id: 'm-char',
      name: '角色模型',
      config: { kind: 'openai', baseUrl: 'https://api.example.com/v1', model: 'gpt-char' },
    }, 'k-char', false);
    const pGroup = await saveProfile(repo, {
      id: 'm-group',
      name: '群内临时模型',
      config: { kind: 'openai', baseUrl: 'https://api.example.com/v1', model: 'gpt-group' },
    }, 'k-group', false);

    const boundChar = makeChar('c1', '沈砚', { presetId: 'p-char', modelProfileId: pChar.id });
    const unboundChar = makeChar('c2', '林夏');

    // 1. Default inherits character binding (or global when unbound)
    const rCharPreset = resolveGroupMemberPreset(library, boundChar, { characterId: 'c1', knownFromSequence: 1 });
    assert.equal(rCharPreset.source, 'character');
    assert.equal(rCharPreset.presetId, 'p-char');
    assert.equal(rCharPreset.overrideFallbackMissing, false);

    const rGlobalPreset = resolveGroupMemberPreset(library, unboundChar, { characterId: 'c2', knownFromSequence: 1 });
    assert.equal(rGlobalPreset.source, 'global');
    assert.equal(rGlobalPreset.presetId, 'p-global');

    const rCharModel = await resolveGroupMemberModel(repo, boundChar, { characterId: 'c1', knownFromSequence: 1 });
    assert.equal(rCharModel.source, 'character');
    assert.equal(rCharModel.profileId, pChar.id);

    const rGlobalModel = await resolveGroupMemberModel(repo, unboundChar, { characterId: 'c2', knownFromSequence: 1 });
    assert.equal(rGlobalModel.source, 'global');
    assert.equal(rGlobalModel.profileId, pGlobal.id);

    // 2. Temporary group override wins without mutating character card
    const rOverridePreset = resolveGroupMemberPreset(library, boundChar, {
      characterId: 'c1',
      knownFromSequence: 1,
      overridePresetId: 'p-group',
    });
    assert.equal(rOverridePreset.source, 'group_override');
    assert.equal(rOverridePreset.presetId, 'p-group');

    const rOverrideModel = await resolveGroupMemberModel(repo, boundChar, {
      characterId: 'c1',
      knownFromSequence: 1,
      overrideModelProfileId: pGroup.id,
    });
    assert.equal(rOverrideModel.source, 'group_override');
    assert.equal(rOverrideModel.profileId, pGroup.id);
    assert.equal(boundChar.modelProfileId, pChar.id);

    // 3. Deleted override gracefully falls back to character binding and flags overrideFallbackMissing
    const rMissingPreset = resolveGroupMemberPreset(library, boundChar, {
      characterId: 'c1',
      knownFromSequence: 1,
      overridePresetId: 'p-deleted',
    });
    assert.equal(rMissingPreset.source, 'character');
    assert.equal(rMissingPreset.presetId, 'p-char');
    assert.equal(rMissingPreset.overrideFallbackMissing, true);

    const rMissingModel = await resolveGroupMemberModel(repo, boundChar, {
      characterId: 'c1',
      knownFromSequence: 1,
      overrideModelProfileId: 'm-deleted',
    });
    assert.equal(rMissingModel.source, 'character');
    assert.equal(rMissingModel.profileId, pChar.id);
    assert.equal(rMissingModel.overrideFallbackMissing, true);
  } finally {
    await repo.close();
  }
});

test('worldBook isolation: group public books shared by all, character-bound books strictly isolated per speaker', () => {
  const charA = makeChar('char-a', '沈砚');
  const charB = makeChar('char-b', '林夏');

  const groupBook: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '群公共设定', binding: 'manual', enabled: true };
  const bookA: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '沈砚私密设定', binding: 'character', targetId: charA.id, enabled: true };
  const bookB: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '林夏私密设定', binding: 'character', targetId: charB.id, enabled: true };

  const entryGroup: WorldEntry = { ...stamp('worldEntry'), kind: 'worldEntry', bookId: groupBook.id, title: '旧书店规矩', content: '打烊后留一盏灯', category: 'setting', enabled: true, mode: 'always', keywords: [] };
  const entryA: WorldEntry = { ...stamp('worldEntry'), kind: 'worldEntry', bookId: bookA.id, title: '沈砚秘密', content: '沈砚口袋里有怀表', category: 'setting', enabled: true, mode: 'always', keywords: [] };
  const entryB: WorldEntry = { ...stamp('worldEntry'), kind: 'worldEntry', bookId: bookB.id, title: '林夏秘密', content: '林夏地下室藏着密信', category: 'setting', enabled: true, mode: 'always', keywords: [] };

  const session: Session = {
    ...makeGroupSession([charA.id, charB.id]),
    worldBookIds: [groupBook.id],
  };
  const records = [charA, charB, session, groupBook, bookA, bookB, entryGroup, entryA, entryB];

  const entriesForA = effectiveWorldEntries(records, scopeSessionForGroupSpeaker(session, charA)).map(e => e.title);
  assert.ok(entriesForA.includes('旧书店规矩'));
  assert.ok(entriesForA.includes('沈砚秘密'));
  assert.equal(entriesForA.includes('林夏秘密'), false);

  const entriesForB = effectiveWorldEntries(records, scopeSessionForGroupSpeaker(session, charB)).map(e => e.title);
  assert.ok(entriesForB.includes('旧书店规矩'));
  assert.ok(entriesForB.includes('林夏秘密'));
  assert.equal(entriesForB.includes('沈砚秘密'), false);
});

test('projectGroupTurnsForSpeaker rewrites other speakers to user role with attribution while preserving own assistant voice', () => {
  const charA = makeChar('char-a', '沈砚');
  const charB = makeChar('char-b', '林夏');
  const turns = [
    { role: 'user' as const, text: '今晚雨很大。' },
    { role: 'assistant' as const, text: '我先把门闩上。', speakerCharacterId: charA.id, speakerName: '沈砚' },
    { role: 'assistant' as const, text: '桌上有热茶。', speakerCharacterId: charB.id, speakerName: '林夏' },
  ];

  const forA = projectGroupTurnsForSpeaker(turns, charA, '阿明', [charA, charB]);
  assert.equal(forA[0].role, 'user');
  assert.equal(forA[0].speakerName, '阿明');
  assert.equal(forA[1].role, 'assistant');
  assert.equal(forA[1].speakerName, undefined);
  assert.equal(forA[2].role, 'user');
  assert.equal(forA[2].speakerName, '林夏');

  const forB = projectGroupTurnsForSpeaker(turns, charB, '阿明', [charA, charB]);
  assert.equal(forB[1].role, 'user');
  assert.equal(forB[1].speakerName, '沈砚');
  assert.equal(forB[2].role, 'assistant');
  assert.equal(forB[2].speakerName, undefined);
});

test('zero-token @ router handles longest-name-first, full-width ＠, deduplication, emails, hidden [[@Name]] relay, and guardrails', () => {
  const lin = makeChar('c-lin', '林');
  const linXia = makeChar('c-linxia', '林夏');
  const shen = makeChar('c-shen', '沈砚');
  const absent = makeChar('c-absent', '周远');
  const chars = [lin, linXia, shen, absent];

  const session = makeGroupSession([lin.id, linXia.id, shen.id, absent.id], { allowCharacterMentions: true });
  // Mute lin, mark absent as not present
  session.groupConfig!.members[0].muted = true;
  session.groupConfig!.members[3].present = false;

  assert.deepEqual(getPresentGroupMembers(session, chars).map(m => m.characterId), [lin.id, linXia.id, shen.id]);
  assert.deepEqual(getRoundRobinGroupMembers(session, chars).map(m => m.characterId), [linXia.id, shen.id]);

  // 1. User mentions: longest-name-first (林夏 > 林), full-width ＠, order preserved, deduplicated, ignores email & absent, allows user override on muted present member
  const userHits = extractUserMentions(
    '请 @林夏 先看，联系 foo@沈砚.com 不算，然后 ＠沈砚 补充，再问 @林 和 @林夏，忽略 @周远',
    session,
    chars,
  );
  assert.deepEqual(userHits.map(m => m.characterId), [linXia.id, shen.id, lin.id]);

  // 2. Character relay: hidden [[@Name]] preferred and stripped cleanly
  const hiddenRelay = parseCharacterRelayMention('这把钥匙很眼熟，你来看看吧。\n[[@沈砚]]', linXia.id, session, chars);
  assert.equal(hiddenRelay.nextMember?.characterId, shen.id);
  assert.equal(hiddenRelay.cleanedText, '这把钥匙很眼熟，你来看看吧。');

  // 3. Character relay: blocks self-mention and muted members
  const selfRelay = parseCharacterRelayMention('我自己说 [[@林夏]]', linXia.id, session, chars);
  assert.equal(selfRelay.nextMember, undefined);
  assert.equal(selfRelay.cleanedText, '我自己说');

  const mutedRelay = parseCharacterRelayMention('转给静音成员 [[@林]]', linXia.id, session, chars);
  assert.equal(mutedRelay.nextMember, undefined);

  // 4. Explicit @Name fallback when no hidden tag
  const explicitRelay = parseCharacterRelayMention('我同意，@沈砚 你觉得呢？', linXia.id, session, chars);
  assert.equal(explicitRelay.nextMember?.characterId, shen.id);
  assert.equal(explicitRelay.cleanedText, '我同意，@沈砚 你觉得呢？');

  // 5. When allowCharacterMentions is false, relay returns no nextMember but still strips hidden tags
  const disabledSession = { ...session, groupConfig: { ...session.groupConfig!, allowCharacterMentions: false } };
  const disabledRes = parseCharacterRelayMention('测试内容 [[@沈砚]]', linXia.id, disabledSession, chars);
  assert.equal(disabledRes.nextMember, undefined);
  assert.equal(disabledRes.cleanedText, '测试内容');
  assert.equal(stripHiddenRelayTags('你好 [[@沈砚]]\n\n\n再见'), '你好\n\n再见');

  // 6. Active composer @ query detection
  assert.deepEqual(findActiveMentionQuery('你好 @沈', 5), { start: 3, end: 5, query: '沈' });
  assert.deepEqual(findActiveMentionQuery('@', 1), { start: 0, end: 1, query: '' });
  assert.deepEqual(findActiveMentionQuery('等等，＠林夏', 6), { start: 3, end: 6, query: '林夏' });
  assert.equal(findActiveMentionQuery('email@example', 13), null);
});

test('prepareContext on group session injects roster/macros/cue and isolates speaker worldBooks end-to-end', async () => {
  const repo = new Repository('group-prepare-' + crypto.randomUUID());
  try {
    const ws = new Workspace(repo);
    const charA = await ws.character('沈砚', '沉稳的旧城侦探');
    const charB = await ws.character('林夏', '温和的旧书店老板');
    const session = await createGroupSession(ws, {
      title: '旧书店夜谈',
      background: '雨夜里两人在柜台边聊起失踪案',
      memberIds: [charA.id, charB.id],
      allowCharacterMentions: true,
    });
    // Add custom 1-line public brief for charB
    const configured = updateGroupConfig(session, {
      ...session.groupConfig!,
      members: session.groupConfig!.members.map(m =>
        m.characterId === charB.id ? { ...m, notes: '总是泡着热红茶的旧书店主' } : m,
      ),
    });

    const publicBook: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '群公共', binding: 'manual', enabled: true };
    const privateBookB: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '林夏私密', binding: 'character', targetId: charB.id, enabled: true };
    const publicEntry: WorldEntry = { ...stamp('worldEntry'), kind: 'worldEntry', bookId: publicBook.id, title: '书店环境', content: '书店挂着青铜风铃', category: 'setting', enabled: true, mode: 'always', keywords: [] };
    const privateEntryB: WorldEntry = { ...stamp('worldEntry'), kind: 'worldEntry', bookId: privateBookB.id, title: '林夏底牌', content: '林夏其实认识失踪者', category: 'setting', enabled: true, mode: 'always', keywords: [] };

    const withBooks: Session = { ...configured, worldBookIds: [publicBook.id] };
    await repo.putMany([withBooks, publicBook, privateBookB, publicEntry, privateEntryB]);

    const userMsg: Message = { ...stamp('message'), kind: 'message', sessionId: withBooks.id, role: 'user', text: '你们听见风铃响了吗？' };
    const bMsg: Message = { ...stamp('message'), kind: 'message', sessionId: withBooks.id, role: 'assistant', text: '大概是风吹的。', speakerCharacterId: charB.id, speakerName: charB.name };
    await repo.putMany([userMsg, bMsg]);

    const allRecords = await repo.list();
    const preset = createDefaultPreset();
    preset.blocks.push({
      id: 'group-macro-probe',
      name: '群宏测试',
      content: '在场={{group}} / 非己={{notchar}} / 单聊标记={{charifnotgroup}}',
      enabled: true,
      role: 'system',
    });

    const ctxForA = await prepareContext(repo, charA, withBooks, preset, allRecords, [
      { role: 'user', text: userMsg.text, messageId: userMsg.id },
      { role: 'assistant', text: bMsg.text, messageId: bMsg.id, speakerCharacterId: charB.id, speakerName: charB.name },
    ]);

    const fullCompiledText = [ctxForA.system, ...ctxForA.turns.map(t => t.text)].join('\n');
    assert.match(fullCompiledText, /书店挂着青铜风铃/);
    assert.doesNotMatch(fullCompiledText, /林夏其实认识失踪者/);
    assert.match(fullCompiledText, /总是泡着热红茶的旧书店主/);
    assert.match(fullCompiledText, /在场=沈砚、林夏/);
    assert.match(fullCompiledText, /单聊标记=(?:\s|$)/);
    assert.match(fullCompiledText, /\[\[@/);

    // B's earlier assistant message was rewritten to user role with [林夏] attribution for A
    const projectedB = ctxForA.turns.find(t => t.text.includes('大概是风吹的'));
    assert.equal(projectedB?.role, 'user');
    assert.equal(projectedB?.speakerName, '林夏');

    // Verify fragments helper directly
    const frags = buildGroupContextFragments(withBooks, charA, [charA, charB], '阿明');
    assert.equal(frags.groupMacros.charifnotgroup, '');
    assert.equal(frags.groupMacros.group, '沈砚、林夏');
    assert.equal(frags.groupMacros.notchar, '阿明、林夏');
  } finally {
    await repo.close();
  }
});

test('saveCheckpointReply persists group speaker attribution and findMessageSpeaker resolves speaker stably', async () => {
  const repo = new Repository('group-checkpoint-' + crypto.randomUUID());
  try {
    const ws = new Workspace(repo);
    const charA = await ws.character('沈砚', '侦探');
    const charB = await ws.character('林夏', '老板');
    const session = await createGroupSession(ws, { title: '测试群', memberIds: [charA.id, charB.id] });
    const userMsg = await ws.message(session.id, '大家好', 'user');

    const cp = createGenerationCheckpoint(session.id, 'mock', userMsg, undefined, undefined, {
      speakerCharacterId: charB.id,
      speakerName: charB.name,
      groupBatchId: 'batch-1',
    });
    cp.text = '欢迎光临旧书店。';
    await saveCheckpointReply(ws, cp, false);

    const msgs = (await repo.list()).filter((r): r is Message => r.kind === 'message' && r.sessionId === session.id && r.role === 'assistant');
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].speakerCharacterId, charB.id);
    assert.equal(msgs[0].speakerName, '林夏');
    assert.equal(msgs[0].groupBatchId, 'batch-1');
    assert.equal(findMessageSpeaker(msgs[0], session, [charA, charB])?.id, charB.id);
  } finally {
    await repo.close();
  }
});

test('forkSessionToGroup preserves original mainline session and carries ONLY pure conversation and pure summaries (excluding arc, native memory, and manual self-settings)', async () => {
  const repo = new Repository('group-fork-' + crypto.randomUUID());
  try {
    const ws = new Workspace(repo);
    const charA = await ws.character('沈砚', '沉稳的旧城侦探');
    const charB = await ws.character('林夏', '旧书店老板');

    // Create a mainline single-character session with rich single-chat state
    const mainSession = await ws.startSession(charA, '雨夜探案', '旧城码头迷雾', { type: 'main' });
    const attached = attachHistoryBook(mainSession, charA.name);
    const sourceSession: Session = {
      ...attached.session,
      autoMemory: true,
      psychology: { version: 1, enabled: true, ruleVersion: 1, initial: {}, initialEntryIds: [], rules: [] } as unknown as Session['psychology'],
    };
    await repo.putMany([attached.book, sourceSession]);

    const m1 = await ws.message(sourceSession.id, '今晚雾很大，我们查到哪了？', 'user');
    const m2Base = await ws.message(sourceSession.id, '码头三号仓库留着一枚铜扣。', 'assistant');
    const m2: Message = {
      ...m2Base,
      specialMemory: true,
      memoryText: '沈砚私密特别记忆',
      psychologyReport: { raw: '内部心理报告', applied: [] } as unknown as Message['psychologyReport'],
    };
    await repo.put(m2);

    // Pure Summary record for floors 1-2
    const pureSummary: Summary = {
      ...stamp('summary'),
      kind: 'summary',
      sessionId: sourceSession.id,
      text: '两人在雨夜码头查明三号仓库遗留了一枚铜扣。',
      sources: [sourceRefOf(m1), sourceRefOf(m2)],
      from: 1,
      to: 2,
      model: 'mock',
      summaryRole: 'segment',
      memoryIndex: { title: '码头线索', keywords: ['铜扣', '三号仓库'], dictionary: [] },
      historyStored: true,
    };

    // Mixed entries inside sourceSession's history book:
    // (1) arc canon entry -> MUST be excluded
    const arcEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: attached.book.id,
      title: '人物弧光：信任突破',
      content: '沈砚弧光定稿机密内容',
      category: 'memory',
      enabled: true,
      mode: 'always',
      keywords: [],
      sourceData: { arcCanonEntry: { version: 1, topic: '信任' } },
    };
    // (2) single-character nativeMemoryExport -> MUST be excluded
    const nativeMemEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: attached.book.id,
      title: '单人原生记忆',
      content: '沈砚单人主线提炼记忆',
      category: 'memory',
      enabled: true,
      mode: 'always',
      keywords: [],
      sourceData: { nativeMemoryExport: { version: 2, id: 'mem-1', revision: 'r1', contentVersion: 'v1', sessionId: sourceSession.id, characterId: charA.id, recallMode: 'summary', generatedFingerprint: 'fp', generatedTitle: '单人原生记忆' } },
    };
    // (3) manual self-setting entry inside history book (no summary markers) -> MUST be excluded
    const manualSelfSettingEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: attached.book.id,
      title: '用户自设补充',
      content: '单聊专用自设隐藏背景',
      category: 'setting',
      enabled: true,
      mode: 'always',
      keywords: [],
    };
    await repo.putMany([pureSummary, arcEntry, nativeMemEntry, manualSelfSettingEntry]);

    const preAll = await repo.list();
    const preview = inspectForkableSessionSummary(preAll, sourceSession);
    assert.equal(preview.sourceCharacter?.id, charA.id);
    assert.equal(preview.messageCount, 2);
    assert.equal(preview.summaryCount, 1);

    // Fork into lightweight theatre group chat
    const forked = await forkSessionToGroup(ws, {
      sourceSessionId: sourceSession.id,
      title: '码头夜谈群聊',
      memberIds: [charA.id, charB.id],
    });
    assert.equal(forked.copiedMessages, 2);
    assert.equal(forked.copiedSummaries, 1);
    assert.equal(isGroupSession(forked.session), true);
    assert.equal(forked.session.conversationType, 'theatre');
    assert.equal(forked.session.autoMemory, false);
    assert.equal(forked.session.psychology, undefined);
    assert.equal(forked.session.arc, undefined);
    assert.equal(forked.session.characterState, undefined);
    assert.notEqual(forked.session.historyBookId, sourceSession.historyBookId);

    const postAll = await repo.list();
    // Original mainline session & character mainSessionId untouched
    const liveCharA = postAll.find((r): r is Character => r.kind === 'character' && r.id === charA.id)!;
    const liveMain = postAll.find((r): r is Session => r.kind === 'session' && r.id === sourceSession.id)!;
    assert.equal(liveCharA.mainSessionId, sourceSession.id);
    assert.equal(liveMain.conversationType, 'main');
    assert.equal(liveMain.isGroup, undefined);

    // Cloned messages have clean speaker attribution & stripped single-chat fields
    const groupMsgs = postAll
      .filter((r): r is Message => r.kind === 'message' && !r.deletedAt && r.sessionId === forked.session.id)
      .sort((a, b) => (a.createdAt ?? a.updatedAt).localeCompare(b.createdAt ?? b.updatedAt));
    assert.equal(groupMsgs.length, 2);
    assert.equal(groupMsgs[1].speakerCharacterId, charA.id);
    assert.equal(groupMsgs[1].speakerName, '沈砚');
    assert.equal(groupMsgs[1].specialMemory, undefined);
    assert.equal(groupMsgs[1].psychologyReport, undefined);

    // New group summary book contains ONLY pure summary + synthesized retrieval slot
    const groupBookEntries = postAll.filter(
      (r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === forked.session.historyBookId,
    );
    const joinedBookText = groupBookEntries.map(e => `${e.title}\n${e.content}`).join('\n');
    assert.match(joinedBookText, /三号仓库遗留了一枚铜扣/);
    assert.doesNotMatch(joinedBookText, /沈砚弧光定稿机密内容/);
    assert.doesNotMatch(joinedBookText, /沈砚单人主线提炼记忆/);
    assert.doesNotMatch(joinedBookText, /单聊专用自设隐藏背景/);

    // New member charB sees A's past reply as [沈砚] user turn and receives the pure summary cleanly
    const preset = createDefaultPreset();
    const ctxForB = await prepareContext(
      repo,
      charB,
      { ...forked.session, summaryKeepRecent: 0 },
      preset,
      postAll,
      groupMsgs.map(m => ({
        role: m.role,
        text: m.text,
        messageId: m.id,
        speakerCharacterId: m.speakerCharacterId,
        speakerName: m.speakerName,
      })),
    );
    const bPrompt = [ctxForB.system, ...ctxForB.turns.map(t => t.text)].join('\n');
    assert.match(bPrompt, /三号仓库遗留了一枚铜扣/);
    assert.doesNotMatch(bPrompt, /沈砚弧光定稿机密内容/);
    assert.doesNotMatch(bPrompt, /单聊专用自设隐藏背景/);
    const projectedA = ctxForB.turns.find(t => t.text.includes('码头三号仓库留着一枚铜扣'));
    assert.equal(projectedA?.role, 'user');
    assert.equal(projectedA?.speakerName, '沈砚');
  } finally {
    await repo.close();
  }
});

test('P0-2: writing new floor summaries in a forked group keeps a single isolated summary book, avoids double injection, preserves non-first member recall, and enforces monotonic createdAt + historyGenerated', async () => {
  const repo = new Repository('group-summary-no-split-' + crypto.randomUUID());
  try {
    const ws = new Workspace(repo);
    const charA = await ws.character('沈砚', '侦探');
    const charB = await ws.character('林夏', '书店老板');
    const mainSession = await ws.startSession(charA, '港口旧案', '港口仓库', { type: 'main' });

    // Create two source messages with identical timestamps to verify monotonic createdAt on fork
    const sameTs = '2026-01-01T10:00:00.000Z';
    const srcM1: Message = { ...stamp('message'), kind: 'message', sessionId: mainSession.id, role: 'user', text: '我们先查三号仓库。', createdAt: sameTs, updatedAt: sameTs };
    const srcM2: Message = { ...stamp('message'), kind: 'message', sessionId: mainSession.id, role: 'assistant', text: '我找到一枚铜扣。', createdAt: sameTs, updatedAt: sameTs };
    const srcSum: Summary = {
      ...stamp('summary'),
      kind: 'summary',
      sessionId: mainSession.id,
      text: '一期线索：三号仓库发现铜扣。',
      sources: [sourceRefOf(srcM1), sourceRefOf(srcM2)],
      from: 1,
      to: 2,
      model: 'mock',
      summaryRole: 'segment',
      memoryIndex: { title: '一期铜扣', keywords: ['铜扣'], dictionary: [] },
      historyStored: true,
    };
    await repo.putMany([srcM1, srcM2, srcSum]);

    const forked = await forkSessionToGroup(ws, {
      sourceSessionId: mainSession.id,
      title: '港口群聊',
      memberIds: [charA.id, charB.id],
    });

    const afterFork = await repo.list();
    const forkedMsgs = afterFork
      .filter((r): r is Message => r.kind === 'message' && !r.deletedAt && r.sessionId === forked.session.id)
      .sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''));
    assert.equal(forkedMsgs.length, 2);
    assert.ok(Date.parse(forkedMsgs[1].createdAt!) > Date.parse(forkedMsgs[0].createdAt!), 'Forked messages must have strictly monotonic createdAt');

    const clonedFloorEntries = afterFork.filter(
      (r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && r.bookId === forked.session.historyBookId && !!r.historyRange,
    );
    assert.equal(clonedFloorEntries.length, 1);
    assert.equal(historyEntryUnmodified(clonedFloorEntries[0], afterFork), true, 'Cloned summary entry carries historyGenerated fingerprint');

    // Append new group messages (floors 3-4) and write a new group summary via historySummaryRecords
    const m3: Message = { ...stamp('message'), kind: 'message', sessionId: forked.session.id, role: 'user', text: '林夏，你认识这枚铜扣吗？', createdAt: new Date(Date.now() + 1000).toISOString() };
    const m4: Message = { ...stamp('message'), kind: 'message', sessionId: forked.session.id, role: 'assistant', text: '那是灯塔守夜人的徽记。', speakerCharacterId: charB.id, speakerName: charB.name, createdAt: new Date(Date.now() + 2000).toISOString() };
    const newGroupSum: Summary = {
      ...stamp('summary'),
      kind: 'summary',
      sessionId: forked.session.id,
      text: '二期线索：林夏认出铜扣属于灯塔守夜人。',
      sources: [sourceRefOf(m3), sourceRefOf(m4)],
      from: 3,
      to: 4,
      model: 'mock',
      summaryRole: 'segment',
      memoryIndex: { title: '二期灯塔', keywords: ['灯塔', '守夜人'], dictionary: [] },
      historyStored: true,
    };
    await repo.putMany([m3, m4, newGroupSum]);

    const preWrite = await repo.list();
    const updates = historySummaryRecords(preWrite, forked.session.id, newGroupSum, { enableNewBook: true, attachToSession: true });
    // Must NOT create a second character-bound memory book or change historyBookId
    const newBooks = updates.filter((u): u is WorldBook => u.kind === 'worldBook');
    assert.equal(newBooks.length, 0, 'Group summary must reuse existing group historyBookId without splitting into a new book');
    const updatedSession = updates.find((u): u is Session => u.kind === 'session');
    if (updatedSession) {
      assert.equal(updatedSession.historyBookId, forked.session.historyBookId);
    }
    await repo.putMany(updates);

    const postWrite = await repo.list();
    const liveGroup = postWrite.find((r): r is Session => r.kind === 'session' && r.id === forked.session.id)!;
    assert.equal(liveGroup.historyBookId, forked.session.historyBookId);

    // Non-first member charB must see BOTH inherited (1-2) and newly written (3-4) summaries, each once
    const preset = createDefaultPreset();
    const ctxB = await prepareContext(
      repo,
      charB,
      { ...liveGroup, summaryKeepRecent: 0 },
      preset,
      postWrite,
      [{ role: 'user', text: '接下来我们去灯塔还是回书店？' }],
    );
    const promptB = [ctxB.system, ...ctxB.turns.map(t => t.text)].join('\n');
    assert.match(promptB, /一期线索：三号仓库发现铜扣/);
    assert.match(promptB, /二期线索：林夏认出铜扣属于灯塔守夜人/);
    assert.equal(promptB.split('二期线索：林夏认出铜扣属于灯塔守夜人').length - 1, 1, 'New group summary must not be double-injected');
  } finally {
    await repo.close();
  }
});

test('P1-2: group prepareContext blocks specialMemory and sceneState, and expands ST group macros in depthWorldEntries', async () => {
  const repo = new Repository('group-shield-depth-' + crypto.randomUUID());
  try {
    const ws = new Workspace(repo);
    const charA = await ws.character('沈砚', '侦探');
    const charB = await ws.character('林夏', '书店老板');
    const baseGroup = await createGroupSession(ws, { title: '剧场测试群', memberIds: [charA.id, charB.id] });

    const depthBook: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '群深度设定', binding: 'manual', enabled: true };
    const depthEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: depthBook.id,
      title: '深度群宏条',
      content: '深度在场={{group}} / 深度非己={{notchar}}',
      category: 'setting',
      enabled: true,
      mode: 'always',
      placement: 'depth',
      depth: 1,
      keywords: [],
    };
    const m1Base: Message = {
      ...stamp('message'),
      kind: 'message',
      sessionId: baseGroup.id,
      role: 'assistant',
      text: 'SECRET_SPECIAL_MEMORY_SHOULD_NOT_LEAK',
      speakerCharacterId: charA.id,
      speakerName: charA.name,
    };
    const m1: Message = markSpecialMemory(m1Base, charA.name, {
      injectMode: 'always',
      excerpt: 'SECRET_SPECIAL_MEMORY_SHOULD_NOT_LEAK',
    });
    const m2: Message = { ...stamp('message'), kind: 'message', sessionId: baseGroup.id, role: 'user', text: '继续吧' };
    const dirtyGroup: Session = {
      ...baseGroup,
      worldBookIds: [...(baseGroup.worldBookIds ?? []), depthBook.id],
      sceneState: {
        text: 'SECRET_SCENE_STATE_SHOULD_NOT_LEAK',
        updatedAt: new Date().toISOString(),
        sources: [sourceRefOf(m1), sourceRefOf(m2)],
      },
      autoScene: true,
    };
    await repo.putMany([depthBook, depthEntry, m1, m2, dirtyGroup]);

    const allRecords = await repo.list();
    const preset = createDefaultPreset();
    const ctx = await prepareContext(repo, charB, dirtyGroup, preset, allRecords, [
      { role: 'user', text: m2.text, messageId: m2.id },
    ]);
    const fullText = [ctx.system, ...ctx.turns.map(t => t.text)].join('\n');
    assert.doesNotMatch(fullText, /SECRET_SPECIAL_MEMORY_SHOULD_NOT_LEAK/);
    assert.doesNotMatch(fullText, /\[特别原文：/);
    assert.doesNotMatch(fullText, /SECRET_SCENE_STATE_SHOULD_NOT_LEAK/);
    assert.match(fullText, /深度在场=沈砚、林夏/);
    assert.equal(ctx.tokenBreakdown?.hints.some(h => h.includes('自动场景提取')), false, 'Group chat must not show autoScene cost hint');
  } finally {
    await repo.close();
  }
});

test('P1-5 & P1-6: mid-Chinese @ autocomplete, spaceless Chinese mentions, ASCII boundary safety, and repository groupConfig validation', () => {
  const shen = makeChar('c-shen', '沈砚');
  const lin = makeChar('c-lin', '林');
  const linXia = makeChar('c-linxia', '林夏');
  const al = makeChar('c-al', 'Al');
  const chars = [shen, lin, linXia, al];
  const session = makeGroupSession([shen.id, lin.id, linXia.id, al.id], { allowCharacterMentions: true });

  // Mid-Chinese-sentence @ autocomplete works without preceding space, while email prefix stays ignored
  assert.deepEqual(findActiveMentionQuery('你觉得@沈', 5), { start: 3, end: 5, query: '沈' });
  assert.deepEqual(findActiveMentionQuery('问问＠林夏', 5), { start: 2, end: 5, query: '林夏' });
  assert.equal(findActiveMentionQuery('user@domain', 11), null);

  // Spaceless Chinese mention parses cleanly with longest-name-first precedence
  const hits = extractUserMentions('快问@沈砚你觉得呢还有@林夏怎么看以及@Alex别管', session, chars);
  assert.deepEqual(hits.map(m => m.characterId), [shen.id, linXia.id]);

  // ASCII-ending name still matches when followed by space or punctuation
  const asciiHits = extractUserMentions('@Al, what do you think?', session, chars);
  assert.deepEqual(asciiHits.map(m => m.characterId), [al.id]);

  // Repository validation rejects malformed groupConfig
  assert.doesNotThrow(() => validateMemoryRecord(session));
  assert.throws(() => validateMemoryRecord({ ...session, groupConfig: undefined }), /群聊配置无效/);
  assert.throws(
    () => validateMemoryRecord({ ...session, groupConfig: { ...session.groupConfig!, maxAutoRelayHops: 9 } }),
    /群聊配置无效/,
  );
});

test('P0-3, P0-4, P1-1, P2-1, P2-3 UI regression contracts: group header actions, reconcile regeneration, streaming unclosed tag stripping, and light-theatre menu cleanup', () => {
  const root = process.cwd();
  const uiSrc = readFileSync(resolve(root, 'src/ui.tsx'), 'utf8');
  assert.ok(uiSrc.includes('aria-label="更多会话操作"'), 'Chat header exposes More Options button for mobile & group ops');
  assert.ok(uiSrc.includes("label:'绑定用户人设'"), 'Manage modal exposes persona binding');
  assert.ok(uiSrc.includes("label:'搜索当前对话'"), 'Manage modal exposes search');
  assert.ok(uiSrc.includes("label:'删除当前对话'"), 'Manage modal exposes delete');
  assert.ok(uiSrc.includes("triggerGroupMessageRecovery(lastActiveMessage,'regenerate')"), 'Reconcile panel routes group regenerate to group recovery');
  assert.ok(uiSrc.includes('checkpoint.text=stripHiddenRelayTags(received)||received'), 'Interrupted group draft strips hidden relay tags');
  assert.ok(uiSrc.includes('const userCancelled=groupRelayCancelRef.current||userCancelledGenRef.current;'), 'Group speaker catch distinguishes user stop from timeout/error');
  assert.ok(uiSrc.includes('!isGroup&&!!session?.psychology?.enabled,effectiveUserName,displayedRegexDepths'), 'useNativeRegexDisplay disables psychology in group chats');
  assert.ok(uiSrc.includes('onMemory={isGroup?undefined:'), 'MessageItem hides special-memory menu item in group chats');

  const bubbleSrc = readFileSync(resolve(root, 'src/streaming-bubble.tsx'), 'utf8');
  assert.ok(bubbleSrc.includes(String.raw`.replace(/[ \t]*\[\[\s*[@＠][^\]\r\n]*$/,'')`), 'StreamingBubble strips unclosed trailing [[@ tags');

  const modalSrc = readFileSync(resolve(root, 'src/group-modals.tsx'), 'utf8');
  assert.ok(modalSrc.includes('（原覆盖模型已删除，将自动回退）'), 'GroupManageModal surfaces deleted override model option');
  assert.ok(modalSrc.includes('（原覆盖预设已删除，将自动回退）'), 'GroupManageModal surfaces deleted override preset option');
});

