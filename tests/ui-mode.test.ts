import test from 'node:test';
import assert from 'node:assert/strict';
import {
  UI_MODE_STORAGE_KEY,
  normalizeUiModePreference,
  readUiModePreference,
  resolveUiMode,
  uiModeSummary,
  writeUiModePreference,
} from '../src/ui-mode';

test('mobile viewport defaults to lite mode and desktop defaults to full mode under auto', () => {
  assert.equal(resolveUiMode('auto', true), 'lite');
  assert.equal(resolveUiMode('auto', false), 'full');
  assert.equal(resolveUiMode('full', true), 'full');
  assert.equal(resolveUiMode('lite', false), 'lite');
});

test('normalizeUiModePreference falls back to auto on unknown input', () => {
  assert.equal(normalizeUiModePreference('lite'), 'lite');
  assert.equal(normalizeUiModePreference('full'), 'full');
  assert.equal(normalizeUiModePreference('auto'), 'auto');
  assert.equal(normalizeUiModePreference('unexpected'), 'auto');
  assert.equal(normalizeUiModePreference(null), 'auto');
});

test('read/write UI mode preference persists via localStorage', () => {
  const store = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  };
  try {
    assert.equal(readUiModePreference(), 'auto');
    writeUiModePreference('full');
    assert.equal(store.get(UI_MODE_STORAGE_KEY), 'full');
    assert.equal(readUiModePreference(), 'full');
    writeUiModePreference('lite');
    assert.equal(readUiModePreference(), 'lite');
  } finally {
    delete (globalThis as any).localStorage;
  }
});

test('uiModeSummary provides correct toggle target and device-default badge', () => {
  const mobileAuto = uiModeSummary('lite', 'auto');
  assert.equal(mobileAuto.badge, '手机默认');
  assert.equal(mobileAuto.nextPreference, 'full');
  assert.equal(mobileAuto.toggleLabel, '切回正常模式');

  const mobileFull = uiModeSummary('full', 'full');
  assert.equal(mobileFull.badge, '完整功能');
  assert.equal(mobileFull.nextPreference, 'lite');
  assert.equal(mobileFull.toggleLabel, '切换轻量模式');
});
