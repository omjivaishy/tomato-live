// Load simulator: moving riders that accept and deliver, plus a stream of paid orders.
// Usage: WEBHOOK_SECRET=... [ORDERS=200 RIDERS=100 SECONDS=120] node scripts/simulate.mjs <url>
import { createHmac, randomUUID } from 'node:crypto';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const ORDERS = Number(process.env.ORDERS ?? 200);
const RIDERS = Number(process.env.RIDERS ?? 100);
const SECONDS = Number(process.env.SECONDS ?? 120);
const CAPACITY = 2;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const errors = {};
const note = (what) => (errors[what] = (errors[what] ?? 0) + 1);

async function call(path, { actor, body, headers } = {}) {
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(actor && { authorization: `Bearer ${actor.token}` }),
      ...headers,
    },
    body: typeof body === 'object' ? JSON.stringify(body) : body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${json.error?.code ?? ''} ${path.replace(/[0-9a-f-]{36}/g, ':id')}`);
  return json;
}

// A different spot on each run, so riders are not taken up by orders left from earlier runs.
const near = { lat: 26.3 + Math.random() * 0.6, lng: 80.0 + Math.random() * 0.6 };
const around = () => ({ lat: near.lat + (Math.random() - 0.5) * 0.02, lng: near.lng + (Math.random() - 0.5) * 0.02 });
const actors = await call('/api/eval/actors', {
  body: { riders: RIDERS, restaurants: 10, customers: 20, near, rider_capacity: CAPACITY },
});

const readyAt = new Map(), offeredAfter = [], acceptedBy = new Map(), delivered = new Set();
let overloads = 0, running = true;

async function deliver(rider, orderId) {
  const move = (status) => call(`/api/orders/${orderId}/status`, { actor: rider, body: { status } });
  await sleep(3000 + Math.random() * 5000);
  await move('PICKED_UP');
  await sleep(5000 + Math.random() * 10000);
  // Freed before the request, because the server may offer the slot again at once.
  rider.active.delete(orderId);
  await move('DELIVERED');
  delivered.add(orderId);
}

async function ride(rider) {
  rider.active = new Set();
  let position = around(), lastPing = 0;
  while (running) {
    try {
      if (Date.now() - lastPing >= 5000) {
        lastPing = Date.now();
        position = { lat: position.lat + (Math.random() - 0.5) * 0.001, lng: position.lng + (Math.random() - 0.5) * 0.001 };
        await call(`/api/riders/${rider.id}/location`, { actor: rider, body: position });
      }
      const { offers } = await call(`/api/riders/${rider.id}/offers`, { actor: rider });
      for (const offer of offers) {
        if (readyAt.has(offer.order_id)) offeredAfter.push(Date.now() - readyAt.get(offer.order_id));
        readyAt.delete(offer.order_id);
        await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, { actor: rider, body: {} });
        acceptedBy.set(offer.order_id, (acceptedBy.get(offer.order_id) ?? new Set()).add(rider.id));
        rider.active.add(offer.order_id);
        if (rider.active.size > CAPACITY) overloads++;
        deliver(rider, offer.order_id).catch((err) => note(err.message));
      }
    } catch (err) {
      note(err.message);
    }
    await sleep(1000 + Math.random() * 1000);
  }
}

async function placeOrder(i) {
  const restaurant = actors.restaurants[i % actors.restaurants.length];
  const customer = actors.customers[i % actors.customers.length];
  const order = await call('/api/orders', {
    actor: customer, headers: { 'idempotency-key': randomUUID() },
    body: { restaurant_id: restaurant.id, total: 200, drop: around() },
  });
  const body = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
  const t = Math.floor(Date.now() / 1000);
  const v1 = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
  await call('/api/payments/webhook', { body, headers: { 'x-signature': `t=${t},v1=${v1}` } });
  await call(`/api/orders/${order.id}/status`, { actor: restaurant, body: { status: 'ACCEPTED' } });
  readyAt.set(order.id, Date.now());
  await call(`/api/orders/${order.id}/status`, { actor: restaurant, body: { status: 'READY' } });
}

const started = Date.now();
const riders = actors.riders.map(ride);
await sleep(3000);
console.log(`Placing ${ORDERS} orders over ${SECONDS}s with ${RIDERS} riders`);
const report = setInterval(() => console.log(`delivered ${delivered.size}/${ORDERS}`), 10_000);
const placing = [];
for (let i = 0; i < ORDERS; i++) {
  placing.push(placeOrder(i).catch((err) => note(err.message)));
  await sleep((SECONDS * 1000) / ORDERS);
}
await Promise.all(placing);
while (delivered.size < ORDERS && Date.now() - started < (SECONDS + 240) * 1000) await sleep(1000);
running = false;
clearInterval(report);
await Promise.all(riders);

const waits = offeredAfter.sort((a, b) => a - b);
const seconds = (p) => ((waits[Math.floor(p * (waits.length - 1))] ?? 0) / 1000).toFixed(1);
const doubles = [...acceptedBy.values()].filter((set) => set.size > 1).length;
console.log({
  orders: ORDERS, accepted: acceptedBy.size, delivered: delivered.size,
  double_assignments: doubles, overloads,
  ready_to_offer_seconds: { median: seconds(0.5), p95: seconds(0.95), max: seconds(1) },
  total_seconds: Math.round((Date.now() - started) / 1000), errors,
});
process.exit(doubles || overloads || delivered.size < ORDERS ? 1 : 0);
