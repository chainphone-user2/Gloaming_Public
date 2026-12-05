import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { createConversation } from '../src/services/memory/conversations';
import { defaultRag, type RagConfig, type VectorIndex } from '../src/services/rag';
import { summarize, generateOverview } from '../src/services/summarization';
import { commitFloorSummary, draftFloorSummary, rollbackFloorSummary } from '../src/services/memory/floor-summary';
import { writeSummaryToHistory } from '../src/services/history-book';
import {
  createBatchSummaryJob,
  readBatchSummaryJob,
  runBatchSummary,
  runBatchSummaryStep,
} from '../src/services/memory/batch-summary';
import { maybeSummarize } from '../src/services/auto-summary';
import { indexSources } from '../src/services/index-sources';
import { INDEX_BUILD_PREFERENCES } from '../src/services/index-build-selection';
import { prepareContext } from '../src/services/request-context';
import { createDefaultPreset } from '../src/services/preset';
import {
  formatSummaryIndexNote,
  indexSummaryRecords,
  manualIndexLeaseKey,
  runWithManualIndexLock,
  selectAuthoritativeSummaryIndexIds,
  type SummaryIndexResult,
} from '../src/services/summary-index';
import type { Character, Session, Summary, WorldEntry } from '../src/core/models';

const chatConfig = { kind: 'openai' as const, baseUrl: 'https://chat.example/v1', model: 'synthetic-chat' };
const embedRag: RagConfig = {
  ...defaultRag,
  enabled: true,
  rerank: false,
  embedFormat: 'openai',
  embedUrl: 'https://embed.example/v1/embeddings',
  model: 'synthetic-embed',
};

function vectorForText(text: string): number[] {
  // Deterministic semantic embedding: align texts mentioning 密码箱/星港/契约 along distinct axes
  const v0 = text.includes('密码箱') || text.includes('码头') ? 1 : 0.1;
  const v1 = text.includes('星港') || text.includes('巡逻') ? 1 : 0.1;
  const v2 = text.includes('灯塔') || text.includes('契约') ? 1 : 0.1;
  return [v0, v1, v2];
}

function installMockFetch(options: {
  summaryText?: string | ((callIndex: number) => string);
  embedFailStatus?: number;
  onEmbed?: (inputs: string[], signal?: AbortSignal | null) => void | Promise<void>;
}) {
  let chatCalls = 0;
  let embedCalls = 0;
  const embeddedTexts: string[] = [];
  const original = globalThis.fetch;

  globalThis.fetch = async (url, init) => {
    const target = String(url);
    const body = JSON.parse(String(init?.body ?? '{}'));
    if (target.includes('chat.example')) {
      chatCalls++;
      const text = typeof options.summaryText === 'function' ? options.summaryText(chatCalls) : (options.summaryText ?? `阶段总结第${chatCalls}段：港湾守望进展。`);
      return Response.json({
        choices: [{ message: { content: JSON.stringify({ summary: text, title: `阶段${chatCalls}`, keywords: ['港湾', '守望'], dictionary: [] }) } }],
      });
    }
    if (target.includes('embed.example')) {
      embedCalls++;
      const inputs: string[] = Array.isArray(body.input) ? body.input : [String(body.input)];
      embeddedTexts.push(...inputs);
      await options.onEmbed?.(inputs, init?.signal);
      if (init?.signal?.aborted) {
        throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
      }
      if (options.embedFailStatus) {
        return new Response('synthetic error', { status: options.embedFailStatus });
      }
      return Response.json({
        data: inputs.map((text, index) => ({ index, embedding: vectorForText(text) })),
      });
    }
    throw Error('Unexpected fetch URL: ' + target);
  };

  return {
    stats: () => ({ chatCalls, embedCalls, embeddedTexts }),
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

test('A4: native summarize & generateOverview trigger incremental vector indexing, emit onIndexResult, and skip when disabled', async () => {
  const repository = new Repository(crypto.randomUUID());
  const mock = installMockFetch({ summaryText: '原生剧情概览：灯塔守望者与船长达成契约。' });
  try {
    const workspace = new Workspace(repository);
    const actor = await workspace.character('林渊', '');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    await repository.setSetting('modelConfig', chatConfig);
    await repository.settingsBatch({ ragConfig: embedRag }, { 'retrievalKey:embedding': 'synthetic-key', 'retrievalEndpoint:embedding': embedRag.embedUrl });
    await workspace.message(session.id, '灯塔守望者交出了青铜钥匙。', 'user');
    await workspace.message(session.id, '船长收下钥匙并立下契约。', 'assistant');

    // Enabled: generateOverview indexes native Summary and forwards SummaryIndexResult via onIndexResult
    let overviewIndexResult: SummaryIndexResult | undefined;
    const saved = await generateOverview(repository, session, { config: chatConfig, key: 'synthetic-key' }, undefined, {
      onIndexResult: res => {
        overviewIndexResult = res;
      },
    });
    assert.equal(overviewIndexResult?.status, 'indexed');
    assert.ok(formatSummaryIndexNote(overviewIndexResult).includes('增量向量索引已更新'));
    const index = await repository.setting<VectorIndex>('vectorIndex');
    assert.ok(index, 'expected vectorIndex to be published');
    assert.ok(index.items.some(item => (item.sourceId ?? item.id) === saved.id), 'native summary must be indexed');
    assert.equal(mock.stats().embedCalls, 1, 'should submit exactly 1 embedding request without duplicating');
    assert.equal(mock.stats().embeddedTexts.length, 1);

    // Disabled: summarize skips embedding completely
    await repository.setSetting('ragConfig', { ...embedRag, enabled: false });
    await workspace.message(session.id, '次日清晨潮水退去。', 'user');
    await workspace.message(session.id, '我们在礁石旁发现了新的路标。', 'assistant');
    const callsBefore = mock.stats().embedCalls;
    let disabledResult: SummaryIndexResult | undefined;
    await summarize(repository, session, 3, 4, false, { config: chatConfig, key: 'synthetic-key' }, undefined, {
      onIndexResult: res => {
        disabledResult = res;
      },
    });
    assert.equal(disabledResult?.status, 'skipped-disabled');
    assert.equal(mock.stats().embedCalls, callsBefore, 'must not call embedding when rag.enabled is false');
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('A4 P0-1 E2E: native commitFloorSummary & rollbackFloorSummary index the Summary view and achieve real semantic recall hit in prepareContext', async () => {
  const repository = new Repository(crypto.randomUUID());
  const mock = installMockFetch({ summaryText: n => `第${n}版记忆：老码头交易与密码箱。` });
  try {
    const workspace = new Workspace(repository);
    const actor = await workspace.character('沈知', '');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    await repository.setSetting('modelConfig', chatConfig);
    await repository.settingsBatch({ ragConfig: embedRag }, { 'retrievalKey:embedding': 'synthetic-key', 'retrievalEndpoint:embedding': embedRag.embedUrl });
    await workspace.message(session.id, '老码头出现了一只黑色密码箱。', 'user');
    await workspace.message(session.id, '我们在仓库角落打开了密码箱。', 'assistant');

    // 1. commitFloorSummary on native session must target [commit1.summary.id] (the Summary view consumed by retrieve())
    const records1 = await repository.list();
    const live1 = records1.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const draft1 = await draftFloorSummary(repository, live1, 1, 2, {
      merge: false,
      fallback: { config: chatConfig, key: 'synthetic-key' },
    });
    const commit1 = await commitFloorSummary(repository, draft1);
    assert.equal(commit1.indexResult?.status, 'indexed');
    assert.deepEqual(commit1.indexResult?.targetIds, [commit1.summary.id], 'native session must index Summary view consumed by chat retrieval');
    assert.equal(mock.stats().embeddedTexts.length, 1, 'must NOT double-embed Summary + WorldEntry copies');

    // Verify selectAuthoritativeSummaryIndexIds picks [summary.id] even when only entryId or both are passed
    const afterCommit1 = await repository.list();
    const sources1 = indexSources(afterCommit1);
    assert.deepEqual(
      selectAuthoritativeSummaryIndexIds(afterCommit1, sources1, {
        summaryIds: [commit1.summary.id],
        entryIds: [commit1.entry.id],
      }),
      [commit1.summary.id],
    );
    assert.deepEqual(
      selectAuthoritativeSummaryIndexIds(afterCommit1, sources1, { entryIds: [commit1.entry.id] }),
      [commit1.summary.id],
    );

    // CRITICAL E2E CHECK: prepareContext with ragConfig.enabled=true MUST hit semantic vector index with ZERO unindexed warning!
    const liveActor = afterCommit1.find((r): r is Character => r.kind === 'character' && r.id === actor.id)!;
    const liveSession1 = afterCommit1.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const ctx1 = await prepareContext(repository, liveActor, liveSession1, createDefaultPreset(), afterCommit1, [
      { role: 'user', text: '密码箱在老码头后来怎样了？' },
    ]);
    assert.ok(
      !ctx1.report.some(line => line.includes('当前资料未索引') || line.includes('未索引或已修改')),
      `prepareContext must NOT report unindexed summary; report=${JSON.stringify(ctx1.report)}`,
    );
    const summaryScore = ctx1.memoryPlan.retrieval?.scores.find(s => s.id === commit1.summary.id);
    assert.ok(summaryScore && summaryScore.semantic > 0, `expected positive semantic vector score for summary, got ${JSON.stringify(summaryScore)}`);
    assert.ok(
      ctx1.turns.some(t => t.text.includes('第1版记忆')) || ctx1.system.includes('第1版记忆'),
      'recalled native summary must enter assembled context',
    );
    // When not already duplicated in the latest-3 synthesized injection entry, prepareContext selects commit1.summary.id directly into selectedSourceIds
    const withoutSynth = afterCommit1.map(r => (r.kind === 'worldEntry' && r.title === '检索总结注入' ? { ...r, enabled: false } : r));
    const ctxDirect = await prepareContext(repository, liveActor, liveSession1, createDefaultPreset(), withoutSynth, [
      { role: 'user', text: '密码箱在老码头后来怎样了？' },
    ]);
    assert.ok(!ctxDirect.report.some(line => line.includes('当前资料未索引')));
    assert.ok(
      ctxDirect.memoryPlan.retrieval?.selectedSourceIds.includes(commit1.summary.id),
      `prepareContext must select the newly indexed native summary directly; selected=${JSON.stringify(ctxDirect.memoryPlan.retrieval?.selectedSourceIds)}`,
    );
    assert.ok(ctxDirect.turns.some(t => t.text.includes('第1版记忆')), 'direct semantic episode recall must enter turns');

    // Explicitly enabled semantic WorldEntry on a native session should ALSO be indexed alongside Summary
    const savedSemanticEntry = await repository.put({ ...commit1.entry, enabled: true, mode: 'semantic' } as WorldEntry);
    const afterSemanticToggle = await repository.list();
    const sourcesSemantic = indexSources(afterSemanticToggle);
    assert.deepEqual(
      selectAuthoritativeSummaryIndexIds(afterSemanticToggle, sourcesSemantic, {
        summaryIds: [commit1.summary.id],
        entryIds: [commit1.entry.id],
      }),
      [commit1.summary.id, commit1.entry.id],
    );
    // Restore default disabled WorldEntry before rollback test
    await repository.put({ ...savedSemanticEntry, enabled: false, mode: 'always' });

    // 2. Replace same range with draft2, then rollbackFloorSummary -> must re-index restored Summary v1 and hit semantic recall!
    const afterRestoreFlag = await repository.list();
    const live2 = afterRestoreFlag.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const draft2 = await draftFloorSummary(repository, live2, 1, 2, {
      merge: false,
      fallback: { config: chatConfig, key: 'synthetic-key' },
    });
    const commit2 = await commitFloorSummary(repository, draft2);
    assert.equal(commit2.indexResult?.status, 'indexed');
    assert.deepEqual(commit2.indexResult?.targetIds, [commit2.summary.id]);

    const rolledBack = await rollbackFloorSummary(repository, session.id, commit1.summary.id);
    assert.equal(rolledBack.indexResult?.status, 'indexed');
    assert.deepEqual(rolledBack.indexResult?.targetIds, [rolledBack.summary.id]);
    const idxAfterRollback = await repository.setting<VectorIndex>('vectorIndex');
    assert.ok(
      idxAfterRollback?.items.some(item => (item.sourceId ?? item.id) === rolledBack.summary.id && item.text.includes('第1版记忆')),
      'rolled-back summary version view must be present in vectorIndex',
    );

    const afterRollback = await repository.list();
    const ctxAfterRollback = await prepareContext(
      repository,
      afterRollback.find((r): r is Character => r.kind === 'character' && r.id === actor.id)!,
      afterRollback.find((r): r is Session => r.kind === 'session' && r.id === session.id)!,
      createDefaultPreset(),
      afterRollback,
      [{ role: 'user', text: '码头密码箱' }],
    );
    assert.ok(!ctxAfterRollback.report.some(line => line.includes('当前资料未索引')));
    const rollbackScore = ctxAfterRollback.memoryPlan.retrieval?.scores.find(s => s.id === rolledBack.summary.id);
    assert.ok(rollbackScore && rollbackScore.semantic > 0, 'rolled-back summary must achieve positive semantic score');
    assert.ok(ctxAfterRollback.turns.some(t => t.text.includes('第1版记忆')) || ctxAfterRollback.system.includes('第1版记忆'));

    // 3. writeSummaryToHistory on native session targets the Summary view cleanly
    const activeSummary = afterRollback.find((r): r is Summary => r.kind === 'summary' && r.id === rolledBack.summary.id)!;
    const historyRes = await writeSummaryToHistory(repository, session.id, activeSummary);
    assert.equal(historyRes.status, 'indexed');
    assert.deepEqual(historyRes.targetIds, [activeSummary.id]);
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('A4 P0-1 legacy compatibility: unclassified session without conversationType indexes backing WorldEntry', async () => {
  const repository = new Repository(crypto.randomUUID());
  const mock = installMockFetch({ summaryText: '旧版会话历史书总结：雪夜驿站会面。' });
  try {
    const workspace = new Workspace(repository);
    const actor = await workspace.character('旧档角色', '');
    // Create legacy unclassified session (no conversationType)
    const legacySession = await workspace.session(actor.id, '旧版未分类会话', '');
    assert.equal(legacySession.conversationType, undefined);
    await repository.setSetting('modelConfig', chatConfig);
    await repository.settingsBatch({ ragConfig: embedRag }, { 'retrievalKey:embedding': 'synthetic-key', 'retrievalEndpoint:embedding': embedRag.embedUrl });
    await workspace.message(legacySession.id, '雪夜我们在驿站门口会面。', 'user');
    await workspace.message(legacySession.id, '对方递来一封加封的密信。', 'assistant');

    let legacyIndexRes: SummaryIndexResult | undefined;
    const saved = await summarize(repository, legacySession, 1, 2, false, { config: chatConfig, key: 'synthetic-key' }, undefined, {
      onIndexResult: res => {
        legacyIndexRes = res;
      },
    });
    const rows = await repository.list();
    const backingEntry = rows.find(
      (r): r is WorldEntry => r.kind === 'worldEntry' && !r.deletedAt && Boolean(r.summaryIds?.includes(saved.id)),
    );
    assert.ok(backingEntry, 'legacy summarize must write a backing WorldEntry');
    assert.equal(legacyIndexRes?.status, 'indexed');
    assert.deepEqual(legacyIndexRes?.targetIds, [backingEntry.id], 'legacy unclassified session must target backing WorldEntry');
    const storedIndex = await repository.setting<VectorIndex>('vectorIndex');
    assert.ok(storedIndex?.items.some(item => (item.sourceId ?? item.id) === backingEntry.id));
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('A4: runBatchSummary consolidates indexing into ONE batch + hits semantic recall in prepareContext, and auto-summary surfaces status', async () => {
  const repository = new Repository(crypto.randomUUID());
  const mock = installMockFetch({ summaryText: n => `分段总结${n}：星港巡逻日志。` });
  try {
    const workspace = new Workspace(repository);
    const actor = await workspace.character('陆行', '');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    await repository.setSetting('modelConfig', chatConfig);
    await repository.settingsBatch({ ragConfig: embedRag }, { 'retrievalKey:embedding': 'synthetic-key', 'retrievalEndpoint:embedding': embedRag.embedUrl });

    for (let i = 1; i <= 4; i++) {
      await workspace.message(session.id, `巡逻楼层 ${i}`, i % 2 ? 'user' : 'assistant');
    }

    await createBatchSummaryJob(repository, session.id, 1, 4, 2);
    let capturedIndexRes: SummaryIndexResult | undefined;
    const records = await repository.list();
    const live = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const job = await runBatchSummary(repository, live, {
      fallback: { config: chatConfig, key: 'synthetic-key' },
      onIndexResult: res => {
        capturedIndexRes = res;
      },
    });
    assert.equal(job.status, 'completed');
    assert.equal(job.completedSegments, 2);
    assert.equal(capturedIndexRes?.status, 'indexed');
    assert.equal(capturedIndexRes?.targetIds.length, 2);
    assert.equal(mock.stats().embedCalls, 1, 'batch summary must consolidate incremental indexing into a single batch request');
    assert.equal(mock.stats().embeddedTexts.length, 2);

    // End-to-end semantic recall hit right after batch summary!
    const afterBatch = await repository.list();
    const ctx = await prepareContext(
      repository,
      afterBatch.find((r): r is Character => r.kind === 'character' && r.id === actor.id)!,
      afterBatch.find((r): r is Session => r.kind === 'session' && r.id === session.id)!,
      createDefaultPreset(),
      afterBatch,
      [{ role: 'user', text: '星港巡逻有什么记录？' }],
    );
    assert.ok(!ctx.report.some(line => line.includes('当前资料未索引')));
    assert.ok(ctx.memoryPlan.retrieval?.scores.some(s => capturedIndexRes!.targetIds.includes(s.id) && s.semantic > 0));

    // Auto-summary test (maybeSummarize)
    const liveAfterBatch = afterBatch.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    await workspace.save({ ...liveAfterBatch, autoSummary: true, summaryEvery: 2 });
    await workspace.message(session.id, '自动总结触发楼层 5', 'user');
    await workspace.message(session.id, '自动总结触发楼层 6', 'assistant');
    const liveAuto = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const autoNote = await maybeSummarize(repository, liveAuto, chatConfig, 'synthetic-key');
    assert.ok(autoNote.includes('自动总结已保存并写入记忆书'));
    assert.ok(autoNote.includes('增量向量索引已更新'));
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('A4 P1-2: standalone runBatchSummaryStep releases lease immediately (no ghost lease) and honors abort during post-commit indexing', async () => {
  const repository = new Repository(crypto.randomUUID());
  let abortController: AbortController | null = null;
  const mock = installMockFetch({
    summaryText: n => `单段执行总结#${n}`,
    onEmbed: async () => {
      if (abortController) {
        abortController.abort();
      }
    },
  });
  try {
    const workspace = new Workspace(repository);
    const actor = await workspace.character('单段角色', '');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    await repository.setSetting('modelConfig', chatConfig);
    await repository.settingsBatch({ ragConfig: embedRag }, { 'retrievalKey:embedding': 'synthetic-key', 'retrievalEndpoint:embedding': embedRag.embedUrl });
    for (let i = 1; i <= 6; i++) {
      await workspace.message(session.id, `单段测试楼层 ${i}`.repeat(8), i % 2 ? 'user' : 'assistant');
    }

    await createBatchSummaryJob(repository, session.id, 1, 6, 2);

    // 1. Standalone step 1 (segments remain): must finish with status='paused' and lease=undefined!
    const step1 = await runBatchSummaryStep(repository, session, { fallback: { config: chatConfig, key: 'synthetic-key' } });
    assert.equal(step1.outcome, 'step-done');
    assert.equal(step1.job.status, 'paused', 'standalone step must NOT leave ghost running status');
    assert.equal(step1.job.lease, undefined, 'standalone step must release lease immediately');
    const persisted1 = (await readBatchSummaryJob(repository, session.id)).job!;
    assert.equal(persisted1.status, 'paused');
    assert.equal(persisted1.lease, undefined);

    // 2. Standalone step 2 aborted during post-commit incremental indexing -> outcome='paused', status='paused', lease=undefined
    abortController = new AbortController();
    const step2 = await runBatchSummaryStep(repository, session, {
      fallback: { config: chatConfig, key: 'synthetic-key' },
      signal: abortController.signal,
    });
    assert.equal(step2.outcome, 'paused');
    assert.equal(step2.job.status, 'paused');
    assert.equal(step2.job.lease, undefined);
    assert.equal(step2.committed?.indexResult?.status, 'failed');
    assert.ok(step2.committed?.indexResult?.message.includes('已停止'));
    const persisted2 = (await readBatchSummaryJob(repository, session.id)).job!;
    assert.equal(persisted2.status, 'paused');
    assert.equal(persisted2.lease, undefined);
  } finally {
    mock.restore();
    await repository.close();
  }
});

test('A4 P1-4 & P2-3: serial queue prevents CAS collision, cross-tab manual lease skips busy, failures & budget pause preserve counts', async () => {
  const repository = new Repository(crypto.randomUUID());
  let inFlightEmbeds = 0;
  let maxConcurrentEmbeds = 0;
  const mock = installMockFetch({
    summaryText: n => `并发队列总结#${n}`,
    onEmbed: async () => {
      inFlightEmbeds++;
      maxConcurrentEmbeds = Math.max(maxConcurrentEmbeds, inFlightEmbeds);
      await new Promise(r => setTimeout(r, 25));
      inFlightEmbeds--;
    },
  });
  const originalLocalStorage = globalThis.localStorage;
  const storageBacking = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => storageBacking.get(k) ?? null,
      setItem: (k: string, v: string) => { storageBacking.set(k, v); },
      removeItem: (k: string) => { storageBacking.delete(k); },
    },
  });
  try {
    const workspace = new Workspace(repository);
    const actor = await workspace.character('叶安', '');
    const session = await createConversation(repository, actor.id, '主线', '', { type: 'main' });
    await repository.setSetting('modelConfig', chatConfig);
    await repository.settingsBatch({ ragConfig: embedRag }, { 'retrievalKey:embedding': 'synthetic-key', 'retrievalEndpoint:embedding': embedRag.embedUrl });
    for (let i = 1; i <= 4; i++) await workspace.message(session.id, `并发楼层 ${i}`, i % 2 ? 'user' : 'assistant');

    const live1 = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const c1 = await commitFloorSummary(repository, await draftFloorSummary(repository, live1, 1, 2, { merge: false, fallback: { config: chatConfig, key: 'synthetic-key' } }), { skipIncrementalIndex: true });
    const live2 = (await repository.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const c2 = await commitFloorSummary(repository, await draftFloorSummary(repository, live2, 3, 4, { merge: false, fallback: { config: chatConfig, key: 'synthetic-key' } }), { skipIncrementalIndex: true });

    // 1. Two concurrent indexSummaryRecords calls MUST serialize (maxConcurrentEmbeds === 1, both indexed cleanly!)
    const [r1, r2] = await Promise.all([
      indexSummaryRecords(repository, { sessionId: session.id, summaryIds: [c1.summary.id], entryIds: [c1.entry.id] }),
      indexSummaryRecords(repository, { sessionId: session.id, summaryIds: [c2.summary.id], entryIds: [c2.entry.id] }),
    ]);
    assert.equal(r1.status, 'indexed');
    assert.equal(r2.status, 'indexed');
    assert.equal(maxConcurrentEmbeds, 1, 'concurrent auto-index calls must be serialized per repository');

    // 2. Cross-tab manual lease in localStorage causes indexSummaryRecords to yield with skipped-busy!
    const callsBeforeCrossTab = mock.stats().embedCalls;
    storageBacking.set(
      manualIndexLeaseKey(repository),
      JSON.stringify({ ownerId: 'other-tab-owner', expiresAt: Date.now() + 20_000 }),
    );
    const crossTabRes = await indexSummaryRecords(repository, { sessionId: session.id, summaryIds: [c1.summary.id] });
    assert.equal(crossTabRes.status, 'skipped-busy');
    assert.equal(mock.stats().embedCalls, callsBeforeCrossTab);
    storageBacking.delete(manualIndexLeaseKey(repository));

    // 3. Same-tab runWithManualIndexLock also writes & clears the cross-tab lease cleanly
    await runWithManualIndexLock(repository, async () => {
      assert.ok(storageBacking.has(manualIndexLeaseKey(repository)), 'manual lock must write cross-tab lease');
      const busyRes = await indexSummaryRecords(repository, { sessionId: session.id, summaryIds: [c1.summary.id] });
      assert.equal(busyRes.status, 'skipped-busy');
    });
    assert.ok(!storageBacking.has(manualIndexLeaseKey(repository)), 'manual lock must clear cross-tab lease on exit');

    // 4. Model mismatch preserves old index
    const oldIndex: VectorIndex = { model: 'other-model', embedUrl: 'https://other.example/embed', items: [], builtAt: '2026-01-01T00:00:00.000Z' };
    await repository.setSetting('vectorIndex', oldIndex);
    const mismatchRes = await indexSummaryRecords(repository, { sessionId: session.id, summaryIds: [c1.summary.id] });
    assert.equal(mismatchRes.status, 'failed');
    assert.ok(mismatchRes.message.includes('其他模型'));
    assert.deepEqual(await repository.setting('vectorIndex'), oldIndex);
  } finally {
    if (originalLocalStorage === undefined) {
      delete (globalThis as Record<string, unknown>).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: originalLocalStorage });
    }
    mock.restore();
    await repository.close();
  }

  // 5. Embedding 503 failure never loses saved summaries
  const repoFail = new Repository(crypto.randomUUID());
  const mockFail = installMockFetch({ summaryText: '关键剧情已落盘。', embedFailStatus: 503 });
  try {
    const workspace = new Workspace(repoFail);
    const actor = await workspace.character('失联角色', '');
    const session = await createConversation(repoFail, actor.id, '主线', '', { type: 'main' });
    await repoFail.setSetting('modelConfig', chatConfig);
    await repoFail.settingsBatch({ ragConfig: embedRag }, { 'retrievalKey:embedding': 'synthetic-key', 'retrievalEndpoint:embedding': embedRag.embedUrl });
    await workspace.message(session.id, '密室机关启动了。', 'user');
    await workspace.message(session.id, '我们记录了密室密码。', 'assistant');
    const live1 = (await repoFail.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const commit1 = await commitFloorSummary(repoFail, await draftFloorSummary(repoFail, live1, 1, 2, { merge: false, fallback: { config: chatConfig, key: 'synthetic-key' } }));
    assert.equal(commit1.indexResult?.status, 'failed');
    assert.deepEqual(commit1.indexResult?.targetIds, [commit1.summary.id]);
    assert.ok(commit1.indexResult?.message.includes('总结已保存'));
    const savedRows = await repoFail.list();
    assert.ok(savedRows.some(r => r.kind === 'summary' && r.id === commit1.summary.id && !r.deletedAt));
    assert.ok(savedRows.some((r): r is WorldEntry => r.kind === 'worldEntry' && r.id === commit1.entry.id && !r.deletedAt));
  } finally {
    mockFail.restore();
    await repoFail.close();
  }

  // 6. P2-3: Budget pause with Google scalar endpoint preserves real targetIds, generatedCount, and requests!
  const repo2 = new Repository(crypto.randomUUID());
  const originalFetch = globalThis.fetch;
  let googleEmbedCalls = 0;
  try {
    const googleRag: RagConfig = {
      ...defaultRag,
      enabled: true,
      rerank: false,
      embedFormat: 'openai',
      embedUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/embeddings',
      model: 'gemini-embedding-2',
    };
    const workspace = new Workspace(repo2);
    const actor = await workspace.character('程远', '');
    const session = await createConversation(repo2, actor.id, '主线', '', { type: 'main' });
    await repo2.setSetting('modelConfig', chatConfig);
    await repo2.settingsBatch({ ragConfig: googleRag }, { 'retrievalKey:embedding': 'synthetic-key', 'retrievalEndpoint:embedding': googleRag.embedUrl });
    await repo2.setSetting(INDEX_BUILD_PREFERENCES, { mode: 'knowledge', sessionIds: [], maxRequests: 1 });
    for (let i = 1; i <= 4; i++) await workspace.message(session.id, `预算测试楼层 ${i}`, i % 2 ? 'user' : 'assistant');

    let chatN = 0;
    globalThis.fetch = async url => {
      if (String(url).includes('chat.example')) {
        chatN++;
        return Response.json({
          choices: [{ message: { content: JSON.stringify({ summary: `预算段${chatN}内容`, title: `段${chatN}`, keywords: ['预算'], dictionary: [] }) } }],
        });
      }
      googleEmbedCalls++;
      return Response.json({ data: [{ embedding: [1, 0] }] });
    };

    await createBatchSummaryJob(repo2, session.id, 1, 4, 2);
    const live = (await repo2.list()).find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    let budgetRes: SummaryIndexResult | undefined;
    const job = await runBatchSummary(repo2, live, {
      fallback: { config: chatConfig, key: 'synthetic-key' },
      onIndexResult: res => {
        budgetRes = res;
      },
    });
    assert.equal(job.status, 'completed', 'batch summaries must still complete even if indexing pauses on budget');
    assert.equal(budgetRes?.status, 'budget-paused');
    assert.equal(budgetRes?.targetIds.length, 2, 'must preserve resolved targetIds on budget pause');
    assert.equal(budgetRes?.generatedCount, 1, 'must preserve generatedCount on budget pause');
    assert.equal(budgetRes?.requests, 1, 'must preserve requests count on budget pause');
    assert.ok(budgetRes?.message.includes('已保存 1 段新向量'));
    assert.equal(googleEmbedCalls, 1, 'must strictly enforce maxRequests=1 budget');
    const draft = await repo2.indexProgressState<any>();
    assert.equal(draft.value?.items.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    await repo2.close();
  }
});

test('A4 P1-1 & P1-3 UI wiring invariants: IndexInspector cancel status, MemoryPanel overview index status, ui.tsx PlannedTip', () => {
  const inspectorSrc = readFileSync(new URL('../src/index-inspector.tsx', import.meta.url), 'utf8');
  assert.ok(inspectorSrc.includes('let cancelled=false;') && inspectorSrc.includes('if(!options){cancelled=true;return;}'));
  assert.ok(inspectorSrc.includes("cancelled?'检索词已保存，本次未建立向量索引。':reindex?"));

  const memoryPanelSrc = readFileSync(new URL('../src/memory-panel.tsx', import.meta.url), 'utf8');
  assert.ok(memoryPanelSrc.includes('generateOverview(workspace.repository, session, undefined, signal, {'));
  assert.ok(memoryPanelSrc.includes('formatSummaryIndexNote(overviewIndexResult)'));

  const uiSrc = readFileSync(new URL('../src/ui.tsx', import.meta.url), 'utf8');
  assert.ok(uiSrc.includes('const note=await maybeSummarize(w.repository,story,config,key,controller.signal);if(note){await refreshRecords();setGenStatus(sessionId,note);PlannedTip(note);}'));
});
