// One rider, six ready orders: they should be offered oldest first.
// Usage: WEBHOOK_SECRET=... [ADMIN_PASSWORD=...] node scripts/surge.mjs <url>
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
const ping = () => call(`/api/riders/${rider.id}/location`, { actor: rider, body: near });
await ping();

const orders = [];
for (let i = 0; i < 6; i++) {
  const order = await call('/api/orders', {
    actor: customer, headers: { 'idempotency-key': randomUUID() }, body: { restaurant_id: restaurant.id, total: 200 },
  });
  const body = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: 200 } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
  await call('/api/payments/webhook', { body, headers: { 'x-signature': `t=${t},v1=${v1}` } });
  await call(`/api/orders/${order.id}/status`, { actor: restaurant, body: { status: 'ACCEPTED' } });
  await call(`/api/orders/${order.id}/status`, { actor: restaurant, body: { status: 'READY' } });
  orders.push(order.id);
  await sleep(1000);
}

if (process.env.ADMIN_PASSWORD) {
  const admin = await call('/api/auth/login', { body: { email: 'admin@tomato.test', password: process.env.ADMIN_PASSWORD } });
  const { areas } = await call('/api/admin/surge', { actor: admin });
  console.log('surge view', areas.find((a) => a.restaurant_id === restaurant.id));
}

const served = [];
for (let round = 0; round < 60 && served.length < orders.length; round++) {
  await ping();
  const { offers } = await call(`/api/riders/${rider.id}/offers`, { actor: rider });
  for (const offer of offers) {
    await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { actor: rider, body: {} });
    served.push(orders.indexOf(offer.order_id));
  }
  for (const offer of offers) {
    for (const status of ['PICKED_UP', 'DELIVERED']) {
      await call(`/api/orders/${offer.order_id}/status`, { actor: rider, body: { status } });
    }
  }
  await sleep(1000);
}

// Two slots, so orders are served in pairs: 1-2, then 3-4, then 5-6.
const fair = served.length === 6 && served.every((order, i) => Math.floor(order / 2) === Math.floor(i / 2));
console.log('served order', served.map((i) => i + 1).join(', '));
console.log(fair ? 'surge test passed' : 'surge test FAILED');
process.exit(fair ? 0 : 1);
