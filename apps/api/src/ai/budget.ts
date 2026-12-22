import { type GroqObservation } from './groq-provider.ts';
import { AiProviderError, type AiProvider } from './provider.ts';

export function createAiBudget(options: { minute: number; day: number; concurrency: number }, clock = Date.now) {
  const timestamps: number[] = [];
  const minuteMs = 60_000;
  const dayMs = 24 * 60 * minuteMs;
  let minuteStart = 0;
  let dayStart = 0;
  let inFlight = 0;
  let backgroundInFlight = 0;
  let blockedUntil = 0;
  const counts = { requests: 0, successes: 0, errors: 0, throttled: 0, deferred: 0, inputTokens: 0, outputTokens: 0 };
  let limits: GroqObservation['limits'] | undefined;

  function availableIn(priority: 'interactive' | 'background') {
    const now = clock();
    while (timestamps[minuteStart] !== undefined && timestamps[minuteStart]! <= now - minuteMs) minuteStart++;
    while (timestamps[dayStart] !== undefined && timestamps[dayStart]! <= now - dayMs) dayStart++;
    if (dayStart >= 512 && dayStart * 2 >= timestamps.length) {
      timestamps.splice(0, dayStart);
      minuteStart -= dayStart;
      dayStart = 0;
    }
    const backgroundLimit = (limit: number) => priority === 'background' ? Math.max(1, Math.floor(limit * 0.8)) : limit;
    function waitForWindow(index: number, limit: number, duration: number) {
      const oldest = timestamps[timestamps.length - backgroundLimit(limit)];
      return timestamps.length - index >= backgroundLimit(limit) && oldest !== undefined ? oldest + duration - now : 0;
    }
    const busy = inFlight >= options.concurrency || (priority === 'background' && backgroundInFlight >= options.concurrency - 1);
    return Math.max(0, blockedUntil - now, busy ? 250 : 0,
      waitForWindow(minuteStart, options.minute, minuteMs), waitForWindow(dayStart, options.day, dayMs));
  }

  return {
    availableIn,
    observe(observation: GroqObservation) {
      limits = observation.limits;
      counts.inputTokens += observation.usage?.prompt_tokens ?? 0;
      counts.outputTokens += observation.usage?.completion_tokens ?? 0;
      if (limits.retryMs) blockedUntil = Math.max(blockedUntil, clock() + limits.retryMs);
    },
    stats: () => ({ ...counts, inFlight, limits }),
    wrap(provider: AiProvider): AiProvider {
      return {
        async completeJson(request) {
          const priority = request.priority ?? 'interactive';
          const wait = availableIn(priority);
          if (wait > 0) {
            counts.deferred++;
            throw new AiProviderError('capacity', undefined, wait);
          }
          timestamps.push(clock());
          counts.requests++;
          inFlight++;
          if (priority === 'background') backgroundInFlight++;
          try {
            const result = await provider.completeJson(request);
            counts.successes++;
            return result;
          } catch (error) {
            counts.errors++;
            if (error instanceof AiProviderError) {
              if (error.status === 429) {
                counts.throttled++;
                blockedUntil = Math.max(blockedUntil, clock() + (error.retryMs ?? minuteMs));
              } else if (error.status === 401 || error.status === 403 || error.kind === 'configuration') {
                blockedUntil = Math.max(blockedUntil, clock() + 5 * minuteMs);
              }
            }
            throw error;
          } finally {
            inFlight--;
            if (priority === 'background') backgroundInFlight--;
          }
        },
      };
    },
  };
}
