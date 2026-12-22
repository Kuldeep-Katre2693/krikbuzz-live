import type { PredictionBucket } from '@krikbuzz/shared';
import { describe, expect, test } from 'vitest';
import { predictionPoints, runsBucket } from '../src/services/prediction-scoring.ts';

describe('prediction scoring', () => {
  test.each<[number, PredictionBucket]>([[0, '0-5'], [5, '0-5'], [6, '6-10'], [10, '6-10'], [11, '11+']])(
    '%i runs belongs to %s', (runs, bucket) => expect(runsBucket(runs)).toBe(bucket),
  );

  test.each<[PredictionBucket, PredictionBucket, number]>([
    ['0-5', '0-5', 10], ['0-5', '6-10', 3], ['0-5', '11+', 0],
    ['6-10', '0-5', 3], ['6-10', '6-10', 10], ['6-10', '11+', 3],
    ['11+', '0-5', 0], ['11+', '6-10', 3], ['11+', '11+', 10],
  ])('%s against %s awards %i points', (predicted, actual, points) => {
    expect(predictionPoints(predicted, actual)).toBe(points);
  });
});
