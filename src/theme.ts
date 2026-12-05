import {getDisplayMediaUrl} from './services/blob-store';
export type ThemePreset = 'grayscale' | 'sage' | 'sand' | 'night' | 'custom';
export type ContrastMode = 'normal' | 'high' | 'soft';
export type FontChoice = 'sans' | 'serif' | 'mono';

export interface SavedColorScheme {
  id: string;
  name: string;
  theme: ThemePreset;
  contrast: ContrastMode;
  font: FontChoice;
  fontSize: number;
  backgroundColor?: string;
  foregroundColor?: string;
  accentColor?: string;
}

export interface Appearance {
  theme: ThemePreset;
  contrast?: ContrastMode;
  font?: FontChoice;
  fontSize: number;
  backgroundColor?: string;
  foregroundColor?: string;
  accentColor?: string;
  background?: string;
  savedSchemes?: SavedColorScheme[];
}

export interface ThemePalette {
  label: string;
  surface: string;
  panel: string;
  rail: string;
  railInk: string;
  ink: string;
  muted: string;
  line: string;
  accent: string;
  accentInk: string;
  accentSoft: string;
  hover: string;
}

export const THEME_PALETTES: Record<Exclude<ThemePreset, 'custom'>, ThemePalette> = {
  grayscale: {
    label: '灰阶（瑞士蓝灰）',
    surface: '#f8fafc',
    panel: '#f1f4f8',
    rail: '#252e38',
    railInk: '#e6ebf0',
    ink: '#1e252b',
    muted: '#5f6c7b',
    line: '#dde3ea',
    accent: '#252e38',
    accentInk: '#f8fafc',
    accentSoft: 'rgba(37, 46, 56, 0.09)',
    hover: '#e9eef4',
  },
  sage: {
    label: '鼠尾草灰绿',
    surface: '#f7f9f8',
    panel: '#eef2ef',
    rail: '#283630',
    railInk: '#e4ede7',
    ink: '#222d27',
    muted: '#5f6f66',
    line: '#d9e2dc',
    accent: '#2f453a',
    accentInk: '#f7f9f8',
    accentSoft: 'rgba(47, 69, 58, 0.09)',
    hover: '#e4ece6',
  },
  sand: {
    label: '中性石暖（兼容）',
    surface: '#f9f8f6',
    panel: '#f0eee9',
    rail: '#32302c',
    railInk: '#eceae4',
    ink: '#2b2925',
    muted: '#6b675e',
    line: '#e1ded6',
    accent: '#4a463f',
    accentInk: '#f9f8f6',
    accentSoft: 'rgba(74, 70, 63, 0.09)',
    hover: '#e7e4dc',
  },
  night: {
    label: '深色夜读',
    surface: '#15191e',
    panel: '#1c2229',
    rail: '#0f1317',
    railInk: '#dde4ec',
    ink: '#e5ebf1',
    muted: '#94a1b0',
    line: '#2a333d',
    accent: '#4b637d',
    accentInk: '#f5f8fb',
    accentSoft: 'rgba(136, 164, 194, 0.16)',
    hover: '#242c35',
  },
};

export const defaultAppearance: Appearance = {
  theme: 'grayscale',
  contrast: 'normal',
  font: 'sans',
  fontSize: 14,
  backgroundColor: THEME_PALETTES.grayscale.surface,
  foregroundColor: THEME_PALETTES.grayscale.ink,
  accentColor: THEME_PALETTES.grayscale.accent,
};

export function normalizeHex(hex: string | undefined, fallback: string): string {
  if (!hex) return fallback;
  const clean = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(clean)) return clean.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(clean)) {
    return (
      '#' +
      clean[1] + clean[1] +
      clean[2] + clean[2] +
      clean[3] + clean[3]
    ).toLowerCase();
  }
  return fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const n = normalizeHex(hex, '#000000');
  return [
    parseInt(n.slice(1, 3), 16),
    parseInt(n.slice(3, 5), 16),
    parseInt(n.slice(5, 7), 16),
  ];
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function mixHex(hex1: string, hex2: string, weight2: number): string {
  const [r1, g1, b1] = hexToRgb(hex1);
  const [r2, g2, b2] = hexToRgb(hex2);
  const w = Math.max(0, Math.min(1, weight2));
  const r = Math.round(r1 * (1 - w) + r2 * w);
  const g = Math.round(g1 * (1 - w) + g2 * w);
  const b = Math.round(b1 * (1 - w) + b2 * w);
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function suggestReadableInk(bgHex: string): string {
  const lum = relativeLuminance(bgHex);
  return lum > 0.35 ? '#1b2228' : '#e6ebf0';
}

export function isValidTheme(theme: unknown): theme is ThemePreset {
  return typeof theme === 'string' && ['grayscale', 'sage', 'sand', 'night', 'custom'].includes(theme);
}

export function resolveAppearanceTokens(appearance: Appearance) {
  const baseKey: Exclude<ThemePreset, 'custom'> =
    appearance.theme === 'custom' || !isValidTheme(appearance.theme) ? 'grayscale' : appearance.theme;
  const base = THEME_PALETTES[baseKey];
  const isCustom = appearance.theme === 'custom';

  const surface = isCustom ? normalizeHex(appearance.backgroundColor, base.surface) : base.surface;
  const rawInk = isCustom ? normalizeHex(appearance.foregroundColor, suggestReadableInk(surface)) : base.ink;
  const contrast: ContrastMode = appearance.contrast ?? 'normal';
  const dark = relativeLuminance(surface) < 0.25;
  const contrastInk = contrast==='high' ? (dark?'#ffffff':'#101820') : contrast==='soft' ? mixHex(rawInk,surface,0.12) : rawInk;
  const ink = contrastRatio(surface, contrastInk) >= 4.5 ? contrastInk : suggestReadableInk(surface);
  const accent = isCustom ? normalizeHex(appearance.accentColor, base.accent) : base.accent;
  const accentInk = contrastRatio(accent, '#ffffff') >= 4.5 ? '#f8fafc' : '#182026';

  const isDark = relativeLuminance(surface) < 0.25;
  const lineWeight = contrast === 'high' ? 0.22 : contrast === 'soft' ? 0.08 : 0.14;
  const panelWeight = contrast==='high' ? 0.13 : contrast==='soft' ? 0.025 : isDark ? 0.08 : 0.05;

  const panel = isCustom || contrast!=='normal' ? mixHex(surface, isDark ? '#ffffff' : '#1e293b', panelWeight) : base.panel;
  const line = isCustom ? mixHex(surface, ink, lineWeight) : contrast === 'high' ? mixHex(base.surface, ink, 0.40) : contrast==='soft' ? mixHex(base.surface, ink,0.08) : base.line;
  const muted = contrast === 'high' ? mixHex(ink, surface, 0.25) : contrast === 'soft' ? mixHex(ink, surface, 0.45) : isCustom ? mixHex(ink, surface, 0.36) : base.muted;
  const hover = isCustom ? mixHex(panel, ink, 0.06) : base.hover;
  const rail = isCustom ? (isDark ? mixHex(surface, '#000000', 0.35) : mixHex(accent, '#0f172a', 0.25)) : base.rail;
  const railInk = contrastRatio(rail, '#eef2f6') >= 4.5 ? '#eef2f6' : '#151b22';

  const fontStack =
    appearance.font === 'serif'
      ? '"Songti SC", "Source Han Serif SC", "Noto Serif CJK SC", Georgia, serif'
      : appearance.font === 'mono'
        ? '"JetBrains Mono", "Cascadia Mono", ui-monospace, SFMono-Regular, monospace'
        : '-apple-system, BlinkMacSystemFont, "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif';

  return {
    surface,
    panel,
    rail,
    railInk,
    ink,
    muted,
    line,
    accent,
    accentInk,
    hover,
    fontStack,
    contrast,
    isDark,
  };
}

export function applyAppearanceToRoot(appearance: Appearance): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const tokens = resolveAppearanceTokens(appearance);
  const dataTheme = appearance.theme === 'custom' ? (tokens.isDark ? 'night' : 'grayscale') : appearance.theme;
  root.dataset.theme = dataTheme;
  root.dataset.contrast = tokens.contrast;
  root.style.setProperty('--surface', tokens.surface);
  root.style.setProperty('--panel', tokens.panel);
  root.style.setProperty('--rail', tokens.rail);
  root.style.setProperty('--rail-ink', tokens.railInk);
  root.style.setProperty('--ink', tokens.ink);
  root.style.setProperty('--muted', tokens.muted);
  root.style.setProperty('--line', tokens.line);
  root.style.setProperty('--border', tokens.line);
  root.style.setProperty('--accent', tokens.accent);
  root.style.setProperty('--accent-ink', tokens.accentInk);
  root.style.setProperty('--hover', tokens.hover);
  root.style.setProperty('--ui-font', tokens.fontStack);
  const size=Math.max(13,Math.min(24,Number(appearance.fontSize)||14));
  root.style.setProperty('--ui-size', '13px');
  root.style.setProperty('--control-font', '13px');
  root.style.setProperty('--message-size', `${size}px`);
  const resolvedBg = getDisplayMediaUrl(appearance.background);
  root.style.setProperty('--workbench-background', resolvedBg ? `url(${JSON.stringify(resolvedBg)})` : 'none');
}
