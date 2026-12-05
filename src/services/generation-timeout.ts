/** A network deadline belongs to one phase, never to persistence or post-processing. */
export function phaseTimeout(controller: AbortController, ms: number, onTimeout: () => void = () => {}) {
  if (controller.signal.aborted) return () => {};
  let active = true;
  const clear = () => {
    active = false;
    clearTimeout(timer);
    controller.signal.removeEventListener('abort', clear);
  };
  const timer = setTimeout(() => {
    if (!active || controller.signal.aborted) return;
    clear();
    try {
      onTimeout();
    } finally {
      controller.abort(new Error('生成阶段超时'));
    }
  }, ms);
  controller.signal.addEventListener('abort', clear, { once: true });
  return clear;
}

/** Release the phase deadline before either success persistence or error recovery begins. */
export async function withPhaseTimeout<T>(
  controller: AbortController,
  ms: number,
  run: () => Promise<T>,
  onTimeout?: () => void,
): Promise<T> {
  controller.signal.throwIfAborted();
  const clear = phaseTimeout(controller, ms, onTimeout);
  try {
    return await run();
  } finally {
    clear();
  }
}

/** An idle-activity deadline resets on every streamed token/status event while still aborting hung connections. */
export function idleTimeout(controller: AbortController, idleMs: number, onTimeout: () => void = () => {}) {
  if (controller.signal.aborted) return { clear: () => {}, touch: () => {} };
  let active = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    active = false;
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    controller.signal.removeEventListener('abort', clear);
  };
  const arm = () => {
    if (!active || controller.signal.aborted) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      if (!active || controller.signal.aborted) return;
      clear();
      try {
        onTimeout();
      } finally {
        controller.abort(new Error('生成阶段超时'));
      }
    }, idleMs);
  };
  controller.signal.addEventListener('abort', clear, { once: true });
  arm();
  return { clear, touch: arm };
}

/** Run an async streaming operation with an idle deadline that renews on every touch() call. */
export async function withIdleTimeout<T>(
  controller: AbortController,
  idleMs: number,
  run: (touch: () => void) => Promise<T>,
  onTimeout?: () => void,
): Promise<T> {
  controller.signal.throwIfAborted();
  const { clear, touch } = idleTimeout(controller, idleMs, onTimeout);
  try {
    return await run(touch);
  } finally {
    clear();
  }
}
