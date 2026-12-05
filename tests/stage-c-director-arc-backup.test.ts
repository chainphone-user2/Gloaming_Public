import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { exportSnapshot, parseSnapshot } from '../src/services/snapshot';
import { backupParts, defaultBackupParts, selectBackup } from '../src/services/backup-selection';
import { applyRestoreReview, inspectRestore } from '../src/services/restore-review';
import { loadCustomGuideTags, saveCustomGuideTags } from '../src/services/guide';
import { loadPreferenceTags, savePreferenceTags } from '../src/services/prompt-reconcile';
import { prepareContext } from '../src/services/request-context';
import { createDefaultPreset } from '../src/services/preset';
import { createConversation } from '../src/services/memory/conversations';
import { confirmCandidateIdentity } from '../src/services/state-identity';
import {
  manualArcEvent,
  promoteArcEventToCharacterWorldBook,
  queueArcHistory,
  saveArcRule,
  saveArcSettings,
} from '../src/services/arc/actions';
import { arcProjection } from '../src/services/arc/state';
import { createCoreConfig, createInitialState } from '../src/psychology-core';
import {
  loadUserCoreTemplates,
  saveSessionCore,
  saveUserCoreTemplate,
} from '../src/services/psychology/core-adapter';
import type { Character, Message, Session, WorldEntry } from '../src/core/models';
import type { GuideTag } from '../src/core/guide';
import type { PreferenceTag, SessionTemporaryPreset } from '../src/core/prompt-reconcile';

function dbName(tag: string) {
  return `stage-c-${tag}-${crypto.randomUUID()}`;
}

test('C1-1: full & partial [guide] director notes backup/restore, zero key leakage, immediate prepareContext injection, and idempotency', async () => {
  const sourceRepo = new Repository(dbName('c1-src'));
  const targetRepo = new Repository(dbName('c1-dst'));
  try {
    assert.ok(backupParts.some(p => p.id === 'guide'));
    assert.ok(backupParts.some(p => p.id === 'arc'));
    assert.ok(defaultBackupParts.includes('guide'));
    assert.ok(defaultBackupParts.includes('arc'));

    const ws = new Workspace(sourceRepo);
    const actor = await ws.character('沈知行', '旧书店老板，冷静克制');
    const guidedSession = await createConversation(sourceRepo, actor.id, '雨夜长谈', '旧书店二楼', { type: 'main' });
    const plainSession = await createConversation(sourceRepo, actor.id, '普通支线', '', { type: 'theatre' });
    await ws.message(plainSession.id, '无关支线消息', 'user');

    // Secret keys that MUST NEVER appear in any backup
    await sourceRepo.setSetting('modelKey', 'sk-secret-main-key-0001', true);
    await sourceRepo.setSetting('retrievalKey:embedding', 'sk-secret-embed-0002', true);

    const customTags: GuideTag[] = [
      { id: 'tag-rain', label: '雨声环境', instruction: '每段自然带入檐下雨滴与旧纸页受潮的触感细节。' },
      { id: 'tag-subtext', label: '克制潜台词', instruction: '不直说挂念，用递茶和停顿暗示情绪。' },
    ];
    await saveCustomGuideTags(sourceRepo, customTags);

    const customPrefs: PreferenceTag[] = [
      { id: 'pref-custom-ink', label: '水墨留白', instruction: '结尾留半步余韵，不做总结说教。' },
    ];
    await savePreferenceTags(sourceRepo, customPrefs);

    const temporaryPreset: SessionTemporaryPreset = {
      version: 1,
      enabled: true,
      selectedPreferenceIds: ['pref-restrained', 'pref-custom-ink'],
      customNote: '保留对话张力，不要替我决定行动',
      conflicts: [
        {
          id: 'c-1',
          severity: 'medium',
          summary: '原预设偏抒情，与克制写实存在轻度冲突',
          where: '文风段',
          suggestion: '本局以克制动作描写为主',
        },
      ],
      adjustments: [
        { id: 'a-1', title: '收束修辞', detail: '减少比喻堆砌，优先具体动作与视线停顿。', accepted: true },
      ],
      reconciledPrompt: '本局采用克制写实与水墨留白：优先具体动作与视线停顿，结尾留余韵。',
      sourcePresetName: '默认预设',
      modelLabel: 'synthetic-model',
      updatedAt: '2026-12-01T00:00:00.000Z',
    };

    const currentGuided = (await sourceRepo.list()).find(r => r.id === guidedSession.id) as Session;
    await sourceRepo.put({
      ...currentGuided,
      openingGuide: '开场场景 - 深夜十一点 / 书店阁楼 / 窗外暴雨\n对话主题 - 归还十年前借走的旧笔记',
      guideState: {
        version: 1,
        pacing: 'slow',
        activeTagIds: ['tag-rain', 'tag-subtext'],
        nextInstruction: '本轮让他先注意到笔记本扉页夹着的干枯银杏叶，再开口。',
      },
      temporaryPreset,
    });

    // Export full snapshot and verify zero key leakage
    const rawFull = await exportSnapshot(sourceRepo);
    const rawJson = JSON.stringify(rawFull);
    assert.ok(!rawJson.includes('sk-secret-main-key-0001'));
    assert.ok(!rawJson.includes('sk-secret-embed-0002'));

    const parsedFull = parseSnapshot(JSON.parse(rawJson));

    // Unchecking 'guide' when selecting ['chat'] strips all director fields & guide tags cleanly
    const chatOnly = selectBackup(parsedFull, ['chat']).snapshot;
    const chatOnlySession = chatOnly.records.find((r): r is Session => r.kind === 'session' && r.id === guidedSession.id)!;
    assert.equal(chatOnlySession.guideState, undefined);
    assert.equal(chatOnlySession.openingGuide, undefined);
    assert.equal(chatOnlySession.temporaryPreset, undefined);
    assert.equal(chatOnly.settings, undefined);

    // Partial selection ['guide'] only pulls guidedSession + its parent character + scoped guide/preference tags
    const guideOnly = selectBackup(parsedFull, ['guide']);
    const guideSnap = parseSnapshot(JSON.parse(JSON.stringify(guideOnly.snapshot)));
    const activeSessions = guideSnap.records.filter((r): r is Session => !r.deletedAt && r.kind === 'session');
    assert.equal(activeSessions.length, 1);
    assert.equal(activeSessions[0].id, guidedSession.id);
    assert.equal(guideSnap.records.some(r => !r.deletedAt && r.id === plainSession.id), false);
    assert.equal(guideSnap.records.some(r => !r.deletedAt && r.kind === 'character' && r.id === actor.id), true);
    assert.equal((guideSnap.settings?.userGuideTags as GuideTag[]).length, 2);
    assert.equal((guideSnap.settings?.userPreferenceTags as PreferenceTag[]).length, 1);

    // Restore ['guide'] onto clean target device
    const review1 = await inspectRestore(targetRepo, guideSnap);
    assert.equal(review1.canApply, true);
    assert.ok(review1.mapping.some(m => m.kind === 'guideTag' && m.action === 'copy'));
    assert.ok(review1.mapping.some(m => m.kind === 'preferenceTag' && m.action === 'copy'));
    const apply1 = await applyRestoreReview(targetRepo, review1, true);
    assert.ok(apply1.created >= 2);

    const restoredTags = await loadCustomGuideTags(targetRepo);
    assert.equal(restoredTags.length, 2);
    assert.deepEqual(restoredTags.map(t => t.id), ['tag-rain', 'tag-subtext']);

    const restoredPrefs = await loadPreferenceTags(targetRepo);
    assert.equal(restoredPrefs.length, 1);
    assert.equal(restoredPrefs[0].id, 'pref-custom-ink');

    const targetRecords = await targetRepo.list();
    const restoredActor = targetRecords.find((r): r is Character => r.kind === 'character' && r.restoredFrom === actor.id)!;
    const restoredSession = targetRecords.find((r): r is Session => r.kind === 'session' && r.restoredFrom === guidedSession.id)!;
    assert.equal(restoredSession.guideState?.pacing, 'slow');
    assert.deepEqual(restoredSession.guideState?.activeTagIds, ['tag-rain', 'tag-subtext']);
    assert.match(restoredSession.guideState?.nextInstruction ?? '', /干枯银杏叶/);
    assert.match(restoredSession.openingGuide ?? '', /深夜十一点/);
    assert.equal(restoredSession.temporaryPreset?.enabled, true);
    assert.deepEqual(restoredSession.temporaryPreset?.selectedPreferenceIds, ['pref-restrained', 'pref-custom-ink']);

    // Immediately usable in next-turn prepareContext!
    const preset = createDefaultPreset();
    const ctx = await prepareContext(
      targetRepo,
      restoredActor,
      restoredSession,
      preset,
      targetRecords,
      [{ role: 'user', text: '我把旧笔记本放在柜台上。' }],
    );
    const tailText = ctx.turns.map(t => t.text).join('\n');
    assert.match(tailText, /微距慢放/);
    assert.match(tailText, /雨声环境：每段自然带入檐下雨滴/);
    assert.match(tailText, /克制潜台词：不直说挂念/);
    assert.match(tailText, /干枯银杏叶/);
    assert.match(tailText, /水墨留白/);
    assert.ok(ctx.report.some(line => line.includes('Guide 节奏：微距慢放')));
    assert.ok(ctx.report.some(line => line.includes('Guide 自定义便签：已启用 2 条')));
    assert.ok(ctx.report.some(line => line.includes('Guide 下一条指引：已生效')));
    assert.ok(ctx.report.some(line => line.includes('临时调和预设：已生效')));

    // Idempotent re-restore creates 0 duplicates
    const review2 = await inspectRestore(targetRepo, guideSnap);
    assert.equal(review2.counts.copy, 0);
    assert.ok(review2.counts.reuse >= 2);
    assert.ok(review2.mapping.filter(m => m.kind === 'guideTag').every(m => m.action === 'reuse'));
    await applyRestoreReview(targetRepo, review2, true);
    assert.equal((await loadCustomGuideTags(targetRepo)).length, 2);
    assert.equal((await loadPreferenceTags(targetRepo)).length, 1);

    // Restored director notes & tags are immediately editable
    await saveCustomGuideTags(targetRepo, [
      ...restoredTags,
      { id: 'tag-new', label: '台灯光影', instruction: '突出暖黄台灯与雨夜冷色调对比。' },
    ]);
    assert.equal((await loadCustomGuideTags(targetRepo)).length, 3);
  } finally {
    await sourceRepo.close();
    await targetRepo.close();
  }
});

test('C1-2: conflicting guide/preference tag ID remapping, idempotency after remap, dangling tag diagnostics, legacy compatibility & malformed rejection', async () => {
  const sourceRepo = new Repository(dbName('c1-conflict-src'));
  const targetRepo = new Repository(dbName('c1-conflict-dst'));
  try {
    const srcWs = new Workspace(sourceRepo);
    const actor = await srcWs.character('陆沉', '建筑师');
    const session = await createConversation(sourceRepo, actor.id, '画室', '', { type: 'main' });

    await saveCustomGuideTags(sourceRepo, [
      { id: 'shared-tag-id', label: '备份慢镜头', instruction: '备份端指令：放慢镜头描写光线与停顿。' },
    ]);
    await savePreferenceTags(sourceRepo, [
      { id: 'shared-pref-id', label: '备份极简', instruction: '备份端偏好：极简短句。' },
    ]);
    const liveSrcSession = (await sourceRepo.list()).find(r => r.id === session.id) as Session;
    await sourceRepo.put({
      ...liveSrcSession,
      guideState: {
        version: 1,
        pacing: 'transition',
        activeTagIds: ['shared-tag-id', 'dangling-tag-404'],
        nextInstruction: '切到次日清晨',
      },
      temporaryPreset: {
        version: 1,
        enabled: true,
        selectedPreferenceIds: ['shared-pref-id', 'dangling-pref-404'],
        customNote: '',
        conflicts: [],
        adjustments: [],
        reconciledPrompt: '极简短句推进清晨剧情。',
        sourcePresetName: '默认',
        modelLabel: 'mock',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
    });

    // Target device already has DIFFERENT tags occupying the SAME IDs!
    await saveCustomGuideTags(targetRepo, [
      { id: 'shared-tag-id', label: '本机快节奏', instruction: '本机端指令：加快推进不要停顿。' },
    ]);
    await savePreferenceTags(targetRepo, [
      { id: 'shared-pref-id', label: '本机浓墨重彩', instruction: '本机端偏好：华丽细腻长句。' },
    ]);

    const guideSnap = parseSnapshot(selectBackup(await exportSnapshot(sourceRepo), ['guide']).snapshot);
    const review1 = await inspectRestore(targetRepo, guideSnap);
    assert.equal(review1.canApply, true);
    // Dangling tag IDs produce clear diagnostics without blocking
    assert.ok(review1.diagnostics.some(d => d.level === 'review' && d.message.includes('dangling-tag-404')));
    assert.ok(review1.diagnostics.some(d => d.level === 'info' && d.message.includes('dangling-pref-404')));
    await applyRestoreReview(targetRepo, review1, true);

    const mergedTags = await loadCustomGuideTags(targetRepo);
    assert.equal(mergedTags.length, 2);
    // Existing local tag is NEVER overwritten
    assert.equal(mergedTags.find(t => t.id === 'shared-tag-id')?.label, '本机快节奏');
    const remappedTag = mergedTags.find(t => t.label === '备份慢镜头')!;
    assert.ok(remappedTag.id.startsWith('backup-guide-tag:'));

    const mergedPrefs = await loadPreferenceTags(targetRepo);
    assert.equal(mergedPrefs.length, 2);
    assert.equal(mergedPrefs.find(t => t.id === 'shared-pref-id')?.label, '本机浓墨重彩');
    const remappedPref = mergedPrefs.find(t => t.label === '备份极简')!;
    assert.ok(remappedPref.id.startsWith('backup-pref-tag:'));

    const targetRecords = await targetRepo.list();
    const restoredActor = targetRecords.find((r): r is Character => r.kind === 'character' && r.restoredFrom === actor.id)!;
    const restoredSession = targetRecords.find((r): r is Session => r.kind === 'session' && r.restoredFrom === session.id)!;
    assert.deepEqual(restoredSession.guideState?.activeTagIds, [remappedTag.id, 'dangling-tag-404']);
    assert.deepEqual(restoredSession.temporaryPreset?.selectedPreferenceIds, [remappedPref.id, 'dangling-pref-404']);

    // Next-turn prepareContext uses the IMPORTED remapped tag (NOT the conflicting local tag) and survives dangling ID!
    const ctx = await prepareContext(
      targetRepo,
      restoredActor,
      restoredSession,
      createDefaultPreset(),
      targetRecords,
      [{ role: 'user', text: '早上好。' }],
    );
    const combined = ctx.turns.map(t => t.text).join('\n');
    assert.match(combined, /备份端指令：放慢镜头描写光线与停顿/);
    assert.doesNotMatch(combined, /本机端指令：加快推进不要停顿/);

    // Re-importing the exact same backup onto the conflict device MUST be 100% idempotent!
    const review2 = await inspectRestore(targetRepo, guideSnap);
    assert.equal(review2.counts.copy, 0);
    assert.equal(review2.counts.reuse, 2);
    await applyRestoreReview(targetRepo, review2, true);
    assert.equal((await loadCustomGuideTags(targetRepo)).length, 2);
    assert.equal((await loadPreferenceTags(targetRepo)).length, 2);

    // Legacy backup without userGuideTags / guideState / openingGuide / temporaryPreset parses & restores cleanly
    const legacySnap = parseSnapshot({
      format: 'narrative-workbench-snapshot',
      version: 1,
      records: [
        { id: 'legacy-c', kind: 'character', revision: 'r1', parentRevision: null, updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null, name: '旧版角色', description: '旧描述' },
        { id: 'legacy-s', kind: 'session', revision: 'r2', parentRevision: null, updatedAt: '2026-01-01T00:00:00.000Z', deletedAt: null, characterId: 'legacy-c', title: '旧会话', background: '' },
      ],
      history: [],
      settings: { uiSettings: { theme: 'sage', fontSize: 16 } },
    });
    const legacyReview = await inspectRestore(targetRepo, legacySnap);
    assert.equal(legacyReview.canApply, true);
    await applyRestoreReview(targetRepo, legacyReview, true);

    // Malformed guide payloads are rejected cleanly by parseSnapshot
    assert.throws(() => parseSnapshot({ ...guideSnap, settings: { userGuideTags: [{ id: 'x', label: '', instruction: 'ok' }] } }), /便签/);
    assert.throws(() => parseSnapshot({
      ...guideSnap,
      records: guideSnap.records.map(r => r.kind === 'session' ? { ...r, guideState: { version: 1, pacing: 'invalid', activeTagIds: [], nextInstruction: '' } } : r),
    }), /导演纸条/);
    assert.throws(() => parseSnapshot({
      ...guideSnap,
      records: guideSnap.records.map(r => r.kind === 'session' ? { ...r, temporaryPreset: { version: 1, enabled: 'yes' } } : r),
    }), /临时调和预设/);
  } finally {
    await sourceRepo.close();
    await targetRepo.close();
  }
});

test('C2-1: partial [arc] & full character mind/growth backup/restore with dependencies, non-secret arc profile, immediate prepareContext & editing, and idempotency', async () => {
  const sourceRepo = new Repository(dbName('c2-src'));
  const targetRepo = new Repository(dbName('c2-dst'));
  try {
    const ws = new Workspace(sourceRepo);
    const actor = await ws.character('林砚', '失眠的钢琴调音师');
    const session = await createConversation(sourceRepo, actor.id, '主线成长', '老剧场排练厅', { type: 'main' });
    const rawMsg1 = await ws.message(session.id, '我决定戒掉安眠药，哪怕今晚只能听雨到天亮。', 'assistant');
    const rawMsg2 = await ws.message(session.id, '其实我左耳对高频泛音格外敏感，这是小时候练琴留下的旧伤。', 'assistant');
    const msg1 = confirmCandidateIdentity(rawMsg1);
    const msg2 = confirmCandidateIdentity(rawMsg2);
    await sourceRepo.putMany([msg1, msg2]);

    // Configure model profiles + secrets + global role profiles
    await sourceRepo.setSetting('modelProfiles', [
      { id: 'prof-chat', name: '主力对话', config: { kind: 'openai', baseUrl: 'https://chat.example.invalid/v1', model: 'chat-main', stream: true } },
      { id: 'prof-arc', name: '成长专用', config: { kind: 'openai', baseUrl: 'https://arc.example.invalid/v1', model: 'arc-mini', stream: false } },
    ]);
    await sourceRepo.setSetting('profile:prof-chat', 'sk-secret-chat-only', true);
    await sourceRepo.setSetting('profile:prof-arc', 'sk-secret-arc-only', true);
    await sourceRepo.setSetting('globalRoleProfiles', {
      storyProfileId: 'prof-chat',
      arcProfileId: 'prof-arc',
    });

    // Enable Arc, add rule, manual growth event, recall self-lore event promoted to character WorldBook, and history queue
    let liveSession = (await sourceRepo.list()).find(r => r.id === session.id) as Session;
    await saveArcSettings(sourceRepo, liveSession, { enabled: true, review: true, every: 3, maxCalls: 80, profileId: 'prof-arc' });
    liveSession = (await sourceRepo.list()).find(r => r.id === session.id) as Session;
    await saveArcRule(sourceRepo, liveSession, {
      id: 'rule-sleep',
      topic: '戒安眠药',
      goal: '逐步摆脱药物依赖',
      conditions: '明确表态',
      exclusions: '梦境呓语',
      behavior: '睡前改喝温水并调音平复情绪',
      enabled: true,
    });
    liveSession = (await sourceRepo.list()).find(r => r.id === session.id) as Session;
    await manualArcEvent(
      sourceRepo,
      liveSession,
      {
        topic: '戒安眠药',
        title: '戒掉安眠药的决定',
        state: '已决定今晚起停用安眠药',
        behavior: '拒绝服用安眠药，通过听雨和调音稳住心神',
        stage: 'decision',
        quotes: [{ messageId: msg1.id, quote: '我决定戒掉安眠药' }],
      },
      '主线关键决定',
    );
    liveSession = (await sourceRepo.list()).find(r => r.id === session.id) as Session;
    await manualArcEvent(
      sourceRepo,
      liveSession,
      {
        topic: '左耳旧伤',
        title: '左耳对高频泛音敏感',
        state: '左耳因早年练琴受损，对刺耳高频泛音格外敏感',
        behavior: '遇到尖锐高音会本能皱眉偏头',
        stage: 'established',
        kind: 'lore',
        injectionMode: 'recall',
        keywords: ['高频泛音', '左耳', '练琴'],
        quotes: [{ messageId: msg2.id, quote: '左耳对高频泛音格外敏感' }],
      },
      '确立角色自设',
    );
    liveSession = (await sourceRepo.list()).find(r => r.id === session.id) as Session;
    const loreEvent = liveSession.arc!.events.find(e => e.topic === '左耳旧伤')!;
    const promoted = await promoteArcEventToCharacterWorldBook(sourceRepo, liveSession, loreEvent.id);
    liveSession = (await sourceRepo.list()).find(r => r.id === session.id) as Session;
    await queueArcHistory(sourceRepo, liveSession, [msg1.id]);

    // Configure Character Mind (psychology-core) + custom template + message snapshot
    const coreConfig = createCoreConfig('林砚', 'normal', {
      enabled: true,
      profile: {
        coreWound: '旧年演出失误后的自我苛责',
        coreFear: '再次失去对声音的掌控',
        hardLimits: '不伤害他人',
        preferences: '偏爱低频大提琴与雨声',
      },
    });
    const coreState = {
      ...createInitialState(coreConfig),
      turn: 3,
      values: { ...createInitialState(coreConfig).values, trust: 74, sanity: 62 },
      subtext: { text: '他其实很希望你留下来多听一首曲子。', turn: 3 },
    };
    await saveSessionCore(sourceRepo, session.id, coreConfig, coreState);
    await saveUserCoreTemplate(sourceRepo, {
      id: 'tpl-pianist',
      name: '敏感乐手心境模板',
      description: '适用于艺术创作者角色',
      builtIn: false,
      mode: coreConfig.mode,
      fields: coreConfig.fields,
      rules: coreConfig.rules,
      profile: coreConfig.profile,
    });
    const latestMsg1 = (await sourceRepo.list()).find(r => r.id === msg1.id) as Message;
    await sourceRepo.put({
      ...latestMsg1,
      characterStateSnapshot: { before: createInitialState(coreConfig), after: coreState },
    });

    // Export full snapshot & verify ZERO API keys
    const fullSnap = await exportSnapshot(sourceRepo);
    const fullJson = JSON.stringify(fullSnap);
    assert.ok(!fullJson.includes('sk-secret-chat-only'));
    assert.ok(!fullJson.includes('sk-secret-arc-only'));
    const parsedFull = parseSnapshot(JSON.parse(fullJson));

    // Selecting ['chat'] without ['arc'] cleanly strips arc, characterStateConfig, characterState, characterStateSnapshot
    const chatOnly = selectBackup(parsedFull, ['chat']).snapshot;
    const chatOnlySession = chatOnly.records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(chatOnlySession.arc, undefined);
    assert.equal(chatOnlySession.characterStateConfig, undefined);
    assert.equal(chatOnlySession.characterState, undefined);
    assert.equal((chatOnly.records.find(r => r.id === msg1.id) as Message).characterStateSnapshot, undefined);

    // Partial selection ['arc'] ONLY (without chat/world/settings) pulls all dependencies cleanly!
    const arcSel = selectBackup(parsedFull, ['arc']);
    const arcSnap = parseSnapshot(JSON.parse(JSON.stringify(arcSel.snapshot)));
    assert.ok(arcSel.dependencies >= 4); // parent character + evidence messages + promoted entry + book
    assert.ok(arcSnap.records.some(r => !r.deletedAt && r.id === session.id));
    assert.ok(arcSnap.records.some(r => !r.deletedAt && r.id === actor.id));
    assert.ok(arcSnap.records.some(r => !r.deletedAt && r.id === msg1.id));
    assert.ok(arcSnap.records.some(r => !r.deletedAt && r.id === msg2.id));
    assert.ok(arcSnap.records.some(r => !r.deletedAt && r.id === promoted.entryId));
    assert.ok(arcSnap.records.some(r => !r.deletedAt && r.id === promoted.bookId));
    // Scoped settings carry ONLY arc profile (no unrelated chat profile) + userCoreTemplates + { arcProfileId }
    assert.deepEqual((arcSnap.settings?.modelProfiles as Array<{ id: string }>).map(p => p.id), ['prof-arc']);
    assert.deepEqual(arcSnap.settings?.globalRoleProfiles, { arcProfileId: 'prof-arc' });
    assert.equal((arcSnap.settings?.userCoreTemplates as unknown[]).length, 1);

    // Target device already has an unrelated local storyProfileId that MUST NOT be clobbered!
    await targetRepo.setSetting('globalRoleProfiles', { storyProfileId: 'local-story-keep' });

    const review1 = await inspectRestore(targetRepo, arcSnap);
    assert.equal(review1.canApply, true);
    assert.ok(review1.mapping.some(m => m.kind === 'coreTemplate' && m.action === 'copy'));
    const apply1 = await applyRestoreReview(targetRepo, review1, true);
    assert.ok(apply1.created >= 6);

    // Verify local globalRoleProfiles preserved + arcProfileId mapped cleanly (and ZERO secret key created)
    const targetGlobalRoles = await targetRepo.setting<Record<string, string>>('globalRoleProfiles');
    assert.equal(targetGlobalRoles?.storyProfileId, 'local-story-keep');
    assert.ok(targetGlobalRoles?.arcProfileId?.startsWith('backup-profile:'));
    assert.equal(await targetRepo.setting('profile:' + targetGlobalRoles!.arcProfileId, true), undefined);

    const targetRecords = await targetRepo.list();
    const restoredActor = targetRecords.find((r): r is Character => r.kind === 'character' && r.restoredFrom === actor.id)!;
    const restoredSession = targetRecords.find((r): r is Session => r.kind === 'session' && r.restoredFrom === session.id)!;
    const restoredEntry = targetRecords.find((r): r is WorldEntry => r.kind === 'worldEntry' && r.restoredFrom === promoted.entryId)!;

    assert.equal(restoredSession.arc?.profileId, targetGlobalRoles?.arcProfileId);
    assert.equal(restoredSession.arc?.rules.length, 1);
    assert.equal(restoredSession.arc?.events.length, 2);
    assert.equal(restoredSession.arc?.history?.paused, true);
    assert.equal(restoredSession.arc?.events.find(e => e.topic === '左耳旧伤')?.promotedWorldEntryId, restoredEntry.id);
    assert.equal(restoredSession.characterStateConfig?.enabled, true);
    assert.equal(restoredSession.characterState?.values.trust, 74);
    assert.equal((await loadUserCoreTemplates(targetRepo)).length, 1);

    // Arc projection on restored records has ZERO evidence issues!
    const proj = arcProjection(targetRecords, restoredSession);
    assert.equal(proj.issues.size, 0);
    assert.equal(proj.states.length, 2);

    // Immediately participates in next-turn prepareContext (arcPrompt + core static/tail/subtext)!
    const ctx = await prepareContext(
      targetRepo,
      restoredActor,
      restoredSession,
      createDefaultPreset(),
      targetRecords,
      [{ role: 'user', text: '刚才那段高频泛音是不是让你左耳不舒服了？' }],
    );
    const fullContextText = ctx.turns.map(t => t.text).join('\n');
    assert.match(fullContextText, /已决定今晚起停用安眠药/);
    assert.match(fullContextText, /左耳因早年练琴受损/);
    assert.match(fullContextText, /旧年演出失误后的自我苛责/);
    assert.match(fullContextText, /多听一首曲子/);
    assert.ok(ctx.report.some(line => line.includes('人物弧光：当前有效成长状态已加入实际请求')));

    // Immediately editable after restore (both Arc rule and Core state)
    await saveArcRule(targetRepo, restoredSession, {
      id: 'rule-after-restore',
      topic: '重返舞台',
      goal: '接受小型独奏邀约',
      conditions: '明确答应登台',
      exclusions: '',
      behavior: '开始每日固定练琴一小时',
      enabled: true,
    });
    const updatedAfterEdit = (await targetRepo.list()).find(r => r.id === restoredSession.id) as Session;
    assert.equal(updatedAfterEdit.arc?.rules.length, 2);
    await saveSessionCore(targetRepo, restoredSession.id, restoredSession.characterStateConfig!, {
      ...restoredSession.characterState!,
      values: { ...restoredSession.characterState!.values, trust: 80 },
    });
    assert.equal(((await targetRepo.list()).find(r => r.id === restoredSession.id) as Session).characterState?.values.trust, 80);

    // Idempotent re-restore on a fresh second target device (before manual edit) produces 0 copies!
    const idemRepo = new Repository(dbName('c2-idem'));
    try {
      const r1 = await inspectRestore(idemRepo, arcSnap);
      await applyRestoreReview(idemRepo, r1, true);
      const r2 = await inspectRestore(idemRepo, arcSnap);
      assert.equal(r2.counts.copy, 0);
      assert.equal(r2.counts.reuse, r1.counts.copy);
      await applyRestoreReview(idemRepo, r2, true);
      assert.equal((await loadUserCoreTemplates(idemRepo)).length, 1);
    } finally {
      await idemRepo.close();
    }
  } finally {
    await sourceRepo.close();
    await targetRepo.close();
  }
});

test('C2-2: conflict copy remaps arc evidence without mutating local data; partial missing-source restore stays idempotent without double missing: prefix; malformed characterState rejected', async () => {
  const repo = new Repository(dbName('c2-conflict'));
  const partialTarget = new Repository(dbName('c2-partial-missing'));
  try {
    const ws = new Workspace(repo);
    const actor = await ws.character('周叙', '修复师');
    const session = await createConversation(repo, actor.id, '修复室', '', { type: 'main' });
    const msg = confirmCandidateIdentity(await ws.message(session.id, '我发誓不再隐瞒真相。', 'assistant'));
    await repo.put(msg);
    let liveSession = (await repo.list()).find(r => r.id === session.id) as Session;
    await saveArcSettings(repo, liveSession, { enabled: true });
    liveSession = (await repo.list()).find(r => r.id === session.id) as Session;
    await manualArcEvent(
      repo,
      liveSession,
      {
        topic: '坦诚',
        title: '不再隐瞒真相',
        state: '发誓今后不再对用户隐瞒关键线索',
        behavior: '主动共享已知事实',
        stage: 'decision',
        quotes: [{ messageId: msg.id, quote: '我发誓不再隐瞒真相' }],
      },
      '立誓',
    );

    const fullSnap = parseSnapshot(selectBackup(await exportSnapshot(repo), ['arc', 'character', 'chat']).snapshot);

    // Mutate local message text to force a conflict copy on restore
    const currentMsg = (await repo.list()).find(r => r.id === msg.id) as Message;
    await repo.put({ ...currentMsg, text: '本地已改写的新正文' });

    const conflictReview = await inspectRestore(repo, fullSnap);
    assert.equal(conflictReview.canApply, true);
    assert.ok(conflictReview.counts.copy >= 2);
    await applyRestoreReview(repo, conflictReview, true);

    const allAfterConflict = await repo.list();
    // Original local message stays untouched
    assert.equal((allAfterConflict.find(r => r.id === msg.id) as Message).text, '本地已改写的新正文');
    // Conflict copy session has remapped evidence pointing to copied message and 0 projection issues!
    const copiedSession = allAfterConflict.find((r): r is Session => r.kind === 'session' && r.restoredFrom === session.id)!;
    const copiedMsg = allAfterConflict.find((r): r is Message => r.kind === 'message' && r.restoredFrom === msg.id)!;
    assert.notEqual(copiedSession.id, session.id);
    assert.notEqual(copiedMsg.id, msg.id);
    assert.equal(copiedSession.arc?.events[0].sources[0].messageId, copiedMsg.id);
    assert.equal(copiedSession.arc?.events[0].sources[0].sessionId, copiedSession.id);
    assert.equal(arcProjection(allAfterConflict, copiedSession).issues.size, 0);

    // Partial snapshot with missing arc evidence message: emits diagnostic, marks missing: once, and re-restore is idempotent!
    const missingSourceSnap = parseSnapshot({
      ...fullSnap,
      records: fullSnap.records.filter(r => r.id !== msg.id),
    });
    const missReview1 = await inspectRestore(partialTarget, missingSourceSnap);
    assert.equal(missReview1.canApply, true);
    assert.ok(missReview1.diagnostics.some(d => d.level === 'review' && d.message.includes(msg.id)));
    await applyRestoreReview(partialTarget, missReview1, true);

    const restoredMissingSession = (await partialTarget.list()).find((r): r is Session => r.kind === 'session' && r.restoredFrom === session.id)!;
    assert.equal(restoredMissingSession.arc?.events[0].sources[0].messageId, 'missing:' + msg.id);
    assert.ok(!restoredMissingSession.arc?.events[0].sources[0].messageId.startsWith('missing:missing:'));

    const missReview2 = await inspectRestore(partialTarget, missingSourceSnap);
    assert.equal(missReview2.counts.copy, 0);
    assert.equal(missReview2.counts.reuse, 2);

    // Malformed characterStateConfig / characterState / userCoreTemplates rejected by parseSnapshot
    assert.throws(() => parseSnapshot({
      ...fullSnap,
      records: fullSnap.records.map(r => r.kind === 'session' ? { ...r, characterStateConfig: { version: 1, enabled: 'bad' } } : r),
    }), /心境配置/);
    assert.throws(() => parseSnapshot({
      ...fullSnap,
      records: fullSnap.records.map(r => r.kind === 'session' ? { ...r, characterState: { version: 1, turn: -1 } } : r),
    }), /心境状态/);
    assert.throws(() => parseSnapshot({
      ...fullSnap,
      settings: { userCoreTemplates: [{ id: 't1', name: '', description: '', config: {} }] },
    }), /心境模板/);
  } finally {
    await repo.close();
    await partialTarget.close();
  }
});
