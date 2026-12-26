import { expect, test } from 'vitest';
import { batchRank } from '../src/modules/dispatch/batching.ts';
import { isSurge } from '../src/modules/dispatch/surge.ts';

test('surge needs a real backlog', () => {
  expect(isSurge(1, 0)).toBe(false);
  expect(isSurge(5, 2)).toBe(true);
  expect(isSurge(5, 10)).toBe(false);
});

test('surge allows slightly wider batching', () => {
  const restaurant = { lat: 26.45, lng: 80.33 };
  const job = (drop: number) => ({ status: 'READY', restaurant, drop: { lat: 26.45 + drop, lng: 80.33 } });
  expect(batchRank([job(0.01)], job(0.035))).toBe(2); // about 2.8 km apart
  expect(batchRank([job(0.01)], job(0.035), true)).toBe(0);
});
