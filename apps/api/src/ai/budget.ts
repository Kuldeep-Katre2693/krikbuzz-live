import { type GroqObservation } from './groq-provider.ts';
import { AiProviderError, type AiProvider } from './provider.ts';

export type AiPriority = 'interactive' | 'background';
export interface AiRequestLimits { minute: number; day: number }
type Waits = Record<AiPriority, number>;
export interface AiBudgetStore {
  restore(): Promise<Waits>;
  reserve(priority: AiPriority): Promise<{ admitted: boolean; waits: Waits }>;
  defer(waitMs: number): Promise<void>;
}

const minuteMs = 60_000;
export const aiBudgetDayMs = 24 * 60 * minuteMs;

export function aiRequestWait(timestamps: number[], priority: AiPriority, limits: AiRequestLimits, now: number) {
  const allowed = (limit: number) => priority === 'background' ? Math.floor(limit * 0.8) : limit;
  const minute = allowed(limits.minute);
  const day = allowed(limits.day);
  // If an operator sets either ceiling to one, the single request is for fans.
  if (!minute || !day) return aiBudgetDayMs;
  return Math.max(0, (timestamps.at(-minute) ?? -Infinity) + minuteMs - now,
    (timestamps.at(-day) ?? -Infinity) + aiBudgetDayMs - now);
}

export function createAiBudget(options: AiRequestLimits & { concurrency: number }, clock = Date.now, store?: AiBudgetStore) {
  const timestamps: number[] = [];
  let inFlight = 0;
  let backgroundInFlight = 0;
  let blockedUntil = 0;
  let providerBlockedUntil = 0;
  const nextRequest = { interactive: 0, background: 0 };
  const counts = { requests: 0, successes: 0, errors: 0, throttled: 0, deferred: 0, inputTokens: 0, outputTokens: 0 };
  let limits: GroqObservation['limits'] | undefined;

  function remember(waits: Waits) {
    const now = clock();
    nextRequest.interactive = Math.max(nextRequest.interactive, now + waits.interactive);
    nextRequest.background = Math.max(nextRequest.background, now + waits.background);
  }

  function availableIn(priority: AiPriority) {
    const now = clock();
    const busy = inFlight >= options.concurrency || (priority === 'background' && backgroundInFlight >= options.concurrency - 1);
    return Math.max(0, blockedUntil - now, busy ? 250 : 0,
      store ? nextRequest[priority] - now : aiRequestWait(timestamps, priority, options, now));
  }

  function defer(waitMs: number) {
    blockedUntil = Math.max(blockedUntil, clock() + waitMs);
    providerBlockedUntil = Math.max(providerBlockedUntil, blockedUntil);
  }

  function unavailable(waitMs: number) {
    counts.deferred++;
    return new AiProviderError('capacity', undefined, waitMs);
  }

  return {
    availableIn,
    async restore() {
      if (store) remember(await store.restore());
    },
    observe(observation: GroqObservation) {
      limits = observation.limits;
      counts.inputTokens += observation.usage?.prompt_tokens ?? 0;
      counts.outputTokens += observation.usage?.completion_tokens ?? 0;
      if (limits.retryMs) defer(limits.retryMs);
    },
    stats: () => ({ ...counts, inFlight, limits }),
    wrap(provider: AiProvider): AiProvider {
      return {
        async completeJson(request) {
          const priority = request.priority ?? 'interactive';
          const wait = availableIn(priority);
          if (wait > 0) throw unavailable(wait);
          inFlight++;
          if (priority === 'background') backgroundInFlight++;
          const previousBlock = providerBlockedUntil;
          try {
            if (store) {
              // Commit the reservation before sending anything upstream. A crash may
              // cost one unused reservation, but cannot make that request free again.
              const reservation = await store.reserve(priority).catch(() => {
                blockedUntil = Math.max(blockedUntil, clock() + 5000);
                throw unavailable(5000);
              });
              remember(reservation.waits);
              if (!reservation.admitted) throw unavailable(Math.max(1, reservation.waits[priority]));
            } else {
              const now = clock();
              while (timestamps[0] !== undefined && timestamps[0] <= now - aiBudgetDayMs) timestamps.shift();
              timestamps.push(now);
            }
            counts.requests++;
            try {
              const result = await provider.completeJson(request);
              counts.successes++;
              return result;
            } catch (error) {
              counts.errors++;
              if (error instanceof AiProviderError) {
                if (error.status === 429) {
                  counts.throttled++;
                  defer(error.retryMs ?? minuteMs);
                } else if (error.status === 401 || error.status === 403 || error.kind === 'configuration') {
                  defer(5 * minuteMs);
                }
              }
              throw error;
            }
          } finally {
            inFlight--;
            if (priority === 'background') backgroundInFlight--;
            if (store && providerBlockedUntil > previousBlock && providerBlockedUntil > clock()) {
              await store.defer(providerBlockedUntil - clock()).catch(() => console.error('Unable to save AI cooldown'));
            }
          }
        },
      };
    },
  };
}
