export const BACK_GUARD_STATE_KEY = '__gloamingBackGuard';
export const BACK_GUARD_SEQ_KEY = '__gloamingBackGuardSeq';
export const MAX_ACTIVATED_GUARD_DEPTH = 3;
export const GESTURE_ARM_COOLDOWN_MS = 120;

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
  | { action: 'stay-home'; repushSentinel: true };

/**
 * Pure hierarchical in-app back coordinator (back-only, never exits the app):
 * 1. Block navigation while a save mutation is busy
 * 2. Close topmost modal/dialog if any
 * 3. Leave active conversation back to home list
 * 4. Step back inside mobile workspace (character detail -> contacts, secondary tab -> contacts)
 * 5. At root home, stay inside the app (never call history.back() to exit)
 */
export function createMobileBackCoordinator() {
  return {
    handlePopState(ctx: MobileBackContext): MobileBackOutcome {
      if (ctx.isBusy?.()) {
        return { action: 'busy-blocked', repushSentinel: true };
      }
      if (ctx.closeTopModal()) {
        return { action: 'modal-closed', repushSentinel: true };
      }
      if (ctx.leaveActiveChat()) {
        return { action: 'chat-left', repushSentinel: true };
      }
      if (ctx.stepMobileWorkspaceBack()) {
        return { action: 'workspace-step-back', repushSentinel: true };
      }
      return { action: 'stay-home', repushSentinel: true };
    },
  };
}

export function pushBackGuardSentinel(
  win: Window | undefined = typeof window !== 'undefined' ? window : undefined,
  options?: { force?: boolean; seq?: number },
): boolean {
  if (!win?.history?.pushState) return false;
  try {
    const current = (win.history.state && typeof win.history.state === 'object') ? win.history.state : {};
    if (!options?.force && (current as Record<string, unknown>)[BACK_GUARD_STATE_KEY] === true) return false;
    const nextState: Record<string, unknown> = {
      ...(current as Record<string, unknown>),
      [BACK_GUARD_STATE_KEY]: true,
    };
    if (options?.seq !== undefined) {
      nextState[BACK_GUARD_SEQ_KEY] = options.seq;
    }
    win.history.pushState(nextState, '', win.location.href);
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
  navigator?: {
    userActivation?: {
      hasBeenActive: boolean;
      isActive: boolean;
    };
  };
  addEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void;
  removeEventListener: (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => void;
}

export interface InstallMobileBackGuardOptions {
  maxActivatedDepth?: number;
  getContext: () => MobileBackContext;
  onOutcome?: (outcome: MobileBackOutcome) => void;
  now?: () => number;
}

/**
 * Installs a back-only mobile navigation guard that works safely with Chromium's
 * History Manipulation Intervention:
 * - Never poisons Entry 0 by pushing before user activation when `navigator.userActivation` is present and inactive.
 * - On real activation-triggering user gestures (`touchend`, `pointerup`, `click`, `keydown`), builds a
 *   small bounded cushion (up to `maxActivatedDepth`, default 3) of genuine user-activated history entries
 *   so Android left/right edge-back swipes are never skipped by Chrome.
 * - On `popstate`, only performs in-app back navigation and NEVER calls `history.back()` to exit the app.
 */
export function installMobileBackGuard(
  win: MobileBackGuardWindowLike | undefined,
  options: InstallMobileBackGuardOptions,
): () => void {
  if (!win) return () => {};
  const coordinator = createMobileBackCoordinator();
  const maxDepth = Math.max(1, options.maxActivatedDepth ?? MAX_ACTIVATED_GUARD_DEPTH);
  const getNow = options.now ?? (() => Date.now());
  let activatedDepth = 0;
  let seq = 0;
  let lastArmedAt = -Infinity;

  const userActivation = win.navigator?.userActivation;
  if (!userActivation || userActivation.hasBeenActive) {
    if (pushBackGuardSentinel(win as unknown as Window, { force: false, seq: ++seq })) {
      if (userActivation?.isActive) activatedDepth = 1;
    }
  }

  const armOnUserGesture = () => {
    const ua = win.navigator?.userActivation;
    if (ua && !ua.isActive) return;
    if (activatedDepth >= maxDepth) return;
    const now = getNow();
    if (now - lastArmedAt < GESTURE_ARM_COOLDOWN_MS) return;
    if (pushBackGuardSentinel(win as unknown as Window, { force: true, seq: ++seq })) {
      activatedDepth += 1;
      lastArmedAt = now;
    }
  };

  const gestureEvents = ['touchend', 'pointerup', 'click', 'keydown'] as const;
  for (const evt of gestureEvents) {
    win.addEventListener(evt, armOnUserGesture, { capture: true, passive: true });
  }

  const onPopState = () => {
    activatedDepth = Math.max(0, activatedDepth - 1);
    const outcome = coordinator.handlePopState(options.getContext());
    if (outcome.repushSentinel && activatedDepth === 0) {
      pushBackGuardSentinel(win as unknown as Window, { force: true, seq: ++seq });
    }
    options.onOutcome?.(outcome);
  };

  win.addEventListener('popstate', onPopState);
  return () => {
    for (const evt of gestureEvents) {
      win.removeEventListener(evt, armOnUserGesture, { capture: true });
    }
    win.removeEventListener('popstate', onPopState);
  };
}
