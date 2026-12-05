export type UiModePreference = 'auto' | 'lite' | 'full';
export type EffectiveUiMode = 'lite' | 'full';

export const UI_MODE_STORAGE_KEY = 'narrative-workbench.uiMode';
export const CHAT_READING_MODE_KEY = 'gloaming.chatReadingMode';

export function readChatReadingMode(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    return localStorage.getItem(CHAT_READING_MODE_KEY) === 'reading';
  } catch {
    return false;
  }
}

export function writeChatReadingMode(reading: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(CHAT_READING_MODE_KEY, reading ? 'reading' : 'bubble');
  } catch {
    // Ignore storage write errors (e.g. private browsing quota).
  }
}

export function normalizeUiModePreference(value: unknown): UiModePreference {
  if (value === 'lite' || value === 'full' || value === 'auto') return value;
  return 'auto';
}

export function resolveUiMode(preference: UiModePreference, isNarrowScreen: boolean): EffectiveUiMode {
  if (preference === 'lite') return 'lite';
  if (preference === 'full') return 'full';
  return isNarrowScreen ? 'lite' : 'full';
}

export function readUiModePreference(): UiModePreference {
  try {
    if (typeof localStorage === 'undefined') return 'auto';
    return normalizeUiModePreference(localStorage.getItem(UI_MODE_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

export function writeUiModePreference(next: UiModePreference): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(UI_MODE_STORAGE_KEY, next);
  } catch {
    // Ignore storage write errors (e.g. private browsing quota).
  }
}

export function uiModeSummary(effective: EffectiveUiMode, preference: UiModePreference): {
  title: string;
  badge: string;
  description: string;
  toggleLabel: string;
  nextPreference: Exclude<UiModePreference, 'auto'>;
} {
  if (effective === 'lite') {
    return {
      title: '轻量模式',
      badge: preference === 'auto' ? '手机默认' : '手动开启',
      description: '精简菜单与高级调参入口，只保留日常高频一键操作。',
      toggleLabel: '切回正常模式',
      nextPreference: 'full',
    };
  }
  return {
    title: '正常模式',
    badge: preference === 'auto' ? '电脑默认' : '完整功能',
    description: '显示全部专业入口（检索调参、宏与变量、人物弧光、运行日志等）。',
    toggleLabel: '切换轻量模式',
    nextPreference: 'lite',
  };
}
