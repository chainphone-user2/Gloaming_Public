export type DoubleTapOutcome = 'ignore' | 'armed' | 'dismiss';

export interface DoubleTapTracker {
  readonly taps: number;
  reset: () => void;
  registerTap: (opts?: { isCloseButton?: boolean; isInteractiveAction?: boolean }) => DoubleTapOutcome;
}

/**
 * Pure cumulative 2-tap dismissal state machine (no time window limit).
 * - Clicking an explicit close button ('×') dismisses immediately on 1 tap.
 * - Clicking an interactive action button inside an alert is ignored.
 * - Any other tap increments the cumulative count; 2 taps dismisses the alert.
 */
export function createDoubleTapTracker(): DoubleTapTracker {
  let count = 0;
  return {
    get taps() {
      return count;
    },
    reset() {
      count = 0;
    },
    registerTap(opts = {}) {
      if (opts.isCloseButton) {
        count = 0;
        return 'dismiss';
      }
      if (opts.isInteractiveAction) {
        return 'ignore';
      }
      count += 1;
      if (count >= 2) {
        count = 0;
        return 'dismiss';
      }
      return 'armed';
    },
  };
}

const INTERACTIVE_TARGET_SELECTOR = [
  '[data-toast-action="true"]',
  'button',
  'a[href]',
  'input',
  'select',
  'textarea',
  'label',
  'summary',
  '[role="button"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[contenteditable="true"]',
].join(',');

export function classifyDocumentClickTarget(
  target: EventTarget | null,
  surfaceEl: Element | null
): { isCloseButton: boolean; isInteractiveAction: boolean } {
  if (!(target instanceof Element)) {
    return { isCloseButton: false, isInteractiveAction: false };
  }
  if (surfaceEl && surfaceEl.contains(target)) {
    if (target.closest('[data-toast-close="true"]')) {
      return { isCloseButton: true, isInteractiveAction: false };
    }
  }
  if (target.closest(INTERACTIVE_TARGET_SELECTOR)) {
    return { isCloseButton: false, isInteractiveAction: true };
  }
  return { isCloseButton: false, isInteractiveAction: false };
}
