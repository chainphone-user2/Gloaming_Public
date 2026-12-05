import { useEffect, useState } from 'react';
import { buildOpeningGuideTemplate } from './core/guide';
import { expandDisplayMacros } from './services/macros';

export interface OpeningGuideCardProps {
  sessionId: string;
  characterName: string;
  userName: string;
  macroUserName?: string;
  originalFirstMessage?: string;
  initialGuideText?: string;
  onGuideTextChange?: (text: string) => void;
  busy: boolean;
  readOnly?: boolean;
  onGenerateOpening: (guideText: string) => void;
  onUseManualOpening: (fullText: string) => Promise<void>;
}

export function OpeningGuideCard({
  sessionId,
  characterName,
  userName,
  macroUserName,
  originalFirstMessage,
  initialGuideText,
  onGuideTextChange,
  busy,
  readOnly = false,
  onGenerateOpening,
  onUseManualOpening,
}: OpeningGuideCardProps) {
  const [mode, setMode] = useState<'guide' | 'manual'>('guide');
  const [guideText, setGuideText] = useState(
    () => initialGuideText ?? buildOpeningGuideTemplate(characterName, userName),
  );
  const [manualText, setManualText] = useState('');

  useEffect(() => {
    setMode('guide');
    setGuideText(initialGuideText ?? buildOpeningGuideTemplate(characterName, userName));
    setManualText('');
  }, [sessionId, characterName, userName]);

  function updateGuideText(next: string) {
    setGuideText(next);
    onGuideTextChange?.(next);
  }

  const rawGreeting = originalFirstMessage?.trim() ?? '';
  const cardGreeting = rawGreeting ? expandDisplayMacros(rawGreeting, characterName, macroUserName ?? userName) : '';

  return (
    <section className="opening-guide-card" aria-label="本局开场引导">
      <div className="opening-guide-header">
        <div>
          <h3>本局开场</h3>
          <small className="hint">
            结合人设、背景、心理参数与世界书开启第一幕；也可以直接手写开场全文。
          </small>
        </div>
        <div className="opening-guide-tabs" role="tablist" aria-label="开场方式">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'guide'}
            className={mode === 'guide' ? 'is-active' : undefined}
            disabled={busy}
            onClick={() => setMode('guide')}
          >
            AI 生成开场
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'manual'}
            className={mode === 'manual' ? 'is-active' : undefined}
            disabled={busy}
            onClick={() => setMode('manual')}
          >
            自己写开场全文
          </button>
        </div>
      </div>

      {mode === 'guide' ? (
        <div className="opening-guide-body">
          <label>
            <span className="sr-only">开场引导内容</span>
            <textarea
              rows={6}
              disabled={busy || readOnly}
              value={guideText}
              onChange={e => updateGuideText(e.target.value)}
            />
          </label>
          <div className="opening-guide-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={busy || readOnly}
              onClick={() => onGenerateOpening(guideText)}
            >
              AI 自动生成开场
            </button>
            <button
              type="button"
              disabled={busy || readOnly}
              onClick={() => updateGuideText(buildOpeningGuideTemplate(characterName, userName))}
            >
              重置模板
            </button>
            {cardGreeting && (
              <button
                type="button"
                disabled={busy || readOnly}
                onClick={() => void onUseManualOpening(cardGreeting)}
              >
                使用原卡开场白
              </button>
            )}
          </div>
          {cardGreeting && (
            <details className="opening-card-greeting-preview">
              <summary>查看原卡自带开场白（保留原件未改动）</summary>
              <p className="card-text">{cardGreeting}</p>
            </details>
          )}
        </div>
      ) : (
        <div className="opening-guide-body">
          <label>
            <span className="sr-only">开场全文</span>
            <textarea
              rows={7}
              disabled={busy || readOnly}
              value={manualText}
              onChange={e => setManualText(e.target.value)}
              placeholder="在此输入或粘贴第一楼开场正文，确认后直接写入对话…"
            />
          </label>
          <div className="opening-guide-actions">
            <button
              type="button"
              className="btn-primary"
              disabled={busy || readOnly || !manualText.trim()}
              onClick={() => void onUseManualOpening(manualText.trim())}
            >
              确认作为开场
            </button>
            {cardGreeting && (
              <button
                type="button"
                disabled={busy || readOnly}
                onClick={() => setManualText(cardGreeting)}
              >
                填入原卡开场白
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
