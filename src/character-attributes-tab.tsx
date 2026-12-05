import { useEffect, useRef, useState } from 'react';
import { newId } from './core/id';
import type { RecordEntity, Session } from './core/models';
import type { Repository } from './data/repository';
import {
  BUILT_IN_TEMPLATES,
  createInitialState,
  evaluateStressRules,
  importCoreConfigJson,
  normalizeMaxDelta,
  selectActiveStressRules,
  type CoreConfig,
  type CoreMode,
  type CoreState,
  type CoreTemplate,
  type FieldSpec,
  type FlagSpec,
  type StressRule,
} from './psychology-core';
import {
  calibrateSessionCoreWithAI,
  deleteUserCoreTemplate,
  loadUserCoreTemplates,
  readSessionCore,
  resolveSessionCoreProposal,
  saveSessionCore,
  saveUserCoreTemplate,
  setSessionIntimacyActive,
} from './services/psychology/core-adapter';

export function CharacterAttributesTab({
  session,
  records,
  repository,
  onChanged,
  onOpenAdvanced,
}: {
  session: Session;
  records: RecordEntity[];
  repository: Repository;
  onChanged: () => Promise<void>;
  onOpenAdvanced?: () => void;
}) {
  const readOnly = (session.branchState ?? 'active') !== 'active';
  const initial = readSessionCore(session, records);
  const [config, setConfig] = useState<CoreConfig>(initial.config);
  const [state, setState] = useState<CoreState>(initial.state);
  const editConfig: typeof setConfig = updater => {
    setDirty(true);
    setConfig(updater);
  };
  const editState: typeof setState = updater => {
    setDirty(true);
    setState(updater);
  };
  const [userTemplates, setUserTemplates] = useState<CoreTemplate[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [templateName, setTemplateName] = useState('');
  const [jsonDraft, setJsonDraft] = useState('');
  const [showJsonBox, setShowJsonBox] = useState(false);
  const [dirty, setDirty] = useState(false);
  const lastSessionIdRef = useRef(session.id);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  useEffect(() => {
    const fresh = readSessionCore(session, records);
    const switchedSession = lastSessionIdRef.current !== session.id;
    lastSessionIdRef.current = session.id;
    if (switchedSession || !dirty) {
      setConfig(fresh.config);
      setState(fresh.state);
      if (switchedSession) setDirty(false);
    }
  }, [session.id, session.revision, initial.boundPersonaName, dirty]);

  useEffect(() => {
    let live = true;
    void loadUserCoreTemplates(repository).then(items => {
      if (live) setUserTemplates(items);
    }).catch(() => {});
    return () => { live = false; };
  }, [repository]);

  const allTemplates = [...BUILT_IN_TEMPLATES, ...userTemplates];

  async function runAction(fn: () => Promise<void>) {
    setBusy(true);
    setStatus('');
    try {
      await fn();
      await onChanged();
    } catch (e) {
      setStatus(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  function applyTemplate(tpl: CoreTemplate) {
    const nextConfig: CoreConfig = {
      ...config,
      mode: tpl.mode,
      fields: structuredClone(tpl.fields),
      flags: structuredClone(tpl.flags ?? []),
      rules: structuredClone(tpl.rules),
      maxActiveDirectives: tpl.maxActiveDirectives,
      profile: structuredClone(tpl.profile),
    };
    setDirty(true);
    setConfig(nextConfig);
    setState(prev => ({
      ...createInitialState(nextConfig),
      intimacyActive: prev.intimacyActive,
    }));
    setStatus(`已载入模板「${tpl.name}」（尚未保存，请点击下方“保存并应用”或“AI 校准初值”）。`);
  }

  function addCustomField() {
    const used = new Set(config.fields.map(f => f.key));
    let n = 1;
    while (used.has(`custom_${n}`)) n++;
    const key = `custom_${n}`;
    const nextField: FieldSpec = {
      key,
      label: `专属进度${n}`,
      kind: 'number',
      group: 'custom',
      min: 0,
      max: 100,
      maxDelta: 5,
      default: 0,
      description: '自定义专属进度条',
      policy: 'auto',
    };
    setDirty(true);
    setConfig(c => ({ ...c, mode: 'custom', fields: [...c.fields, nextField] }));
    setState(s => ({ ...s, values: { ...s.values, [key]: 0 } }));
  }

  function updateField(key: string, patch: Partial<FieldSpec>) {
    setDirty(true);
    setConfig(c => ({
      ...c,
      fields: c.fields.map(f => (f.key === key ? { ...f, ...patch } : f)),
    }));
  }

  function removeField(key: string) {
    setDirty(true);
    setConfig(c => ({ ...c, fields: c.fields.filter(f => f.key !== key) }));
    setState(s => {
      const nextVals = { ...s.values };
      delete nextVals[key];
      const nextTags = { ...s.tags };
      delete nextTags[key];
      return { ...s, values: nextVals, tags: nextTags };
    });
  }

  function addStressRule() {
    const nextRule: StressRule = {
      id: 'rule-' + newId().slice(0, 6),
      label: '新应激规则',
      field: 'sanity',
      direction: 'below',
      enter: 35,
      exit: 45,
      instruction: '角色触发应激反应时的行为指导…',
      enabled: true,
    };
    editConfig(c => ({ ...c, rules: [...c.rules, nextRule] }));
  }

  const coreAndCustomFields = config.fields.filter(f => f.group !== 'intimacy' && !f.transient);
  const intimacyFields = config.fields.filter(f => f.group === 'intimacy');

  return (
    <div className="attr-tab-body">
      {/* 1. Enable + Mode Switcher */}
      <section className="inline-panel">
        <div className="inline-actions-row" style={{ justifyContent: 'space-between' }}>
          <label className="checkbox-row" style={{ margin: 0, fontWeight: 600 }}>
            <input
              type="checkbox"
              disabled={busy || readOnly}
              checked={config.enabled}
              onChange={e => editConfig(c => ({ ...c, enabled: e.target.checked }))}
            />
            启用本会话人物属性引擎（6 项核心 + 3 项可选亲密）
          </label>
          {initial.hasLegacyPsychology && (
            <small className="hint">检测到旧版心理配置，保存本引擎后将自动停用旧版防重复注入</small>
          )}
        </div>

        <div className="range-fields" style={{ marginTop: 8 }}>
          <label>
            <span>运行模式</span>
            <select
              disabled={busy || readOnly}
              value={config.mode}
              onChange={e => editConfig(c => ({ ...c, mode: e.target.value as CoreMode }))}
            >
              <option value="normal">普通模式（半自动唤醒 + 标签审核，推荐）</option>
              <option value="immersive">沉浸模式（全自动，含标签 5 轮冷却锁）</option>
              <option value="custom">自定义模式（可自由增删字段与步长）</option>
            </select>
          </label>
          <label>
            <span>角色名</span>
            <input
              disabled={busy || readOnly}
              value={config.characterName}
              onChange={e => editConfig(c => ({ ...c, characterName: e.target.value }))}
            />
          </label>
          <label>
            <span>
              交互对象名
              <small style={{ marginLeft: 6, fontWeight: 400, opacity: 0.75 }}>
                {config.targetNameMode === 'custom'
                  ? '（手动覆盖）'
                  : initial.boundPersonaName
                    ? '（自动跟随绑定人设）'
                    : '（未绑定人设，默认 User）'}
              </small>
            </span>
            <div className="inline-actions-row" style={{ gap: 4 }}>
              <input
                disabled={busy || readOnly}
                value={config.targetName}
                onChange={e => editConfig(c => ({ ...c, targetName: e.target.value, targetNameMode: 'custom' }))}
                style={{ flex: 1 }}
              />
              {config.targetNameMode === 'custom' && (
                <button
                  type="button"
                  disabled={busy || readOnly}
                  title="恢复自动跟随当前绑定的用户人设"
                  onClick={() => editConfig(c => ({
                    ...c,
                    targetName: initial.boundPersonaName ?? 'User',
                    targetNameMode: 'auto',
                  }))}
                >
                  跟随人设
                </button>
              )}
            </div>
          </label>
        </div>

        {/* Template picker & My Templates */}
        <div className="inline-actions-row" style={{ marginTop: 8 }}>
          <select
            aria-label="选择属性模板"
            disabled={busy || readOnly}
            value={selectedTemplateId}
            onChange={e => {
              const id = e.target.value;
              setSelectedTemplateId(id);
              const tpl = allTemplates.find(t => t.id === id);
              if (tpl) applyTemplate(tpl);
            }}
            style={{ flex: 1, minWidth: 160 }}
          >
            <option value="">一键套用内置 / 我的模板…</option>
            {allTemplates.map(t => (
              <option key={t.id} value={t.id}>
                {t.builtIn ? '[内置] ' : '[我的] '}{t.name}
              </option>
            ))}
          </select>
          <input
            aria-label="新模板名称"
            placeholder="输入名称存为我的模板"
            disabled={busy || readOnly}
            value={templateName}
            onChange={e => setTemplateName(e.target.value)}
            style={{ width: 170 }}
          />
          <button
            type="button"
            disabled={busy || !templateName.trim()}
            onClick={() => void runAction(async () => {
              const saved = await saveUserCoreTemplate(repository, {
                id: 'user:' + newId().slice(0, 8),
                name: templateName.trim(),
                description: `自定义模板（${config.fields.length}项字段${config.flags?.length ? ` · ${config.flags.length}项标记` : ''}）`,
                mode: config.mode,
                fields: structuredClone(config.fields),
                flags: structuredClone(config.flags ?? []),
                rules: structuredClone(config.rules),
                maxActiveDirectives: config.maxActiveDirectives,
                profile: structuredClone(config.profile),
              });
              setUserTemplates(saved);
              setTemplateName('');
              setStatus('已保存到「我的模板库」，可在任意角色或旧对话中复用。');
            })}
          >
            存为模板
          </button>
          {selectedTemplateId.startsWith('user:') && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void runAction(async () => {
                const next = await deleteUserCoreTemplate(repository, selectedTemplateId);
                setUserTemplates(next);
                setSelectedTemplateId('');
                setStatus('已删除该自定义模板。');
              })}
            >
              删模板
            </button>
          )}
        </div>
        <small className="hint" style={{ display: 'block', marginTop: 4 }}>
          支持自建模板：切到「自定义模式」增删字段或调整下方规则后，在上方输入框填好名称点「存为模板」，即可保存到我的模板库反复套用。
        </small>
      </section>

      {/* 2. Pending Proposals Banner (Approval Flow) */}
      {state.pending.length > 0 && (
        <section className="inline-panel" style={{ borderColor: '#f59e0b' }}>
          <h4>待人工确认变更（{state.pending.length} 项）</h4>
          {state.pending.map(p => {
            const spec = p.kind === 'flag'
              ? (config.flags ?? []).find(f => f.key === p.field)
              : config.fields.find(f => f.key === p.field);
            const formatVal = (v: unknown) => (typeof v === 'boolean' ? (v ? '开' : '关') : String(v ?? '无'));
            return (
              <div key={p.id} className="inline-actions-row" style={{ justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--line)' }}>
                <div>
                  <b>{spec?.label ?? p.field}{p.kind === 'tag' ? ' · 性质标签' : p.kind === 'flag' ? ' · 关键标记' : ''}</b>：
                  {formatVal(p.from)} → <strong>{formatVal(p.to)}</strong>
                  <small style={{ display: 'block' }}>理由：{p.reason}</small>
                </div>
                <div className="inline-actions-row">
                  <button
                    type="button"
                    className="confirm-yes"
                    disabled={busy || readOnly}
                    onClick={() => void runAction(async () => {
                      const updated = await resolveSessionCoreProposal(repository, session.id, p.id, true);
                      if (updated.characterState) {
                        const cs = updated.characterState;
                        setState(prev => ({
                          ...prev,
                          pending: cs.pending,
                          activeRules: cs.activeRules,
                          tagChangedAt: cs.tagChangedAt,
                          ...(p.kind === 'tag'
                            ? { tags: { ...prev.tags, [p.field]: cs.tags[p.field] } }
                            : p.kind === 'flag'
                              ? { flags: { ...(prev.flags ?? {}), [p.field]: Boolean(cs.flags?.[p.field]) } }
                              : { values: { ...prev.values, [p.field]: cs.values[p.field] } }),
                        }));
                      }
                      setStatus('已确认该变更。');
                    })}
                  >
                    确认
                  </button>
                  <button
                    type="button"
                    className="confirm-no"
                    disabled={busy || readOnly}
                    onClick={() => void runAction(async () => {
                      const updated = await resolveSessionCoreProposal(repository, session.id, p.id, false);
                      if (updated.characterState) {
                        const cs = updated.characterState;
                        setState(prev => ({ ...prev, pending: cs.pending, activeRules: cs.activeRules }));
                      }
                      setStatus('已拒绝该变更，保持原状态。');
                    })}
                  >
                    拒绝
                  </button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* 3. Intimacy / NSFW Wake-up & Sleep Controls */}
      <section className="inline-panel">
        <div className="inline-actions-row" style={{ justifyContent: 'space-between' }}>
          <span>
            <b>亲密 / NSFW 扩展（3 项）</b>：
            {state.intimacyActive
              ? `已激活（低唤起连续 ${state.intimacyLowStreak}/${config.intimacySleepTurns} 轮）`
              : '休眠中（0 Token 占用）'}
          </span>
          <div className="inline-actions-row">
            {state.intimacySuggested && !state.intimacyActive && (
              <small style={{ color: '#b45309', fontWeight: 600 }}>检测到剧情升温</small>
            )}
            {state.intimacyCloseSuggested && state.intimacyActive && (
              <small style={{ color: '#047857', fontWeight: 600 }}>已连续平静，建议收起</small>
            )}
            <button
              type="button"
              disabled={busy || readOnly}
              onClick={() => void runAction(async () => {
                const updated = await setSessionIntimacyActive(repository, session.id, !state.intimacyActive);
                if (updated.characterState) {
                  setState(prev => ({
                    ...prev,
                    intimacyActive: updated.characterState!.intimacyActive,
                    intimacyLowStreak: updated.characterState!.intimacyLowStreak,
                    intimacySuggested: updated.characterState!.intimacySuggested,
                    intimacyCloseSuggested: updated.characterState!.intimacyCloseSuggested,
                    activeRules: updated.characterState!.activeRules,
                    values: { ...prev.values, arousal: updated.characterState!.values.arousal },
                  }));
                }
                setStatus(!state.intimacyActive ? '已开启亲密扩展（3 项）' : '已收起亲密扩展并重置唤起值');
              })}
            >
              {state.intimacyActive ? '收起亲密扩展' : '开启亲密扩展'}
            </button>
          </div>
        </div>
      </section>

      {/* 4. Core + Custom + Active Intimacy State Cards */}
      <section className="inline-panel">
        <div className="inline-actions-row" style={{ justifyContent: 'space-between' }}>
          <h4>当前状态面板（第 {state.turn} 轮）</h4>
          {config.mode === 'custom' && (
            <button type="button" disabled={busy || readOnly} onClick={addCustomField}>
              + 添加自定义字段
            </button>
          )}
        </div>

        {[...coreAndCustomFields, ...(state.intimacyActive || config.mode === 'custom' ? intimacyFields : [])].map(field => {
          const val = state.values[field.key] ?? field.default;
          const isActiveIntimacy = field.group === 'intimacy';
          return (
            <div key={field.key} style={{ padding: '8px 0', borderBottom: '1px solid var(--line)' }}>
              <div className="inline-actions-row" style={{ justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {config.mode === 'custom' && field.group === 'custom' ? (
                    <input
                      value={field.label}
                      disabled={busy || readOnly}
                      onChange={e => updateField(field.key, { label: e.target.value })}
                      style={{ width: 120 }}
                    />
                  ) : (
                    <b>{field.label}</b>
                  )}
                  <small className="mini-tag">
                    {isActiveIntimacy ? (state.intimacyActive ? '亲密·活跃' : '亲密·休眠') : field.group === 'custom' ? '自定义' : '常驻'}
                  </small>
                  {field.kind === 'number' && (() => {
                    const bounds = normalizeMaxDelta(field.maxDelta) ?? { up: 10, down: 10 };
                    const deltaLabel = bounds.up === bounds.down ? `±${bounds.up}` : `+${bounds.up}/-${bounds.down}`;
                    return (
                      <small className="hint">
                        单轮上限 {deltaLabel}
                        {field.decay ? ` · 衰减→${field.decay.toward}(步长 ${field.decay.rate}/轮)` : ''}
                      </small>
                    );
                  })()}
                </div>

                <div className="inline-actions-row">
                  {config.mode === 'custom' && (
                    <>
                      {field.kind === 'number' && (() => {
                        const isAsym = typeof field.maxDelta === 'object' && field.maxDelta !== null;
                        const bounds = normalizeMaxDelta(field.maxDelta) ?? { up: 10, down: 10 };
                        return (
                          <>
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 12 }}>
                              <input
                                type="checkbox"
                                checked={isAsym}
                                disabled={busy || readOnly}
                                onChange={e => updateField(field.key, {
                                  maxDelta: e.target.checked ? { up: bounds.up, down: bounds.down } : bounds.up,
                                })}
                              />
                              分涨跌
                            </label>
                            {isAsym ? (
                              <>
                                <input
                                  aria-label={`${field.label} 单轮最大上升`}
                                  type="text"
                                  inputMode="numeric"
                                  className="no-spin-input"
                                  title="单轮最大上升 (+up)"
                                  value={bounds.up}
                                  disabled={busy || readOnly}
                                  onChange={e => updateField(field.key, {
                                    maxDelta: { up: Math.max(0, Number(e.target.value.replace(/[^\d]/g, '')) || 0), down: bounds.down },
                                  })}
                                  style={{ width: 42 }}
                                />
                                <input
                                  aria-label={`${field.label} 单轮最大下降`}
                                  type="text"
                                  inputMode="numeric"
                                  className="no-spin-input"
                                  title="单轮最大下降 (-down)"
                                  value={bounds.down}
                                  disabled={busy || readOnly}
                                  onChange={e => updateField(field.key, {
                                    maxDelta: { up: bounds.up, down: Math.max(0, Number(e.target.value.replace(/[^\d]/g, '')) || 0) },
                                  })}
                                  style={{ width: 42 }}
                                />
                              </>
                            ) : (
                              <input
                                aria-label={`${field.label} 单轮最大变化`}
                                type="text"
                                inputMode="numeric"
                                className="no-spin-input"
                                title="单轮最大变化 maxDelta"
                                value={bounds.up}
                                disabled={busy || readOnly}
                                onChange={e => updateField(field.key, { maxDelta: Math.max(1, Number(e.target.value.replace(/[^\d]/g, '')) || 1) })}
                                style={{ width: 52 }}
                              />
                            )}
                          </>
                        );
                      })()}
                      <select
                        aria-label={`${field.label} 更新策略`}
                        value={field.policy}
                        disabled={busy || readOnly}
                        onChange={e => updateField(field.key, { policy: e.target.value as FieldSpec['policy'] })}
                      >
                        <option value="auto">自动</option>
                        <option value="review">审核</option>
                        <option value="frozen">冻结</option>
                      </select>
                      {field.group === 'custom' && (
                        <button type="button" disabled={busy || readOnly} onClick={() => removeField(field.key)}>
                          删除
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              <div className="inline-actions-row" style={{ marginTop: 6 }}>
                {field.kind === 'number' ? (
                  <>
                    <input
                      type="range"
                      min={field.min ?? 0}
                      max={field.max ?? 100}
                      value={typeof val === 'number' ? val : Number(field.default)}
                      disabled={busy || readOnly}
                      onChange={e => editState(s => ({ ...s, values: { ...s.values, [field.key]: Number(e.target.value) } }))}
                      style={{ flex: 1 }}
                    />
                    <input
                      aria-label={`${field.label} 当前值`}
                      type="text"
                      inputMode="numeric"
                      className="no-spin-input"
                      value={typeof val === 'number' ? val : Number(field.default)}
                      disabled={busy || readOnly}
                      onChange={e => {
                        const raw = e.target.value.replace(/[^\d]/g, '');
                        const num = Math.max(field.min ?? 0, Math.min(field.max ?? 100, raw === '' ? 0 : Number(raw)));
                        editState(s => ({ ...s, values: { ...s.values, [field.key]: num } }));
                      }}
                      style={{ width: 58, textAlign: 'center' }}
                    />
                  </>
                ) : (
                  <input
                    aria-label={`${field.label} 当前值`}
                    value={String(val ?? '')}
                    disabled={busy || readOnly}
                    onChange={e => editState(s => ({ ...s, values: { ...s.values, [field.key]: e.target.value } }))}
                    style={{ flex: 1 }}
                  />
                )}
                {field.tag && (
                  <input
                    aria-label={`${field.label} 性质标签`}
                    placeholder="性质标签（如：深爱依赖 / 刻骨怨恨）"
                    value={state.tags[field.key] ?? field.tag.default}
                    disabled={busy || readOnly}
                    onChange={e => editState(s => ({ ...s, tags: { ...s.tags, [field.key]: e.target.value } }))}
                    style={{ width: 165 }}
                  />
                )}
              </div>
              {field.description && <small className="hint">{field.description}</small>}
            </div>
          );
        })}

        {/* 6th core field: transient subtext (display-only placeholder when absent/expired, always collapsed by default) */}
        <details style={{ marginTop: 8 }}>
          <summary>
            ⑥ 本轮潜台词（核心第6项 · 瞬时1轮有效 · 默认折叠防剧透 · {state.subtext && state.subtext.turn === state.turn ? '本轮已生成' : state.turn === 0 ? '尚无记录' : '已过期'}）
          </summary>
          <p className="hint" style={{ marginTop: 6 }}>
            {state.subtext && state.subtext.turn === state.turn
              ? state.subtext.text
              : state.turn === 0
                ? '尚无记录：启用后由 AI 在每轮回复末尾自动生成，仅下一轮参考并自动过期（此提示仅用于展示，不写入状态或提示词）。'
                : '本轮未生成新潜台词，上一轮潜台词已自动过期剥离（仅用于展示，不写入状态或提示词）。'}
          </p>
        </details>

        {/* V3.1 Flags Pill Switches & Custom Editor */}
        {((config.flags && config.flags.length > 0) || config.mode === 'custom') && (
          <div style={{ marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--line)' }}>
            <div className="inline-actions-row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
              <b>关键剧情/心理标记（Flags）</b>
              {config.mode === 'custom' && (
                <button
                  type="button"
                  disabled={busy || readOnly}
                  onClick={() => {
                    const used = new Set((config.flags ?? []).map(f => f.key));
                    let n = 1;
                    while (used.has(`flag_${n}`)) n++;
                    const key = `flag_${n}`;
                    const nextFlag: FlagSpec = {
                      key,
                      label: `关键标记${n}`,
                      default: false,
                      policy: 'review',
                      triggerHint: '',
                    };
                    setDirty(true);
                    setConfig(c => ({ ...c, flags: [...(c.flags ?? []), nextFlag] }));
                    setState(s => ({ ...s, flags: { ...(s.flags ?? {}), [key]: false } }));
                  }}
                >
                  + 添加标记
                </button>
              )}
            </div>
            {(config.flags ?? []).length === 0 ? (
              <small className="hint">暂无标记（0 Token 占用）。可添加如“心结已摊牌”“黑化触发”等布尔开关。</small>
            ) : (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {(config.flags ?? []).map(flag => {
                    const on = Boolean(state.flags?.[flag.key] ?? flag.default);
                    return (
                      <button
                        key={flag.key}
                        type="button"
                        disabled={busy || readOnly}
                        title={flag.triggerHint || flag.key}
                        onClick={() => {
                          setDirty(true);
                          setState(s => ({ ...s, flags: { ...(s.flags ?? {}), [flag.key]: !on } }));
                        }}
                        style={{
                          borderRadius: 999,
                          padding: '3px 10px',
                          fontSize: 12,
                          border: on ? '1px solid #dc2626' : '1px solid var(--line)',
                          background: on ? 'rgba(220,38,38,0.12)' : 'transparent',
                          fontWeight: on ? 600 : 400,
                        }}
                      >
                        {on ? '● ' : '○ '}{flag.label}
                      </button>
                    );
                  })}
                </div>
                {config.mode === 'custom' && (
                  <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {(config.flags ?? []).map(flag => (
                      <div key={flag.key} className="inline-actions-row" style={{ gap: 6 }}>
                        <small className="hint" style={{ minWidth: 86 }}>{flag.key}</small>
                        <input
                          aria-label={`${flag.key} 名称`}
                          value={flag.label}
                          disabled={busy || readOnly}
                          onChange={e => {
                            setDirty(true);
                            setConfig(c => ({ ...c, flags: (c.flags ?? []).map(f => (f.key === flag.key ? { ...f, label: e.target.value } : f)) }));
                          }}
                          style={{ width: 110 }}
                        />
                        <select
                          aria-label={`${flag.key} 策略`}
                          value={flag.policy}
                          disabled={busy || readOnly}
                          onChange={e => {
                            setDirty(true);
                            setConfig(c => ({ ...c, flags: (c.flags ?? []).map(f => (f.key === flag.key ? { ...f, policy: e.target.value as FlagSpec['policy'] } : f)) }));
                          }}
                        >
                          <option value="review">审核</option>
                          <option value="auto">自动</option>
                          <option value="frozen">冻结</option>
                        </select>
                        <input
                          aria-label={`${flag.key} 触发说明`}
                          placeholder="触发事实说明（供模型参考）"
                          value={flag.triggerHint ?? ''}
                          disabled={busy || readOnly}
                          onChange={e => {
                            setDirty(true);
                            setConfig(c => ({ ...c, flags: (c.flags ?? []).map(f => (f.key === flag.key ? { ...f, triggerHint: e.target.value } : f)) }));
                          }}
                          style={{ flex: 1 }}
                        />
                        <button
                          type="button"
                          disabled={busy || readOnly}
                          onClick={() => {
                            setDirty(true);
                            setConfig(c => ({ ...c, flags: (c.flags ?? []).filter(f => f.key !== flag.key) }));
                            setState(s => {
                              const nextFlags = { ...(s.flags ?? {}) };
                              delete nextFlags[flag.key];
                              return { ...s, flags: nextFlags };
                            });
                          }}
                        >
                          删除
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </section>

      {/* 5. Static Profile & Hysteresis Stress Rules */}
      <details className="summary-fold-section">
        <summary className="summary-fold-title">固定人设档案（常驻，留空不占 Token）与应激规则（命中才注入）</summary>
        <div className="summary-fold-body">
          <label>
            核心创伤
            <textarea
              rows={2}
              disabled={busy || readOnly}
              value={config.profile.coreWound}
              onChange={e => editConfig(c => ({ ...c, profile: { ...c.profile, coreWound: e.target.value } }))}
              placeholder="例如：幼年曾被最信任的亲人遗弃在密闭地下室…"
            />
          </label>
          <label>
            核心恐惧
            <textarea
              rows={2}
              disabled={busy || readOnly}
              value={config.profile.coreFear}
              onChange={e => editConfig(c => ({ ...c, profile: { ...c.profile, coreFear: e.target.value } }))}
              placeholder="例如：害怕再次失去掌控权或被无声抛弃…"
            />
          </label>
          <label>
            硬边界（绝对不可违背，静态冻结）
            <input
              disabled={busy || readOnly}
              value={config.profile.hardLimits}
              onChange={e => editConfig(c => ({ ...c, profile: { ...c.profile, hardLimits: e.target.value } }))}
              placeholder="例如：绝不伤害无辜孩童；特定不可接受的互动底线…"
            />
          </label>
          <label>
            亲密与互动偏好（静态参考）
            <input
              disabled={busy || readOnly}
              value={config.profile.preferences}
              onChange={e => editConfig(c => ({ ...c, profile: { ...c.profile, preferences: e.target.value } }))}
              placeholder="例如：偏好主导、事后需要明确安抚…"
            />
          </label>

          <div className="inline-actions-row" style={{ justifyContent: 'space-between', marginTop: 6 }}>
            <b>应激触发条件（含防抖区间 · 当前已激活：{state.activeRules.length} 条）</b>
            <button type="button" disabled={busy || readOnly} onClick={addStressRule}>
              + 添加应激规则
            </button>
          </div>
          {(() => {
            const ruleSelection = selectActiveStressRules(config.rules, state.activeRules, config.maxActiveDirectives ?? 4);
            const labelById = new Map(config.rules.map(r => [r.id, r.label]));
            return config.rules.map(rule => {
            const isActive = state.activeRules.includes(rule.id);
            const suppressedById = ruleSelection.suppressedBy[rule.id];
            const isCompound = Array.isArray(rule.enterAll) && rule.enterAll.length > 0;
            return (
              <div
                key={rule.id}
                className="inline-panel"
                style={{
                  border: isActive && !suppressedById ? '1px solid #dc2626' : '1px solid var(--line)',
                  opacity: suppressedById ? 0.65 : 1,
                }}
              >
                <div className="inline-actions-row">
                  <input
                    type="checkbox"
                    checked={rule.enabled}
                    disabled={busy || readOnly}
                    onChange={e => {
                      setDirty(true);
                      setConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, enabled: e.target.checked } : r)) }));
                    }}
                  />
                  <input
                    value={rule.label}
                    disabled={busy || readOnly}
                    onChange={e => {
                      setDirty(true);
                      setConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, label: e.target.value } : r)) }));
                    }}
                    style={{ width: 130 }}
                  />
                  {isCompound ? (
                    <span className="mini-tag" title="该规则使用复合条件（enterAll / exitAny），请通过下方 JSON 编辑器调整条件">
                      复合条件（enterAll 优先 · {rule.enterAll!.length}项）
                    </span>
                  ) : (
                    <>
                      <select
                        value={rule.field}
                        disabled={busy || readOnly}
                        onChange={e => {
                          setDirty(true);
                          setConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, field: e.target.value } : r)) }));
                        }}
                      >
                        {config.fields.filter(f => f.kind === 'number').map(f => (
                          <option key={f.key} value={f.key}>{f.label}</option>
                        ))}
                      </select>
                      <select
                        value={rule.direction}
                        disabled={busy || readOnly}
                        onChange={e => {
                          setDirty(true);
                          setConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, direction: e.target.value as 'below' | 'above' } : r)) }));
                        }}
                      >
                        <option value="below">低于触发</option>
                        <option value="above">高于触发</option>
                      </select>
                      <small>触发</small>
                      <input
                        type="text"
                        inputMode="numeric"
                        className="no-spin-input"
                        value={rule.enter}
                        disabled={busy || readOnly}
                        onChange={e => {
                          setDirty(true);
                          setConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, enter: Number(e.target.value.replace(/[^\d]/g, '')) || 0 } : r)) }));
                        }}
                        style={{ width: 46 }}
                      />
                      <small>解除</small>
                      <input
                        type="text"
                        inputMode="numeric"
                        className="no-spin-input"
                        value={rule.exit}
                        disabled={busy || readOnly}
                        onChange={e => {
                          setDirty(true);
                          setConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, exit: Number(e.target.value.replace(/[^\d]/g, '')) || 0 } : r)) }));
                        }}
                        style={{ width: 46 }}
                      />
                    </>
                  )}
                  <input
                    aria-label={`${rule.label} 互斥组`}
                    placeholder="互斥组"
                    value={rule.group ?? ''}
                    disabled={busy || readOnly}
                    onChange={e => editConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, group: e.target.value || undefined } : r)) }))}
                    style={{ width: 76 }}
                  />
                  <input
                    aria-label={`${rule.label} 优先级`}
                    type="text"
                    inputMode="numeric"
                    className="no-spin-input"
                    title="优先级（数字越大越优先）"
                    placeholder="优先"
                    value={rule.priority ?? ''}
                    disabled={busy || readOnly}
                    onChange={e => {
                      const raw = e.target.value.replace(/[^\d-]/g, '');
                      editConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, priority: raw === '' ? undefined : Number(raw) } : r)) }));
                    }}
                    style={{ width: 46 }}
                  />
                  {isActive && !suppressedById && <span className="mini-tag" style={{ color: '#dc2626' }}>激活中</span>}
                  {isActive && suppressedById && (
                    <span className="mini-tag" style={{ color: 'var(--muted)' }}>
                      被 [{labelById.get(suppressedById) ?? suppressedById}] 覆盖
                    </span>
                  )}
                </div>
                <textarea
                  rows={2}
                  disabled={busy || readOnly}
                  value={rule.instruction}
                  onChange={e => editConfig(c => ({ ...c, rules: c.rules.map(r => (r.id === rule.id ? { ...r, instruction: e.target.value } : r)) }))}
                  style={{ marginTop: 6 }}
                />
              </div>
            );
          });
          })()}
        </div>
      </details>

      {/* 6. Save / One-click Apply / Legacy AI Calibration / V3.1 JSON Import-Export */}
      <div className="inline-actions-row" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="btn-primary"
          disabled={busy || readOnly}
          onClick={() => void runAction(async () => {
            await saveSessionCore(repository, session.id, config, state, { disableLegacyPsychology: config.enabled });
            setDirty(false);
            setStatus('属性配置与当前状态已保存并应用到本会话。');
          })}
        >
          保存并应用到当前对话
        </button>
        <button
          type="button"
          disabled={busy || readOnly}
          onClick={() => void runAction(async () => {
            setStatus('正在扫描近期对话，由 AI 校准初始属性与关系标签…');
            const res = await calibrateSessionCoreWithAI(repository, session, config);
            setConfig(res.session.characterStateConfig ?? { ...config, enabled: true });
            setState(res.state);
            setDirty(false);
            setStatus('AI 校准完成！已绕过单轮步长直接写入当前状态、情绪体征与关系标签。');
          })}
        >
          AI 扫描近期对话自动校准初值（旧存档推荐）
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (!showJsonBox) setJsonDraft(JSON.stringify(config, null, 2));
            setShowJsonBox(v => !v);
          }}
        >
          {showJsonBox ? '收起 JSON 配置' : '导入 / 导出心理矩阵 JSON'}
        </button>
        {onOpenAdvanced && (
          <button type="button" disabled={busy} onClick={onOpenAdvanced}>
            高级：原始 JSON / 兼容导入
          </button>
        )}
      </div>

      {showJsonBox && (
        <section className="inline-panel" style={{ marginTop: 8 }}>
          <div className="inline-actions-row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
            <b>心理矩阵配置 JSON（兼容 3.1 格式）</b>
            <div className="inline-actions-row">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setJsonDraft(JSON.stringify(config, null, 2));
                  setStatus('已导出当前心理矩阵配置到下方文本框。');
                }}
              >
                刷新当前 JSON
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={busy || readOnly || !jsonDraft.trim()}
                onClick={() => {
                  try {
                    const parsed = JSON.parse(jsonDraft);
                    const imported = importCoreConfigJson(parsed, config.characterName);
                    const init = createInitialState(imported);
                    const evalRules = evaluateStressRules(init.values, imported.rules, [], {
                      flags: init.flags,
                      intimacyActive: init.intimacyActive,
                    });
                    editConfig(imported);
                    editState({ ...init, activeRules: evalRules.activeRules });
                    setStatus(`已导入心理矩阵配置（${imported.fields.length}项字段、${imported.flags?.length ?? 0}项标记、${imported.rules.length}条规则，当前预览激活 ${evalRules.activeRules.length} 条）。请点击「保存并应用到当前对话」生效。`);
                  } catch (err) {
                    setStatus('JSON 解析失败：' + (err instanceof Error ? err.message : String(err)));
                  }
                }}
              >
                解析并载入配置
              </button>
            </div>
          </div>
          <textarea
            aria-label="心理矩阵配置 JSON"
            rows={10}
            disabled={busy || readOnly}
            value={jsonDraft}
            onChange={e => setJsonDraft(e.target.value)}
            placeholder="粘贴心理矩阵配置 JSON…"
            style={{ width: '100%', fontFamily: 'monospace', fontSize: 12 }}
          />
        </section>
      )}

      {status && <p role="status" className="hint">{status}</p>}
    </div>
  );
}
