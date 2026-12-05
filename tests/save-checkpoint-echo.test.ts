import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { createConversation } from '../src/services/memory/conversations';
import { createDefaultPreset } from '../src/services/preset';
import { prepareContext } from '../src/services/request-context';
import { saveCheckpointReply } from '../src/services/reply-recovery';
import { memoryEchoWrite } from '../src/services/memory/retrieval';
import { beginAuxiliary, chainDigestSourcesFromMessages } from '../src/services/auxiliary/state';
import { stateTranscript } from '../src/services/state-evidence';
import { defaultRag } from '../src/services/rag';
import { clearLogs, listLogs } from '../src/services/app-log';
import { newId } from '../src/core/id';
import type { Message, Session } from '../src/core/models';
import type { GenerationCheckpoint } from '../src/services/generation-checkpoint';

async function setupNativeSession() {
  const repository = new Repository(crypto.randomUUID());
  const workspace = new Workspace(repository);
  const actor = await workspace.character('林渊', '港湾守望者');
  const session = await createConversation(repository, actor.id, '主线', '海雾港', { type: 'main' });
  await repository.setSetting('modelConfig', { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'synthetic' });
  await repository.setSetting('ragConfig', { ...defaultRag, enabled: false });
  await workspace.message(session.id, '灯塔的信号灯在午夜闪烁了三次。', 'assistant');
  const userMsg = await workspace.message(session.id, '请你回忆灯塔信号灯的线索。', 'user');
  return { repository, workspace, actor, session, userMsg };
}

/**
 * Advance performance.now() monotonically across trace marks so startPerfTrace()
 * crosses its 800ms slow-path reporting threshold and emits real numeric counters
 * without altering production code.
 */
async function captureReplySavePerfCounts(run: () => Promise<void>) {
  clearLogs();
  const originalNow = performance.now.bind(performance);
  let virtualMs = originalNow();
  performance.now = () => {
    virtualMs += 150;
    return virtualMs;
  };
  try {
    await run();
  } finally {
    performance.now = originalNow;
  }
  const logs = listLogs().filter(
    l => l.event === 'perf.slow' && (l.meta as any)?.operation === 'reply.save' && (l.meta as any)?.stage === 'reply.save.total',
  );
  assert.ok(logs.length > 0, 'expected perf.slow total log for reply.save');
  return (logs.at(-1)!.meta as any).counters as { sourceCollections: number; echoReused: number };
}

test('A2 saveCheckpointReply(new): reuses validated Echo projection and persists identical memoryEcho state', async () => {
  const { repository, workspace, actor, session } = await setupNativeSession();
  try {
    const records = await repository.list();
    const liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const prepared = await prepareContext(repository, actor, liveSession, createDefaultPreset(), records, [{ role: 'user', text: '请你回忆灯塔信号灯的线索。' }]);
    assert.ok(prepared.memoryPlan.retrieval, 'expected retrieval plan');

    const generationId = newId();
    const checkpoint: GenerationCheckpoint = {
      generationId,
      ownerId: 'test-owner',
      state: 'active',
      sessionId: session.id,
      mode: 'new',
      text: '我记得灯塔在午夜闪烁了三次，那是约定好的信号。',
      updatedAt: new Date().toISOString(),
      memoryPlan: prepared.memoryPlan,
    };

    const counts = await captureReplySavePerfCounts(() => saveCheckpointReply(workspace, checkpoint, false));

    const afterRecords = await repository.list();
    const savedEcho = await repository.setting('memoryEcho:' + session.id);
    const freshEcho = memoryEchoWrite(afterRecords, prepared.memoryPlan, generationId);
    assert.deepEqual(savedEcho, freshEcho);
    assert.deepEqual(counts, { sourceCollections: 1, echoReused: 1 });
  } finally {
    await repository.close();
  }
});

test('A2 saveCheckpointReply(regenerate): falls back conservatively and matches fresh memoryEchoWrite', async () => {
  const { repository, workspace, actor, session } = await setupNativeSession();
  try {
    const firstReply = await workspace.message(session.id, '初次回复：灯塔亮了。', 'assistant');
    const records = await repository.list();
    const liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const prepared = await prepareContext(repository, actor, liveSession, createDefaultPreset(), records, [{ role: 'user', text: '重新讲述灯塔线索。' }]);

    const generationId = newId();
    const checkpoint: GenerationCheckpoint = {
      generationId,
      ownerId: 'test-owner',
      state: 'active',
      sessionId: session.id,
      mode: 'regenerate',
      text: '重写回复：灯塔信号灯在午夜闪烁三次，随后港湾起雾。',
      target: firstReply,
      updatedAt: new Date().toISOString(),
      memoryPlan: prepared.memoryPlan,
    };

    const counts = await captureReplySavePerfCounts(() => saveCheckpointReply(workspace, checkpoint, false));

    const afterRecords = await repository.list();
    const savedEcho = await repository.setting('memoryEcho:' + session.id);
    const freshEcho = memoryEchoWrite(afterRecords, prepared.memoryPlan, generationId);
    assert.deepEqual(savedEcho, freshEcho);
    assert.deepEqual(counts, { sourceCollections: 2, echoReused: 0 });
  } finally {
    await repository.close();
  }
});

test('A2 saveCheckpointReply(continue): falls back conservatively and matches fresh memoryEchoWrite', async () => {
  const { repository, workspace, actor, session } = await setupNativeSession();
  try {
    const partialReply = await workspace.message(session.id, '灯塔的信号灯在午夜', 'assistant', true);
    const records = await repository.list();
    const liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const prepared = await prepareContext(repository, actor, liveSession, createDefaultPreset(), records, [{ role: 'user', text: '继续灯塔线索。' }]);

    const generationId = newId();
    const checkpoint: GenerationCheckpoint = {
      generationId,
      ownerId: 'test-owner',
      state: 'active',
      sessionId: session.id,
      mode: 'continue',
      text: '闪烁了三次，我立刻记下了时间。',
      target: partialReply,
      updatedAt: new Date().toISOString(),
      memoryPlan: prepared.memoryPlan,
    };

    const counts = await captureReplySavePerfCounts(() => saveCheckpointReply(workspace, checkpoint, false));

    const afterRecords = await repository.list();
    const updatedMsg = afterRecords.find((r): r is Message => r.kind === 'message' && r.id === partialReply.id)!;
    assert.equal(updatedMsg.incomplete, false);
    assert.ok(updatedMsg.text.includes('闪烁了三次'));

    const savedEcho = await repository.setting('memoryEcho:' + session.id);
    const freshEcho = memoryEchoWrite(afterRecords, prepared.memoryPlan, generationId);
    assert.deepEqual(savedEcho, freshEcho);
    assert.deepEqual(counts, { sourceCollections: 2, echoReused: 0 });
  } finally {
    await repository.close();
  }
});

test('A2 saveCheckpointReply(auxiliaryBranchRecovery): commits auxiliary plan on existing target with conservative Echo fallback', async () => {
  const { repository, workspace, actor, session } = await setupNativeSession();
  try {
    const existingReply = await workspace.message(session.id, '旧的分支回复，待恢复辅助状态。', 'assistant');
    const records = await repository.list();
    const liveSession = records.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    const prepared = await prepareContext(repository, actor, liveSession, createDefaultPreset(), records, [{ role: 'user', text: '确认灯塔状态并恢复。' }]);

    // Construct a real auxiliary plan targeting the existing reply (branch recovery mutation)
    const auxPlan = prepared.auxiliaryPlan ?? beginAuxiliary(liveSession, records, {}, existingReply);
    auxPlan.after.sources = chainDigestSourcesFromMessages(stateTranscript(records, liveSession.id).filter(m => m.id !== existingReply.id));
    auxPlan.after.local = { ...auxPlan.after.local, lighthouseAlert: 'recovered' };

    const generationId = newId();
    const checkpoint: GenerationCheckpoint = {
      generationId,
      ownerId: 'test-owner',
      state: 'active',
      sessionId: session.id,
      mode: 'regenerate',
      text: '恢复后的分支回复：灯塔与港口守卫均已就位。',
      target: existingReply,
      auxiliaryPlan: auxPlan,
      updatedAt: new Date().toISOString(),
      memoryPlan: prepared.memoryPlan,
    };

    const counts = await captureReplySavePerfCounts(() => saveCheckpointReply(workspace, checkpoint, false));

    const afterRecords = await repository.list();
    const updatedSession = afterRecords.find((r): r is Session => r.kind === 'session' && r.id === session.id)!;
    assert.equal(updatedSession.auxiliary?.local?.lighthouseAlert, 'recovered');

    const savedEcho = await repository.setting('memoryEcho:' + session.id);
    const freshEcho = memoryEchoWrite(afterRecords, prepared.memoryPlan, generationId);
    assert.deepEqual(savedEcho, freshEcho);
    assert.deepEqual(counts, { sourceCollections: 2, echoReused: 0 });
  } finally {
    await repository.close();
  }
});
