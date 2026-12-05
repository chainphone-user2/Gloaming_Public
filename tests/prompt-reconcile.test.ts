import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {Repository} from '../src/data/repository';
import {createDefaultPreset} from '../src/services/preset';
import {
  analyzeAndReconcilePrompt,
  assembleAdjustmentsText,
  buildTemporaryPresetInjection,
  extractUserPresetSummary,
  loadPreferenceTags,
  parseReconcileResponse,
  savePreferenceTags,
} from '../src/services/prompt-reconcile';
import type {SessionTemporaryPreset} from '../src/core/prompt-reconcile';

test('preference tags load defaults and persist custom additions', async () => {
  const repo = new Repository('test-pref-tags-' + Math.random().toString(36).slice(2));
  const defaults = await loadPreferenceTags(repo);
  assert.ok(defaults.length >= 4);
  const custom = {id: 'custom-1', label: '冷幽默', instruction: '台词带一点冷幽默'};
  await savePreferenceTags(repo, [...defaults, custom]);
  const reloaded = await loadPreferenceTags(repo);
  assert.ok(reloaded.some(t => t.id === 'custom-1' && t.label === '冷幽默'));
  await repo.close();
});

test('extractUserPresetSummary skips marker blocks and preserves user prompt blocks', () => {
  const preset = createDefaultPreset();
  preset.blocks.push({
    id: 'u1',
    name: '个性化文风',
    role: 'system',
    enabled: true,
    content: '使用细腻克制的叙事语气。',
  });
  const summary = extractUserPresetSummary(preset);
  assert.ok(summary.includes('个性化文风'));
  assert.ok(summary.includes('细腻克制'));
  assert.ok(!summary.includes('聊天历史'));
});

test('parseReconcileResponse handles JSON proposals and plain text fallback', () => {
  const jsonText = '```json\n{"conflicts":[{"severity":"high","where":"基底 vs 偏好","summary":"文风打架","suggestion":"以紧凑为准"}],"adjustments":[{"title":"加快节奏","detail":"减少铺垫"},{"title":"不替用户行动","detail":"不要代写用户动作"}],"reconciledPrompt":"加快节奏，不替用户行动。"}\n```';
  const parsed = parseReconcileResponse(jsonText);
  assert.equal(parsed.conflicts.length, 1);
  assert.equal(parsed.conflicts[0].severity, 'high');
  assert.equal(parsed.adjustments.length, 2);
  assert.equal(parsed.reconciledPrompt, '加快节奏，不替用户行动。');

  const assembled = assembleAdjustmentsText([
    {...parsed.adjustments[0], accepted: false},
    {...parsed.adjustments[1], accepted: true},
  ]);
  assert.ok(assembled.includes('不要代写用户动作'));
  assert.ok(!assembled.includes('减少铺垫'));

  const fallback = parseReconcileResponse('建议缩短段落并保持对话自然。');
  assert.equal(fallback.adjustments.length, 1);
  assert.ok(fallback.reconciledPrompt.includes('缩短段落'));
});

test('buildTemporaryPresetInjection only outputs when enabled', () => {
  const temp: SessionTemporaryPreset = {
    version: 1,
    enabled: false,
    selectedPreferenceIds: [],
    customNote: '',
    conflicts: [],
    adjustments: [],
    reconciledPrompt: '保持简洁。',
    sourcePresetName: 'default',
    modelLabel: 'mock',
    updatedAt: new Date().toISOString(),
  };
  assert.equal(buildTemporaryPresetInjection(temp), '');
  const active = buildTemporaryPresetInjection({...temp, enabled: true});
  assert.ok(active.includes('本局临时调和预设'));
  assert.ok(active.includes('保持简洁。'));
});

test('analyzeAndReconcilePrompt calls writing assistant model without mutating preset', async () => {
  const repo = new Repository('test-reconcile-' + Math.random().toString(36).slice(2));
  await repo.setSetting('modelConfig', {kind: 'openai', baseUrl: 'https://example.com', model: 'gpt-test'});
  await repo.setSetting('modelKey', 'sk-test', true);
  const preset = createDefaultPreset();
  const originalSnapshot = JSON.stringify(preset);
  let capturedPrompt = '';

  const result = await analyzeAndReconcilePrompt({
    repository: repo,
    preset,
    selectedPreferences: [{id: 'p1', label: '节奏紧凑', instruction: '减少重复铺垫'}],
    customNote: '不要在结尾说教',
    previewPrompt: 'role: system\n人物：林医生',
    characterName: '林医生',
    sessionTitle: '雨夜诊所',
    generateFn: async (_cfg, _key, _sys, turns) => {
      capturedPrompt = turns[0]?.text ?? '';
      return JSON.stringify({
        conflicts: [{severity: 'medium', where: '预设 vs 意见', summary: '结尾容易说教', suggestion: '禁止升华'}],
        adjustments: [{title: '禁止说教', detail: '结尾停在具体动作或对白上，不作总结升华。'}],
        reconciledPrompt: '节奏紧凑，结尾不作总结升华。',
      });
    },
  });

  assert.equal(JSON.stringify(preset), originalSnapshot);
  assert.ok(capturedPrompt.includes('节奏紧凑'));
  assert.ok(capturedPrompt.includes('不要在结尾说教'));
  assert.ok(capturedPrompt.includes('林医生'));
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.adjustments.length, 1);
  assert.equal(result.reconciledPrompt, '节奏紧凑，结尾不作总结升华。');
  await repo.close();
});
