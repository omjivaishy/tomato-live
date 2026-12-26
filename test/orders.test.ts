import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { config } from '../src/config.ts';
import { migrate, pool } from '../src/db.ts';
import { sign } from '../src/modules/payments/signature.ts';
import { redis } from '../src/redis.ts';

let app: Awaited<ReturnType<typeof buildApp>>;
let actors: any;
beforeAll(async () => {
  await migrate();
  app = await buildApp({ logger: false });
  actors = (await app.inject({ method: 'POST', url: '/api/eval/actors',
    payload: { riders: 1, restaurants: 1, customers: 2, near: { lat: 26.45, lng: 80.33 } } })).json();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

const auth = (actor: any) => ({ authorization: `Bearer ${actor.token}` });
const order = (key: string = randomUUID(), qty = 2) => app.inject({
  method: 'POST', url: '/api/orders', headers: { ...auth(actors.customers[0]), 'idempotency-key': key },
  payload: { restaurant_id: actors.restaurants[0].id, items: [{ name: 'Roll', qty, price: 120 }] },
});
const move = (id: string, actor: any, status: string) =>
  app.inject({ method: 'POST', url: `/api/orders/${id}/status`, headers: auth(actor), payload: { status } });
const pay = (orderId: string, { amount = 240, id = randomUUID() as string, secret = config.PAYMENT_WEBHOOK_SECRET, age = 0 } = {}) => {
  const body = JSON.stringify({ id, type: 'payment.succeeded', data: { order_id: orderId, amount } });
  const t = Math.floor(Date.now() / 1000) - age;
  return app.inject({ method: 'POST', url: '/api/payments/webhook', payload: body,
    headers: { 'content-type': 'application/json', 'x-signature': `t=${t},v1=${sign(secret, t, body)}` } });
};

test('parallel requests with one key create one order', async () => {
  const key = randomUUID();
  const results = await Promise.all(Array.from({ length: 10 }, () => order(key)));
  expect(results.every((r) => r.statusCode === 201)).toBe(true);
  expect(new Set(results.map((r) => r.json().id)).size).toBe(1);
  expect(results[0].json()).toMatchObject({ status: 'PLACED', total: 240 });
  expect((await order(key, 3)).statusCode).toBe(409);
});

test('forged, stale and wrong-amount webhooks change nothing', async () => {
  const { id } = (await order()).json();
  expect((await pay(id, { secret: 'wrong' })).statusCode).toBe(401);
  expect((await pay(id, { age: 3600 })).statusCode).toBe(401);
  expect((await pay(id, { amount: 1 })).statusCode).toBe(422);
  expect((await move(id, actors.restaurants[0], 'ACCEPTED')).json().error.code).toBe('PAYMENT_REQUIRED');
});

test('paid order follows the state machine', async () => {
  const [restaurant, rider] = [actors.restaurants[0], actors.riders[0]];
  const { id } = (await order()).json();
  const eventId = randomUUID();
  expect((await pay(id, { id: eventId })).json().duplicate).toBe(false);
  expect((await pay(id, { id: eventId })).json().duplicate).toBe(true);
  expect((await move(id, restaurant, 'READY')).statusCode).toBe(409);
  expect((await move(id, actors.customers[0], 'ACCEPTED')).statusCode).toBe(403);
  expect((await move(id, restaurant, 'ACCEPTED')).statusCode).toBe(200);
  expect((await move(id, restaurant, 'READY')).statusCode).toBe(200);
  await pool.query('UPDATE orders SET rider_id = $2 WHERE id = $1', [id, rider.id]); // dispatch arrives in v4
  expect((await move(id, rider, 'PICKED_UP')).statusCode).toBe(200);
  expect((await move(id, rider, 'DELIVERED')).statusCode).toBe(200);
  expect((await move(id, restaurant, 'CANCELLED')).statusCode).toBe(409);
});

test('another customer cannot read the order', async () => {
  const { id } = (await order()).json();
  const res = await app.inject({ url: `/api/orders/${id}`, headers: auth(actors.customers[1]) });
  expect(res.statusCode).toBe(403);
});
