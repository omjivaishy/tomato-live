import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { migrate, pool } from '../src/db.ts';
import { dispatchOrder, expireOffer } from '../src/modules/dispatch/service.ts';
import { redis } from '../src/redis.ts';

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  await migrate();
  app = await buildApp({ logger: false });
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

const auth = (actor: any) => ({ authorization: `Bearer ${actor.token}` });
const post = async (url: string, payload: object, headers = {}) =>
  (await app.inject({ method: 'POST', url, payload, headers })).json();

async function world(riderCount: number) {
  const near = { lat: Math.random() * 60, lng: Math.random() * 100 };
  const actors = await post('/api/eval/actors', { riders: riderCount, restaurants: 1, customers: 1, near });
  await Promise.all(actors.riders.map((r: any) => post(`/api/riders/${r.id}/location`, near, auth(r))));
  const readyOrder = async () => {
    const [restaurant, customer] = [actors.restaurants[0], actors.customers[0]];
    const { id } = await post('/api/orders', { restaurant_id: restaurant.id, total: 100 },
      { ...auth(customer), 'idempotency-key': randomUUID() });
    await pool.query("UPDATE orders SET payment_status = 'PAID' WHERE id = $1", [id]);
    await post(`/api/orders/${id}/status`, { status: 'ACCEPTED' }, auth(restaurant));
    await post(`/api/orders/${id}/status`, { status: 'READY' }, auth(restaurant));
    return id as string;
  };
  return { actors, readyOrder };
}

const offersFor = async (orderId: string) =>
  (await pool.query("SELECT id, rider_id FROM offers WHERE order_id = $1 AND status = 'PENDING'", [orderId])).rows;
const waitFor = async <T>(check: () => Promise<T | undefined>) => {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error('timed out');
};

test('an ignored offer moves to the next rider and cannot be accepted late', async () => {
  const { actors, readyOrder } = await world(2);
  const orderId = await readyOrder();
  const first = await waitFor(async () => (await offersFor(orderId))[0]);
  await pool.query('UPDATE offers SET expires_at = now() WHERE id = $1', [first.id]);
  await expireOffer(first.id);
  const second = await waitFor(async () => (await offersFor(orderId))[0]);
  expect(second.rider_id).not.toBe(first.rider_id);
  const late = actors.riders.find((r: any) => r.id === first.rider_id);
  const res = await post(`/api/riders/${late.id}/offers/${first.id}/accept`, {}, auth(late));
  expect(res.error.code).toBe('OFFER_UNAVAILABLE');
});

test('100 riders and 300 orders: no double assignment, no overload', async () => {
  const { actors, readyOrder } = await world(100);
  const orders: string[] = [];
  for (let i = 0; i < 30; i++) orders.push(...(await Promise.all(Array.from({ length: 10 }, readyOrder))));
  // Extra dispatchers compete with the queue worker.
  await Promise.all(orders.flatMap((id) => [dispatchOrder(id), dispatchOrder(id)]));

  const riderIds = actors.riders.map((r: any) => r.id);
  await Promise.all(actors.riders.map(async (rider: any) => {
    const { offers } = (await app.inject({ url: `/api/riders/${rider.id}/offers`, headers: auth(rider) })).json();
    await Promise.all(offers.map((o: any) => post(`/api/riders/${rider.id}/offers/${o.offer_id}/accept`, {}, auth(rider))));
  }));

  // In a surge some orders yield to older ones, so the sweeper may fill the last slots.
  const live = await waitFor(async () => {
    const result = await pool.query(
      "SELECT order_id, rider_id FROM offers WHERE order_id = ANY($1::uuid[]) AND status IN ('PENDING','ACCEPTED')", [orders]);
    return result.rowCount === 200 ? result : undefined;
  });
  expect(new Set(live.rows.map((r) => r.order_id)).size).toBe(200);
  const riders = await pool.query('SELECT load, capacity FROM riders WHERE user_id = ANY($1::uuid[])', [riderIds]);
  expect(riders.rows.every((r) => r.load === 2 && r.capacity === 2)).toBe(true);
});
