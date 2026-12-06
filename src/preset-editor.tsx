import { useEffect, useRef, useState } from 'react';
import { DismissibleBanner } from './dismissible-notice';
import type { GenerationParameterLayer } from './core/generation-parameters';
import { newId } from './core/id';
import {
  applyModularConfigToPreset,
  buildModularPreset,
  DEFAULT_MODULAR_CONFIG,
  LOCKED_BASE_IDENTIFIERS,
  MODEL_PATCHES,
  type ModelPatchId,
  type ModularNarrativeMode,
  type ModularPresetConfig,
} from './core/modular-preset';
import type { Repository } from './data/repository';
import { Icon } from './icon';
import { Modal } from './modal';
import { PromptEditor } from './prompt-editor';
import { SelectMenu } from './select-menu';
import {
  loadLibraryEditor,
  parsePreset,
  removePreset,
  saveLibrary,
  type PresetLibrary,
  type PromptPreset,
} from './services/preset';
import { exportSTPreset, stOrderChoices, validatePreset } from './services/st-preset';
import { overlayStylePackOntoPreset, resolveBlockConditionalOverlayId, type WorkshopStylePackDraft } from './core/workshop';
import { listWorkshopStylePacks, type WorkshopLibraryItem } from './services/workshop-store';
import { reorderArray, useDraggableOrder } from './use-draggable-order';

export function PresetEditor({
  repository,
  onClose,
  onSaved,
  inline = false,
}: {
  repository: Repository;
  onClose: () => void;
  onSaved?: () => void;
  inline?: boolean;
}) {
  const [preset, P] = useState<PromptPreset | null>(null);
  const [dirty, D] = useState(false);
  const [busy, B] = useState(false);
  const [error, E] = useState('');
  const baseline = useRef<Awaited<ReturnType<typeof loadLibraryEditor>> | undefined>(undefined);
  const file = useRef<HTMLInputElement>(null);
  const [library, L] = useState<PresetLibrary | null>(null);
  const [editing, Edit] = useState<string | null>(null);
  const [pending, Pending] = useState<{ raw: unknown; name: string; choices: { id: string; label: string }[] } | null>(null);
  const [orderId, OrderId] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);
  const [draftConfig, setDraftConfig] = useState<ModularPresetConfig>(DEFAULT_MODULAR_CONFIG);
  const [stylePacks, setStylePacks] = useState<Array<{ item: WorkshopLibraryItem; pack: WorkshopStylePackDraft }>>([]);
  const [styleLayerOpen, setStyleLayerOpen] = useState(false);
  const styleLayerRef = useRef<HTMLDivElement>(null);
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => {
    let live = true;
    const syncLibrary = () => {
      void loadLibraryEditor(repository)
        .then(state => {
          if (!live || dirtyRef.current || busyRef.current) return;
          baseline.current = state;
          const l = state.library;
          L(l);
          P(l.items.find(i => i.id === l.activeId)!.preset);
        })
        .catch(e => {
          if (live) E(String(e));
        });
    };
    const refreshPacks = () => {
      void listWorkshopStylePacks(repository)
        .then(list => {
          if (live) setStylePacks(list);
        })
        .catch(() => {});
    };
    syncLibrary();
    refreshPacks();
    const off = repository.onChange(() => {
      refreshPacks();
      if (!dirtyRef.current && !busyRef.current) {
        syncLibrary();
      }
    });
    return () => {
      live = false;
      off();
    };
  }, [repository]);

  useEffect(() => {
    if (!styleLayerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (styleLayerRef.current && !styleLayerRef.current.contains(e.target as Node)) {
        setStyleLayerOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setStyleLayerOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [styleLayerOpen]);

  function close() {
    if (busy) return;
    if (!dirty || confirm('预设尚未保存，确定放弃修改？')) onClose();
  }
  function update(p: PromptPreset) {
    P(p);
    D(true);
  }
  function canSwitch() {
    return !dirty || confirm('当前预设有未保存修改，确定放弃并继续？');
  }

  async function commit(next: PresetLibrary) {
    if (busy) return;
    B(true);
    try {
      if (!baseline.current) throw Error('配置尚未读取');
      await saveLibrary(repository, next, baseline.current.snapshot);
      baseline.current = await loadLibraryEditor(repository);
      const actual = baseline.current.library;
      L(actual);
      P(actual.items.find(i => i.id === actual.activeId)!.preset);
      D(false);
      onSaved?.();
      E('预设库已保存，下次请求使用当前预设。');
    } catch (e) {
      E(e instanceof Error ? e.message : '保存失败');
    } finally {
      B(false);
    }
  }

  async function save() {
    if (!preset || !library || busy) return;
    await commit({ ...library, items: library.items.map(i => (i.id === library.activeId ? { ...i, preset } : i)) });
  }

  function add(copy = false) {
    if (!library || !preset || (!copy && !canSwitch())) return;
    const id = newId();
    const names = new Set(library.items.map(i => i.preset.name));
    let name = copy ? preset.name + ' 副本' : '新预设';
    const base = name;
    let n = 1;
    while (names.has(name)) name = base + '_' + n++;
    const p: PromptPreset = copy
      ? { ...structuredClone(preset), name, blocks: preset.blocks.map(b => ({ ...structuredClone(b), id: newId() })) }
      : buildModularPreset({ stylePackId: 'none' }, name);
    void commit({ ...library, activeId: id, items: [...library.items, { id, preset: p }] });
  }

  function openStyleComposer() {
    if (!preset) return;
    const current = preset.modularConfig;
    setDraftConfig({
      ...DEFAULT_MODULAR_CONFIG,
      ...current,
      narrativeMode: current?.narrativeMode ?? 'roleplay',
      baseLocked: current?.baseLocked ?? false,
      sceneHeaderEnabled: current?.sceneHeaderEnabled ?? true,
      stylePackId: 'none',
      enabledPluginIds: [],
    });
    setComposerOpen(true);
  }

  function applyStyleComposition(options?: { preserveBaseEdits?: boolean }) {
    if (!preset) return;
    const nextConfig: ModularPresetConfig = {
      ...draftConfig,
      stylePackId: 'none',
      enabledPluginIds: [],
    };
    const nextPreset = applyModularConfigToPreset(preset, nextConfig, {
      preserveBaseEdits: options?.preserveBaseEdits ?? true,
    });
    update(nextPreset);
    setComposerOpen(false);
    E('已更新通用基底预设，可继续微调段落或修改名称后保存。');
  }

  const { itemProps } = useDraggableOrder((from, to) => {
    if (!preset) return;
    update({ ...preset, blocks: reorderArray(preset.blocks, from, to) });
  });

  async function importRaw(raw: unknown, name: string, selected?: string) {
    if (!library) return;
    try {
      const p = parsePreset(raw, name, selected);
      if (p.generationParameters && (p.generationParameters.values.contextTokens !== undefined || p.generationParameters.values.maxTokens !== undefined)) {
        p.generationParameters = { ...p.generationParameters, enabled: true };
      }
      const id = newId();
      await commit({ ...library, activeId: id, items: [...library.items, { id, preset: p }] });
      Pending(null);
    } catch (e) {
      E(e instanceof Error ? e.message : String(e));
    }
  }

  function download(st = true) {
    if (!preset) return;
    try {
      validatePreset(preset);
      const data = st ? exportSTPreset(preset) : preset;
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = preset.name.replace(/[\\/:*?"<>|]/g, '_') + '.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) {
      E(String(e));
    }
  }

  function setTokenParam(field: 'contextTokens' | 'maxTokens', rawValue: string) {
    if (!preset) return;
    const current: GenerationParameterLayer = preset.generationParameters ?? { version: 1, enabled: true, values: {} };
    const values = { ...current.values };
    if (rawValue.trim() === '') {
      delete values[field];
    } else {
      const num = Number(rawValue);
      if (!Number.isFinite(num) || num < 0) return;
      values[field] = Math.floor(num);
    }
    const hasAny = Object.keys(values).length > 0;
    update({
      ...preset,
      generationParameters: hasAny ? { version: 1, enabled: true, values } : undefined,
    });
  }

  const selected = preset?.blocks.find(b => b.id === editing);
  const genValues = preset?.generationParameters?.values ?? {};

  const body = (
    <div className="preset-editor-body">
      <div className="heading">
        <div>
          <small>
            当前预设：{preset?.name ?? '读取中…'}
          </small>
          <h2>预设管理</h2>
        </div>
        {!inline && (
          <button type="button" className="icon-close-btn" disabled={busy} aria-label="关闭" onClick={close}>
            <Icon name="close" />
          </button>
        )}
      </div>

      <DismissibleBanner kind="status" message={error} onDismiss={() => E('')} />

      {pending && (
        <fieldset>
          <legend>选择导入的段落顺序组</legend>
          <label>
            顺序组
            <select value={orderId} onChange={e => OrderId(e.target.value)}>
              {pending.choices.map(c => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <button disabled={busy} onClick={() => void importRaw(pending.raw, pending.name, orderId)}>
            确认导入
          </button>
          <button onClick={() => Pending(null)}>取消导入</button>
        </fieldset>
      )}

      {preset && library && (
        <>
          <div className="preset-library preset-top-bar">
            <SelectMenu
              label="当前使用的预设"
              value={library.activeId}
              disabled={busy}
              options={library.items.map(i => ({
                value: i.id,
                label: i.preset.name,
                meta: `${i.preset.blocks.length} 段`,
                badge: i.id === library.activeId ? '生效中' : undefined,
              }))}
              onChange={val => {
                if (canSwitch()) void commit({ ...library, activeId: val });
              }}
            />
            <label className="sr-only">
              当前使用的预设
              <select
                disabled={busy}
                value={library.activeId}
                onChange={e => {
                  if (canSwitch()) void commit({ ...library, activeId: e.target.value });
                }}
              >
                {library.items.map(i => (
                  <option key={i.id} value={i.id}>
                    {i.preset.name}
                    {library.items.filter(x => x.preset.name === i.preset.name).length > 1 ? ' · ' + i.id.slice(0, 6) : ''}
                  </option>
                ))}
              </select>
            </label>

            <div className="preset-icon-toolbar" role="toolbar" aria-label="预设操作">
              <button type="button" className="preset-icon-btn" disabled={busy} title="新建预设" aria-label="新建预设" onClick={() => add(false)}>
                <Icon name="plus" />
              </button>
              <button
                type="button"
                className={'preset-icon-btn' + (dirty ? ' btn-primary' : '')}
                disabled={busy || !dirty}
                title="保存预设"
                aria-label="保存预设"
                onClick={() => void save()}
              >
                <Icon name="check" />
              </button>
              <button type="button" className="preset-icon-btn" disabled={busy} title="复制预设" aria-label="复制预设" onClick={() => add(true)}>
                <Icon name="copy" />
              </button>
              <button type="button" className="preset-icon-btn" disabled={busy} title="导入预设" aria-label="导入预设" onClick={() => file.current?.click()}>
                <Icon name="upload" />
              </button>
              <button type="button" className="preset-icon-btn" disabled={busy} title="导出预设" aria-label="导出预设" onClick={() => download(true)}>
                <Icon name="download" />
              </button>
              <button
                type="button"
                className="preset-icon-btn"
                disabled={busy}
                title="删除预设"
                aria-label="删除预设"
                onClick={() => {
                  if (confirm('删除当前预设及未保存修改？')) {
                    void commit(removePreset(library, library.activeId));
                  }
                }}
              >
                <Icon name="trash" />
              </button>
            </div>
          </div>

          <label>
            预设名称
            <input value={preset.name} disabled={busy} onChange={e => update({ ...preset, name: e.target.value })} />
          </label>

          <div className="preset-context-grid">
            <label>
              上下文窗口 (Token)
              <input
                type="number"
                min={256}
                step={256}
                disabled={busy}
                placeholder="跟随模型连接"
                aria-label="预设参数 contextTokens"
                value={genValues.contextTokens ?? ''}
                onChange={e => setTokenParam('contextTokens', e.target.value)}
              />
            </label>
            <label>
              最大回复 / 输入预算 (Token)
              <input
                type="number"
                min={64}
                step={64}
                disabled={busy}
                placeholder="跟随模型连接"
                aria-label="预设参数 maxTokens"
                value={genValues.maxTokens ?? ''}
                onChange={e => setTokenParam('maxTokens', e.target.value)}
              />
            </label>
          </div>

          <div className="preset-list-header">
            <small className="hint">
              全部 {preset.blocks.length} 段 · 启用 {preset.blocks.filter(b => b.enabled).length} 段
            </small>
            <div className="preset-list-actions">
              <button
                type="button"
                className="preset-icon-btn"
                disabled={busy}
                title="配置通用基底预设"
                aria-label="配置通用基底预设"
                onClick={openStyleComposer}
              >
                <Icon name="sliders" />
              </button>
              <div className="preset-layer-dropdown-wrap" ref={styleLayerRef}>
                <button
                  type="button"
                  className="preset-icon-btn preset-layer-btn"
                  disabled={busy}
                  title="叠加风格包图层"
                  aria-label="叠加风格包图层"
                  aria-haspopup="menu"
                  aria-expanded={styleLayerOpen}
                  onClick={() => setStyleLayerOpen(v => !v)}
                >
                  <Icon name="layers" />
                  <Icon name="chevronDown" className="preset-layer-caret" />
                </button>
                {styleLayerOpen && (
                  <div className="preset-layer-popover" role="menu" aria-label="从工坊资料叠加风格包">
                    <div className="preset-layer-popover-head">叠加风格包图层</div>
                    {stylePacks.length === 0 ? (
                      <p className="hint preset-layer-empty">
                        工坊资料中暂无风格包，可在剧场工坊生成并存入。
                      </p>
                    ) : (
                      <div className="preset-layer-list">
                        {stylePacks.map(({ item, pack }) => (
                          <button
                            key={item.id}
                            type="button"
                            role="menuitem"
                            className="preset-layer-option"
                            onClick={() => {
                              try {
                                const { preset: merged, addedCount } = overlayStylePackOntoPreset(preset, pack);
                                update(merged);
                                setStyleLayerOpen(false);
                                E(`已将风格包「${pack.name}」叠加到当前预设（新增 ${addedCount} 段），可继续调整排序后点击保存。`);
                              } catch (err) {
                                E(err instanceof Error ? err.message : String(err));
                              }
                            }}
                          >
                            <span className="preset-layer-option-title">{pack.name}</span>
                            <small>
                              {pack.blocks.length} 段
                              {pack.description ? ` · ${pack.description}` : ''}
                            </small>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="preset-icon-btn"
                disabled={busy}
                title="新增预设条目"
                aria-label="新增预设条目"
                onClick={() => {
                  const block = {
                    id: newId(),
                    name: '新段落',
                    content: '',
                    enabled: true,
                    role: 'system' as const,
                    injectionPosition: 0 as const,
                  };
                  const historyIdx = preset.modularConfig ? preset.blocks.findIndex(b => b.marker === 'chatHistory') : -1;
                  const nextBlocks =
                    historyIdx >= 0
                      ? [...preset.blocks.slice(0, historyIdx), block, ...preset.blocks.slice(historyIdx)]
                      : [...preset.blocks, block];
                  update({ ...preset, blocks: nextBlocks });
                  Edit(block.id);
                }}
              >
                <Icon name="plus" />
              </button>
            </div>
          </div>

          <div className="prompt-list">
            {preset.blocks.map((b, i) => {
              const isLocked = Boolean(preset.modularConfig?.baseLocked && b.sourceIdentifier && LOCKED_BASE_IDENTIFIERS.has(b.sourceIdentifier));
              const overlayId = resolveBlockConditionalOverlayId(b);
              return (
              <div className={'prompt-row preset-entry-row' + (b.enabled ? '' : ' is-disabled-entry')} key={b.id} {...itemProps(i, busy || isLocked)}>
                <span className="drag-handle" aria-hidden="true" title="拖拽排序">
                  <Icon name="drag" />
                </span>
                <button type="button" className="prompt-item-btn" disabled={busy} onClick={() => Edit(b.id)}>
                  <span>{b.name || '未命名段落'}{isLocked ? ' 🔒' : ''}</span>
                  <small>
                    {b.role ?? 'system'}
                    {b.marker ? ' · ' + b.marker : ''}
                    {b.injectionPosition === 1 ? ' · 深度 ' + (b.injectionDepth ?? 4) : ''}
                    {overlayId ? (b.enabled ? ' · 条件覆层（已手动常开）' : ' · 条件覆层（心理触发自动挂载）') : ''} · {b.content.length} 字
                  </small>
                </button>
                <input
                  type="checkbox"
                  className="prompt-enable-toggle"
                  aria-label={'启用 ' + b.name}
                  checked={b.enabled}
                  disabled={busy || isLocked}
                  title={
                    isLocked
                      ? '底座已锁定，请在「配置通用基底预设」中取消「锁定固定底座」后再调整'
                      : overlayId
                        ? b.enabled
                          ? '已手动常开；取消勾选后恢复为随心理状态机条件自动挂载'
                          : '默认关闭，命中对应心理状态机规则时自动按需挂载；勾选可强制常开'
                        : undefined
                  }
                  onChange={e => {
                    if (isLocked) return;
                    update({
                      ...preset,
                      blocks: preset.blocks.map(x => (x.id === b.id ? { ...x, enabled: e.target.checked } : x)),
                    });
                  }}
                />
              </div>
              );
            })}
          </div>

          <input
            hidden
            ref={file}
            type="file"
            accept=".json"
            onChange={async e => {
              const f = e.target.files?.[0];
              e.target.value = '';
              if (!f || !canSwitch()) return;
              try {
                if (f.size > 10 * 1024 * 1024) throw Error('预设文件超过10 MB。');
                const raw = JSON.parse((await f.text()).replace(/^\uFEFF/, ''));
                const choices = stOrderChoices(raw);
                if (choices.length > 1) {
                  Pending({ raw, name: f.name, choices });
                  OrderId(choices.find(c => c.id === '100001')?.id ?? choices[0].id);
                } else await importRaw(raw, f.name);
              } catch (e) {
                E(e instanceof Error ? e.message : '读取失败');
              }
            }}
          />
        </>
      )}
    </div>
  );

  return (
    <>
      {inline ? body : <Modal label="预设管理" wide onClose={close}>{body}</Modal>}

      {composerOpen && preset && (
        <Modal label="配置通用基底预设" onClose={() => setComposerOpen(false)}>
          <div className="heading">
            <h2>配置通用基底预设</h2>
            <button type="button" className="icon-close-btn" aria-label="关闭" onClick={() => setComposerOpen(false)}>
              <Icon name="close" />
            </button>
          </div>
          <p className="hint">
            配置通用叙事底座与模型补丁，默认自带首行 [日期 · 时间 · 地点] 场记头；应用后所有段落均可自由编辑并自主命名保存。
          </p>

          <div className="preset-modular-grid">
            <label>
              叙事底座模式
              <select
                value={draftConfig.narrativeMode ?? 'roleplay'}
                onChange={e =>
                  setDraftConfig(prev => ({
                    ...prev,
                    narrativeMode: e.target.value === 'director' ? ('director' as ModularNarrativeMode) : 'roleplay',
                  }))
                }
              >
                <option value="roleplay">标准 Role Play 底座（1v1 互动）</option>
                <option value="director">导演卡底座（第三方 · 男女主/全员剧情）</option>
              </select>
            </label>
            <label>
              模型去味补丁
              <select
                value={draftConfig.modelPatch}
                onChange={e => setDraftConfig(prev => ({ ...prev, modelPatch: e.target.value as ModelPatchId }))}
              >
                <option value="auto">自动匹配当前模型</option>
                <option value="none">关闭模型补丁</option>
                {(Object.keys(MODEL_PATCHES) as (keyof typeof MODEL_PATCHES)[]).map(key => (
                  <option key={key} value={key}>
                    {MODEL_PATCHES[key].label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="preset-modular-toggles">
            <label className="preset-modular-toggle">
              <input
                type="checkbox"
                checked={draftConfig.localValidationEnabled}
                onChange={e => setDraftConfig(prev => ({ ...prev, localValidationEnabled: e.target.checked }))}
              />
              <span>启用底部本地校验提醒</span>
            </label>
          </div>

          <div className="inline-actions-row" style={{ marginTop: 8, flexWrap: 'wrap', gap: 12 }}>
            <label className="world-choice">
              <input
                type="checkbox"
                checked={draftConfig.sceneHeaderEnabled}
                onChange={e => setDraftConfig(prev => ({ ...prev, sceneHeaderEnabled: e.target.checked }))}
              />
              <span>首行场记头</span>
            </label>
            <label className="world-choice">
              <input
                type="checkbox"
                checked={draftConfig.baseLocked}
                onChange={e => setDraftConfig(prev => ({ ...prev, baseLocked: e.target.checked }))}
              />
              <span>锁定固定底座</span>
            </label>
          </div>

          <div className="dialog-actions">
            <button type="button" className="btn-primary" onClick={() => applyStyleComposition({ preserveBaseEdits: true })}>
              应用配置
            </button>
            <button type="button" onClick={() => applyStyleComposition({ preserveBaseEdits: false })}>
              重置底座并应用
            </button>
            <button type="button" onClick={() => setComposerOpen(false)}>
              取消
            </button>
          </div>
        </Modal>
      )}

      {selected && (() => {
        const isSelectedLocked = Boolean(
          preset?.modularConfig?.baseLocked &&
          selected.sourceIdentifier &&
          LOCKED_BASE_IDENTIFIERS.has(selected.sourceIdentifier),
        );
        return (
          <PromptEditor
            key={selected.id}
            block={selected}
            readOnly={isSelectedLocked}
            onDelete={isSelectedLocked ? undefined : () => preset && update({ ...preset, blocks: preset.blocks.filter(b => b.id !== selected.id) })}
            onApply={block => {
              if (!preset || isSelectedLocked) return;
              const next = { ...preset, blocks: preset.blocks.map(b => (b.id === block.id ? block : b)) };
              validatePreset(next);
              update(next);
            }}
            onClose={() => Edit(null)}
          />
        );
      })()}
    </>
  );
}
