import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyModularConfigToPreset,
  buildModularPreset,
  defaultModularPresetName,
  detectModelPatchId,
  isDefaultModularPresetName,
  MODULAR_BLOCK_IDS,
  parseModularConfig,
  resolveModularPresetForModel,
  STYLE_PACKS,
  validateReplyLocally,
} from '../src/core/modular-preset';
import { exportSTPreset, importSTPreset, validatePreset } from '../src/services/st-preset';
import { createDefaultPreset } from '../src/services/preset';

test('buildModularPreset produces valid base-only ST-compatible preset order', () => {
  const preset = buildModularPreset({ modelPatch: 'claude' });
  validatePreset(preset);

  const ids = preset.blocks.map(b => b.sourceIdentifier ?? b.marker ?? b.id);
  const base01Idx = ids.indexOf(MODULAR_BLOCK_IDS.base01);
  const base03Idx = ids.indexOf(MODULAR_BLOCK_IDS.base03);
  const patchIdx = ids.indexOf(MODULAR_BLOCK_IDS.modelPatch);
  const charIdx = ids.indexOf('charDescription');
  const historyIdx = ids.indexOf('chatHistory');
  const base04Idx = ids.indexOf(MODULAR_BLOCK_IDS.base04Output);
  const depth0Idx = ids.indexOf(MODULAR_BLOCK_IDS.depth0Cue);

  assert.ok(base01Idx >= 0 && base01Idx < base03Idx);
  assert.ok(base03Idx < patchIdx && patchIdx < charIdx);
  assert.ok(charIdx < historyIdx);
  assert.ok(historyIdx < base04Idx && base04Idx < depth0Idx);
  assert.ok(!ids.some(id => id.startsWith('nw_mod_style_')));

  const base04 = preset.blocks[base04Idx];
  const depth0 = preset.blocks[depth0Idx];
  assert.equal(base04.injectionPosition, 1);
  assert.equal(base04.injectionDepth, 0);
  assert.match(base04.content, /\[11月23日 · 21:40 · 旧港区三号仓\]/);
  assert.equal(depth0.injectionPosition, 1);
  assert.equal(depth0.injectionDepth, 0);
  assert.match(depth0.content, /首行输出 \[日期 · 时间 · 地点\]/);
  assert.equal(STYLE_PACKS.length, 0);
});

test('applyModularConfigToPreset preserves user custom blocks and unlocked base edits', () => {
  const preset = buildModularPreset({ baseLocked: false });
  const withCustom = {
    ...preset,
    blocks: preset.blocks.map(b =>
      b.sourceIdentifier === MODULAR_BLOCK_IDS.base01 ? { ...b, content: b.content + '\n自定义底座追加' } : b,
    ),
  };
  withCustom.blocks.splice(5, 0, {
    id: 'custom-user-block',
    name: '用户自定义条目',
    content: '保留这条自定义规则',
    enabled: true,
    role: 'system',
    injectionPosition: 0,
  });

  const switched = applyModularConfigToPreset(withCustom, {
    ...withCustom.modularConfig!,
    baseLocked: true,
    sceneHeaderEnabled: false,
  });
  validatePreset(switched);

  assert.ok(switched.blocks.some(b => b.id === 'custom-user-block' && b.content === '保留这条自定义规则'));
  const base01 = switched.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base01)!;
  assert.match(base01.content, /自定义底座追加/);
  const base04 = switched.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base04Output)!;
  assert.match(base04.content, /Prose Only/);

  const reset = applyModularConfigToPreset(switched, switched.modularConfig!, { preserveBaseEdits: false });
  const resetBase01 = reset.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base01)!;
  assert.doesNotMatch(resetBase01.content, /自定义底座追加/);
});

test('detectModelPatchId and resolveModularPresetForModel auto-match model families', () => {
  assert.equal(detectModelPatchId('claude-3-7-sonnet', 'anthropic'), 'claude');
  assert.equal(detectModelPatchId('gemini-2.5-pro', 'gemini'), 'gemini');
  assert.equal(detectModelPatchId('deepseek-reasoner', 'openai'), 'deepseek');
  assert.equal(detectModelPatchId('gpt-4.1', 'openai'), 'gpt');
  assert.equal(detectModelPatchId('llama-3.3-70b', 'local'), null);

  const preset = buildModularPreset({ modelPatch: 'auto' });
  const rawPatch = preset.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.modelPatch)!;
  assert.equal(rawPatch.enabled, false);

  const resolved = resolveModularPresetForModel(preset, 'claude-sonnet-4', 'anthropic');
  const activePatch = resolved.blocks.find(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.modelPatch)!;
  assert.equal(activePatch.enabled, true);
  assert.match(activePatch.content, /Claude 系列/);
});

test('validateReplyLocally detects missing header and consecutive question endings', () => {
  const preset = buildModularPreset({
    sceneHeaderEnabled: true,
    localValidationEnabled: true,
  });
  const cfg = preset.modularConfig!;

  const clean = validateReplyLocally(
    '[十月十四 · 亥时 · 城南茶楼]\n\n檐下滴水未歇，他搁下茶盏，指节在瓷沿微顿。',
    '[十月十四 · 戌时 · 城南茶楼]\n\n风声掠过窗棂。',
    cfg,
  );
  assert.equal(clean.length, 0);

  const issues = validateReplyLocally(
    '他转头看向你：你打算怎么办？',
    '[十月十四 · 戌时 · 城南茶楼]\n\n你当真要走吗？',
    cfg,
  );
  const codes = issues.map(i => i.code);
  assert.ok(codes.includes('missing_scene_header'));
  assert.ok(codes.includes('consecutive_question_ending'));

  const disabled = validateReplyLocally('没有场记头也没事？', '上一句也是问句？', {
    ...cfg,
    localValidationEnabled: false,
  });
  assert.equal(disabled.length, 0);

  // Bold / full-width bracket variants are accepted
  const tolerant = validateReplyLocally(
    '**[十月十四 · 亥时 · 城南茶楼]**\n\n他分寸拿捏得极准，低声道：奴才该死，白日里险些冲撞贵人。',
    undefined,
    cfg,
  );
  assert.equal(tolerant.length, 0);

  const fullWidth = validateReplyLocally(
    '【11月23日 · 21:40 · 旧港区】\n\n酒劲上头，他只冷眼看着窗外。',
    undefined,
    buildModularPreset({}).modularConfig!,
  );
  assert.equal(fullWidth.length, 0);
});

test('ST export and re-import roundtrip preserves modularConfig and normalizes legacy style packs', () => {
  const original = buildModularPreset({
    modelPatch: 'gemini',
    sceneHeaderEnabled: true,
    enabledPluginIds: [],
  });
  assert.equal(isDefaultModularPresetName(original.name), true);
  assert.equal(isDefaultModularPresetName('三段式预设 · 新古典中式'), true);
  assert.equal(isDefaultModularPresetName('我的专属权谋预设'), false);
  assert.equal(defaultModularPresetName('none'), '三段式通用预设');

  const legacyParsed = parseModularConfig({
    version: 1,
    baseLocked: false,
    sceneHeaderEnabled: true,
    modelPatch: 'claude',
    stylePackId: 'classical-intensity',
    enabledPluginIds: ['o-04-emotional-anchors'],
    localValidationEnabled: true,
  });
  assert.equal(legacyParsed?.stylePackId, 'none');
  assert.deepEqual(legacyParsed?.enabledPluginIds, []);

  const exported = exportSTPreset(original);
  // SillyTavern's openai.js drops custom relative prompts if system_prompt is true.
  for (const prompt of exported.prompts) {
    if (prompt.marker) {
      assert.equal(prompt.system_prompt, true, `marker ${prompt.identifier} should have system_prompt: true`);
    } else {
      assert.equal(prompt.system_prompt, false, `custom prompt ${prompt.identifier} must have system_prompt: false for ST`);
    }
  }
  const reimported = importSTPreset(exported, 'exported.json');
  assert.deepEqual(reimported.modularConfig, original.modularConfig);
});

test('createDefaultPreset is the base preset itself with no style packs', () => {
  const def = createDefaultPreset();
  validatePreset(def);
  assert.equal(def.modularConfig?.stylePackId, 'none');
  assert.equal(def.modularConfig?.sceneHeaderEnabled, true);
  assert.equal(def.modularConfig?.baseLocked, false);
  assert.ok(def.blocks.some(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base01));
  assert.ok(def.blocks.some(b => b.sourceIdentifier === MODULAR_BLOCK_IDS.base04Output && b.content.includes('[11月23日')));
});

test('applyModularConfigToPreset preserves legacy nw_mod_style_* blocks as user blocks without silent deletion', () => {
  const base = buildModularPreset({ modelPatch: 'gpt', sceneHeaderEnabled: true });
  const legacyStyleBlock = {
    id: 'legacy-style-id',
    sourceIdentifier: 'nw_mod_style_pack_01',
    name: '历史风格块',
    content: '保留的历史文风补充',
    enabled: true,
    role: 'system' as const,
    injectionPosition: 0 as const,
  };
  const withLegacyStyle = {
    ...base,
    blocks: [legacyStyleBlock, ...base.blocks],
  };
  const updated = applyModularConfigToPreset(withLegacyStyle, {
    ...withLegacyStyle.modularConfig!,
    modelPatch: 'claude',
    sceneHeaderEnabled: false,
  });
  validatePreset(updated);
  assert.ok(
    updated.blocks.some(b => b.sourceIdentifier === 'nw_mod_style_pack_01' && b.content === '保留的历史文风补充'),
    'Legacy nw_mod_style_* block must not be silently removed when editing base options',
  );
});
