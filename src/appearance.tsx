import {useState} from 'react';
import {Modal} from './modal';
import {Icon} from './icon';
import type {Repository} from './data/repository';
import {storeDataUrlAsBlob} from './services/blob-store';
import {newId} from './core/id';
import {
  THEME_PALETTES,
  resolveAppearanceTokens,
  contrastRatio,
  defaultAppearance,
  normalizeHex,
  suggestReadableInk,
  type Appearance,
  type ContrastMode,
  type FontChoice,
  type SavedColorScheme,
  type ThemePreset,
} from './theme';

export {defaultAppearance, type Appearance};

export function AppearanceEditor({
  value,
  repository,
  onChange,
  onDone,
}: {
  value: Appearance;
  repository: Repository;
  onChange: (value: Appearance) => void;
  onDone?: () => void;
}) {
  const [draft, Draft] = useState<Appearance>(() => ({
    ...defaultAppearance,
    ...value,
  }));
  const [schemeName, SchemeName] = useState('');
  const [error, ErrorText] = useState('');
  const [status, Status] = useState('');
  const [busy, Busy] = useState(false);

  function updateDraft(next: Appearance) {
    Draft(next);
    onChange(next);
  }

  const activePalette =
    draft.theme === 'custom'
      ? {
          surface: normalizeHex(draft.backgroundColor, defaultAppearance.backgroundColor!),
          ink: normalizeHex(draft.foregroundColor, defaultAppearance.foregroundColor!),
          accent: normalizeHex(draft.accentColor, defaultAppearance.accentColor!),
        }
      : THEME_PALETTES[draft.theme];

  const bgHex = draft.backgroundColor ?? activePalette.surface;
  const fgHex = draft.foregroundColor ?? activePalette.ink;
  const accentHex = draft.accentColor ?? activePalette.accent;
  const ratio = contrastRatio(bgHex, fgHex);
  const lowContrast = ratio < 4.5;

  async function handleBackgroundImage(file?: File) {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 5 * 1024 * 1024) {
      ErrorText('请选择 5MB 以内的 PNG/JPEG/WebP 图片');
      return;
    }
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(Error('图片读取失败'));
        reader.readAsDataURL(file);
      });
      const storedBg = await storeDataUrlAsBlob(repository, data);
      updateDraft({...draft, background: storedBg});
      ErrorText('');
    } catch (err) {
      ErrorText(String(err));
    }
  }

  function applyThemePreset(theme: ThemePreset) {
    if (theme === 'custom') {
      updateDraft({...draft, theme: 'custom'});
      return;
    }
    const p = THEME_PALETTES[theme];
    updateDraft({
      ...draft,
      theme,
      backgroundColor: p.surface,
      foregroundColor: p.ink,
      accentColor: p.accent,
    });
  }

  function saveCurrentScheme() {
    const name = schemeName.trim() || `方案 ${(draft.savedSchemes?.length ?? 0) + 1}`;
    const entry: SavedColorScheme = {
      id: newId(),
      name,
      theme: draft.theme,
      contrast: draft.contrast ?? 'normal',
      font: draft.font ?? 'sans',
      fontSize: draft.fontSize,
      backgroundColor: bgHex,
      foregroundColor: fgHex,
      accentColor: accentHex,
    };
    Draft({...draft, savedSchemes: [...(draft.savedSchemes ?? []), entry]});
    SchemeName('');
    Status(`已暂存配色方案「${name}」，点击保存生效`);
  }

  async function commit(next: Appearance = draft) {
    Busy(true);
    ErrorText('');
    try {
      await repository.setSetting('uiSettings', next);
      onChange(next);
      Status('外观设置已保存');
      onDone?.();
    } catch (err) {
      ErrorText(String(err));
    } finally {
      Busy(false);
    }
  }

  return (
    <div className="appearance-editor">
      <div className="appearance-grid">
        <label>
          Theme（主题）
          <select
            aria-label="Theme"
            value={draft.theme}
            onChange={(e) => applyThemePreset(e.target.value as ThemePreset)}
          >
            <option value="grayscale">灰阶（瑞士蓝灰）</option>
            <option value="sage">鼠尾草灰绿</option>
            <option value="sand">中性石暖</option>
            <option value="night">深色夜读</option>
            <option value="custom">自定义配色</option>
          </select>
        </label>

        <label>
          Contrast（对比度）
          <select
            aria-label="Contrast"
            value={draft.contrast ?? 'normal'}
            onChange={(e) => updateDraft({...draft, contrast: e.target.value as ContrastMode})}
          >
            <option value="normal">标准</option>
            <option value="high">高对比</option>
            <option value="soft">柔和低对比</option>
          </select>
        </label>

        <label>
          Font（字体）
          <select
            aria-label="Font"
            value={draft.font ?? 'sans'}
            onChange={(e) => updateDraft({...draft, font: e.target.value as FontChoice})}
          >
            <option value="sans">现代无衬线</option>
            <option value="serif">编辑部衬线</option>
            <option value="mono">等宽字体</option>
          </select>
        </label>

        <label>
          Font Size（聊天字号 {draft.fontSize}px）
          <input
            aria-label="Font Size"
            type="range"
            min="13"
            max="24"
            value={draft.fontSize}
            onChange={(e) => updateDraft({...draft, fontSize: Number(e.target.value)})}
          />
        </label>
      </div>

      <section className="appearance-preview" aria-label="外观实时预览" style={{background:resolveAppearanceTokens(draft).surface,color:resolveAppearanceTokens(draft).ink,fontFamily:resolveAppearanceTokens(draft).fontStack,fontSize:draft.fontSize,border:'1px solid '+resolveAppearanceTokens(draft).line}}><strong>聊天预览</strong><p>故事仍在继续。The story continues.</p></section>
      <div className="appearance-colors">
        <label>
          Background（背景色）
          <div className="color-input-row">
            <input
              aria-label="Background"
              type="color"
              value={normalizeHex(bgHex, '#f8fafc')}
              onChange={(e) =>
                updateDraft({...draft, theme: 'custom', backgroundColor: e.target.value})
              }
            />
            <code>{bgHex}</code>
          </div>
        </label>

        <label>
          Foreground（前景色）
          <div className="color-input-row">
            <input
              aria-label="Foreground"
              type="color"
              value={normalizeHex(fgHex, '#1e252b')}
              onChange={(e) =>
                updateDraft({...draft, theme: 'custom', foregroundColor: e.target.value})
              }
            />
            <code>{fgHex}</code>
          </div>
        </label>

        <label>
          Accent（强调色）
          <div className="color-input-row">
            <input
              aria-label="Accent"
              type="color"
              value={normalizeHex(accentHex, '#252e38')}
              onChange={(e) =>
                updateDraft({...draft, theme: 'custom', accentColor: e.target.value})
              }
            />
            <code>{accentHex}</code>
          </div>
        </label>
      </div>

      <div
        className={'contrast-check ' + (lowContrast ? 'is-warn' : 'is-ok')}
        style={{backgroundColor: bgHex, color: fgHex, borderColor: accentHex}}
      >
        <span>
          实时对比度：{ratio.toFixed(2)} : 1
          {lowContrast ? '（低于 4.5:1，可能影响阅读）' : '（符合可读标准）'}
        </span>
        {lowContrast && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() =>
              updateDraft({...draft, theme: 'custom', foregroundColor: suggestReadableInk(bgHex)})
            }
          >
            自动修正前景色
          </button>
        )}
      </div>

      <div className="scheme-box">
        <div className="scheme-save-row">
          <input
            aria-label="新配色方案名称"
            placeholder="输入方案名称以保存…"
            value={schemeName}
            onChange={(e) => SchemeName(e.target.value)}
          />
          <button type="button" disabled={busy} onClick={saveCurrentScheme}>
            保存为方案
          </button>
        </div>
        {!!draft.savedSchemes?.length && (
          <div className="scheme-chips">
            {draft.savedSchemes.map((s) => (
              <span key={s.id} className="scheme-chip">
                <button
                  type="button"
                  onClick={() =>
                    updateDraft({
                      ...draft,
                      theme: s.theme,
                      contrast: s.contrast,
                      font: s.font,
                      fontSize: s.fontSize,
                      backgroundColor: s.backgroundColor,
                      foregroundColor: s.foregroundColor,
                      accentColor: s.accentColor,
                    })
                  }
                >
                  <i style={{background: s.backgroundColor ?? '#f8fafc', borderColor: s.accentColor ?? '#252e38'}} />
                  {s.name}
                </button>
                <button
                  type="button"
                  aria-label={'删除方案 ' + s.name}
                  onClick={() =>
                    Draft({
                      ...draft,
                      savedSchemes: (draft.savedSchemes ?? []).filter((x) => x.id !== s.id),
                    })
                  }
                >
                  <Icon name="close" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <label>
        添加聊天背景图（外部导入）
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => void handleBackgroundImage(e.target.files?.[0])}
        />
      </label>
      {draft.background && (
        <div className="bg-preview-row">
          <img className="background-preview" src={draft.background} alt="背景预览" />
          <button type="button" onClick={() => updateDraft({...draft, background: undefined})}>
            移除背景图
          </button>
        </div>
      )}

      {error && (
        <p role="alert" className="error" onClick={() => ErrorText('')}>
          {error}
        </p>
      )}
      {status && (
        <p role="status" className="hint">
          {status}
        </p>
      )}

      <div className="dialog-actions">
        <button
          type="button"
          className="btn-primary"
          disabled={busy}
          onClick={() => void commit(draft)}
        >
          <Icon name="check" /> 保存外观
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const reset: Appearance = {
              ...defaultAppearance,
              savedSchemes: draft.savedSchemes,
            };
            Draft(reset);
            void commit(reset);
          }}
        >
          <Icon name="refresh" /> 恢复默认主题
        </button>
      </div>
    </div>
  );
}

export function AppearancePanel({
  value,
  repository,
  onChange,
  onClose,
}: {
  value: Appearance;
  repository: Repository;
  onChange: (value: Appearance) => void;
  onClose: () => void;
}) {
  return (
    <Modal label="外观设置" onClose={onClose}>
      <div className="heading">
        <h2>外观设置</h2>
        <button type="button" className="icon-close-btn" aria-label="关闭" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      <AppearanceEditor value={value} repository={repository} onChange={onChange} onDone={onClose} />
    </Modal>
  );
}
