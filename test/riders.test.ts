import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { migrate, pool } from '../src/db.ts';
import { nearestRiders, removeOffline } from '../src/modules/riders/locations.ts';
import { redis } from '../src/redis.ts';

let app: Awaited<ReturnType<typeof buildApp>>;
let riders: { id: string; token: string }[];
// A random spot, so riders left over from earlier runs do not interfere.
const spot = { lat: Math.random() * 60, lng: Math.random() * 100 };

beforeAll(async () => {
  await migrate();
  app = await buildApp({ logger: false });
  riders = (await app.inject({ method: 'POST', url: '/api/eval/actors', payload: { riders: 3, near: spot } })).json().riders;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

const ping = (rider: { id: string; token: string }, offset: number, id = rider.id) => app.inject({
  method: 'POST', url: `/api/riders/${id}/location`, headers: { authorization: `Bearer ${rider.token}` },
  payload: { lat: spot.lat + offset, lng: spot.lng },
});

test('finds the nearest riders first, inside the radius', async () => {
  await Promise.all([ping(riders[0], 0.02), ping(riders[1], 0.001), ping(riders[2], 1)]);
  const found = await nearestRiders(spot.lat, spot.lng, 5);
  expect(found.map((r) => r.id)).toEqual([riders[1].id, riders[0].id]);
});

test('a rider silent for 60 seconds goes offline', async () => {
  await redis.zadd('riders:seen', Date.now() - 61_000, riders[1].id);
  await removeOffline();
  const found = await nearestRiders(spot.lat, spot.lng, 5);
  expect(found.map((r) => r.id)).toEqual([riders[0].id]);
});

test('a rider cannot send another rider’s location', async () => {
  expect((await ping(riders[0], 0, riders[1].id)).statusCode).toBe(403);
});
