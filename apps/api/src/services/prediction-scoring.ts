import { predictionBuckets, type PredictionBucket } from '@krikbuzz/shared';

export function runsBucket(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function predictionPoints(predicted: PredictionBucket, actual: PredictionBucket): number {
  const distance = Math.abs(predictionBuckets.indexOf(predicted) - predictionBuckets.indexOf(actual));
  if (distance === 0) return 10;
  return distance === 1 ? 3 : 0;
}
