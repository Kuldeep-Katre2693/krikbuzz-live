import type { MatchService } from './matches.ts';

export function startSimulator(matches: MatchService, intervalMs: number, onDelay?: (ms: number) => void) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let inFlight: Promise<void>;

  async function tick(dueAt?: number) {
    const startedAt = performance.now();
    if (dueAt !== undefined) onDelay?.(Math.max(0, startedAt - dueAt));
    let delay = intervalMs;
    try {
      if (!await matches.simulateAutomatically(intervalMs)) delay = 150;
    } catch (error) {
      console.error('Demo simulation tick failed', error instanceof Error ? error.name : 'Unknown error');
    }
    if (!stopped) {
      const due = startedAt + delay;
      timer = setTimeout(() => { inFlight = tick(due); }, Math.max(0, due - performance.now()));
    }
  }

  inFlight = tick();
  return {
    ready: inFlight,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await inFlight;
    },
  };
}
