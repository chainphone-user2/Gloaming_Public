import { useRef, useState } from 'react';
import { DismissibleBanner } from './dismissible-notice';
import { Icon } from './icon';
import type { Repository } from './data/repository';
import {
  compileBardPackage,
  importCompiledBardPackage,
  parseBardStyleFileContent,
  saveCompiledBardToLibrary,
  type BardStyleSourceMode,
  type CompiledBardPackage,
} from './services/workshop-bard';
import { findWorkspaceImportDuplicate } from './services/workshop';
import { findWorkshopLibraryDuplicate } from './services/workshop-store';
import type { Workspace } from './services/workspace';

interface PendingBardDuplicate {
  action: 'library' | 'import';
  title: string;
  detail: string;
  existingId?: string;
}

export function WorkshopBardView({
  repository,
  workspace,
  onChanged,
  onBusyChange,
}: {
  repository: Repository;
  workspace: Workspace;
  onChanged: () => Promise<void> | void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [authorName, setAuthorName] = useState('');
  const [biography, setBiography] = useState('');
  const [styleSource, setStyleSource] = useState('');
  const [styleSourceMode, setStyleSourceMode] = useState<BardStyleSourceMode>('prompt');
  const [styleFileName, setStyleFileName] = useState('');
  const [storyTopic, setStoryTopic] = useState('');
  const [compiling, setCompiling] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [modelLabel, setModelLabel] = useState('');
  const [pkg, setPkg] = useState<CompiledBardPackage | null>(null);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [pendingDuplicate, setPendingDuplicate] = useState<PendingBardDuplicate | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const styleFileInputRef = useRef<HTMLInputElement | null>(null);

  const busy = compiling || saving || importing;

  function setBusyFlag(nextCompiling: boolean, nextSaving: boolean, nextImporting: boolean) {
    setCompiling(nextCompiling);
    setSaving(nextSaving);
    setImporting(nextImporting);
    onBusyChange?.(nextCompiling || nextSaving || nextImporting);
  }

  async function handleStyleFileSelected(file: File | undefined) {
    if (!file) return;
    setError('');
    try {
      const rawText = await file.text();
      if (!rawText.trim()) {
        setError(`文件「${file.name}」内容为空。`);
        return;
      }
      const parsed = parseBardStyleFileContent(rawText, file.name);
      setStyleSource(parsed.text);
      setStyleSourceMode(parsed.suggestedMode);
      setStyleFileName(file.name);
      setStatus(
        parsed.suggestedMode === 'prompt'
          ? `已载入文风 Prompt 文件「${file.name}」（${parsed.text.length} 字），编译时将原文直挂至专属预设。`
          : `已载入作品节选文件「${file.name}」（${parsed.text.length} 字），编译时将提取文体指纹并保留参照节选。`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  async function runCompile() {
    if (busy) return;
    if (!authorName.trim() && !biography.trim()) {
      setError('请先填写作家姓名（如「汪曾祺」「博尔赫斯」或自设作家名）。');
      return;
    }
    setError('');
    setStatus('');
    setPendingDuplicate(null);
    setStreamingText('');
    setBusyFlag(true, false, false);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const res = await compileBardPackage({
        repository,
        authorName,
        biography,
        styleSource,
        styleSourceMode,
        styleFileName: styleFileName || undefined,
        storyTopic,
        signal: controller.signal,
        onText: partial => setStreamingText(partial),
      });
      setPkg(res.pkg);
      setModelLabel(res.modelLabel);
      setStatus(
        res.pkg.directPromptMounted
          ? `已生成游吟诗人「${res.pkg.authorName}」三件套：你的语言风格 Prompt 已无损直挂至专属预设。`
          : `已生成游吟诗人「${res.pkg.authorName}」三件套：人物卡 + ${res.pkg.worldBook.entries.length} 条知识与文风档案 + 专属叙事预设层。`,
      );
    } catch (e) {
      if (controller.signal.aborted) {
        setStatus('已停止本次游吟诗人生成。');
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      abortRef.current = null;
      setStreamingText('');
      setBusyFlag(false, false, false);
    }
  }

  async function executeSaveToLibrary(overwriteByName: boolean) {
    if (!pkg || busy) return;
    setError('');
    setStatus('');
    setPendingDuplicate(null);
    setBusyFlag(false, true, false);
    try {
      const items = await saveCompiledBardToLibrary(repository, pkg, { overwriteByName });
      await onChanged();
      setStatus(
        overwriteByName
          ? `已覆盖更新「${pkg.authorName}」的 ${items.length} 项工坊资料。`
          : `已将「${pkg.authorName}」的 ${items.length} 项游吟诗人资料存入工坊资料库。`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyFlag(false, false, false);
    }
  }

  async function handleSaveToLibrary() {
    if (!pkg || busy) return;
    setError('');
    setStatus('');
    const dup = await findWorkshopLibraryDuplicate(repository, {
      kind: 'character',
      name: `${pkg.authorName} · 游吟诗人`,
      payloadJson: JSON.stringify({ character: pkg.character, worldbook: pkg.worldBook }, null, 2),
    });
    if (dup) {
      setPendingDuplicate({
        action: 'library',
        title: `工坊资料库中已存在「${dup.item.name}」`,
        detail:
          dup.reason === 'same_content'
            ? '检测到相同内容的游吟诗人资料，是否覆盖更新现有项，还是另存为新副本？'
            : '检测到同名游吟诗人资料，是否覆盖更新现有项，还是另存为新副本？',
      });
      return;
    }
    await executeSaveToLibrary(false);
  }

  async function executeImportIntoTheater(overwriteCharacterId?: string) {
    if (!pkg || busy) return;
    setError('');
    setStatus('');
    setPendingDuplicate(null);
    setBusyFlag(false, false, true);
    try {
      const res = await importCompiledBardPackage(workspace, repository, pkg, {
        createMainSession: true,
        saveToLibrary: true,
        overwriteCharacterId,
        overwriteLibrary: Boolean(overwriteCharacterId),
      });
      await onChanged();
      const parts = [
        overwriteCharacterId ? `已更新游吟诗人「${res.character.name}」` : `人物卡「${res.character.name}」`,
        res.worldBook ? `知识文风世界书（${res.worldBook.entries.length} 条）` : '',
        res.presetResult ? `专属绑定预设「${res.presetResult.presetName}」` : '',
        res.mainSession ? `故事集会话「${res.mainSession.title}」` : '',
      ].filter(Boolean);
      setStatus(`游吟诗人导入成功：${parts.join(' + ')}。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyFlag(false, false, false);
    }
  }

  async function handleImportIntoTheater() {
    if (!pkg || busy) return;
    setError('');
    setStatus('');
    const dup = await findWorkspaceImportDuplicate(repository, 'character', {
      character: pkg.character,
      worldBook: pkg.worldBook,
    });
    if (dup) {
      setPendingDuplicate({
        action: 'import',
        existingId: dup.id,
        title: `剧场中已存在同名人物卡「${dup.name}」`,
        detail: '选择「覆盖更新现有项」将更新该作家卡及其绑定的世界书与游吟诗人预设，选择「仍保留为新副本」则会创建一份新人物卡。',
      });
      return;
    }
    await executeImportIntoTheater(undefined);
  }

  return (
    <div className="workshop-wizard-shell">
      <DismissibleBanner kind="error" message={error} onDismiss={() => setError('')} />
      <DismissibleBanner kind="status" message={status} onDismiss={() => setStatus('')} />

      <section className="workshop-wizard-card" aria-label="游吟诗人创作台">
        <div className="workshop-col-header">
          <strong>
            游吟诗人 · 作家叙事卡{modelLabel ? ` · ${modelLabel}` : ''}
          </strong>
          {compiling && (
            <button type="button" onClick={() => abortRef.current?.abort()}>
              <Icon name="stop" /> 停止生成
            </button>
          )}
        </div>

        <div className="workshop-bard-grid">
          <label>
            作家姓名
            <input
              type="text"
              disabled={busy}
              placeholder="例：博尔赫斯 / 张爱玲 / 汪曾祺 / 自设作家名"
              value={authorName}
              onChange={e => setAuthorName(e.target.value)}
            />
          </label>

          <label>
            偏好题材（选填）
            <input
              type="text"
              disabled={busy}
              placeholder="例：短篇奇幻寓言、民国市井风物、冷硬派雨夜探案……"
              value={storyTopic}
              onChange={e => setStoryTopic(e.target.value)}
            />
          </label>
        </div>

        <label>
          生平与背景（选填）
          <textarea
            rows={3}
            disabled={busy}
            placeholder="填写作家生平经历、时代视域、审美癖好或自设作家背景（真实作家可留空自动补全）……"
            value={biography}
            onChange={e => setBiography(e.target.value)}
          />
        </label>

        <div className="workshop-bard-style-field">
          <div className="workshop-bard-style-head">
            <span>作品节选 或 文风 Prompt（选填）</span>
            <div className="workshop-bard-style-tools">
              <div className="workshop-mode-switch" role="radiogroup" aria-label="文风原料类型">
                <button
                  type="button"
                  role="radio"
                  aria-checked={styleSourceMode === 'prompt'}
                  disabled={busy}
                  className={'workshop-mode-pill' + (styleSourceMode === 'prompt' ? ' is-active' : '')}
                  onClick={() => setStyleSourceMode('prompt')}
                >
                  文风 Prompt
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={styleSourceMode === 'excerpt'}
                  disabled={busy}
                  className={'workshop-mode-pill' + (styleSourceMode === 'excerpt' ? ' is-active' : '')}
                  onClick={() => setStyleSourceMode('excerpt')}
                >
                  作品节选
                </button>
              </div>
              <input
                ref={styleFileInputRef}
                type="file"
                accept=".txt,.md,.markdown,.json,text/plain,text/markdown,application/json"
                style={{ display: 'none' }}
                onChange={e => {
                  const file = e.target.files?.[0];
                  e.currentTarget.value = '';
                  void handleStyleFileSelected(file);
                }}
              />
              <button
                type="button"
                className="workshop-text-btn"
                disabled={busy}
                onClick={() => styleFileInputRef.current?.click()}
              >
                导入文件 (.txt/.md/.json)
              </button>
              {styleSource && (
                <button
                  type="button"
                  className="workshop-text-btn"
                  disabled={busy}
                  onClick={() => {
                    setStyleSource('');
                    setStyleFileName('');
                  }}
                >
                  清空
                </button>
              )}
            </div>
          </div>

          {styleFileName && (
            <small className="hint">
              已载入文件：{styleFileName}（{styleSource.length} 字）
            </small>
          )}

          <textarea
            aria-label="作品节选或语言风格 Prompt"
            rows={6}
            disabled={busy}
            placeholder={
              styleSourceMode === 'prompt'
                ? '粘贴或导入已生成的语言风格 Prompt（如 Stylometric Style Transfer 提示词）。将启用极简裸挂模式：原文一字未改直挂为唯一文风层，不叠加多余世界书或补丁块……'
                : '粘贴或导入 500~2000 字作家真实作品节选。编译时将提取句法/节奏/意象指纹，并在世界书中保留参照节选……'
            }
            value={styleSource}
            onChange={e => setStyleSource(e.target.value)}
          />
        </div>

        <div className="workshop-import-actions">
          <button
            type="button"
            className="btn-primary"
            disabled={busy || (!authorName.trim() && !biography.trim())}
            onClick={() => void runCompile()}
          >
            <Icon name="send" /> {compiling ? '正在编译游吟诗人…' : pkg ? '重新编译游吟诗人' : '生成游吟诗人三件套'}
          </button>
        </div>

        {compiling && streamingText && (
          <pre className="workshop-spec-json-preview">{streamingText.slice(-1600)}</pre>
        )}
      </section>

      {pkg && (
        <section className="workshop-wizard-card" aria-label="游吟诗人产物预览">
          <div className="workshop-col-header">
            <strong>
              {pkg.authorName} · 游吟诗人三件套
            </strong>
            {pkg.tagline && <span className="hint">{pkg.tagline}</span>}
          </div>

          <div className="workshop-bard-preview">
            <div className="workshop-bard-block">
              <h4>{pkg.directPromptMounted ? '极简作家名片（裸挂模式）' : '人物卡（作家讲述者）'}</h4>
              <p><b>{pkg.directPromptMounted ? '生平简介：' : '气质与视域：'}</b>{pkg.character.description}</p>
              {pkg.character.personality && <p><b>写作癖好：</b>{pkg.character.personality}</p>}
              {pkg.character.firstMessage && <p><b>开场白：</b>{pkg.character.firstMessage}</p>}
            </div>

            {pkg.worldBook.entries.length > 0 ? (
              <div className="workshop-bard-block">
                <h4>知识面与文风世界书 · {pkg.worldBook.title}（{pkg.worldBook.entries.length} 条）</h4>
                <ul>
                  {pkg.worldBook.entries.map((entry, idx) => (
                    <li key={idx}>
                      <b>{entry.title}</b>
                      <span>（{entry.mode === 'always' ? '常驻' : `关键词：${entry.keywords.join(' / ')}`}）</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className="workshop-bard-block">
                <h4>世界书与底座精简</h4>
                <p className="hint">极简裸挂模式：已省略多余的文风总结世界书、写作癖好复述与游吟诗人底座说教，把全部模型注意力留给你的原 Prompt。</p>
              </div>
            )}

            <div className="workshop-bard-block">
              <h4>
                专属叙事预设层 · {pkg.stylePack.name}（{pkg.stylePack.blocks.length} 段
                {pkg.directPromptMounted ? ' · 原文一字未改直挂' : ''}）
              </h4>
              <ul>
                {pkg.stylePack.blocks.map((block, idx) => (
                  <li key={idx}>
                    <b>{block.name}</b>
                    {pkg.directPromptMounted && idx === 0 ? (
                      <details style={{ marginTop: 4 }}>
                        <summary>展开核对直挂原文（共 {block.content.length} 字 · 一字未改）</summary>
                        <pre className="workshop-spec-json-preview" style={{ whiteSpace: 'pre-wrap' }}>{block.content}</pre>
                      </details>
                    ) : (
                      <>
                        ：{block.content.slice(0, 120)}
                        {block.content.length > 120 ? '…' : ''}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {pendingDuplicate && (
            <div className="workshop-duplicate-box" role="alert">
              <strong>{pendingDuplicate.title}</strong>
              <p>{pendingDuplicate.detail}</p>
              <div className="inline-actions-row">
                <button
                  type="button"
                  className="btn-primary"
                  disabled={busy}
                  onClick={() => {
                    if (pendingDuplicate.action === 'library') {
                      void executeSaveToLibrary(true);
                    } else {
                      void executeImportIntoTheater(pendingDuplicate.existingId);
                    }
                  }}
                >
                  覆盖更新现有项
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (pendingDuplicate.action === 'library') {
                      void executeSaveToLibrary(false);
                    } else {
                      void executeImportIntoTheater(undefined);
                    }
                  }}
                >
                  仍保留为新副本
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setPendingDuplicate(null)}
                >
                  取消
                </button>
              </div>
            </div>
          )}

          <div className="workshop-import-actions">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveToLibrary()}
            >
              <Icon name="archive" /> {saving ? '正在存入…' : '存入工坊资料'}
            </button>
            <button
              type="button"
              className="btn-primary"
              disabled={busy}
              onClick={() => void handleImportIntoTheater()}
            >
              <Icon name="check" /> {importing ? '正在导入…' : '一键导入剧场（自动绑定预设与世界书）'}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
