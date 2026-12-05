import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import test from 'node:test';
import {
  classifyDocumentClickTarget,
  createDoubleTapTracker,
} from '../src/services/double-tap-dismiss';
import {
  BACK_GUARD_STATE_KEY,
  createMobileBackCoordinator,
  GESTURE_ARM_COOLDOWN_MS,
  installMobileBackGuard,
  MAX_ACTIVATED_GUARD_DEPTH,
  pushBackGuardSentinel,
  type MobileBackGuardWindowLike,
} from '../src/services/mobile-back-guard';
import {
  detectEdgeBackSwipe,
  detectEdgeSide,
  detectHomeTabSwipe,
  isEditableOrIgnoredSwipeTarget,
  isHomeTabBlockedTarget,
  stepHomeTab,
} from '../src/services/swipe-gesture';

test('WeChat-style rightward-only swipe-back rejects leftward drags and short, slow, or slanted vertical scrolling gestures', () => {
  assert.equal(detectEdgeSide(10, 390), 'left');
  assert.equal(detectEdgeSide(380, 390), 'right');
  assert.equal(detectEdgeSide(180, 390), null);

  // Rightward brisk flick -> accepted (exits chat to contacts / returns secondary modal)
  assert.deepEqual(
    detectEdgeBackSwipe({startX: 110, startY: 300, endX: 245, endY: 310, durationMs: 220, viewportWidth: 390}),
    {matched: true, edge: 'left'}
  );

  // Leftward brisk flick -> rejected (WeChat-style rightward-only prevents accidental exit)
  assert.deepEqual(
    detectEdgeBackSwipe({startX: 280, startY: 300, endX: 120, endY: 294, durationMs: 200, viewportWidth: 390}),
    {matched: false}
  );

  // Deliberate slow rightward drag past ~32% viewport threshold -> accepted
  assert.deepEqual(
    detectEdgeBackSwipe({startX: 60, startY: 300, endX: 210, endY: 310, durationMs: 900, viewportWidth: 390}),
    {matched: true, edge: 'left'}
  );

  // Too short / casual twitch -> rejected
  assert.deepEqual(
    detectEdgeBackSwipe({startX: 120, startY: 300, endX: 205, endY: 304, durationMs: 150, viewportWidth: 390}),
    {matched: false}
  );

  // Slanted vertical scroll -> rejected
  assert.deepEqual(
    detectEdgeBackSwipe({startX: 120, startY: 200, endX: 245, endY: 270, durationMs: 180, viewportWidth: 390}),
    {matched: false}
  );

  // Too slow & short drag (below 32% threshold) -> rejected
  assert.deepEqual(
    detectEdgeBackSwipe({startX: 120, startY: 300, endX: 220, endY: 302, durationMs: 950, viewportWidth: 390}),
    {matched: false}
  );
});

test('home tab horizontal swipe uses book-flip direction, supports flick and slow drag, and clamps at boundaries', () => {
  const tabs = ['contacts', 'workshop', 'resources', 'memory', 'settings'] as const;

  // Swiping page right (dx > 0) reveals left tab (-1)
  assert.equal(
    detectHomeTabSwipe({startX: 120, startY: 400, endX: 250, endY: 394, durationMs: 240, viewportWidth: 390}),
    -1
  );
  // Swiping page left (dx < 0) reveals right tab (+1)
  assert.equal(
    detectHomeTabSwipe({startX: 260, startY: 400, endX: 140, endY: 412, durationMs: 240, viewportWidth: 390}),
    1
  );
  // Deliberate slow book-page drag past ~20% viewport width still flips cleanly
  assert.equal(
    detectHomeTabSwipe({startX: 280, startY: 400, endX: 170, endY: 415, durationMs: 950, viewportWidth: 390}),
    1
  );
  // Predominantly vertical scroll -> ignored
  assert.equal(
    detectHomeTabSwipe({startX: 200, startY: 300, endX: 130, endY: 460, durationMs: 220, viewportWidth: 390}),
    0
  );

  assert.equal(stepHomeTab(tabs, 'contacts', 1), 'workshop');
  assert.equal(stepHomeTab(tabs, 'contacts', -1), null);
  assert.equal(stepHomeTab(tabs, 'settings', -1), 'memory');
  assert.equal(stepHomeTab(tabs, 'settings', 1), null);
});

test('cumulative 2-tap dismissal tracker dismisses on 2nd screen tap, ignores action buttons, and closes immediately on X', () => {
  const tracker = createDoubleTapTracker();
  assert.equal(tracker.taps, 0);

  // Interactive action button inside alert is ignored
  assert.equal(tracker.registerTap({isInteractiveAction: true}), 'ignore');
  assert.equal(tracker.taps, 0);

  // First screen tap arms
  assert.equal(tracker.registerTap(), 'armed');
  assert.equal(tracker.taps, 1);

  // Action button while armed does not trigger dismissal
  assert.equal(tracker.registerTap({isInteractiveAction: true}), 'ignore');
  assert.equal(tracker.taps, 1);

  // Second screen tap dismisses (no time limit)
  assert.equal(tracker.registerTap(), 'dismiss');
  assert.equal(tracker.taps, 0);

  // Explicit X close button dismisses immediately on 1 tap
  assert.equal(tracker.registerTap({isCloseButton: true}), 'dismiss');
  assert.equal(tracker.taps, 0);

  // Reset clears armed state
  assert.equal(tracker.registerTap(), 'armed');
  tracker.reset();
  assert.equal(tracker.taps, 0);
});

test('Contacts UI demo, swipe hooks, narrow-desktop rail cleanup, and double-tap toasts are wired cleanly', () => {
  const root = process.cwd();
  const home = readFileSync(resolve(root, 'src/workspace-home.tsx'), 'utf8');
  assert.ok(home.includes('renderContactList({hideHeader:true})'), 'Mobile Contacts page hides duplicate header');
  assert.equal(home.includes('展开角色列表'), false, 'Redundant narrow-desktop character list rail button removed');
  assert.ok(home.includes('<span>详情</span>'), 'Narrow-desktop detail drawer toggle has explicit label');
  assert.ok(home.includes('useEdgeBackSwipe'), 'WorkspaceHome wires edge-start back swipe');
  assert.ok(home.includes('useHomeTabSwipe'), 'WorkspaceHome wires mobile home tab swipe');
  assert.ok(home.includes('mobileBackHandlerRef'), 'WorkspaceHome exposes mobile back handler ref');

  const modal = readFileSync(resolve(root, 'src/modal.tsx'), 'utf8');
  assert.ok(modal.includes('export function hasOpenModal'), 'Modal exports hasOpenModal');
  assert.ok(modal.includes('export function closeTopModal'), 'Modal exports closeTopModal for system back');
  assert.ok(modal.includes('useEdgeBackSwipe'), 'Modal wires edge-start back swipe');

  const ui = readFileSync(resolve(root, 'src/ui.tsx'), 'utf8');
  assert.ok(ui.includes('installMobileBackGuard('), 'Root app installs WeChat-style back guard with exit re-entry protection');
  assert.ok(
    ui.includes("snap.navigate({view:'home',characterId:snap.cid,preserveSession:true});\n     return true;"),
    'leaveActiveChat always consumes back gesture inside active chat even if canLeave cancels navigation'
  );
  assert.ok(home.includes('useLayoutEffect') && home.includes('mobileBackRef.current=null'), 'WorkspaceHome registers and cleans up mobileBackHandlerRef in useLayoutEffect');
  const swipeHook = readFileSync(resolve(root, 'src/use-swipe-navigation.ts'), 'utf8');
  assert.equal(swipeHook.includes('Bidirectional'), false, 'Outdated bidirectional JSDoc comment removed from use-swipe-navigation.ts');

  const css = readFileSync(resolve(root, 'src/style.css'), 'utf8');
  assert.ok(css.includes('overscroll-behavior:none'), 'Root stylesheet locks overscroll chaining');

  const modelSettings = readFileSync(resolve(root, 'src/model-settings.tsx'), 'utf8');
  assert.ok(modelSettings.includes('<FloatingToast'), 'ModelSettings test popup uses FloatingToast');
  assert.ok(modelSettings.includes('<DismissibleBanner'), 'ModelSettings inline notices use DismissibleBanner');
});

test('createMobileBackCoordinator resolves busy -> modal -> chat -> workspace -> stay-home in strict priority order without exiting', () => {
  const coordinator = createMobileBackCoordinator();
  const idle = {
    closeTopModal: () => false,
    leaveActiveChat: () => false,
    stepMobileWorkspaceBack: () => false,
    isBusy: () => false,
  };

  // 1. Busy state blocks navigation even before closing modals or leaving chat
  assert.deepEqual(
    coordinator.handlePopState({...idle, isBusy: () => true, closeTopModal: () => true, leaveActiveChat: () => true}),
    {action: 'busy-blocked', repushSentinel: true}
  );

  // 2. Topmost modal takes priority when not busy
  assert.deepEqual(
    coordinator.handlePopState({...idle, closeTopModal: () => true, leaveActiveChat: () => true}),
    {action: 'modal-closed', repushSentinel: true}
  );

  // 3. Active chat returns to home list before stepping workspace tabs
  assert.deepEqual(
    coordinator.handlePopState({...idle, leaveActiveChat: () => true, stepMobileWorkspaceBack: () => true}),
    {action: 'chat-left', repushSentinel: true}
  );

  // 4. Secondary workspace page/tab steps back to contacts
  assert.deepEqual(
    coordinator.handlePopState({...idle, stepMobileWorkspaceBack: () => true}),
    {action: 'workspace-step-back', repushSentinel: true}
  );

  // 5. At root home: repeated backs always stay in app and never exit
  assert.deepEqual(coordinator.handlePopState(idle), {action: 'stay-home', repushSentinel: true});
  assert.deepEqual(coordinator.handlePopState(idle), {action: 'stay-home', repushSentinel: true});
  assert.deepEqual(coordinator.handlePopState(idle), {action: 'stay-home', repushSentinel: true});
});

test('pushBackGuardSentinel pushes sentinel once and avoids duplicate history entries', () => {
  const pushed: Array<{state: unknown; url: string}> = [];
  const fakeWin = {
    location: {href: 'https://gloaming.test/'},
    history: {
      state: null as unknown,
      pushState(state: unknown, _title: string, url: string) {
        this.state = state;
        pushed.push({state, url});
      },
    },
  } as unknown as Window;

  assert.equal(pushBackGuardSentinel(fakeWin), true);
  assert.equal(pushed.length, 1);
  assert.equal((fakeWin.history.state as Record<string, unknown>)[BACK_GUARD_STATE_KEY], true);

  // Second call is a no-op while sentinel is already active
  assert.equal(pushBackGuardSentinel(fakeWin), false);
  assert.equal(pushed.length, 1);
});

test('classifyDocumentClickTarget ignores interactive controls across the whole document while allowing close button and non-interactive taps', () => {
  const prevElement = (globalThis as {Element?: unknown}).Element;
  class FakeElement {
    tagName: string;
    attrs: Record<string, string>;
    parent: FakeElement | null;
    constructor(tagName: string, attrs: Record<string, string> = {}, parent: FakeElement | null = null) {
      this.tagName = tagName.toUpperCase();
      this.attrs = attrs;
      this.parent = parent;
    }
    contains(other: unknown): boolean {
      let cur = other as FakeElement | null;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parent;
      }
      return false;
    }
    matchesToken(sel: string): boolean {
      const s = sel.trim();
      if (s.startsWith('[')) {
        const eq = s.match(/^\[([^=\]]+)="([^"]*)"\]$/);
        if (eq) return this.attrs[eq[1]] === eq[2];
        const bare = s.match(/^\[([^\]]+)\]$/);
        if (bare) return bare[1] in this.attrs;
        return false;
      }
      if (s === 'a[href]') return this.tagName === 'A' && 'href' in this.attrs;
      return this.tagName === s.toUpperCase();
    }
    closest(selectorList: string): FakeElement | null {
      const parts = selectorList.split(',');
      let cur: FakeElement | null = this;
      while (cur) {
        if (parts.some(p => cur!.matchesToken(p))) return cur;
        cur = cur.parent;
      }
      return null;
    }
  }
  (globalThis as {Element?: unknown}).Element = FakeElement;
  try {
    const surface = new FakeElement('div', {class: 'floating-alert-toast'});
    const closeIcon = new FakeElement('svg', {}, new FakeElement('button', {'data-toast-close': 'true'}, surface));
    const insideAction = new FakeElement('button', {'data-toast-action': 'true'}, surface);
    const outsideButton = new FakeElement('button');
    const outsideInput = new FakeElement('input');
    const outsideTab = new FakeElement('div', {role: 'tab'});
    const outsideBlank = new FakeElement('div');

    // Close button inside toast closes immediately
    assert.deepEqual(classifyDocumentClickTarget(closeIcon as unknown as EventTarget, surface as unknown as Element), {
      isCloseButton: true,
      isInteractiveAction: false,
    });
    // Action button inside toast is interactive
    assert.deepEqual(classifyDocumentClickTarget(insideAction as unknown as EventTarget, surface as unknown as Element), {
      isCloseButton: false,
      isInteractiveAction: true,
    });
    // Interactive controls OUTSIDE toast are ALSO ignored so normal clicks never dismiss alerts
    assert.deepEqual(classifyDocumentClickTarget(outsideButton as unknown as EventTarget, surface as unknown as Element), {
      isCloseButton: false,
      isInteractiveAction: true,
    });
    assert.deepEqual(classifyDocumentClickTarget(outsideInput as unknown as EventTarget, surface as unknown as Element), {
      isCloseButton: false,
      isInteractiveAction: true,
    });
    assert.deepEqual(classifyDocumentClickTarget(outsideTab as unknown as EventTarget, surface as unknown as Element), {
      isCloseButton: false,
      isInteractiveAction: true,
    });
    // Blank non-interactive area outside toast counts toward 2-tap dismissal
    assert.deepEqual(classifyDocumentClickTarget(outsideBlank as unknown as EventTarget, surface as unknown as Element), {
      isCloseButton: false,
      isInteractiveAction: false,
    });
  } finally {
    if (prevElement === undefined) delete (globalThis as {Element?: unknown}).Element;
    else (globalThis as {Element?: unknown}).Element = prevElement;
  }
});

test('isEditableOrIgnoredSwipeTarget and isHomeTabBlockedTarget protect active editing while allowing swipes over unfocused Workshop inputs', () => {
  const prevElement = (globalThis as {Element?: unknown}).Element;
  const prevDocument = (globalThis as {document?: unknown}).document;
  class FakeElement {
    tagName: string;
    attrs: Record<string, string>;
    parent: FakeElement | null;
    scrollWidth = 300;
    clientWidth = 300;
    constructor(tagName: string, attrs: Record<string, string> = {}, parent: FakeElement | null = null) {
      this.tagName = tagName.toUpperCase();
      this.attrs = attrs;
      this.parent = parent;
    }
    closest(selectorList: string): FakeElement | null {
      const parts = selectorList.split(',').map(s => s.trim());
      let cur: FakeElement | null = this;
      while (cur) {
        for (const p of parts) {
          if (p === 'input' && cur.tagName === 'INPUT') return cur;
          if (p === 'input[type="range"]' && cur.tagName === 'INPUT' && cur.attrs.type === 'range') return cur;
          if (p === 'textarea' && cur.tagName === 'TEXTAREA') return cur;
          if (p === 'select' && cur.tagName === 'SELECT') return cur;
          if (p === 'option' && cur.tagName === 'OPTION') return cur;
          if (p === '[contenteditable="true"]' && cur.attrs.contenteditable === 'true') return cur;
          if (p === '[data-swipe-ignore="true"]' && cur.attrs['data-swipe-ignore'] === 'true') return cur;
        }
        cur = cur.parent;
      }
      return null;
    }
  }
  (globalThis as {Element?: unknown}).Element = FakeElement;
  const fakeDoc: {activeElement: unknown} = {activeElement: null};
  (globalThis as {document?: unknown}).document = fakeDoc;
  try {
    const rangeInput = new FakeElement('input', {type: 'range'});
    const textArea = new FakeElement('textarea');
    const editableChild = new FakeElement('span', {}, new FakeElement('div', {contenteditable: 'true'}));
    const ignoredChild = new FakeElement('span', {}, new FakeElement('div', {'data-swipe-ignore': 'true'}));
    const plainDiv = new FakeElement('div');

    assert.equal(isEditableOrIgnoredSwipeTarget(rangeInput as unknown as EventTarget), true);
    assert.equal(isEditableOrIgnoredSwipeTarget(textArea as unknown as EventTarget), true);
    assert.equal(isEditableOrIgnoredSwipeTarget(editableChild as unknown as EventTarget), true);
    assert.equal(isEditableOrIgnoredSwipeTarget(ignoredChild as unknown as EventTarget), true);
    assert.equal(isEditableOrIgnoredSwipeTarget(plainDiv as unknown as EventTarget), false);

    // Home tab swipe yields to range sliders & data-swipe-ignore, allows unfocused textarea, blocks focused textarea
    assert.equal(isHomeTabBlockedTarget(rangeInput as unknown as EventTarget), true);
    assert.equal(isHomeTabBlockedTarget(ignoredChild as unknown as EventTarget), true);
    assert.equal(isHomeTabBlockedTarget(textArea as unknown as EventTarget), false);
    fakeDoc.activeElement = textArea;
    assert.equal(isHomeTabBlockedTarget(textArea as unknown as EventTarget), true);
  } finally {
    if (prevElement === undefined) delete (globalThis as {Element?: unknown}).Element;
    else (globalThis as {Element?: unknown}).Element = prevElement;
    if (prevDocument === undefined) delete (globalThis as {document?: unknown}).document;
    else (globalThis as {document?: unknown}).document = prevDocument;
  }
});

test('installMobileBackGuard avoids unactivated pushState on Chromium mount, builds bounded user-activated cushion, and never exits app', () => {
  type Listener = () => void;
  const listeners = new Map<string, Set<Listener>>();
  const stack: unknown[] = [{ initial: true }];
  let pushCount = 0;
  let backCalls = 0;
  let nowMs = 5000;
  const outcomes: string[] = [];
  let modalOpen = true;
  let inChat = true;
  const userActivation = { hasBeenActive: false, isActive: false };

  const emit = (type: string) => {
    const set = listeners.get(type);
    if (!set) return;
    for (const fn of [...set]) fn();
  };

  const fakeWin: MobileBackGuardWindowLike = {
    location: { href: 'https://example.test/' },
    navigator: { userActivation },
    history: {
      get state() {
        return stack[stack.length - 1];
      },
      pushState(data: unknown) {
        pushCount += 1;
        stack.push(data);
      },
      back() {
        backCalls += 1;
      },
    },
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const raw = typeof listener === 'function' ? listener : () => listener.handleEvent({} as Event);
      const wrapped: Listener = () => raw({} as Event);
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(wrapped);
      (raw as unknown as { __wrapped?: Listener }).__wrapped = wrapped;
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      const raw = typeof listener === 'function' ? listener : undefined;
      const wrapped = raw ? (raw as unknown as { __wrapped?: Listener }).__wrapped : undefined;
      if (wrapped) listeners.get(type)?.delete(wrapped);
    },
  };

  const uninstall = installMobileBackGuard(fakeWin, {
    now: () => nowMs,
    getContext: () => ({
      closeTopModal: () => {
        if (!modalOpen) return false;
        modalOpen = false;
        return true;
      },
      isBusy: () => false,
      leaveActiveChat: () => {
        if (!inChat) return false;
        inChat = false;
        return true;
      },
      stepMobileWorkspaceBack: () => false,
    }),
    onOutcome: outcome => outcomes.push(outcome.action),
  });

  // On Chromium fresh load (hasBeenActive=false), mount MUST NOT push an unactivated entry that poisons Entry 0
  assert.equal(pushCount, 0);

  // Tap 1: touchend + pointerup + click within 50ms -> throttled to exactly 1 user-activated push
  userActivation.hasBeenActive = true;
  userActivation.isActive = true;
  emit('touchend');
  nowMs += 20;
  emit('pointerup');
  nowMs += 20;
  emit('click');
  assert.equal(pushCount, 1);
  assert.equal((fakeWin.history.state as Record<string, unknown>)[BACK_GUARD_STATE_KEY], true);

  // Subsequent distinct user taps build cushion up to MAX_ACTIVATED_GUARD_DEPTH and stop there
  for (let i = 0; i < MAX_ACTIVATED_GUARD_DEPTH + 3; i++) {
    nowMs += GESTURE_ARM_COOLDOWN_MS + 50;
    emit('click');
  }
  assert.equal(pushCount, MAX_ACTIVATED_GUARD_DEPTH);

  // Back #1: closes modal, still has activated cushion -> does NOT push unactivated entry in popstate
  userActivation.isActive = false;
  stack.pop();
  emit('popstate');
  assert.deepEqual(outcomes, ['modal-closed']);
  assert.equal(pushCount, MAX_ACTIVATED_GUARD_DEPTH);

  // Back #2: leaves chat back to home -> still has activated cushion
  stack.pop();
  emit('popstate');
  assert.deepEqual(outcomes, ['modal-closed', 'chat-left']);
  assert.equal(pushCount, MAX_ACTIVATED_GUARD_DEPTH);

  // Back #3 & #4 at root home: stays on home, pushes fallback guard at depth 0, NEVER calls history.back()
  stack.pop();
  emit('popstate');
  stack.pop();
  emit('popstate');
  assert.deepEqual(outcomes, ['modal-closed', 'chat-left', 'stay-home', 'stay-home']);
  assert.equal(backCalls, 0, 'Back-only guard must NEVER call window.history.back() to exit the app');

  uninstall();
});

