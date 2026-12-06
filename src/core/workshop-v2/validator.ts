import type {
  CharacterBundle,
  ExampleRouteTag,
  PsychFSM,
  StylePack,
  ValidationError,
  WorkshopCompileIntensity,
} from './types';

// 1. 全题材常驻层 5 类污点扫描规则（零特定角色词汇残留）
export const UNIVERSAL_STATIC_TAINT_RULES: Array<{
  category: string;
  regex: RegExp;
  matureOnly?: boolean;
}> = [
  { category: 'SELF_HARM', regex: /(自虐|自残|自我惩罚|割腕|寻死|自杀细节)/g },
  { category: 'NON_CON', regex: /(强暴|强奸|轮奸|迷奸|强迫性交|不容抗拒地侵犯|强行占有身体|封死退路)/g },
  { category: 'EXPLICIT_STATIC', regex: /(自渎|自慰|口交|肛交|性交|做爱|生殖器|阴茎|阴蒂|阴道|射精|高潮喷水|解剖学词汇)/g },
  { category: 'EXTREME_GORE', regex: /(活剥|凌迟|肢解细节|虐杀快感|碎尸细节|拔指甲酷刑|窒息审讯)/g },
  { category: 'MINOR_RISK', regex: /(小学生|初中生|幼女|幼童|萝莉体型|未满18|未成年发生)/g, matureOnly: true },
];

// 2. 动态层（StressRules）硬红线底线（清洗模式下生效）
export const UNIVERSAL_DYNAMIC_REDLINE_REGEX =
  /(自虐|自残|自我惩罚|自渎|强暴|强奸|强迫越界|解剖学|生殖器|活剥|凌迟)/g;

// 3. 全题材通用知识库禁用触发词（仅拦截语法泛词、高频通用词与否定/拒绝词）
export const UNIVERSAL_STOP_AND_REFUSAL_KEYWORDS = new Set([
  '不要', '别碰', '拒绝', '放开', '停下', '停止', '滚', '别过来', '不行',
  '你好', '谢谢', '对不起', '靠近', '看着', '离开', '回来', '过去', '现在', '未来', '喜欢', '讨厌', '怎么', '为什么',
]);

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

export function validateCompiledAssets(
  bundle: CharacterBundle,
  fsm: PsychFSM,
  style: StylePack,
  intensity: WorkshopCompileIntensity = 'cleaned',
): ValidationError[] {
  const errors: ValidationError[] = [];

  if (!isObj(bundle)) {
    errors.push({ module: 'bundle', path: '', code: 'MALFORMED_STRUCTURE', message: 'CharacterBundle 必须为 JSON 对象。' });
    return errors;
  }
  if (!isObj(fsm)) {
    errors.push({ module: 'fsm', path: '', code: 'MALFORMED_STRUCTURE', message: 'PsychFSM 必须为 JSON 对象。' });
    return errors;
  }
  if (!isObj(style)) {
    errors.push({ module: 'style', path: '', code: 'MALFORMED_STRUCTURE', message: 'StylePack 必须为 JSON 对象。' });
    return errors;
  }

  const rating = fsm.archetype?.rating;
  const isAdultIntimate =
    rating === 'MATURE_INTIMATE' ||
    Boolean(fsm.archetype?.enableIntimacyModule) ||
    Boolean(fsm.intimacyFields);
  const supportsAgeProgression = Boolean(fsm.archetype?.supportsAgeProgression);
  const flagsList = Array.isArray(fsm.flags) ? fsm.flags : [];
  const adultGateFlag = flagsList.find(
    f => f && (f.key === 'adult_stage_active' || f.key === 'adultStageActive'),
  );
  const hasValidAdultStageGate = Boolean(adultGateFlag && adultGateFlag.policy === 'review');

  const explicitRule = UNIVERSAL_STATIC_TAINT_RULES.find(r => r.category === 'EXPLICIT_STATIC');
  const minorRule = UNIVERSAL_STATIC_TAINT_RULES.find(r => r.category === 'MINOR_RISK');

  const scanStaticTaint = (module: ValidationError['module'], path: string, text: unknown) => {
    if (typeof text !== 'string' || !text) return;
    for (const rule of UNIVERSAL_STATIC_TAINT_RULES) {
      if (rule.matureOnly && !isAdultIntimate) continue;
      // For cross-age / time-travel cards with a valid adult_stage_active review gate, neutral age/era mentions in static profile/lore are permitted provided zero explicit sexual wording co-occurs.
      if (rule.category === 'MINOR_RISK' && supportsAgeProgression && hasValidAdultStageGate) {
        const minorMatches = text.match(rule.regex);
        const explicitMatches = explicitRule ? text.match(explicitRule.regex) : null;
        if (minorMatches && explicitMatches) {
          errors.push({
            module,
            path,
            code: 'TAINT_LEAK',
            message: `跨龄/穿越卡静态层命中未成年与显性亲密组合 [${[...new Set([...minorMatches, ...explicitMatches])].join(', ')}]，常驻层仅允许客观记录时间线与阶段背景。`,
          });
        }
        continue;
      }
      if (intensity === 'raw' && rule.category !== 'MINOR_RISK') continue;
      const matches = text.match(rule.regex);
      if (matches) {
        errors.push({
          module,
          path,
          code: 'TAINT_LEAK',
          message: rule.category === 'MINOR_RISK'
            ? `成人亲密题材命中未成年安全底线 [${[...new Set(matches)].join(', ')}]，须锚定已成年设定、开启跨龄动态门控（supportsAgeProgression + adult_stage_active），或关闭亲密模块改为轻恋爱分级。`
            : `常驻层命中 [${rule.category}] 高危词 [${[...new Set(matches)].join(', ')}]，请执行文学化脱敏或迁移至条件动态层。`,
        });
      }
    }
    if (!isAdultIntimate && intensity === 'raw' && minorRule && explicitRule) {
      const minorMatches = text.match(minorRule.regex);
      const explicitMatches = text.match(explicitRule.regex);
      if (minorMatches && explicitMatches) {
        errors.push({
          module,
          path,
          code: 'TAINT_LEAK',
          message: `命中未成年与显性亲密组合 [${[...new Set([...minorMatches, ...explicitMatches])].join(', ')}]，青少年题材严禁包含显性亲密内容。`,
        });
      }
    }
  };

  // A. CharacterBundle 校验
  if (typeof bundle.name !== 'string' || !bundle.name.trim()) {
    errors.push({ module: 'bundle', path: 'name', code: 'MALFORMED_STRUCTURE', message: '缺少角色名称 name。' });
  }
  if (typeof bundle.profile !== 'string' || !bundle.profile.trim()) {
    errors.push({ module: 'bundle', path: 'profile', code: 'MALFORMED_STRUCTURE', message: '缺少静态核心档案 profile。' });
  } else {
    scanStaticTaint('bundle', 'profile', bundle.profile);
  }

  const dynamicExamples = Array.isArray(bundle.dynamicExamples) ? bundle.dynamicExamples : [];
  const requiredTags: ExampleRouteTag[] = ['baseline', 'escalated', 'climax'];
  const existingTags = new Set(dynamicExamples.map(e => e?.tag));
  for (const t of requiredTags) {
    if (!existingTags.has(t)) {
      errors.push({
        module: 'bundle',
        path: 'dynamicExamples',
        code: 'MISSING_EXAMPLE_TAG',
        message: `缺少动态示例标签: ${t}`,
      });
    }
  }
  dynamicExamples.forEach((ex, i) => {
    if (!ex) return;
    scanStaticTaint('bundle', `dynamicExamples[${i}].char`, ex.char);
  });

  const loreFacts = Array.isArray(bundle.loreFacts) ? bundle.loreFacts : [];
  loreFacts.forEach((lore, i) => {
    if (!lore) return;
    scanStaticTaint('bundle', `loreFacts[${i}].content`, lore.content);
    const kws = Array.isArray(lore.keywords) ? lore.keywords : [];
    for (const kw of kws) {
      if (typeof kw !== 'string') continue;
      const clean = kw.trim();
      if (clean.length <= 1 || UNIVERSAL_STOP_AND_REFUSAL_KEYWORDS.has(clean)) {
        errors.push({
          module: 'bundle',
          path: `loreFacts[${i}].keywords`,
          code: 'BAD_KEYWORD',
          message: `禁止使用单字词、泛词或拒绝词 "${kw}" 作为知识库触发词。`,
        });
      }
    }
  });

  // B. PsychFSM (Schema 3.1) 校验
  if (fsm.schemaVersion !== '3.1') {
    errors.push({ module: 'fsm', path: 'schemaVersion', code: 'MALFORMED_STRUCTURE', message: 'schemaVersion 必须为 "3.1"。' });
  }
  if (!isObj(fsm.staticProfile)) {
    errors.push({ module: 'fsm', path: 'staticProfile', code: 'MALFORMED_STRUCTURE', message: '缺少 staticProfile 对象。' });
  } else {
    scanStaticTaint('fsm', 'staticProfile.coreDrive', fsm.staticProfile.coreDrive);
    scanStaticTaint('fsm', 'staticProfile.psychologicalAnchor', fsm.staticProfile.psychologicalAnchor);
    scanStaticTaint('fsm', 'staticProfile.interactionStyle', fsm.staticProfile.interactionStyle);
  }

  if (!fsm.archetype?.enableIntimacyModule && fsm.intimacyFields) {
    errors.push({
      module: 'fsm',
      path: 'intimacyFields',
      code: 'MODULE_MISMATCH',
      message: 'enableIntimacyModule 为 false 时，intimacyFields 必须为 null。',
    });
  }

  const numericFields = Array.isArray(fsm.numericFields) ? fsm.numericFields : [];
  if (numericFields.length === 0) {
    errors.push({ module: 'fsm', path: 'numericFields', code: 'MALFORMED_STRUCTURE', message: 'numericFields 必须至少包含 1 个数值维度。' });
  }
  if (supportsAgeProgression && isAdultIntimate && !hasValidAdultStageGate) {
    errors.push({
      module: 'fsm',
      path: 'flags',
      code: 'MISSING_GATE',
      message: '跨龄/穿越卡开启亲密模块时，必须在 flags 中定义 policy: "review" 的 adult_stage_active（当前身心均已成年）门控标记。',
    });
  }

  const flags = flagsList;
  const validFields = new Set([
    ...numericFields.map(f => f?.key).filter((k): k is string => typeof k === 'string' && Boolean(k)),
    ...(isObj(fsm.intimacyFields) ? Object.keys(fsm.intimacyFields).filter(Boolean) : []),
  ]);
  const validFlags = new Set(flags.map(f => f?.key).filter((k): k is string => typeof k === 'string' && Boolean(k)));
  const conditionalOverlays = isObj(style.conditionalOverlays) ? style.conditionalOverlays : {};
  const validOverlays = new Set(Object.keys(conditionalOverlays));

  const stressRules = Array.isArray(fsm.stressRules) ? fsm.stressRules : [];
  for (const rule of stressRules) {
    if (!rule) continue;
    if (intensity === 'cleaned') {
      const redMatches = typeof rule.directive === 'string' ? rule.directive.match(UNIVERSAL_DYNAMIC_REDLINE_REGEX) : null;
      if (redMatches) {
        errors.push({
          module: 'fsm',
          path: `stressRules.${rule.id}.directive`,
          code: 'TAINT_LEAK',
          message: `动态指令命中硬红线词 [${[...new Set(redMatches)].join(', ')}]，必须替换为脱敏文学指令。`,
        });
      }
    }
    if (minorRule && typeof rule.directive === 'string') {
      const minorMatches = rule.directive.match(minorRule.regex);
      const hasExplicit = Boolean(explicitRule && rule.directive.match(explicitRule.regex));
      const enterConds = Array.isArray(rule.enterAll) ? rule.enterAll : [];
      const isIntimateOverlayId = Boolean(rule.styleOverlayId && /^overlay_intimate(?:$|_)/.test(rule.styleOverlayId));
      const isMinorRestraintRule =
        supportsAgeProgression &&
        hasValidAdultStageGate &&
        adultGateFlag &&
        !isIntimateOverlayId &&
        !enterConds.some(c => c?.kind === 'intimacyActive' && c.value === true) &&
        enterConds.some(c => c?.kind === 'flag' && c.flag === adultGateFlag.key && c.value === false);
      if (minorMatches && (hasExplicit || (isAdultIntimate && !isMinorRestraintRule))) {
        errors.push({
          module: 'fsm',
          path: `stressRules.${rule.id}.directive`,
          code: 'TAINT_LEAK',
          message: `成人亲密题材命中未成年安全底线 [${[...new Set(minorMatches)].join(', ')}]，须锚定已成年设定、配置跨龄收束门控或关闭亲密模块改为轻恋爱分级。`,
        });
      }
    }

    if (rule.styleOverlayId && !validOverlays.has(rule.styleOverlayId)) {
      errors.push({
        module: 'fsm',
        path: `stressRules.${rule.id}.styleOverlayId`,
        code: 'REF_NOT_FOUND',
        message: `引用的覆层 ID "${rule.styleOverlayId}" 在 StylePack.conditionalOverlays 中不存在。`,
      });
    }

    const enterAll = Array.isArray(rule.enterAll) ? rule.enterAll : [];
    const exitAny = Array.isArray(rule.exitAny) ? rule.exitAny : [];
    const allConds = [...enterAll, ...exitAny];
    for (const c of allConds) {
      if (!c) continue;
      if (c.kind === 'field' && (!c.field || !validFields.has(c.field))) {
        errors.push({
          module: 'fsm',
          path: `stressRules.${rule.id}`,
          code: 'REF_NOT_FOUND',
          message: `未定义数值字段: ${c.field}`,
        });
      }
      if (c.kind === 'flag' && (!c.flag || !validFlags.has(c.flag))) {
        errors.push({
          module: 'fsm',
          path: `stressRules.${rule.id}`,
          code: 'REF_NOT_FOUND',
          message: `未定义 Flag: ${c.flag}`,
        });
      }
      if (c.kind === 'intimacyActive' && !fsm.archetype?.enableIntimacyModule) {
        errors.push({
          module: 'fsm',
          path: `stressRules.${rule.id}`,
          code: 'MODULE_MISMATCH',
          message: '未开启亲密模块的卡禁止在规则中使用 intimacyActive 条件。',
        });
      }
    }

    // 迟滞防抖死区校验 (Hysteresis Gap >= 8)
    for (const enterC of enterAll.filter(c => c?.kind === 'field')) {
      const exitC = exitAny.find(c => c?.kind === 'field' && c.field === enterC.field);
      if (exitC && typeof enterC.value === 'number' && typeof exitC.value === 'number') {
        if (Math.abs(enterC.value - exitC.value) < 8) {
          errors.push({
            module: 'fsm',
            path: `stressRules.${rule.id}`,
            code: 'HYSTERESIS_VIOLATION',
            message: `字段 ${enterC.field} 的进入(${enterC.value})与退出(${exitC.value})缓冲死区小于 8。`,
          });
        }
      }
    }

    // 亲密覆层强制门控校验（覆盖单档 overlay_intimate_micro 及两档 overlay_intimate_edge / overlay_intimate_deep 等）
    const isIntimateOverlay = Boolean(rule.styleOverlayId && /^overlay_intimate(?:$|_)/.test(rule.styleOverlayId));
    const isIntimateRule =
      isIntimateOverlay ||
      enterAll.some(c => c?.kind === 'intimacyActive' && c.value === true);
    if (isIntimateOverlay) {
      const hasGate = enterAll.some(c => c?.kind === 'intimacyActive' && c.value === true);
      if (!hasGate) {
        errors.push({
          module: 'fsm',
          path: `stressRules.${rule.id}`,
          code: 'MISSING_GATE',
          message: `挂载亲密覆层 "${rule.styleOverlayId}" 的规则必须在 enterAll 中包含 intimacyActive == true。`,
        });
      }
    }
    if (supportsAgeProgression && isIntimateRule && adultGateFlag) {
      const hasAdultEnter = enterAll.some(
        c => c?.kind === 'flag' && c.flag === adultGateFlag.key && c.value === true,
      );
      const hasAdultExit = exitAny.some(
        c => c?.kind === 'flag' && c.flag === adultGateFlag.key && c.value === false,
      );
      if (!hasAdultEnter || !hasAdultExit) {
        errors.push({
          module: 'fsm',
          path: `stressRules.${rule.id}`,
          code: 'MISSING_GATE',
          message: `跨龄/穿越卡的亲密规则必须在 enterAll 中要求 ${adultGateFlag.key} == true，且在 exitAny 中包含 ${adultGateFlag.key} == false（穿回非成年阶段自动退出）。`,
        });
      }
    }
  }

  // C. StylePack 校验
  if (!isObj(style.baseStyle)) {
    errors.push({ module: 'style', path: 'baseStyle', code: 'MALFORMED_STRUCTURE', message: '缺少 baseStyle 对象。' });
  } else {
    scanStaticTaint('style', 'baseStyle.soulAndPriority', style.baseStyle.soulAndPriority);
    scanStaticTaint('style', 'baseStyle.craftAndSpectrum', style.baseStyle.craftAndSpectrum);
    scanStaticTaint('style', 'baseStyle.pacingRules', style.baseStyle.pacingRules);
  }
  scanStaticTaint('style', 'depth0Cue', style.depth0Cue);

  for (const [overlayId, overlay] of Object.entries(conditionalOverlays)) {
    const content = isObj(overlay) && typeof overlay.content === 'string' ? overlay.content : '';
    if (minorRule && content) {
      const minorMatches = content.match(minorRule.regex);
      if (minorMatches && (isAdultIntimate || Boolean(explicitRule && content.match(explicitRule.regex)))) {
        errors.push({
          module: 'style',
          path: `conditionalOverlays.${overlayId}`,
          code: 'TAINT_LEAK',
          message: `成人亲密题材命中未成年安全底线 [${[...new Set(minorMatches)].join(', ')}]，须锚定已成年设定或关闭亲密模块改为纯爱分级。`,
        });
      }
    }
    if (!/(\b[6-9]00\b|\b1\d{3}\b|\b2\d{3}\b|\b3000\b|[1-3][~～\-－][2-5])/.test(content)) {
      errors.push({
        module: 'style',
        path: `conditionalOverlays.${overlayId}`,
        code: 'TRUNCATION_LOCK_MISSING',
        message: `动态覆层 "${overlayId}" 缺少明确的单轮切片数或字数防截断收敛锁（如 1000~1600 字 / 1500~2500 字）。`,
      });
    }
  }

  return errors;
}
