import { test } from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { Repository } from '../src/data/repository';
import { callAssistantModel, extractJsonFromModelText } from '../src/services/assistant-provider';
import { saveProfile } from '../src/services/model-profiles';
import { exportSnapshot, parseSnapshot } from '../src/services/snapshot';
import { prepareSettingsRestore } from '../src/services/settings-restore';
import { defaultBackupParts, selectBackup } from '../src/services/backup-selection';

test('callAssistantModel validates empty model/key and forces stream: false when onText is omitted', async () => {
  const rEmpty = new Repository('assistant-empty-' + crypto.randomUUID());
  try {
    await assert.rejects(
      () => callAssistantModel({ repository: rEmpty, system: 'sys', turns: [{ role: 'user', text: 'hi' }], generateFn: async () => 'ok' }),
      /尚未配置助手模型/,
    );
    await rEmpty.setSetting('modelConfig', { kind: 'openai', baseUrl: 'https://example.test/v1', model: '   ', temperature: 0.7, maxTokens: 256, contextTokens: 4096, stream: true });
    await assert.rejects(
      () => callAssistantModel({ repository: rEmpty, system: 'sys', turns: [{ role: 'user', text: 'hi' }], generateFn: async () => 'ok' }),
      /尚未配置助手模型/,
    );
  } finally {
    await rEmpty.close();
  }

  const r = new Repository('assistant-provider-' + crypto.randomUUID());
  try {
    await saveProfile(
      r,
      { id: 'p-main', name: '测试连接', config: { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'gpt-4o-mini', temperature: 0.7, maxTokens: 256, contextTokens: 4096, stream: true } },
      '',
      true,
    );
    await assert.rejects(
      () => callAssistantModel({ repository: r, system: 'sys', turns: [{ role: 'user', text: 'hi' }] }),
      /缺少本机 API Key/,
    );

    await saveProfile(
      r,
      { id: 'p-main', name: '测试连接', config: { kind: 'openai', baseUrl: 'https://example.test/v1', model: 'gpt-4o-mini', temperature: 0.7, maxTokens: 256, contextTokens: 4096, stream: true } },
      'synthetic-key',
      true,
    );
    let seenStream: boolean | undefined;
    const res = await callAssistantModel({
      repository: r,
      system: 'sys',
      turns: [{ role: 'user', text: 'hi' }],
      generateFn: async config => {
        seenStream = config.stream;
        return '{"ok":true}';
      },
    });
    assert.equal(seenStream, false);
    assert.equal(res.text, '{"ok":true}');
  } finally {
    await r.close();
  }
});

test('extractJsonFromModelText skips malformed brace slices in prose and extracts valid JSON', () => {
  const reply = '说明：占位符如 {示例失败，未闭合 且 {invalid: json}。\n\n```json\n{\n  "name": "暮间",\n  "count": 2\n}\n```';
  assert.deepEqual(extractJsonFromModelText<{ name: string; count: number }>(reply), { name: '暮间', count: 2 });

  const bareProse = '前缀 {not: valid} 后续真实对象 {"title":"旧港","entries":[{"title":"码头"}]} 尾部说明';
  assert.deepEqual(extractJsonFromModelText(bareProse), { title: '旧港', entries: [{ title: '码头' }] });
});

test('snapshot and settings-restore preserve and remap globalRoleProfiles IDs cleanly', async () => {
  const source = new Repository('snap-src-' + crypto.randomUUID());
  const target = new Repository('snap-dst-' + crypto.randomUUID());
  try {
    const p1 = { id: 'p-main', name: '主力', config: { kind: 'openai' as const, baseUrl: 'https://example.test/v1', model: 'm1', temperature: 0.7, maxTokens: 512, contextTokens: 8192 } };
    const p2 = { id: 'p-asst', name: '助手', config: { kind: 'gemini' as const, baseUrl: 'https://example.test/v1', model: 'gemini-3-pro', temperature: 0.5, maxTokens: 512, contextTokens: 8192 } };
    await source.setSetting('modelProfiles', [p1, p2]);
    await source.setSetting('activeModelProfile', p1.id);
    await source.setSetting('globalRoleProfiles', { assistantProfileId: p2.id, summaryProfileId: p1.id, arcProfileId: '' });

    const exported = await exportSnapshot(source);
    const parsed = parseSnapshot(exported);
    assert.deepEqual(parsed.settings?.globalRoleProfiles, { assistantProfileId: p2.id, summaryProfileId: p1.id });

    const mapping = { profiles: new Map<string, string>(), presets: new Map<string, string>() };
    const restored = await prepareSettingsRestore(target, parsed.settings as Record<string, unknown>, [], undefined, mapping);
    const remapped = restored.globalRoleProfiles as Record<string, string>;
    assert.equal(remapped.assistantProfileId, mapping.profiles.get(p2.id));
    assert.equal(remapped.summaryProfileId, mapping.profiles.get(p1.id));
    assert.equal(remapped.arcProfileId, undefined);
  } finally {
    await source.close();
    await target.close();
  }
});

test('selectBackup retains syncBaseline only when all defaultBackupParts are included (P1-1 pure V4 export regression)', async () => {
  const r = new Repository('sync-baseline-sel-' + crypto.randomUUID());
  try {
    const snapshot = await exportSnapshot(r);
    assert.ok(snapshot.syncBaseline);
    const v4Only = defaultBackupParts.filter(p => p !== 'writing' && p !== 'history');
    assert.equal(selectBackup(snapshot, v4Only).snapshot.syncBaseline, undefined);
    const full = selectBackup(snapshot, defaultBackupParts);
    assert.deepEqual(full.snapshot.syncBaseline, snapshot.syncBaseline);
  } finally {
    await r.close();
  }
});
