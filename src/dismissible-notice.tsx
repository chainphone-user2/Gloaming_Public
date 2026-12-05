import {useEffect,useRef,useState,type ReactNode} from 'react';
import {Icon} from './icon';
import {classifyDocumentClickTarget,createDoubleTapTracker} from './services/double-tap-dismiss';

/**
 * Cumulative 2-tap screen dismissal hook for any active alert/status popup or banner.
 * Arms after the current click cycle so the click that spawned the notice never counts as tap 1.
 */
export function useDoubleTapDismiss(
  active: boolean,
  onDismiss: () => void,
  resetKey?: string | number | null,
  surfaceRef?: React.RefObject<HTMLElement | null>
): number {
  const [taps, setTaps] = useState(0);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;

  useEffect(() => {
    if (!active) {
      setTaps(0);
      return;
    }
    const tracker = createDoubleTapTracker();
    setTaps(0);
    let armed = false;
    const armTimer = window.setTimeout(() => {
      armed = true;
    }, 0);

    const onDocClick = (event: MouseEvent) => {
      if (!armed) return;
      const flags = classifyDocumentClickTarget(event.target, surfaceRef?.current ?? null);
      const outcome = tracker.registerTap(flags);
      if (outcome === 'dismiss') {
        setTaps(0);
        dismissRef.current();
      } else if (outcome === 'armed') {
        setTaps(tracker.taps);
      }
    };

    document.addEventListener('click', onDocClick, false);
    return () => {
      window.clearTimeout(armTimer);
      document.removeEventListener('click', onDocClick, false);
    };
  }, [active, resetKey, surfaceRef]);

  return taps;
}

export function FloatingToast({
  kind,
  message,
  onDismiss,
  actions,
  leadingIcon,
}: {
  kind: 'error' | 'status';
  message: string;
  onDismiss: () => void;
  actions?: ReactNode;
  leadingIcon?: ReactNode;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const taps = useDoubleTapDismiss(Boolean(message), onDismiss, `${kind}:${message}`, surfaceRef);

  if (!message) return null;

  return (
    <div
      ref={surfaceRef}
      role={kind === 'error' ? 'alert' : 'status'}
      data-double-tap-notice="true"
      className={
        (kind === 'error' ? 'error floating-alert-toast' : 'floating-status-toast') +
        ' is-dismissible' +
        (taps === 1 ? ' is-tap-armed' : '')
      }
      title="轻触屏幕两次关闭，或点击右侧按钮立即关闭"
    >
      {leadingIcon}
      <div className="floating-toast-copy">
        <span>{message}</span>
        <small className="floating-toast-hint">
          {taps === 1 ? '再点击屏幕一次即可关闭' : '点击屏幕两次可关闭'}
        </small>
      </div>
      {actions && (
        <div className="floating-toast-actions" data-toast-action="true">
          {actions}
        </div>
      )}
      <button
        type="button"
        className="floating-toast-close"
        data-toast-close="true"
        aria-label="关闭提示"
        title="关闭"
        onClick={e => {
          e.stopPropagation();
          onDismiss();
        }}
      >
        <Icon name="close"/>
      </button>
    </div>
  );
}

export function DismissibleBanner({
  kind = 'status',
  message,
  onDismiss,
  className = '',
}: {
  kind?: 'error' | 'status';
  message: string;
  onDismiss: () => void;
  className?: string;
}) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const taps = useDoubleTapDismiss(Boolean(message), onDismiss, `${kind}:${message}`, surfaceRef);

  if (!message) return null;

  const baseClass = kind === 'error' ? 'error inline-dismissible-banner' : 'hint inline-dismissible-banner';

  return (
    <div
      ref={surfaceRef}
      role={kind === 'error' ? 'alert' : 'status'}
      data-double-tap-notice="true"
      className={`${baseClass} is-dismissible${taps === 1 ? ' is-tap-armed' : ''}${className ? ' ' + className : ''}`}
      title="点击屏幕两次可关闭"
    >
      <span className="inline-banner-text">
        {message}
        {taps === 1 && <em className="inline-banner-hint"> · 再点一次关闭</em>}
      </span>
      <button
        type="button"
        className="inline-banner-close"
        data-toast-close="true"
        aria-label="关闭提示"
        title="关闭"
        onClick={e => {
          e.stopPropagation();
          onDismiss();
        }}
      >
        <Icon name="close"/>
      </button>
    </div>
  );
}
