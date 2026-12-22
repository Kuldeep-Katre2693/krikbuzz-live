import { demoMatchId, healthPath, healthResponseSchema } from '@krikbuzz/shared';
import { useEffect, useState } from 'react';
import { PredictionsPanel } from './PredictionsPanel';
import { useBallFeed } from './useBallFeed';

const healthLabels = {
  loading: 'Checking API status…',
  online: 'API online',
  unavailable: 'API unavailable',
};

export function App() {
  const [health, setHealth] = useState<keyof typeof healthLabels>('loading');
  const feed = useBallFeed(demoMatchId);
  const { state, lastBall } = feed;

  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);

    async function checkHealth() {
      try {
        const response = await fetch(healthPath, { signal, cache: 'no-store' });
        if (!response.ok) {
          throw new Error(`Health check returned HTTP ${response.status}`);
        }

        const health = healthResponseSchema.safeParse(await response.json());
        if (!controller.signal.aborted) {
          setHealth(health.success ? 'online' : 'unavailable');
        }
      } catch {
        if (!controller.signal.aborted) {
          setHealth('unavailable');
        }
      }
    }

    void checkHealth();
    return () => controller.abort();
  }, []);

  return (
    <main>
      <h1>Krikbuzz Live</h1>
      <p role="status" data-health={health}>{healthLabels[health]}</p>
      <p role="status">Live feed {state}</p>
      {lastBall && <p>Latest delivery {lastBall.seq}</p>}
      <PredictionsPanel key={demoMatchId} matchId={demoMatchId} feed={feed} />
    </main>
  );
}
