import { appendLog } from './app-log';

/** Numeric timings only: never include prompt text or credentials in performance logs. */
export function startPerfTrace(operation: string, sessionId?: string) {
  const start = performance.now();
  let cursor = start;
  const stages: Record<string, number> = {};
  const counters: Record<string, number> = {};
  return {
    count(name: string, value: number) {
      counters[name] = value;
    },
    mark(stage: string) {
      const now = performance.now();
      const ms = Math.round(now - cursor);
      cursor = now;
      stages[stage] = (stages[stage] ?? 0) + ms;
      if (ms > 300) {
        appendLog({
          level: 'warn',
          event: 'perf.slow',
          sessionId,
          message: `${operation}：${stage} (${ms}ms)`,
          meta: { operation, stage, ms },
        });
      }
    },
    finish(counts: Record<string, number> = {}) {
      Object.assign(counters, counts);
      const ms = Math.round(performance.now() - start);
      if (ms > 800) {
        appendLog({
          level: 'warn',
          event: 'perf.slow',
          sessionId,
          message: `${operation}总耗时 (${ms}ms)`,
          meta: { operation, stage: operation + '.total', ms, stages, counters },
        });
      }
    },
  };
}
