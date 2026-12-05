import {useEffect,useRef,useState,type RefObject} from 'react';
import {
  detectEdgeBackSwipe,
  detectHomeTabSwipe,
  EDGE_BACK_MAX_VERTICAL_DRIFT_PX,
  edgeBackThresholdPx,
  hasHorizontalScrollableAncestor,
  isHomeTabBlockedTarget,
  type EdgeSide,
} from './services/swipe-gesture';

interface TouchOrigin {
  startX: number;
  startY: number;
  startTime: number;
  viewportWidth: number;
  lock: 'pending' | 'horizontal' | 'vertical';
  edge: EdgeSide | null;
  target: EventTarget | null;
  multiTouch: boolean;
  lastDx: number;
  visualOffset: number;
}

export interface EdgeBackVisualCue {
  edge: EdgeSide;
  progress: number;
}

function hasActiveTextSelection(): boolean {
  try {
    return Boolean(window.getSelection?.()?.toString().trim());
  } catch {
    return false;
  }
}

/**
 * Rightward-only (WeChat-style) horizontal swipe-back navigation hook for conversations and
 * secondary modal views. Works anywhere in non-horizontally-scrollable content (left-to-right
 * only, preventing accidental exits when swiping left) with strict early vertical-scroll lock
 * and optional GPU-composited drag feedback.
 */
export function useEdgeBackSwipe({
  enabled,
  onBack,
  targetRef,
  slideRef,
  slideSelector,
  canTrigger,
}: {
  enabled: boolean;
  onBack: () => void;
  targetRef?: RefObject<HTMLElement | null>;
  slideRef?: RefObject<HTMLElement | null>;
  slideSelector?: string;
  canTrigger?: () => boolean;
}): EdgeBackVisualCue | null {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const canTriggerRef = useRef(canTrigger);
  canTriggerRef.current = canTrigger;
  const [cue, setCue] = useState<EdgeBackVisualCue | null>(null);

  useEffect(() => {
    if (!enabled) {
      setCue(null);
      return;
    }
    const hostEl = targetRef?.current ?? null;
    const host: EventTarget = hostEl ?? document;
    let origin: TouchOrigin | null = null;
    let rafId = 0;
    let settleTimer: number | null = null;

    const getSlideEl = () =>
      slideRef?.current ?? (slideSelector && hostEl ? hostEl.querySelector<HTMLElement>(slideSelector) : null);

    const clearSlide = (el: HTMLElement | null) => {
      if (!el) return;
      el.style.transition = '';
      el.style.transform = '';
      el.style.willChange = '';
    };

    const snapBackSlide = () => {
      const el = getSlideEl();
      if (!el) return;
      el.style.transition = 'transform 190ms cubic-bezier(0.22, 1, 0.36, 1)';
      el.style.transform = 'translate3d(0px, 0, 0)';
      if (settleTimer !== null) window.clearTimeout(settleTimer);
      settleTimer = window.setTimeout(() => {
        clearSlide(el);
        settleTimer = null;
      }, 200);
    };

    const cancelVisuals = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
      clearSlide(getSlideEl());
    };

    const onTouchStart = (e: Event) => {
      cancelVisuals();
      const te = e as TouchEvent;
      if (te.touches.length !== 1 || (canTriggerRef.current && !canTriggerRef.current())) {
        origin = null;
        setCue(null);
        return;
      }
      if (isHomeTabBlockedTarget(te.target) || hasHorizontalScrollableAncestor(te.target, hostEl)) {
        origin = null;
        setCue(null);
        return;
      }
      const touch = te.touches[0];
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 390;
      origin = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: performance.now(),
        viewportWidth,
        lock: 'pending',
        edge: null,
        target: te.target,
        multiTouch: false,
        lastDx: 0,
        visualOffset: 0,
      };
    };

    const onTouchMove = (e: Event) => {
      if (!origin) return;
      const te = e as TouchEvent;
      if (te.touches.length !== 1 || (canTriggerRef.current && !canTriggerRef.current())) {
        origin.multiTouch = true;
        origin.lock = 'vertical';
        setCue(null);
        snapBackSlide();
        return;
      }
      if (origin.lock === 'vertical') return;
      if (hasActiveTextSelection()) {
        origin.lock = 'vertical';
        setCue(null);
        snapBackSlide();
        return;
      }
      const touch = te.touches[0];
      const dx = touch.clientX - origin.startX;
      const dy = touch.clientY - origin.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (absY > EDGE_BACK_MAX_VERTICAL_DRIFT_PX) {
        origin.lock = 'vertical';
        setCue(null);
        snapBackSlide();
        return;
      }

      if (origin.lock === 'pending') {
        if (dx <= -12) {
          origin.lock = 'vertical';
          setCue(null);
          return;
        }
        if (absY >= 10 && absY >= absX * 0.7) {
          origin.lock = 'vertical';
          setCue(null);
          return;
        }
        if (dx < 20) return;

        if (dx > absY * 2.2) {
          origin.lock = 'horizontal';
          origin.edge = 'left';
          const slideEl = getSlideEl();
          if (slideEl) {
            slideEl.style.willChange = 'transform';
            slideEl.style.transition = 'none';
          }
        } else if (absX >= 32) {
          origin.lock = 'vertical';
          setCue(null);
          return;
        } else {
          return;
        }
      }

      if (origin.lock === 'horizontal') {
        if (te.cancelable) te.preventDefault();
        const clampedDx = Math.max(0, dx);
        origin.lastDx = clampedDx;
        origin.edge = 'left';
        if (clampedDx <= 20) {
          setCue(null);
        } else {
          const threshold = edgeBackThresholdPx(origin.viewportWidth);
          setCue({ edge: 'left', progress: Math.min(1.15, clampedDx / threshold) });
        }
        const slideEl = getSlideEl();
        if (slideEl) {
          const maxShift = origin.viewportWidth * 0.42;
          origin.visualOffset = Math.min(maxShift, clampedDx * 0.36);
          if (!rafId) {
            rafId = requestAnimationFrame(() => {
              rafId = 0;
              const target = getSlideEl();
              if (!origin || origin.lock !== 'horizontal' || !target) return;
              target.style.transform = `translate3d(${origin.visualOffset.toFixed(1)}px, 0, 0)`;
            });
          }
        }
      }
    };

    const onTouchEnd = (e: Event) => {
      const current = origin;
      origin = null;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      setCue(null);
      if (!current || current.multiTouch || current.lock === 'vertical') {
        if (current?.lastDx) snapBackSlide();
        return;
      }
      if (hasActiveTextSelection()) {
        snapBackSlide();
        return;
      }
      if (canTriggerRef.current && !canTriggerRef.current()) {
        snapBackSlide();
        return;
      }
      const te = e as TouchEvent;
      const touch = te.changedTouches[0];
      if (!touch) {
        snapBackSlide();
        return;
      }
      const viewportWidth = current.viewportWidth || window.innerWidth || document.documentElement.clientWidth || 390;
      const match = detectEdgeBackSwipe({
        startX: current.startX,
        startY: current.startY,
        endX: touch.clientX,
        endY: touch.clientY,
        durationMs: performance.now() - current.startTime,
        viewportWidth,
      });
      if (match.matched) {
        clearSlide(getSlideEl());
        onBackRef.current();
      } else if (current.lock === 'horizontal' && current.lastDx !== 0) {
        snapBackSlide();
      } else {
        clearSlide(getSlideEl());
      }
    };

    const onTouchCancel = () => {
      const current = origin;
      origin = null;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      setCue(null);
      if (current?.lock === 'horizontal') snapBackSlide();
    };

    host.addEventListener('touchstart', onTouchStart, { passive: true });
    host.addEventListener('touchmove', onTouchMove, { passive: false });
    host.addEventListener('touchend', onTouchEnd, { passive: true });
    host.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      cancelVisuals();
      host.removeEventListener('touchstart', onTouchStart);
      host.removeEventListener('touchmove', onTouchMove);
      host.removeEventListener('touchend', onTouchEnd);
      host.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [enabled, targetRef, slideRef, slideSelector]);

  return cue;
}

function findActiveMobilePage(container: HTMLElement): HTMLElement | null {
  const pages = container.querySelectorAll<HTMLElement>(':scope > .mobile-page-body');
  for (const page of pages) {
    if (!page.hidden && page.style.display !== 'none') {
      return page;
    }
  }
  return null;
}

function clearPageTransform(page: HTMLElement | null) {
  if (!page) return;
  page.style.transition = '';
  page.style.transform = '';
  page.style.willChange = '';
}

/**
 * Horizontal book-flip swipe across the mobile Home shell to switch between the 5 bottom navigation tabs.
 * Uses early horizontal/vertical axis lock and direct GPU transforms (zero React re-renders per frame)
 * so heavy tabs like Workshop glide smoothly without scroll conflict or stutter.
 */
export function useHomeTabSwipe({
  enabled,
  onStep,
  canStep,
  containerRef,
}: {
  enabled: boolean;
  onStep: (delta: -1 | 1) => void;
  canStep?: (delta: -1 | 1) => boolean;
  containerRef: RefObject<HTMLElement | null>;
}) {
  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;
  const canStepRef = useRef(canStep);
  canStepRef.current = canStep;

  useEffect(() => {
    if (!enabled) return;
    const el = containerRef.current;
    if (!el) return;

    interface HomeSwipeOrigin {
      startX: number;
      startY: number;
      startTime: number;
      viewportWidth: number;
      lock: 'pending' | 'horizontal' | 'vertical';
      page: HTMLElement | null;
      lastDx: number;
      visualOffset: number;
      valid: boolean;
    }

    let origin: HomeSwipeOrigin | null = null;
    let rafId = 0;
    let settleTimer: number | null = null;
    let animatingPage: HTMLElement | null = null;

    const cancelPendingVisuals = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (animatingPage) {
        clearPageTransform(animatingPage);
        animatingPage = null;
      }
    };

    const snapBackPage = (page: HTMLElement | null) => {
      if (!page) return;
      animatingPage = page;
      page.style.transition = 'transform 200ms cubic-bezier(0.22, 1, 0.36, 1)';
      page.style.transform = 'translate3d(0px, 0, 0)';
      settleTimer = window.setTimeout(() => {
        clearPageTransform(page);
        if (animatingPage === page) animatingPage = null;
        settleTimer = null;
      }, 210);
    };

    const animateIncomingPage = (delta: -1 | 1) => {
      // Wait for React commit of the new active tab, then glide it cleanly into place
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        const incoming = findActiveMobilePage(el);
        if (!incoming) return;
        const startOffset = delta > 0 ? 36 : -36;
        animatingPage = incoming;
        incoming.style.willChange = 'transform';
        incoming.style.transition = 'none';
        incoming.style.transform = `translate3d(${startOffset}px, 0, 0)`;
        // Force style flush before enabling transition
        void incoming.offsetWidth;
        incoming.style.transition = 'transform 210ms cubic-bezier(0.22, 1, 0.36, 1)';
        incoming.style.transform = 'translate3d(0px, 0, 0)';
        settleTimer = window.setTimeout(() => {
          clearPageTransform(incoming);
          if (animatingPage === incoming) animatingPage = null;
          settleTimer = null;
        }, 220);
      });
    };

    const onTouchStart = (e: TouchEvent) => {
      cancelPendingVisuals();
      if (e.touches.length !== 1) {
        origin = null;
        return;
      }
      if (isHomeTabBlockedTarget(e.target) || hasHorizontalScrollableAncestor(e.target, el)) {
        origin = null;
        return;
      }
      const touch = e.touches[0];
      const viewportWidth = window.innerWidth || document.documentElement.clientWidth || 390;
      origin = {
        startX: touch.clientX,
        startY: touch.clientY,
        startTime: performance.now(),
        viewportWidth,
        lock: 'pending',
        page: findActiveMobilePage(el),
        lastDx: 0,
        visualOffset: 0,
        valid: true,
      };
    };

    const onTouchMove = (e: TouchEvent) => {
      if (!origin || !origin.valid) return;
      if (e.touches.length !== 1) {
        origin.valid = false;
        snapBackPage(origin.page);
        return;
      }
      if (origin.lock === 'vertical') return;

      const touch = e.touches[0];
      const dx = touch.clientX - origin.startX;
      const dy = touch.clientY - origin.startY;
      const absX = Math.abs(dx);
      const absY = Math.abs(dy);

      if (origin.lock === 'pending') {
        if (absX < 14 && absY < 10) return;
        if (absY >= absX * 0.85) {
          origin.lock = 'vertical';
          return;
        }
        if (absX >= 14 && absX > absY * 1.4) {
          if (hasActiveTextSelection()) {
            origin.lock = 'vertical';
            return;
          }
          origin.lock = 'horizontal';
          if (origin.page) {
            origin.page.style.willChange = 'transform';
            origin.page.style.transition = 'none';
          }
        } else {
          return;
        }
      }

      if (origin.lock === 'horizontal') {
        if (e.cancelable) e.preventDefault();
        origin.lastDx = dx;
        const page = origin.page;
        if (!page) return;
        const intendedDelta: -1 | 1 = dx < 0 ? 1 : -1;
        const allowed = canStepRef.current ? canStepRef.current(intendedDelta) : true;
        const maxDrag = origin.viewportWidth * 0.85;
        origin.visualOffset = allowed
          ? Math.max(-maxDrag, Math.min(maxDrag, dx * 0.78))
          : Math.sign(dx) * Math.min(44, Math.pow(absX, 0.7));

        if (!rafId) {
          rafId = requestAnimationFrame(() => {
            rafId = 0;
            if (!origin || origin.lock !== 'horizontal' || !origin.page) return;
            origin.page.style.transform = `translate3d(${origin.visualOffset.toFixed(1)}px, 0, 0)`;
          });
        }
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const current = origin;
      origin = null;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (!current || !current.valid || current.lock === 'vertical') {
        if (current?.page && current.lastDx !== 0) clearPageTransform(current.page);
        return;
      }
      const touch = e.changedTouches[0];
      if (!touch) {
        snapBackPage(current.page);
        return;
      }
      const viewportWidth = current.viewportWidth || window.innerWidth || document.documentElement.clientWidth || 390;
      const delta = detectHomeTabSwipe({
        startX: current.startX,
        startY: current.startY,
        endX: touch.clientX,
        endY: touch.clientY,
        durationMs: performance.now() - current.startTime,
        viewportWidth,
      });
      if (delta !== 0 && (!canStepRef.current || canStepRef.current(delta))) {
        clearPageTransform(current.page);
        onStepRef.current(delta);
        animateIncomingPage(delta);
      } else if (current.lock === 'horizontal' && current.lastDx !== 0) {
        snapBackPage(current.page);
      } else {
        clearPageTransform(current.page);
      }
    };

    const onTouchCancel = () => {
      const current = origin;
      origin = null;
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (current?.page && current.lock === 'horizontal') {
        snapBackPage(current.page);
      }
    };

    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: false });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchCancel, { passive: true });
    return () => {
      cancelPendingVisuals();
      el.removeEventListener('touchstart', onTouchStart);
      el.removeEventListener('touchmove', onTouchMove);
      el.removeEventListener('touchend', onTouchEnd);
      el.removeEventListener('touchcancel', onTouchCancel);
    };
  }, [enabled, containerRef]);
}
