// Usage: WEBHOOK_SECRET=... node scripts/smoke.mjs https://your-app.onrender.com
import { createHmac, randomUUID } from 'node:crypto';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const call = async (path, body, headers = {}) => {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const json = await res.json();
  console.log(res.status, path, json.status ?? json.error?.code ?? '');
  if (!res.ok) process.exit(1);
  return json;
};

const actors = await call('/api/eval/actors', { riders: 1, restaurants: 1, customers: 1, near: { lat: 26.45, lng: 80.33 }, rider_capacity: 10 });
const auth = (actor) => ({ authorization: `Bearer ${actor.token}` });
const order = await call('/api/orders',
  { restaurant_id: actors.restaurants[0].id, items: [{ name: 'Roll', qty: 2, price: 120 }] },
  { ...auth(actors.customers[0]), 'idempotency-key': randomUUID() });
const body = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: order.total } });
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
await call('/api/payments/webhook', body, { 'x-signature': `t=${t},v1=${v1}` });
await call(`/api/orders/${order.id}/status`, { status: 'ACCEPTED' }, auth(actors.restaurants[0]));
const rider = actors.riders[0];
await call(`/api/riders/${rider.id}/location`, { lat: 26.451, lng: 80.331 }, auth(rider));
await call(`/api/orders/${order.id}/status`, { status: 'READY' }, auth(actors.restaurants[0]));

let offer;
for (let i = 0; i < 20 && !offer; i++) {
  await new Promise((done) => setTimeout(done, 500));
  const res = await fetch(`${base}/api/riders/${rider.id}/offers`, { headers: auth(rider) });
  offer = (await res.json()).offers.find((o) => o.order_id === order.id);
}
if (!offer) {
  console.log('No offer arrived');
  process.exit(1);
}
await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, {}, auth(rider));
await call(`/api/orders/${order.id}/status`, { status: 'PICKED_UP' }, auth(rider));
await call(`/api/orders/${order.id}/status`, { status: 'DELIVERED' }, auth(rider));
const support = await call('/api/support/ask', { question: 'Where is my order?', order_id: order.id }, auth(actors.customers[0]));
console.log(`AI (${support.source}): ${support.answer}`);
console.log('smoke test passed');
