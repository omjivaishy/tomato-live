import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { migrate, pool } from '../src/db.ts';
import { redis } from '../src/redis.ts';

let app: Awaited<ReturnType<typeof buildApp>>;
let base: string;
beforeAll(async () => {
  await migrate();
  app = await buildApp({ logger: false });
  base = await app.listen({ port: 0, host: '127.0.0.1' });
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

const auth = (actor: any) => ({ authorization: `Bearer ${actor.token}` });
const post = async (url: string, payload: object, headers = {}) =>
  (await app.inject({ method: 'POST', url, payload, headers })).json();

test('streams a snapshot, rider movement with a falling ETA, and status changes', async () => {
  const near = { lat: Math.random() * 60, lng: Math.random() * 100 };
  const actors = await post('/api/eval/actors', { riders: 1, restaurants: 1, customers: 2, near });
  const [rider, restaurant, customer, stranger] =
    [actors.riders[0], actors.restaurants[0], ...actors.customers];
  const { id } = await post('/api/orders', { restaurant_id: restaurant.id, total: 100 },
    { ...auth(customer), 'idempotency-key': randomUUID() });
  await pool.query("UPDATE orders SET status = 'PICKED_UP', rider_id = $2 WHERE id = $1", [id, rider.id]);

  const url = `${base}/api/orders/${id}/track`;
  expect((await fetch(url, { headers: auth(stranger) })).status).toBe(403);

  const res = await fetch(url, { headers: auth(customer) });
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  const nextEvent = async () => {
    while (!buffer.includes('\n\n')) {
      const { value, done } = await reader.read();
      if (done) throw new Error('stream ended');
      buffer += value;
    }
    const [block, ...rest] = buffer.split('\n\n');
    buffer = rest.join('\n\n');
    const [event, data] = block.split('\n');
    return { event: event.slice(7), data: JSON.parse(data.slice(6)) };
  };
  const ping = (offset: number) =>
    post(`/api/riders/${rider.id}/location`, { lat: near.lat + offset, lng: near.lng }, auth(rider));

  expect((await nextEvent()).event).toBe('snapshot');
  await ping(0.03);
  const far = await nextEvent();
  await ping(0.01);
  const close = await nextEvent();
  expect(close.event).toBe('location');
  expect(close.data.eta_seconds).toBeLessThan(far.data.eta_seconds);

  await post(`/api/orders/${id}/status`, { status: 'DELIVERED' }, auth(rider));
  const final = await nextEvent();
  expect(final).toMatchObject({ event: 'status', data: { status: 'DELIVERED', rider_location: null } });
  expect((await reader.read()).done).toBe(true);
});
