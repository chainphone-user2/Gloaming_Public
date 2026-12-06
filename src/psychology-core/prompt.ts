import { normalizeMaxDelta, resolveAdultStageGate, selectActiveStressRules } from './engine';
import type { CompiledPrompt, CoreConfig, CoreState } from './types';

function formatDeltaHint(maxDelta: CoreConfig['fields'][number]['maxDelta']): string {
  const bounds = normalizeMaxDelta(maxDelta);
  if (!bounds) return '单轮最多变化±10';
  return bounds.up === bounds.down
    ? `单轮最多变化±${bounds.up}`
    : `单轮上限 +${bounds.up}/-${bounds.down}`;
}

/**
 * Compile 3-slot psychology prompt + transparent preview diagnostics:
 * - Slot 1 (`staticSystem`): Static psychological profile + fixed <CharacterState> output contract (100% Prefix Cache safe at top system).
 * - Slot 2 (`subtextNote`): Previous-turn subtext note (@Depth 1, before latest user turn; expires after 1 turn).
 * - Slot 3 (`dynamicTail`): Active rules (mutual-exclusion + Top-N), compact current values/flags, and short <CharacterState> reminder (@Depth 0).
 * - `system`: Backwards-compatible concatenation of `staticSystem` + `dynamicTail`.
 */
export function compilePrompt(state: CoreState, config: CoreConfig): CompiledPrompt {
  if (!config.enabled) {
    return {
      system: '',
      staticSystem: '',
      subtextNote: '',
      dynamicTail: '',
      suppressedRules: {},
      activeOverlayIds: [],
      report: ['人物属性引擎：未启用'],
    };
  }

  const activeFields = config.fields.filter(f => f.group !== 'intimacy' || state.intimacyActive);
  const residentFields = activeFields.filter(f => !f.transient);
  const transientFields = activeFields.filter(f => f.transient);
  const configuredFlags = config.flags ?? [];

  const staticLines: string[] = [];
  const dynamicLines: string[] = [];
  const report: string[] = [];

  const modeLabel = config.mode === 'immersive' ? '沉浸模式（全自动）' : config.mode === 'custom' ? '自定义模式' : '普通模式（半自动+审核）';
  report.push(`人物属性引擎：已启用 · ${modeLabel} · 角色「${config.characterName}」→ 对象「${config.targetName}」`);

  // Slot 1: Static psychological profile + immutable output contract (cache-stable at top system)
  const staticParts: string[] = [];
  if (config.profile.coreWound.trim()) staticParts.push(`- 核心创伤：${config.profile.coreWound.trim()}`);
  if (config.profile.coreFear.trim()) staticParts.push(`- 核心恐惧：${config.profile.coreFear.trim()}`);
  if (config.profile.hardLimits.trim()) staticParts.push(`- 硬边界（绝对不可违背）：${config.profile.hardLimits.trim()}`);
  if (config.profile.preferences.trim()) staticParts.push(`- 亲密与互动偏好：${config.profile.preferences.trim()}`);

  if (staticParts.length) {
    staticLines.push(`【人物静态心理底档（${config.characterName}，只读参考，禁止在更新块中改写）】`);
    staticLines.push(...staticParts);
  }

  const schemaHints = activeFields
    .filter(f => f.policy !== 'frozen')
    .map(f => {
      const details: string[] = [];
      if (f.kind === 'number') details.push(`${f.min ?? 0}~${f.max ?? 100}，${formatDeltaHint(f.maxDelta)}`);
      if (f.description) details.push(f.description);
      if (f.tag) details.push(`如需变更关系定性可附 "${f.key}_tag": "简短标签"`);
      return details.length > 0 ? `"${f.key}": ${f.label}（${details.join('；')}）` : `"${f.key}": ${f.label}`;
    });

  const adultGate = resolveAdultStageGate(config, state.flags);
  const adultGateLocked = adultGate.hasGate && !adultGate.isAdult;
  const editableFlags = configuredFlags.filter(f => f.policy !== 'frozen');
  const hasSleepingIntimacy = !adultGateLocked && !state.intimacyActive && config.fields.some(f => f.group === 'intimacy');
  const flagExample = editableFlags.length ? ',"flagUpdates":{}' : '';
  staticLines.push(`【人物心理状态输出契约（${config.characterName}，固定规则，仅在文末输出本轮变化字段）】`);
  staticLines.push('回复末尾请在独立标签内输出本轮状态变化（只输出实际发生变化的字段；无变化可省略）：');
  staticLines.push(
    '<CharacterState>{"emotion":"...","sanity":72,"subtext":"本轮一句话潜台词","reason":"简短原文依据"' +
    (hasSleepingIntimacy ? ',"intimacyHint":false' : '') +
    flagExample +
    '}</CharacterState>',
  );
  staticLines.push('可用字段说明：' + schemaHints.join('；'));
  if (editableFlags.length) {
    const flagHints = editableFlags.map(f => `"${f.key}"(${f.label}${f.triggerHint ? '：' + f.triggerHint : ''})`);
    staticLines.push('可选关键标记（仅在对话中发生确凿事实时于 flagUpdates 中更新，严禁虚报）：' + flagHints.join('；'));
  }
  if (hasSleepingIntimacy) {
    staticLines.push('当本轮剧情明确进入亲密/情欲互动时，请在标签内设置 "intimacyHint": true，否则省略或设为 false。');
  }
  if (transientFields.length) {
    staticLines.push('注意：subtext 仅为本轮瞬时潜台词，下一轮剧情推进后必须自然更新或放下，禁止复读上一轮意图。');
  }
  report.push(
    staticParts.length
      ? `静态底档与输出契约：已注入顶部系统区（含 ${staticParts.length} 项底档，不破坏前缀缓存）`
      : '输出契约：已注入顶部系统区（不破坏前缀缓存）',
  );

  // Slot 3: Dynamic tail (@Depth 0) — active rules, compact current values/flags, and short reminder
  dynamicLines.push(`【人物动态心理状态（${config.characterName}，仅作用于本会话）】`);

  const { selected: activeRuleObjs, suppressedBy } = selectActiveStressRules(
    config.rules,
    state.activeRules,
    config.maxActiveDirectives ?? 4,
  );
  if (activeRuleObjs.length) {
    dynamicLines.push('【当前已触发的应激/行为指令（高优先级执行）】');
    for (const r of activeRuleObjs) {
      dynamicLines.push(`- [${r.label}] ${r.instruction.trim()}`);
    }
    const suppressedCount = Object.keys(suppressedBy).length;
    report.push(
      `已激活应激规则：${activeRuleObjs.map(r => r.label).join('、')}` +
      (suppressedCount > 0 ? `（互斥压制 ${suppressedCount} 条）` : ''),
    );
  } else {
    report.push('已激活应激规则：无（0 Token 占用）');
  }

  dynamicLines.push(`当前状态（面向对象：${config.targetName}）：`);
  for (const field of residentFields) {
    const val = state.values[field.key] ?? field.default;
    if (field.tag) {
      const tag = state.tags[field.key] ?? field.tag.default;
      dynamicLines.push(`- ${field.label}(${field.key}): ${val} [${tag}]`);
    } else {
      dynamicLines.push(`- ${field.label}(${field.key}): ${val}`);
    }
  }
  if (configuredFlags.length) {
    const flagSummary = configuredFlags.map(f => `${f.label}(${f.key})=${Boolean(state.flags?.[f.key] ?? f.default) ? 'true' : 'false'}`);
    dynamicLines.push('当前关键标记（flags）：' + flagSummary.join('；'));
    report.push(`关键标记（${configuredFlags.length}项）：${configuredFlags.filter(f => Boolean(state.flags?.[f.key] ?? f.default)).map(f => f.label).join('、') || '暂无激活'}`);
  }
  if (adultGateLocked) {
    dynamicLines.push(
      '【当前阶段叙事边界（戏内自然收束 · 严禁出戏拒写）】当前剧情处于尚未满足「身心双重成年」的时间线或阶段。严禁跳出戏外生硬拒写，也不得描写任何未成年越界或含身体性暗示的亲密内容；若交互向亲密越界方向推进，请完全贴合人物性格，以自然、体面且具戏剧张力的戏内理由克制收手并顺滑转场（如约定“时候未到/等真正长大或回到属于我们的那一年”、恪守礼法分寸、珍重克制、以端茶/整理衣襟/错开视线或外界事务打断来自然拉回距离）。仅当剧情明确成长或切换回身心均已成年的时间线后，方可在 flagUpdates 中提议开启成年标记。',
    );
  }
  report.push(`当前注入常驻/活跃字段（${residentFields.length}项）：${residentFields.map(f => f.label).join('、')}`);
  report.push(
    `亲密扩展模块：${
      adultGateLocked
        ? '阶段门控锁定中（戏内克制收束 · 0 Token 亲密占用）'
        : state.intimacyActive
          ? `已激活（低唤起连续 ${state.intimacyLowStreak}/${config.intimacySleepTurns} 轮）`
          : '休眠中（0 Token 占用）'
    }`,
  );

  dynamicLines.push('请在回复最末尾独立输出 <CharacterState>{...}</CharacterState>（仅填本轮变化字段；字段定义见顶部输出契约）。');

  // Slot 2: One-turn fresh subtext note (@Depth 1, before latest user turn)
  let subtextNote = '';
  if (state.subtext && state.subtext.text.trim() && state.subtext.turn === state.turn) {
    subtextNote = `[上一轮瞬时潜台词（仅作短期参考，本轮剧情推进后自然刷新）] ${state.subtext.text.trim()}`;
    report.push(`本轮潜台词保鲜：携带第 ${state.subtext.turn} 轮潜台词（注入 @Depth 1，不常驻顶部）`);
  } else {
    report.push('本轮潜台词保鲜：无 / 已自动过期剥离');
  }

  const activeOverlayIds = [...new Set(
    activeRuleObjs
      .map(r => (typeof r.styleOverlayId === 'string' ? r.styleOverlayId.trim() : ''))
      .filter(Boolean),
  )];
  const staticSystem = staticLines.join('\n');
  const dynamicTail = dynamicLines.join('\n');
  return {
    system: [staticSystem, dynamicTail].filter(Boolean).join('\n'),
    staticSystem,
    subtextNote,
    dynamicTail,
    suppressedRules: suppressedBy,
    activeOverlayIds,
    report,
  };
}

/** Build a lightweight one-shot prompt for calibrating legacy sessions from recent transcript. */
export function buildCalibrationPrompt(config: CoreConfig, recentTranscript: string): { system: string; user: string } {
  const targetFields = config.fields.filter(f => !f.transient && f.group !== 'intimacy');
  const fieldDesc = targetFields.map(f => {
    const base = f.kind === 'number'
      ? `"${f.key}": ${f.label}（数值 ${f.min ?? 0}~${f.max ?? 100}；${f.description}）`
      : `"${f.key}": ${f.label}（文本；${f.description}）`;
    return f.tag ? `${base}；"${f.key}_tag": ${f.label}性质标签（简短2-8字，表达爱恨方向与关系性质）` : base;
  }).join('\n');
  const flagDesc = (config.flags ?? []).length
    ? '\n可选关键标记（仅在对话已明确发生对应事实时放入 "flagUpdates": { "key": true/false }）：\n' +
      (config.flags ?? []).map(f => `"${f.key}": ${f.label}${f.triggerHint ? `（${f.triggerHint}）` : ''}`).join('\n')
    : '';

  return {
    system: `你是剧情心理状态校准助手。根据给定的近期对话记录，为角色「${config.characterName}」（面对对象「${config.targetName}」）评估当前此刻的真实状态初值。只输出合法 JSON 对象，不要输出多余解释或代码围栏之外的文字。\n需要评估的字段：\n${fieldDesc}${flagDesc}`,
    user: `近期对话记录：\n${recentTranscript}`,
  };
}
