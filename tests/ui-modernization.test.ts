import test from 'node:test';
import assert from 'node:assert/strict';
import {
  THEME_PALETTES,
  contrastRatio,
  defaultAppearance,
  isValidTheme,
  resolveAppearanceTokens,
  suggestReadableInk,
} from '../src/theme';
import {reorderArray} from '../src/use-draggable-order';

test('theme presets satisfy WCAG AA contrast and support grayscale, sage, sand, night, custom', () => {
  for (const key of ['grayscale', 'sage', 'sand', 'night'] as const) {
    assert.equal(isValidTheme(key), true);
    const p = THEME_PALETTES[key];
    assert.ok(contrastRatio(p.surface, p.ink) >= 4.5, `${key} surface/ink contrast must be >= 4.5`);
    const tokens = resolveAppearanceTokens({...defaultAppearance, theme: key});
    assert.equal(tokens.surface, p.surface);
  }
  assert.equal(isValidTheme('custom'), true);
  assert.equal(isValidTheme('invalid'), false);
});

test('custom appearance auto-corrects low-contrast foreground to readable ink', () => {
  const darkBg = '#14191f';
  const badFg = '#1f242b';
  assert.ok(contrastRatio(darkBg, badFg) < 4.5);
  const tokens = resolveAppearanceTokens({
    theme: 'custom',
    fontSize: 16,
    backgroundColor: darkBg,
    foregroundColor: badFg,
    accentColor: '#3b526b',
  });
  assert.ok(contrastRatio(tokens.surface, tokens.ink) >= 4.5);
  assert.equal(tokens.ink, suggestReadableInk(darkBg));
});

test('reorderArray moves items cleanly for preset and worldbook drag reordering', () => {
  const initial = ['a', 'b', 'c', 'd'];
  assert.deepEqual(reorderArray(initial, 0, 2), ['b', 'c', 'a', 'd']);
  assert.deepEqual(reorderArray(initial, 3, 1), ['a', 'd', 'b', 'c']);
  assert.deepEqual(reorderArray(initial, 1, 1), ['a', 'b', 'c', 'd']);
});
