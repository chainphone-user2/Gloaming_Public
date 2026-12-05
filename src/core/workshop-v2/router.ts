import type { CardDraft } from '../../services/character-card';
import { extractNameHintFromDraft } from '../workshop';
import type {
  BlueprintArchetypeSummary,
  ContentRating,
  WorkshopRouteDecision,
} from './types';

function extractEmbeddedLoreFromCard(card: CardDraft): string {
  const source = card.sourceData;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return '';
  const root = source as Record<string, unknown>;
  const data = root.data && typeof root.data === 'object' && !Array.isArray(root.data)
    ? (root.data as Record<string, unknown>)
    : root;
  const book = data.character_book && typeof data.character_book === 'object' && !Array.isArray(data.character_book)
    ? (data.character_book as Record<string, unknown>)
    : undefined;
  if (!book) return '';
  const rawEntries = Array.isArray(book.entries)
    ? book.entries
    : (book.entries && typeof book.entries === 'object' ? Object.values(book.entries as Record<string, unknown>) : []);
  const lines: string[] = [];
  for (const item of rawEntries) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (entry.enabled === false) continue;
    const content = typeof entry.content === 'string' ? entry.content.trim() : '';
    if (!content) continue;
    const title = typeof entry.comment === 'string' && entry.comment.trim()
      ? entry.comment.trim()
      : (typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : '世界观条目');
    const keys = Array.isArray(entry.keys)
      ? entry.keys.filter((k): k is string => typeof k === 'string' && k.trim().length > 0)
      : [];
    lines.push(`- **${title}**${keys.length ? `（触发词：${keys.join('、')}）` : ''}\n  ${content}`);
  }
  return lines.join('\n');
}

/**
 * SPEC 6.1：将外部 ST PNG/JSON 角色卡抽取拼接为干净的 Markdown 文本，同时独立保真 firstMessage。
 */
export function formatStCardForArchitect(card: CardDraft): {
  rawCharacterData: string;
  rawFirstMes: string;
} {
  const sections: string[] = [];
  sections.push(`# 角色名称\n${card.name.trim()}`);
  if (card.tags.length > 0) {
    sections.push(`# 标签\n${card.tags.join('、')}`);
  }
  if (card.description.trim()) {
    sections.push(`# 核心设定（description）\n${card.description.trim()}`);
  }
  if (card.personality.trim()) {
    sections.push(`# 性格特征（personality）\n${card.personality.trim()}`);
  }
  if (card.scenario.trim()) {
    sections.push(`# 初始场景（scenario）\n${card.scenario.trim()}`);
  }
  if (card.exampleDialogue.trim()) {
    sections.push(`# 原始对话示例（mes_example）\n${card.exampleDialogue.trim()}`);
  }
  if (card.creatorNotes.trim()) {
    sections.push(`# 作者补充说明（creator_notes）\n${card.creatorNotes.trim()}`);
  }
  const loreText = extractEmbeddedLoreFromCard(card);
  if (loreText) {
    sections.push(`# 内嵌世界书（character_book）\n${loreText}`);
  }
  return {
    rawCharacterData: sections.join('\n\n'),
    rawFirstMes: card.firstMessage.trim(),
  };
}

/** 检测输入文本是否已经包含结构化字段（避免完整模板被误送入 C0 扩写） */
export function hasStructuredCardFields(rawText: string): boolean {
  const text = rawText.trim();
  if (!text) return false;
  if (/(?:^|\n)\s*(?:first_mes|character_book|mes_example|开场白|推荐开篇场景|对话示例|世界书)\s*[-：:]/im.test(text)) {
    return true;
  }
  const headingMatches = text.match(/(?:^|\n)\s*#{1,3}\s+\S+/g);
  if (headingMatches && headingMatches.length >= 3) return true;
  const filledTemplateLines = text
    .split(/\r?\n/)
    .filter(line => /^[\s#>*\-•]*[^-：:\n]{2,14}\s*[-：:]\s*\S{4,}/.test(line));
  return filledTemplateLines.length >= 4;
}

/**
 * SPEC 3.0.1 输入智能分流规则（Router）：
 * - ST 导入卡：直接走 C1，并独立保真 first_mes；
 * - 显式点击“灵感/简短设定捏卡”或纯文本 < 500 字且不含结构化字段：走 C0；
 * - 其余 >= 500 字完整设定或结构化设定：直通 C1。
 */
export function routeWorkshopInput(input: {
  rawText: string;
  forceSeedExpand?: boolean;
  cardDraft?: CardDraft;
  rawFirstMes?: string;
}): WorkshopRouteDecision {
  if (input.cardDraft) {
    const formatted = formatStCardForArchitect(input.cardDraft);
    return {
      stage: 'c1',
      reason: '检测到外部导入角色卡（ST PNG/JSON），跳过扩写并直接进入题材解构与合规蓝图（完整保留原开场白）。',
      rawCharacterData: formatted.rawCharacterData,
      rawFirstMes: input.rawFirstMes?.trim() || formatted.rawFirstMes,
      sourceKind: 'st_card',
      characterNameHint: input.cardDraft.name.trim(),
    };
  }

  const trimmed = input.rawText.trim();
  const structured = hasStructuredCardFields(trimmed);
  const nameHint = extractNameHintFromDraft(trimmed);
  const firstMes = input.rawFirstMes?.trim() ?? '';

  if (input.forceSeedExpand) {
    return {
      stage: 'c0',
      reason: '已启用「灵感/简短设定扩写」，将先生成完整人设与电影感开场白供你确认。',
      rawCharacterData: trimmed,
      rawFirstMes: firstMes,
      sourceKind: 'seed',
      characterNameHint: nameHint,
    };
  }

  if (trimmed.length < 500 && !structured) {
    return {
      stage: 'c0',
      reason: `当前纯文本 ${trimmed.length} 字（< 500 字且无结构化字段），自动分流至 Stage 0 灵感扩写并交由你审阅确认。`,
      rawCharacterData: trimmed,
      rawFirstMes: firstMes,
      sourceKind: 'seed',
      characterNameHint: nameHint,
    };
  }

  return {
    stage: 'c1',
    reason: structured
      ? '检测到结构化角色设定，跳过 Stage 0 直接进入 Stage 1 题材画像与脱敏蓝图。'
      : `当前设定共 ${trimmed.length} 字（≥ 500 字），跳过 Stage 0 直接进入 Stage 1 题材画像与脱敏蓝图。`,
    rawCharacterData: trimmed,
    rawFirstMes: firstMes,
    sourceKind: 'full_text',
    characterNameHint: nameHint,
  };
}

const VALID_RATINGS = new Set<ContentRating>(['SFW_DAILY', 'ROMANCE', 'ACTION_DARK', 'MATURE_INTIMATE']);

/** 从 C1 Markdown 蓝图中提取题材画像摘要，用于在确认卡点渲染可视化徽章 */
export function parseBlueprintArchetypeSummary(blueprint: string): BlueprintArchetypeSummary {
  const genreMatch = blueprint.match(/(?:genre|题材类型?)\s*["`'*]*\s*[:：]\s*["`*]*([^\n"`*,，;；]+)/i);
  const ratingMatch = blueprint.match(/\b(SFW_DAILY|ROMANCE|ACTION_DARK|MATURE_INTIMATE)\b/);
  const intimacyMatch = blueprint.match(/enableIntimacyModule["`*]*\s*[:：]\s*(true|false)/i);
  const darkMatch = blueprint.match(/enableDarkOrCrisisArc["`*]*\s*[:：]\s*(true|false)/i);
  const ageProgMatch = blueprint.match(/supportsAgeProgression["`*]*\s*[:：]\s*(true|false)/i);
  const overlayMatches = [...blueprint.matchAll(/\b(overlay_[a-z0-9_]+)\b/g)].map(m => m[1]);

  const rating = ratingMatch?.[1] && VALID_RATINGS.has(ratingMatch[1] as ContentRating)
    ? (ratingMatch[1] as ContentRating)
    : undefined;

  return {
    ...(genreMatch?.[1]?.trim() ? { genre: genreMatch[1].trim() } : {}),
    ...(rating ? { rating } : {}),
    ...(intimacyMatch?.[1] ? { enableIntimacyModule: intimacyMatch[1].toLowerCase() === 'true' } : {}),
    ...(darkMatch?.[1] ? { enableDarkOrCrisisArc: darkMatch[1].toLowerCase() === 'true' } : {}),
    ...(ageProgMatch?.[1] ? { supportsAgeProgression: ageProgMatch[1].toLowerCase() === 'true' } : {}),
    primaryOverlayTypes: [...new Set(overlayMatches)],
  };
}
