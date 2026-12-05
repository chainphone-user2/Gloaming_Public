export const DOUBLE_BACK_EXIT_WINDOW_MS = 2200;

export const BACK_GUARD_STATE_KEY = '__gloamingBackGuard';

export interface MobileBackContext {
  closeTopModal: () => boolean;
  leaveActiveChat: () => boolean;
  stepMobileWorkspaceBack: () => boolean;
  isBusy?: () => boolean;
}

export type MobileBackOutcome =
  | { action: 'modal-closed'; repushSentinel: true }
  | { action: 'chat-left'; repushSentinel: true }
  | { action: 'workspace-step-back'; repushSentinel: true }
  | { action: 'busy-blocked'; repushSentinel: true }
  | { action: 'arm-exit'; repushSentinel: true; message: string }
  | { action: 'exit'; repushSentinel: false };

/**
 * Pure WeChat-style hierarchical back coordinator:
 * 1. Close topmost modal/dialog if any
 * 2. Leave active conversation back to home list
 * 3. Step back inside mobile workspace (character detail -> contacts, secondary tab -> contacts)
 * 4. At root home, require a second back gesture within 2.2s to exit ("再滑一次退出应用")
 */
export function createMobileBackCoordinator(windowMs = DOUBLE_BACK_EXIT_WINDOW_MS) {
  let exitArmedUntil = 0;

  return {
    handlePopState(ctx: MobileBackContext, now = Date.now()): MobileBackOutcome {
      if (ctx.closeTopModal()) {
        exitArmedUntil = 0;
        return { action: 'modal-closed', repushSentinel: true };
      }
      if (ctx.isBusy?.()) {
        exitArmedUntil = 0;
        return { action: 'busy-blocked', repushSentinel: true };
      }
      if (ctx.leaveActiveChat()) {
        exitArmedUntil = 0;
        return { action: 'chat-left', repushSentinel: true };
      }
      if (ctx.stepMobileWorkspaceBack()) {
        exitArmedUntil = 0;
        return { action: 'workspace-step-back', repushSentinel: true };
      }
      if (now < exitArmedUntil) {
        exitArmedUntil = 0;
        return { action: 'exit', repushSentinel: false };
      }
      exitArmedUntil = now + windowMs;
      return { action: 'arm-exit', repushSentinel: true, message: '再滑一次退出应用' };
    },
    reset() {
      exitArmedUntil = 0;
    },
    isExitArmed(now = Date.now()): boolean {
      return now < exitArmedUntil;
    },
  };
}

export function pushBackGuardSentinel(win: Window | undefined = typeof window !== 'undefined' ? window : undefined): boolean {
  if (!win?.history?.pushState) return false;
  try {
    const current = (win.history.state && typeof win.history.state === 'object') ? win.history.state : {};
    if ((current as Record<string, unknown>)[BACK_GUARD_STATE_KEY] === true) return false;
    win.history.pushState({ ...current, [BACK_GUARD_STATE_KEY]: true }, '', win.location.href);
    return true;
  } catch {
    return false;
  }
}

export interface MobileBackGuardWindowLike {
  history: {
    state: unknown;
    pushState: (data: unknown, unused: string, url?: string | URL | null) => void;
    back: () => void;
  };
  location: { href: string };
  addEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => void;
}

export interface InstallMobileBackGuardOptions {
  windowMs?: number;
  getContext: () => MobileBackContext;
  onOutcome?: (outcome: MobileBackOutcome) => void;
  onExit?: () => void;
  now?: () => number;
}

/**
 * Installs the single-sentinel WeChat-style back guard on a window-like host.
 * - Re-arms the sentinel on the first user gesture (for mobile browsers that ignore pushState prior to user activation).
 * - Prevents popstate re-entry once double-back exit triggers by setting `exiting = true` and detaching the popstate listener before calling `history.back()`.
 */
export function installMobileBackGuard(
  win: MobileBackGuardWindowLike | undefined,
  options: InstallMobileBackGuardOptions,
): () => void {
  if (!win) return () => {};
  const coordinator = createMobileBackCoordinator(options.windowMs ?? DOUBLE_BACK_EXIT_WINDOW_MS);
  const getNow = options.now ?? (() => Date.now());
  let exiting = false;

  pushBackGuardSentinel(win as unknown as Window);

  const armSentinelOnGesture = () => {
    if (!exiting) pushBackGuardSentinel(win as unknown as Window);
  };
  win.addEventListener('pointerdown', armSentinelOnGesture, { once: true, passive: true });

  const onPopState = () => {
    if (exiting) return;
    const outcome = coordinator.handlePopState(options.getContext(), getNow());
    if (outcome.repushSentinel) {
      pushBackGuardSentinel(win as unknown as Window);
    }
    if (outcome.action === 'exit') {
      exiting = true;
      win.removeEventListener('popstate', onPopState);
      options.onExit?.();
      win.history.back();
      return;
    }
    options.onOutcome?.(outcome);
  };

  win.addEventListener('popstate', onPopState);
  return () => {
    win.removeEventListener('pointerdown', armSentinelOnGesture);
    win.removeEventListener('popstate', onPopState);
  };
}

