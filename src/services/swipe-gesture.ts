export const EDGE_SWIPE_ZONE_PX = 56;
export const RIGHT_BACK_PULL_ZONE_PX = 44;
export const EDGE_BACK_MIN_DX = 96;
export const EDGE_BACK_MAX_DURATION_MS = 380;
export const EDGE_BACK_MIN_VELOCITY_PX_MS = 0.45;
export const EDGE_BACK_FAST_DISPLACEMENT_PX = 120;
export const EDGE_BACK_DRAG_MAX_DURATION_MS = 1600;
export const EDGE_BACK_AXIS_RATIO = 2.4;
export const EDGE_BACK_MAX_VERTICAL_DRIFT_PX = 48;

export const HOME_TAB_MIN_DX = 48;
export const HOME_TAB_MAX_DURATION_MS = 450;
export const HOME_TAB_DRAG_MAX_DURATION_MS = 1600;
export const HOME_TAB_MIN_VELOCITY_PX_MS = 0.28;
export const HOME_TAB_AXIS_RATIO = 1.35;

export interface SwipeSample {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  durationMs: number;
  viewportWidth: number;
}

export type EdgeSide = 'left' | 'right';

export function detectEdgeSide(startX: number, viewportWidth: number, edgeZonePx = EDGE_SWIPE_ZONE_PX): EdgeSide | null {
  if (viewportWidth <= 0) return null;
  if (startX <= edgeZonePx) return 'left';
  if (startX >= viewportWidth - edgeZonePx) return 'right';
  return null;
}

export function detectBackEdgeStart(startX: number, viewportWidth: number): EdgeSide | null {
  if (viewportWidth <= 0) return null;
  if (startX <= EDGE_SWIPE_ZONE_PX) return 'left';
  if (startX >= viewportWidth - RIGHT_BACK_PULL_ZONE_PX) return 'right';
  return null;
}

export function edgeBackThresholdPx(viewportWidth: number): number {
  if (viewportWidth <= 0) return 124;
  return Math.round(Math.max(116, Math.min(168, viewportWidth * 0.32)));
}

/**
 * WeChat-style rightward-only swipe-back for conversations and secondary modal views:
 * - Only rightward gestures (dx > 0) can trigger back navigation; leftward swipes are ignored
 *   so casual thumb scrolling never exits a conversation.
 * - Guarded against accidental exits during vertical reading by requiring a deliberate
 *   horizontal gesture (>= 96px, axis ratio >= 2.4, vertical drift <= 48px) matching either a
 *   brisk rightward flick or a deliberate drag past ~32% of viewport width.
 */
export function detectEdgeBackSwipe(sample: SwipeSample): { matched: true; edge: EdgeSide } | { matched: false } {
  const vw = sample.viewportWidth;
  if (vw <= 0) return { matched: false };

  const dx = sample.endX - sample.startX;
  const dy = sample.endY - sample.startY;
  if (dx <= 0) return { matched: false };
  const absX = dx;
  const absY = Math.abs(dy);

  if (absX < EDGE_BACK_MIN_DX) return { matched: false };
  if (absY > EDGE_BACK_MAX_VERTICAL_DRIFT_PX) return { matched: false };
  if (absX < absY * EDGE_BACK_AXIS_RATIO) return { matched: false };

  const duration = Math.max(1, sample.durationMs);
  const velocity = absX / duration;
  const dragDistance = edgeBackThresholdPx(vw);
  const quickFlick = duration <= EDGE_BACK_MAX_DURATION_MS && velocity >= EDGE_BACK_MIN_VELOCITY_PX_MS;
  const deliberateDrag = duration <= EDGE_BACK_DRAG_MAX_DURATION_MS && absX >= dragDistance;

  if (!quickFlick && !deliberateDrag) return { matched: false };
  return { matched: true, edge: 'left' };
}

export function homeTabDragThresholdPx(viewportWidth: number): number {
  if (viewportWidth <= 0) return 76;
  return Math.round(Math.max(64, Math.min(110, viewportWidth * 0.2)));
}

/**
 * Horizontal book-flip swipe on the mobile Home shell to switch between adjacent bottom navigation tabs.
 * Follows natural page-flip physics:
 * - Swiping the page right (dx > 0) reveals the left navigation tab (-1).
 * - Swiping the page left (dx < 0) reveals the right navigation tab (+1).
 * Supports both brisk thumb flicks and deliberate slow page drags.
 */
export function detectHomeTabSwipe(sample: SwipeSample): -1 | 1 | 0 {
  const dx = sample.endX - sample.startX;
  const dy = sample.endY - sample.startY;
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);

  if (absX < HOME_TAB_MIN_DX) return 0;
  if (absX < absY * HOME_TAB_AXIS_RATIO) return 0;

  const duration = Math.max(1, sample.durationMs);
  const velocity = absX / duration;
  const dragThreshold = homeTabDragThresholdPx(sample.viewportWidth);
  const quickFlick = duration <= HOME_TAB_MAX_DURATION_MS && velocity >= HOME_TAB_MIN_VELOCITY_PX_MS;
  const deliberateDrag = duration <= HOME_TAB_DRAG_MAX_DURATION_MS && absX >= dragThreshold;

  if (!quickFlick && !deliberateDrag) return 0;

  return dx < 0 ? 1 : -1;
}

export function stepHomeTab<T extends string>(tabs: readonly T[], current: T, delta: -1 | 1): T | null {
  const idx = tabs.indexOf(current);
  if (idx < 0) return null;
  const nextIdx = idx + delta;
  if (nextIdx < 0 || nextIdx >= tabs.length) return null;
  return tabs[nextIdx];
}

export function isEditableOrIgnoredSwipeTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('[data-swipe-ignore="true"],input,textarea,select,option,[contenteditable="true"]')) {
    return true;
  }
  return false;
}

/**
 * Smarter target guard for Home tab page-flip swipes:
 * - Always yields to sliders, selects, and explicit `data-swipe-ignore="true"` zones.
 * - Yields to `<textarea>`, text `<input>`, and `[contenteditable]` ONLY when actively focused
 *   (or horizontally scrollable), so large unfocused inputs on pages like Workshop do not become
 *   swipe dead zones.
 */
export function isHomeTabBlockedTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('[data-swipe-ignore="true"],input[type="range"],select,option')) {
    return true;
  }
  const editable = target.closest('textarea,input,[contenteditable="true"]');
  if (!editable) return false;
  if (typeof document !== 'undefined' && document.activeElement === editable) {
    return true;
  }
  if (editable.scrollWidth > editable.clientWidth + 6) {
    return true;
  }
  return false;
}

export function hasHorizontalScrollableAncestor(target: EventTarget | null, boundary: Element | null = null): boolean {
  if (!(target instanceof Element)) return false;
  let node: Element | null = target;
  while (node && node !== boundary && node !== document.documentElement) {
    if (node.scrollWidth > node.clientWidth + 6) {
      const style = window.getComputedStyle(node);
      if (style.overflowX === 'auto' || style.overflowX === 'scroll') {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}
