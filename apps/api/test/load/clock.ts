export interface ClockBounds {
  lower: number;
  upper: number;
}

export interface ClockSample extends ClockBounds {
  clockId: string;
  rtt: number;
}

export function sampleClock(clientSent: number, clientReceived: number, server: unknown): ClockSample | undefined {
  if (typeof server !== 'object' || server === null) return;
  const { clockId, receivedAt, sentAt } = server as Record<string, unknown>;
  if (typeof clockId !== 'string' || !clockId || typeof receivedAt !== 'number' || typeof sentAt !== 'number'
    || ![clientSent, clientReceived, receivedAt, sentAt].every(Number.isFinite)
    || clientReceived < clientSent || sentAt < receivedAt) return;
  const lower = sentAt - clientReceived;
  const upper = receivedAt - clientSent;
  if (upper < lower) return;
  return { clockId, lower, upper, rtt: clientReceived - clientSent };
}

export function synchronizeClock(rounds: ClockSample[][]) {
  const best = rounds.flatMap(round => round.length ? [round.reduce((a, b) => a.rtt <= b.rtt ? a : b)] : []);
  if (best.length !== rounds.length || !best.length || best.some(sample => sample.clockId !== best[0]!.clockId)) return;
  const lower = Math.max(...best.map(sample => sample.lower));
  const upper = Math.min(...best.map(sample => sample.upper));
  if (lower > upper) return;
  return { clockId: best[0]!.clockId, lower, upper, offset: (lower + upper) / 2,
    uncertainty: (upper - lower) / 2, rtt: Math.min(...best.map(sample => sample.rtt)) };
}

export function deliveryLatency(clientReceived: number, publishedAt: number, offset: ClockBounds) {
  const lower = clientReceived - publishedAt + offset.lower;
  const upper = clientReceived - publishedAt + offset.upper;
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper < lower || upper < 0) return;
  return { lower, upper, estimate: (lower + upper) / 2 };
}

export function latencyVerdict(samples: ClockBounds[], expected: number, threshold: number) {
  if (samples.some(sample => sample.lower > threshold)) return 'failed';
  if (!samples.length || samples.length !== expected || samples.some(sample => sample.upper > threshold)) return 'inconclusive';
  return 'passed';
}

export interface ObservedDelivery {
  transactionStartedAt: number;
  timing?: { clockId: string; committedAt: number; publishedAt: number };
}

export function observedIntervals(previous?: ObservedDelivery, current?: ObservedDelivery) {
  const interval = (first: number, last: number) => Number.isFinite(last - first) && last >= first ? last - first : undefined;
  const transactionStartMs = previous && current && interval(previous.transactionStartedAt, current.transactionStartedAt);
  const a = previous?.timing;
  const b = current?.timing;
  if (!a || !b || a.clockId !== b.clockId || a.publishedAt < a.committedAt || b.publishedAt < b.committedAt) {
    return { transactionStartMs, commitMs: undefined, publicationMs: undefined };
  }
  return { transactionStartMs, commitMs: interval(a.committedAt, b.committedAt), publicationMs: interval(a.publishedAt, b.publishedAt) };
}

export function crossClockInterval(previous: number, current: number, previousOffset: ClockBounds, currentOffset: ClockBounds) {
  const lower = current - previous + previousOffset.lower - currentOffset.upper;
  const upper = current - previous + previousOffset.upper - currentOffset.lower;
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || upper < lower || upper < 0) return;
  return { lower, upper, estimate: (lower + upper) / 2 };
}
