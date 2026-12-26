// Two nearby orders should end up on one rider's route.
// Usage: WEBHOOK_SECRET=... node scripts/batch.mjs <url>
import { createHmac, randomUUID } from 'node:crypto';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const call = async (path, { actor, body, headers } = {}) => {
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(actor && { authorization: `Bearer ${actor.token}` }),
      ...headers,
    },
    body: typeof body === 'object' ? JSON.stringify(body) : body,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${path} ${json.error?.code}`);
  return json;
};

const near = { lat: 26.3 + Math.random() * 0.6, lng: 80.0 + Math.random() * 0.6 };
const { riders: [rider], restaurants: [restaurant], customers: [customer] } =
  await call('/api/eval/actors', { body: { riders: 1, restaurants: 1, customers: 1, near, rider_capacity: 2 } });
await call(`/api/riders/${rider.id}/location`, { actor: rider, body: near });

for (const offset of [0.01, 0.012]) {
  const order = await call('/api/orders', {
    actor: customer, headers: { 'idempotency-key': randomUUID() },
    body: { restaurant_id: restaurant.id, total: 200, drop: { lat: near.lat + offset, lng: near.lng } },
  });
  const body = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: 200 } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
  await call('/api/payments/webhook', { body, headers: { 'x-signature': `t=${t},v1=${v1}` } });
  await call(`/api/orders/${order.id}/status`, { actor: restaurant, body: { status: 'ACCEPTED' } });
  await call(`/api/orders/${order.id}/status`, { actor: restaurant, body: { status: 'READY' } });
  let offer;
  for (let i = 0; i < 20 && !offer; i++) {
    await sleep(500);
    offer = (await call(`/api/riders/${rider.id}/offers`, { actor: rider })).offers.find((o) => o.order_id === order.id);
  }
  if (!offer) throw new Error('No offer arrived');
  await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { actor: rider, body: {} });
}

const { stops } = await call(`/api/riders/${rider.id}/route`, { actor: rider });
console.log(stops.map((s) => `${s.type} ${s.order_id.slice(0, 8)}`).join(' -> '));
for (const stop of stops) {
  await call(`/api/orders/${stop.order_id}/status`, { actor: rider, body: { status: stop.type === 'pickup' ? 'PICKED_UP' : 'DELIVERED' } });
}
console.log(stops.length === 4 ? 'batching test passed' : 'batching test FAILED');
process.exit(stops.length === 4 ? 0 : 1);
