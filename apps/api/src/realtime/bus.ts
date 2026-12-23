import { randomUUID } from 'node:crypto';
import { ballEventSchema, chatEventSchema, matchAiEventSchema, predictionWindowSchema } from '@krikbuzz/shared';
import { createClient } from '@redis/client';
import { z } from 'zod';

const committedBall = z.object({
  type: z.literal('committed-ball'),
  ball: ballEventSchema,
  window: predictionWindowSchema.optional(),
  leaderboardChanged: z.boolean(),
});
const eventSchema = z.union([committedBall, chatEventSchema, matchAiEventSchema]);
const envelopeSchema = z.object({
  origin: z.uuid(), id: z.uuid(),
  event: z.union([eventSchema, z.object({ type: z.literal('refresh') })]),
});
type RealtimeEvent = z.infer<typeof eventSchema>;
type Envelope = z.infer<typeof envelopeSchema>;
const maxMessageBytes = 64 * 1024;
const maxRemembered = 2048;

export function createEventBus({
  url, namespace, receive, recover,
}: { url?: string; namespace: string; receive: (event: RealtimeEvent) => void; recover: () => void }) {
  if (!url) return {
    status: () => ({ transport: 'local', status: 'ready' } as const),
    publish: receive,
    close() {},
  };

  const origin = randomUUID();
  const channel = `krikbuzz-live:${namespace}:events:v1`;
  const publisher = createClient({
    url, disableOfflineQueue: true, commandsQueueMaxLength: 64,
    commandOptions: { timeout: 2000 }, pingInterval: 5000,
    socket: { connectTimeout: 2000, socketTimeout: 15_000,
      reconnectStrategy: retries => Math.min(2000, 100 * 2 ** Math.min(retries, 5)) + Math.random() * 100 },
  });
  const subscriber = publisher.duplicate();
  const seen = new Set<string>();
  let closed = false;
  let subscribed = false;
  let subscribing = false;
  let ready = false;
  let lostEvents = false;
  let recovering = false;

  function updateStatus(next: boolean) {
    if (ready === next) return;
    ready = next;
    if (!next) console.warn('Redis realtime distribution degraded; local delivery and PostgreSQL recovery remain active.');
    else {
      console.info('Redis realtime distribution ready.');
      recover();
    }
  }

  function send(event: Envelope['event']) {
    const wire = JSON.stringify({ origin, id: randomUUID(), event } satisfies Envelope);
    if (Buffer.byteLength(wire) > maxMessageBytes) return Promise.reject(new Error('Realtime event exceeds message limit'));
    return publisher.publish(channel, wire);
  }

  async function checkReady() {
    if (closed || recovering || !subscribed || !subscriber.isReady || !publisher.isReady) return;
    recovering = true;
    try {
      if (lostEvents) {
        lostEvents = false;
        if (!await send({ type: 'refresh' })) lostEvents = true;
      }
      if (!closed && !lostEvents && publisher.isReady && subscriber.isReady) updateStatus(true);
    } catch {
      lostEvents = true;
      if (!closed) updateStatus(false);
    } finally {
      recovering = false;
    }
  }

  function onMessage(wire: string) {
    if (closed || Buffer.byteLength(wire) > maxMessageBytes) return;
    try {
      const packet = envelopeSchema.safeParse(JSON.parse(wire));
      if (!packet.success || packet.data.origin === origin || seen.has(packet.data.id)) return;
      if (seen.size >= maxRemembered) seen.delete(seen.values().next().value!);
      seen.add(packet.data.id);
      if (packet.data.event.type === 'refresh') recover();
      else receive(packet.data.event);
    } catch {
      console.warn('Unable to process a Redis realtime notification.');
    }
  }

  for (const client of [publisher, subscriber]) {
    client.on('error', () => { if (!closed) updateStatus(false); });
    client.on('reconnecting', () => { if (!closed) updateStatus(false); });
    client.on('ready', () => { void checkReady(); });
  }
  async function subscribe() {
    if (closed || subscribed || subscribing || !subscriber.isReady) return;
    subscribing = true;
    try {
      await subscriber.subscribe(channel, onMessage);
      subscribed = true;
      await checkReady();
    } catch {
      if (!closed) updateStatus(false);
    } finally {
      subscribing = false;
    }
  }
  void publisher.connect().catch(() => updateStatus(false));
  void subscriber.connect().then(subscribe).catch(() => updateStatus(false));
  const retry = setInterval(() => { void (subscribed ? checkReady() : subscribe()); }, 2000);
  retry.unref();

  return {
    status: () => ({ transport: 'redis', status: ready ? 'ready' : 'degraded' } as const),
    publish(event: RealtimeEvent) {
      if (closed) return;
      receive(event);
      if (!publisher.isReady) {
        lostEvents = true;
        updateStatus(false);
        return;
      }
      void send(event).then(subscribers => {
        if (!subscribers && !closed) {
          lostEvents = true;
          updateStatus(false);
        }
      }).catch(() => {
        if (!closed) {
          lostEvents = true;
          updateStatus(false);
        }
      });
    },
    close() {
      closed = true;
      clearInterval(retry);
      if (publisher.isOpen) publisher.destroy();
      if (subscriber.isOpen) subscriber.destroy();
    },
  };
}
