import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { Repository } from '../src/data/repository';
import { Workspace } from '../src/services/workspace';
import { stamp, type WorldBook, type WorldEntry } from '../src/core/models';
import { parseWorld } from '../src/services/world';
import { exportWorldBookJson, transferWorldEntry, updateWorldBookBinding } from '../src/services/world-books';

test('transferWorldEntry supports atomic move and copy across books with session scoping and guards', async () => {
  const r = new Repository('world-books-' + crypto.randomUUID());
  try {
    const w = new Workspace(r);
    const actor = await w.character('书库角色', '');
    const session = await w.session(actor.id, '会话书库', '');

    const bookA: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '手册书A', binding: 'manual', enabled: true };
    const bookSession: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '会话书B', binding: 'session', targetId: session.id, enabled: true };
    const historyBook: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '只读历史书', binding: 'session', targetId: session.id, historyForSessionId: session.id, enabled: true };
    const entry1: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: bookA.id,
      title: '钟楼',
      content: '旧城钟楼整点报时。',
      category: 'setting',
      enabled: true,
      mode: 'keyword',
      keywords: ['钟楼'],
      secondaryKeywords: ['整点'],
      selectiveLogic: 0,
      scanDepth: 4,
      group: '地标',
      placement: 'depth',
      depth: 2,
      depthRole: 'system',
      priority: 15,
      simpleRulesConfirmed: true,
      retrievalKeywords: ['钟楼', '报时'],
      sourceData: { use_regex: true, extensions: { depth: 99 } },
    };
    const historyEntry: WorldEntry = {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: historyBook.id,
      sessionId: session.id,
      title: '历史归档条目',
      content: '只读历史内容',
      category: 'memory',
      enabled: true,
      mode: 'semantic',
      keywords: [],
    };
    await r.putMany([bookA, bookSession, historyBook, entry1, historyEntry]);

    // Copy to session-scoped book clones entry, preserves hidden compatibility fields, and binds sessionId cleanly
    const copied = await transferWorldEntry(r, entry1.id, bookSession.id, 'copy');
    assert.notEqual(copied.id, entry1.id);
    assert.equal(copied.bookId, bookSession.id);
    assert.equal(copied.sessionId, session.id);
    assert.equal(copied.title, '钟楼');
    assert.deepEqual(copied.keywords, ['钟楼']);
    assert.deepEqual(copied.secondaryKeywords, ['整点']);
    assert.equal(copied.placement, 'depth');
    assert.equal(copied.depth, 2);
    assert.equal(copied.simpleRulesConfirmed, true);
    assert.deepEqual(copied.retrievalKeywords, ['钟楼', '报时']);
    assert.equal((copied.sourceData as any).use_regex, true);

    // updateWorldBookBinding from session -> manual clears entry.sessionId atomically
    const rebound = await updateWorldBookBinding(r, bookSession.id, 'manual');
    assert.equal(rebound.binding, 'manual');
    assert.equal(rebound.targetId, undefined);
    const syncedCopied = (await r.list()).find((x): x is WorldEntry => x.kind === 'worldEntry' && x.id === copied.id)!;
    assert.equal(syncedCopied.sessionId, undefined);

    // Move copied entry back to session-scoped vs manual book
    await updateWorldBookBinding(r, bookSession.id, 'session', session.id);
    const movedToSession = await transferWorldEntry(r, copied.id, bookSession.id, 'copy');
    const moved = await transferWorldEntry(r, movedToSession.id, bookA.id, 'move');
    assert.equal(moved.id, movedToSession.id);
    assert.equal(moved.bookId, bookA.id);
    assert.equal(moved.sessionId, undefined);

    // P1-1: readonly history book allows copy OUT but forbids move OUT and any write IN or binding change
    const copiedFromHistory = await transferWorldEntry(r, historyEntry.id, bookA.id, 'copy');
    assert.equal(copiedFromHistory.bookId, bookA.id);
    assert.equal(copiedFromHistory.title, '历史归档条目');
    await assert.rejects(() => transferWorldEntry(r, historyEntry.id, bookA.id, 'move'), /只读系统书，不允许移出/);
    await assert.rejects(() => updateWorldBookBinding(r, historyBook.id, 'manual'), /只读系统书，不允许修改绑定/);

    // Guards: same-book move, readonly history book, missing target book, deleted entry
    await assert.rejects(() => transferWorldEntry(r, entry1.id, bookA.id, 'move'), /已位于目标世界书中/);
    await assert.rejects(() => transferWorldEntry(r, entry1.id, historyBook.id, 'copy'), /只读系统书/);
    await assert.rejects(() => transferWorldEntry(r, entry1.id, 'missing-book', 'copy'), /不存在/);

    await r.put({ ...moved, deletedAt: new Date().toISOString() });
    await assert.rejects(() => transferWorldEntry(r, moved.id, bookSession.id, 'copy'), /已不存在/);
  } finally {
    await r.close();
  }
});

test('exportWorldBookJson serializes ST WorldBook entries with sourceData merge, semantic vectorized flag, and roundtrips cleanly via parseWorld', () => {
  const book: WorldBook = { ...stamp('worldBook'), kind: 'worldBook', title: '旧城设定集', binding: 'manual', enabled: true };
  const entries: WorldEntry[] = [
    {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '青石桥',
      content: '桥头茶馆营业到深夜。',
      category: 'setting',
      enabled: true,
      mode: 'keyword',
      keywords: ['青石桥', '茶馆'],
      placement: 'before',
      priority: 20,
      sourceData: { probability: 80, extensions: { position: 4, depth: 9 } },
    },
    {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '固定口癖',
      content: '紧张时会推眼镜。',
      category: 'setting',
      enabled: false,
      mode: 'always',
      keywords: [],
      placement: 'depth',
      depth: 3,
      depthRole: 'assistant',
      priority: 5,
    },
    {
      ...stamp('worldEntry'),
      kind: 'worldEntry',
      bookId: book.id,
      title: '语义片段',
      content: '雨夜路灯光晕。',
      category: 'setting',
      enabled: true,
      mode: 'semantic',
      keywords: [],
      placement: 'before',
      priority: 1,
    },
  ];
  const exported = exportWorldBookJson(book, entries) as any;
  assert.equal(exported.name, '旧城设定集');
  assert.equal(exported.entries['0'].probability, 80);
  assert.equal(exported.entries['0'].extensions.position, 0);
  assert.equal(exported.entries['2'].vectorized, true);
  const reparsed = parseWorld(exported);
  assert.equal(reparsed.length, 3);
  assert.equal(reparsed[0].title, '青石桥');
  assert.deepEqual(reparsed[0].keywords, ['青石桥', '茶馆']);
  assert.equal(reparsed[1].title, '固定口癖');
  assert.equal(reparsed[1].enabled, false);
  assert.equal(reparsed[1].mode, 'always');
  assert.equal(reparsed[1].placement, 'depth');
  assert.equal(reparsed[1].depth, 3);
  assert.equal(reparsed[1].depthRole, 'assistant');
  assert.ok(reparsed[2].importWarning?.includes('向量触发'));

  // P2-1 carry-over: sourceData.enabled === false must NOT bounce back when entry.enabled is true
  const reEnabledEntry: WorldEntry = {
    ...stamp('worldEntry'),
    kind: 'worldEntry',
    bookId: book.id,
    title: '重启用条目',
    content: '原导出包里为停用状态，现在界面重新开启。',
    category: 'setting',
    enabled: true,
    mode: 'always',
    keywords: [],
    placement: 'before',
    priority: 10,
    sourceData: { enabled: false },
  };
  const reExported = exportWorldBookJson(book, [reEnabledEntry]) as any;
  assert.equal(reExported.entries['0'].disable, false);
  assert.equal('enabled' in reExported.entries['0'], false);
  assert.equal(parseWorld(reExported)[0].enabled, true);
});
