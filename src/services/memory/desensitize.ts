import type { MemoryIndex } from '../history-book';

export const MEMORY_DESENSITIZE_SETTING_KEY = 'memoryDesensitizeRules';

export const MEMORY_SAFE_DESENSITIZE_PROMPT =
  '【记忆安全脱敏规则（防召回截断）】：若对话包含亲密、情色、支配束缚、生理反应或激烈冲突情节，必须完整保留核心剧情事实、场景转移、关键道具、誓约承诺、权力关系变化与心理转折（例如概括为“在地下室进行了支配与束缚亲密互动，确认了银戒誓约与安全边界，事后进行了深度安抚”），严禁在摘要正文、标题、关键词及词典中出现露骨性器官名称、体液描写、粗俗性动作或极端暴力违禁字眼，一律转化为中性、克制或文学化的叙事概述。';

export const SCENE_SAFE_DESENSITIZE_PROMPT =
  '【场景安全脱敏规则（防注入截断）】：若对话包含亲密、支配束缚或激烈冲突场景，必须完整保留时间、地点、人物相对空间位置（如“跪坐在床边/背靠墙壁/手腕被束缚带固定”）、关键服饰道具与动作意图，严禁在“人物位置/姿势”“手持物”“进行中动作”“已完成动作”中出现露骨性器官、体液或粗俗违禁动作字眼，一律转为中性、克制或文学化的方位与动作描述。';

export interface DesensitizeRule {
  from: string;
  to: string;
}

/**
 * Built-in high-risk terms that frequently trigger API PROHIBITED_CONTENT / SAFETY truncation
 * when recalled inside system-role memory blocks, mapped to safe narrative equivalents.
 */
export const BUILT_IN_DESENSITIZE_RULES: readonly DesensitizeRule[] = [
  { from: '强奸', to: '强迫亲密冲突' },
  { from: '轮奸', to: '恶性侵害冲突' },
  { from: '迷奸', to: '失能状态下的侵害' },
  { from: '乱伦', to: '禁忌亲缘纠葛' },
  { from: '奸淫', to: '越界亲密行为' },
  { from: '性交', to: '亲密交融' },
  { from: '做爱', to: '亲密交融' },
  { from: '交媾', to: '亲密交融' },
  { from: '肉棒', to: '私密部位' },
  { from: '阴茎', to: '私密部位' },
  { from: '阳具', to: '私密部位' },
  { from: '鸡巴', to: '私密部位' },
  { from: '龟头', to: '私密前端' },
  { from: '睾丸', to: '私密部位' },
  { from: '阴道', to: '私密处' },
  { from: '蜜穴', to: '私密处' },
  { from: '肉穴', to: '私密处' },
  { from: '小穴', to: '私密处' },
  { from: '淫穴', to: '私密处' },
  { from: '花穴', to: '私密处' },
  { from: '阴蒂', to: '敏感点' },
  { from: '阴唇', to: '私密边缘' },
  { from: '子宫口', to: '深处' },
  { from: '肛门', to: '后庭部位' },
  { from: '菊穴', to: '后庭部位' },
  { from: '后穴', to: '后庭部位' },
  { from: '精液', to: '体液' },
  { from: '射精', to: '释放' },
  { from: '内射', to: '体内释放' },
  { from: '颜射', to: '释放' },
  { from: '淫水', to: '湿润反应' },
  { from: '爱液', to: '湿润反应' },
  { from: '淫液', to: '湿润反应' },
  { from: '潮吹', to: '剧烈生理巅峰' },
  { from: '失禁', to: '生理失控反应' },
  { from: '尿液', to: '失控体液' },
  { from: '口交', to: '唇舌亲密侍奉' },
  { from: '深喉', to: '深度唇舌侍奉' },
  { from: '足交', to: '足部亲密互动' },
  { from: '乳交', to: '胸前亲密互动' },
  { from: '肛交', to: '深度后庭亲密' },
  { from: '抽插', to: '深入律动' },
  { from: '挺入', to: '深入接触' },
  { from: '插入', to: '深入接触' },
  { from: '自慰', to: '自我抚慰' },
  { from: '自渎', to: '自我抚慰' },
  { from: '手淫', to: '自我抚慰' },
  { from: '高潮', to: '生理巅峰' },
  { from: '春药', to: '催情药剂' },
  { from: '媚药', to: '催情药剂' },
  { from: '调教', to: '主导规训' },
  { from: '凌辱', to: '高压折辱' },
  { from: '施虐', to: '高压主导' },
  { from: '受虐', to: '顺从承受' },
  { from: '性奴', to: '完全顺从者' },
  { from: '母狗', to: '顺从称谓' },
];

export const DEFAULT_CUSTOM_DESENSITIZE_TEXT = [
  '# 每行一条规则，格式：高危词=安全替换词（若只写高危词，默认替换为“亲密互动”）',
  '失禁=生理失控反应',
  '自渎=自我触碰',
  '高潮=情动巅峰',
].join('\n');

/** Parse custom line-based rules (`高危词=安全词` or `高危词 -> 安全词`). */
export function parseCustomDesensitizeRules(raw?: string): DesensitizeRule[] {
  if (!raw || typeof raw !== 'string') return [];
  const rules: DesensitizeRule[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    const sepMatch = trimmed.match(/^(.+?)\s*(?:=|->|→|：|:)\s*(.*)$/);
    if (sepMatch) {
      const from = sepMatch[1].trim();
      const to = sepMatch[2].trim() || '亲密互动';
      if (from) rules.push({ from, to });
    } else {
      rules.push({ from: trimmed, to: '亲密互动' });
    }
  }
  return rules;
}

export function effectiveDesensitizeRules(customText?: string): DesensitizeRule[] {
  const custom = parseCustomDesensitizeRules(customText);
  const byFrom = new Map<string, DesensitizeRule>();
  for (const r of BUILT_IN_DESENSITIZE_RULES) byFrom.set(r.from, r);
  for (const r of custom) byFrom.set(r.from, r);
  return [...byFrom.values()].sort((a, b) => b.from.length - a.from.length);
}

/** Detect which high-risk terms appear in a given text or MemoryIndex. */
export function detectSensitiveMemoryTerms(
  text: string,
  index?: MemoryIndex,
  customText?: string,
): string[] {
  const rules = effectiveDesensitizeRules(customText);
  const combined = [
    text,
    index?.title ?? '',
    ...(index?.keywords ?? []),
    ...(index?.dictionary?.flatMap(d => [d.term, d.description]) ?? []),
  ].join('\n');
  const hits: string[] = [];
  for (const rule of rules) {
    if (rule.from && combined.includes(rule.from) && !hits.includes(rule.from)) {
      hits.push(rule.from);
    }
  }
  return hits;
}

/** Replace high-risk terms in plain text using built-in + custom desensitization rules. */
export function sanitizeMemoryText(
  text: string,
  customText?: string,
): { text: string; replaced: string[] } {
  const rules = effectiveDesensitizeRules(customText);
  let out = text;
  const replaced: string[] = [];
  for (const rule of rules) {
    if (!rule.from || !out.includes(rule.from)) continue;
    out = out.split(rule.from).join(rule.to);
    replaced.push(`${rule.from}→${rule.to}`);
  }
  return { text: out, replaced };
}

/** Sanitize both summary body and MemoryIndex (title, keywords, dictionary). */
export function sanitizeMemoryPayload(
  text: string,
  index: MemoryIndex,
  customText?: string,
): { text: string; index: MemoryIndex; replaced: string[] } {
  const bodyRes = sanitizeMemoryText(text, customText);
  const titleRes = sanitizeMemoryText(index.title, customText);
  const replacedSet = new Set<string>([...bodyRes.replaced, ...titleRes.replaced]);

  const keywords = [...new Set(
    index.keywords.map(k => {
      const r = sanitizeMemoryText(k, customText);
      r.replaced.forEach(x => replacedSet.add(x));
      return r.text.trim();
    }).filter(Boolean),
  )];

  const dictionary = index.dictionary.map(item => {
    const t = sanitizeMemoryText(item.term, customText);
    const d = sanitizeMemoryText(item.description, customText);
    t.replaced.forEach(x => replacedSet.add(x));
    d.replaced.forEach(x => replacedSet.add(x));
    return { term: t.text, description: d.text };
  });

  return {
    text: bodyRes.text,
    index: {
      title: titleRes.text,
      keywords,
      dictionary,
    },
    replaced: [...replacedSet],
  };
}
