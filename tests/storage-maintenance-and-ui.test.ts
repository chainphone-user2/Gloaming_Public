import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Repository} from '../src/data/repository';
import {Workspace} from '../src/services/workspace';
import {compactRecordSources,STORAGE_COMPACTION_VERSION} from '../src/services/storage-compaction';
import {logicalIdentity} from '../src/services/state-identity';
import {blobHashFromUri,storeDataUrlAsBlob} from '../src/services/blob-store';
import {clearLocalCacheTarget,inspectLocalStorage,runLosslessLocalSlimming} from '../src/services/storage-maintenance';
import {CHAT_READING_MODE_KEY,readChatReadingMode,writeChatReadingMode} from '../src/ui-mode';
import type {Message} from '../src/core/models';

const TINY_PNG_A = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const TINY_PNG_B = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function installMemoryLocalStorage() {
  const store = new Map<string, string>();
  const mock: Storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(k: string) { return store.has(k) ? store.get(k)! : null; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    removeItem(k: string) { store.delete(k); },
    setItem(k: string, v: string) { store.set(k, String(v)); },
  };
  const prev = (globalThis as any).localStorage;
  (globalThis as any).localStorage = mock;
  return () => {
    if (prev === undefined) delete (globalThis as any).localStorage;
    else (globalThis as any).localStorage = prev;
  };
}

test('v5 compaction prunes stale nativeDeliveryReports while keeping active and candidate receipts', () => {
  assert.equal(STORAGE_COMPACTION_VERSION, 5);
  const message: Message = {
    id: 'msg-1',
    kind: 'message',
    revision: 'rev-1',
    parentRevision: null,
    updatedAt: '2026-12-01T00:00:00.000Z',
    createdAt: '2026-12-01T00:00:00.000Z',
    deletedAt: null,
    sessionId: 'sess-1',
    role: 'assistant',
    text: '当前生效版本正文',
    replyIdentity: {version: 1, candidateId: 'cand-active', variant: 1},
    replyCandidates: [
      {
        version: 1,
        identity: {version: 1, candidateId: 'cand-old', variant: 0},
        contentVersion: 'sha256:cand-old-version',
        text: '候选版本正文',
        capturedAt: '2026-12-01T00:00:00.000Z',
        availability: 'complete',
      },
    ],
    sourceData: {
      nativeDeliveryReports: [
        {mode: 'normal', status: 'delivered', contentVersion: 'sha256:dead-version-1', rawArguments: 'x'.repeat(20000)},
        {mode: 'normal', status: 'delivered', contentVersion: 'sha256:cand-old-version', rawArguments: 'old-cand-first'},
        {mode: 'normal', status: 'delivered', contentVersion: 'sha256:cand-old-version', rawArguments: 'old-cand-latest'},
        {mode: 'normal', status: 'delivered', contentVersion: 'sha256:dead-version-2', rawArguments: 'y'.repeat(20000)},
      ],
    },
  };
  const activeVersion = logicalIdentity(message).contentVersion;
  (message.sourceData as any).nativeDeliveryReports.push(
    {mode: 'normal', status: 'partial', contentVersion: activeVersion, rawArguments: 'active-first'},
    {mode: 'normal', status: 'delivered', contentVersion: activeVersion, rawArguments: 'active-latest'},
  );

  const res = compactRecordSources(message);
  assert.equal(res.changed, true);
  const kept = (res.record.sourceData as any).nativeDeliveryReports as Array<{contentVersion: string; rawArguments: string}>;
  assert.equal(kept.length, 2);
  assert.deepEqual(
    kept.map(r => [r.contentVersion, r.rawArguments]),
    [
      ['sha256:cand-old-version', 'old-cand-latest'],
      [activeVersion, 'active-latest'],
    ],
  );
  // Idempotent on second run
  assert.equal(compactRecordSources(res.record).changed, false);
});

test('runLosslessLocalSlimming reclaims orphan blobs, prunes excess changes, cleans expired leases, and keeps live data intact', async () => {
  const restoreLs = installMemoryLocalStorage();
  let clock = Date.now();
  const repo = new Repository('test-slim-' + Date.now() + '-' + Math.random(), () => clock);
  const ws = new Workspace(repo);
  try {
    const keptUri = await storeDataUrlAsBlob(repo, TINY_PNG_A);
    const orphanUri = await storeDataUrlAsBlob(repo, TINY_PNG_B);
    const keptHash = blobHashFromUri(keptUri)!;
    const orphanHash = blobHashFromUri(orphanUri)!;

    const actor = await ws.createCharacter({
      name: '角色A',
      description: '测试描述',
      personality: '',
      scenario: '',
      firstMessage: '',
      exampleDialogue: '',
      creatorNotes: '',
      tags: [],
      avatar: keptUri,
    });
    const session = await ws.startSession(actor, '会话A', '');
    for (let i = 0; i < 30; i++) {
      await ws.message(session.id, `消息 #${i}`, i % 2 === 0 ? 'user' : 'assistant');
    }

    // Seed expired and active generation leases + a conflict archive
    await repo.setSetting('activeGeneration:sess:expired', {sessionId: session.id, generationId: 'old', expires: clock - 5000});
    await repo.setSetting('activeGeneration:sess:live', {sessionId: session.id, generationId: 'live', expires: clock + 300000});
    await repo.setSetting('cloudSyncConflicts:test', [{at: new Date().toISOString(), entityId: 'e1', kind: 'message', winner: 'local'}]);

    // Freshly written orphan blob is protected by the 60s recent-write grace window
    const immediatePrune = await repo.pruneOrphanBlobs();
    assert.equal(immediatePrune.deletedBlobs, 0);
    assert.equal(immediatePrune.skippedRecentBlobs, 1);
    assert.equal(await repo.hasBlob(orphanHash), true);

    // Advance clock past the 60s grace period; active lease remains alive (300s TTL)
    clock += 120_000;

    // While a cross-tab cloud sync lease is active, even aged orphan blobs must NOT be pruned
    await repo.beginCloudSyncLease('sync-tab-a', 60_000);
    const duringSyncPrune = await repo.pruneOrphanBlobs();
    assert.equal(duringSyncPrune.deletedBlobs, 0);
    assert.equal(duringSyncPrune.skippedBecauseSyncActive, true);
    assert.equal(await repo.hasBlob(orphanHash), true);
    await repo.endCloudSyncLease('sync-tab-a');

    const beforeReport = await inspectLocalStorage(repo);
    assert.equal(beforeReport.stats.blobsCount, 2);
    assert.equal(beforeReport.stats.orphanBlobsCount, 1);
    assert.equal(beforeReport.stats.expiredLeaseCount, 1);
    assert.equal(beforeReport.stats.conflictsCount, 1);
    assert.ok(beforeReport.stats.changesCount > 25);

    const slimRes = await runLosslessLocalSlimming(repo, 20);
    assert.equal(slimRes.deletedOrphanBlobs, 1);
    assert.equal(slimRes.skippedRecentOrphanBlobs, 0);
    assert.equal(slimRes.skippedOrphanPruneDueToSync, false);
    assert.ok(slimRes.prunedChanges > 0);
    assert.equal(slimRes.deletedExpiredLeases, 1);

    // Live blob and active lease remain intact; orphan blob and expired lease are gone
    assert.equal(await repo.hasBlob(keptHash), true);
    assert.equal(await repo.hasBlob(orphanHash), false);
    assert.equal(await repo.setting('activeGeneration:sess:expired'), undefined);
    assert.ok(await repo.setting('activeGeneration:sess:live'));

    // Live records untouched
    const recordsAfter = await repo.list();
    assert.equal(recordsAfter.filter(r => r.kind === 'message' && !r.deletedAt).length, 30);

    // Clear conflicts cache explicitly
    const clearMsg = await clearLocalCacheTarget(repo, 'conflicts');
    assert.ok(clearMsg.includes('1 条同步冲突归档'));
    const afterReport = await inspectLocalStorage(repo);
    assert.equal(afterReport.stats.conflictsCount, 0);
    assert.equal(afterReport.stats.orphanBlobsCount, 0);
  } finally {
    await repo.close();
    restoreLs();
  }
});

test('chat reading/bubble mode persists via localStorage across reloads', () => {
  const restoreLs = installMemoryLocalStorage();
  try {
    assert.equal(readChatReadingMode(), false);
    writeChatReadingMode(true);
    assert.equal(localStorage.getItem(CHAT_READING_MODE_KEY), 'reading');
    assert.equal(readChatReadingMode(), true);
    writeChatReadingMode(false);
    assert.equal(localStorage.getItem(CHAT_READING_MODE_KEY), 'bubble');
    assert.equal(readChatReadingMode(), false);
  } finally {
    restoreLs();
  }
});

test('UI cleanup contracts: no duplicate entries, no leaked dev-jargon, and centralized storage entry in both modes', () => {
  const root = process.cwd();
  const settingsHub = fs.readFileSync(path.join(root, 'src/settings-hub.tsx'), 'utf8');
  const workspaceHome = fs.readFileSync(path.join(root, 'src/workspace-home.tsx'), 'utf8');
  const dataPanel = fs.readFileSync(path.join(root, 'src/data-panel.tsx'), 'utf8');
  const logPanel = fs.readFileSync(path.join(root, 'src/log-panel.tsx'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/ui-polish.css'), 'utf8');

  // SettingsHub: centralized storage entry, no duplicate quick-actions bar, no leaked shortcutsSlot copy
  assert.ok(settingsHub.includes('存储诊断与瘦身'));
  assert.ok(!settingsHub.includes('settings-quick-actions'));
  assert.ok(!settingsHub.includes('已预留快捷键配置接口'));

  // WorkspaceHome mobile: no duplicate 模型连接 in 资料库, no dev-jargon 模型与账号 / 预留账号接口, has centralized storage entry
  assert.ok(workspaceHome.includes('存储诊断与瘦身'));
  assert.ok(!workspaceHome.includes('模型与账号'));
  assert.ok(!workspaceHome.includes('预留账号接口'));
  assert.ok(!workspaceHome.includes('群聊基础模型与有限队列规划器'));

  // DataPanel: no duplicate top import bar and no unused restoreFile ref
  assert.ok(!dataPanel.includes('settings-quick-actions'));
  assert.ok(!dataPanel.includes('restoreFile'));
  assert.ok(dataPanel.includes('选择恢复文件'));

  // LogPanel: centralized storage tab and log-only action buttons gated by tab === 'logs'
  assert.ok(logPanel.includes('StorageMaintenancePanel'));
  assert.ok(logPanel.includes("tab === 'logs'"));

  // Mobile overflow guards & storage hub grid present
  assert.ok(css.includes('.storage-stats-grid'));
  assert.ok(css.includes('overflow-wrap:anywhere'));
});
