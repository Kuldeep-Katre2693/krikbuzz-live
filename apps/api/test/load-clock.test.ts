import { expect, test } from 'vitest';
import { crossClockInterval, deliveryLatency, latencyVerdict, observedIntervals, sampleClock, synchronizeClock } from './load/clock.ts';

test('corrects a server clock ahead of the client with asymmetric network delays', () => {
  const slow = sampleClock(900, 1015, { clockId: 'a', receivedAt: 1460, sentAt: 1465 })!;
  const first = sampleClock(1000, 1040, { clockId: 'a', receivedAt: 1510, sentAt: 1515 })!;
  const refresh = sampleClock(2000, 2030, { clockId: 'a', receivedAt: 2020 + 500, sentAt: 2025 + 500 })!;
  const sync = synchronizeClock([[slow, first], [refresh]])!;
  expect(sync).toMatchObject({ clockId: 'a', lower: 495, upper: 510, offset: 502.5, uncertainty: 7.5, rtt: 30 });
  expect(deliveryLatency(2220, 2600, sync)).toEqual({ lower: 115, upper: 130, estimate: 122.5 });
  expect(deliveryLatency(3500, 3500, { lower: -410, upper: 10 }))
    .toEqual({ lower: -410, upper: 10, estimate: -200 });
});

test('rejects invalid timestamps, inconsistent offset bounds and a restarted process', () => {
  expect(sampleClock(1000, 1003, { clockId: 'a', receivedAt: 1200, sentAt: 1205 })).toBeUndefined();
  expect(sampleClock(1003, 1000, { clockId: 'a', receivedAt: 1200, sentAt: 1202 })).toBeUndefined();
  expect(sampleClock(1000, 1003, { clockId: 'a', receivedAt: Infinity, sentAt: 1202 })).toBeUndefined();
  const sample = { clockId: 'a', lower: 10, upper: 15, rtt: 5 };
  expect(synchronizeClock([[sample], []])).toBeUndefined();
  expect(synchronizeClock([[sample], [{ ...sample, clockId: 'b' }]])).toBeUndefined();
  expect(synchronizeClock([[sample], [{ ...sample, lower: 18, upper: 23 }]])).toBeUndefined();
  expect(deliveryLatency(1000, 1100, sample)).toBeUndefined();
  expect(deliveryLatency(NaN, 1100, sample)).toBeUndefined();
});

test('requires every latency upper bound to satisfy the threshold before passing', () => {
  expect(latencyVerdict([{ lower: 950, upper: 1000 }], 1, 1000)).toBe('passed');
  expect(latencyVerdict([{ lower: 995, upper: 1010 }], 1, 1000)).toBe('inconclusive');
  expect(latencyVerdict([{ lower: 1001, upper: 1010 }], 1, 1000)).toBe('failed');
  expect(latencyVerdict([{ lower: 30, upper: 60 }], 2, 1000)).toBe('inconclusive');
});

test('reports a late commit independently of transaction start and publication cadence', () => {
  const first = { transactionStartedAt: 1000, timing: { clockId: 'a', committedAt: 9000, publishedAt: 9400 } };
  const second = { transactionStartedAt: 3300, timing: { clockId: 'a', committedAt: 12050, publishedAt: 12100 } };
  expect(observedIntervals(first, second)).toEqual({ transactionStartMs: 2300, commitMs: 3050, publicationMs: 2700 });
  expect(observedIntervals(first, { ...second, timing: { ...second.timing, clockId: 'b' } }))
    .toEqual({ transactionStartMs: 2300, commitMs: undefined, publicationMs: undefined });
  expect(observedIntervals(first, { transactionStartedAt: 3300 }))
    .toEqual({ transactionStartMs: 2300, commitMs: undefined, publicationMs: undefined });
});

test('accounts for both process clocks when successive commits come from different backends', () => {
  const bounds = crossClockInterval(1000, 3600, { lower: 497, upper: 503 }, { lower: 95, upper: 105 })!;
  expect(bounds).toEqual({ lower: 2992, upper: 3008, estimate: 3000 });
  expect(latencyVerdict([bounds], 1, 3000)).toBe('inconclusive');
});
