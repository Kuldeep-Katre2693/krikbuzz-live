import { type GroqObservation } from './groq-provider.ts';
import { AiProviderError, type AiProvider } from './provider.ts';

export type AiPriority = 'interactive' | 'background';
export const featureBySchema = {
  ball_commentary: 'commentary', innings_highlights: 'summary', match_intent: 'ask', chat_moderation: 'moderation',
} as const;
export type AiFeature = typeof featureBySchema[keyof typeof featureBySchema];
export type AiFeatureLimits = Record<AiFeature, number>;
export const aiFeatures = Object.values(featureBySchema);
export interface AiRequestLimits { minute: number; day: number; features?: AiFeatureLimits }
type Waits = Record<AiPriority, number> & { features?: Partial<AiFeatureLimits> };
export interface AiBudgetStore {
  restore(): Promise<Waits>;
  reserve(priority: AiPriority, feature?: AiFeature): Promise<{ admitted: boolean; waits: Waits }>;
  defer(waitMs: number): Promise<void>;
}

const minuteMs = 60_000;
export const aiBudgetDayMs = 24 * 60 * minuteMs;

export function aiRequestWait(timestamps: number[], priority: AiPriority, limits: AiRequestLimits, now: number) {
  const allowed = (limit: number) => priority === 'background' ? Math.floor(limit * 0.8) : limit;
  const minute = allowed(limits.minute);
  const day = limits.features ? limits.day : allowed(limits.day);
  // If an operator sets either ceiling to one, the single request is for fans.
  if (!minute || !day) return aiBudgetDayMs;
  return Math.max(0, (timestamps.at(-minute) ?? -Infinity) + minuteMs - now,
    (timestamps.at(-day) ?? -Infinity) + aiBudgetDayMs - now);
}

export function aiFeatureWait(timestamps: number[], limit: number, now: number) {
  return limit === 0 ? aiBudgetDayMs : Math.max(0, (timestamps.at(-limit) ?? -Infinity) + aiBudgetDayMs - now);
}

export function createAiBudget(options: AiRequestLimits & { concurrency: number }, clock = Date.now, store?: AiBudgetStore) {
  const timestamps: number[] = [];
  const featureTimestamps: Record<AiFeature, number[]> = { commentary: [], summary: [], ask: [], moderation: [] };
  let inFlight = 0;
  let backgroundInFlight = 0;
  let blockedUntil = 0;
  let providerBlockedUntil = 0;
  const nextRequest = { interactive: 0, background: 0 };
  const nextFeature = { commentary: 0, summary: 0, ask: 0, moderation: 0 };
  const counts = { requests: 0, successes: 0, errors: 0, throttled: 0, deferred: 0, inputTokens: 0, outputTokens: 0 };
  let limits: GroqObservation['limits'] | undefined;

  function remember(waits: Waits) {
    const now = clock();
    nextRequest.interactive = Math.max(nextRequest.interactive, now + waits.interactive);
    nextRequest.background = Math.max(nextRequest.background, now + waits.background);
    for (const feature of aiFeatures) {
      nextFeature[feature] = Math.max(nextFeature[feature], now + (waits.features?.[feature] ?? 0));
    }
  }

  function availableIn(priority: AiPriority, feature?: AiFeature) {
    const now = clock();
    const busy = inFlight >= options.concurrency || (priority === 'background' && backgroundInFlight >= options.concurrency - 1);
    const featureWait = options.features && feature
      ? store ? nextFeature[feature] - now : aiFeatureWait(featureTimestamps[feature], options.features[feature], now) : 0;
    return Math.max(0, blockedUntil - now, busy ? 250 : 0,
      featureWait, store ? nextRequest[priority] - now : aiRequestWait(timestamps, priority, options, now));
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
          const feature = Object.hasOwn(featureBySchema, request.schemaName)
            ? featureBySchema[request.schemaName as keyof typeof featureBySchema] : undefined;
          if (options.features && !feature) throw new AiProviderError('configuration');
          const wait = availableIn(priority, feature);
          if (wait > 0) throw unavailable(wait);
          inFlight++;
          if (priority === 'background') backgroundInFlight++;
          const previousBlock = providerBlockedUntil;
          try {
            if (store) {
              // Commit the reservation before sending anything upstream. A crash may
              // cost one unused reservation, but cannot make that request free again.
              const reservation = await store.reserve(priority, feature).catch(() => {
                blockedUntil = Math.max(blockedUntil, clock() + 5000);
                throw unavailable(5000);
              });
              remember(reservation.waits);
              if (!reservation.admitted) throw unavailable(Math.max(1, reservation.waits[priority],
                feature ? reservation.waits.features?.[feature] ?? 0 : 0));
            } else {
              const now = clock();
              while (timestamps[0] !== undefined && timestamps[0] <= now - aiBudgetDayMs) timestamps.shift();
              timestamps.push(now);
              if (options.features && feature) {
                const entries = featureTimestamps[feature];
                while (entries[0] !== undefined && entries[0] <= now - aiBudgetDayMs) entries.shift();
                entries.push(now);
              }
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
