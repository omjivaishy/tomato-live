import { expect, test } from 'vitest';
import { batchRank, planRoute } from '../src/modules/dispatch/batching.ts';

const restaurant = { lat: 26.45, lng: 80.33 };
const job = (orderId: string, drop: number, status = 'READY') =>
  ({ orderId, status, restaurant, drop: { lat: restaurant.lat + drop, lng: restaurant.lng } });

test('batches only nearby drops, before the first pickup', () => {
  const next = job('b', 0.012);
  expect(batchRank([job('a', 0.01)], next)).toBe(0);
  expect(batchRank([], next)).toBe(1);
  expect(batchRank([job('a', 0.1)], next)).toBe(2);
  expect(batchRank([job('a', 0.01, 'PICKED_UP')], next)).toBe(2);
});

test('the route picks up everything, then drops nearest first', () => {
  const stops = planRoute(restaurant, [job('far', 0.02), job('near', 0.01)]);
  expect(stops.map((s) => `${s.type}:${s.order_id}`).slice(2)).toEqual(['drop:near', 'drop:far']);
  expect(stops.slice(0, 2).every((s) => s.type === 'pickup')).toBe(true);
});
