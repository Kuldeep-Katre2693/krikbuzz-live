import type { MatchService } from './matches.ts';

export function startSimulator(matches: MatchService, intervalMs: number) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let inFlight: Promise<void>;

  async function tick() {
    const startedAt = performance.now();
    let delay = intervalMs;
    try {
      if (!await matches.simulateAutomatically(intervalMs)) delay = 150;
    } catch (error) {
      console.error('Demo simulation tick failed', error instanceof Error ? error.name : 'Unknown error');
    }
    if (!stopped) {
      timer = setTimeout(() => { inFlight = tick(); }, Math.max(0, delay - (performance.now() - startedAt)));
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
