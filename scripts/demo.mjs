// Creates an order, prints a tracking link, then drives the rider to the customer.
// Usage: WEBHOOK_SECRET=... node scripts/demo.mjs https://your-app.onrender.com
import { createHmac, randomUUID } from 'node:crypto';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const call = async (path, body, actor, headers = {}) => {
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

const near = { lat: 26.45, lng: 80.33 };
const drop = { lat: 26.462, lng: 80.345 };
const { riders: [rider], restaurants: [restaurant], customers: [customer] } =
  await call('/api/eval/actors', { riders: 1, restaurants: 1, customers: 1, near, rider_capacity: 10 });
const order = await call('/api/orders', { restaurant_id: restaurant.id, total: 240, drop }, customer,
  { 'idempotency-key': randomUUID() });
console.log(`\nOpen this now:\n${base}/track#order=${order.id}&token=${customer.token}\n`);

let position = { lat: 26.442, lng: 80.322 };
const ping = () => call(`/api/riders/${rider.id}/location`, position, rider);
// Follows real roads, so the map shows the rider turning at corners.
const roadTo = async (target) => {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${position.lng},${position.lat};${target.lng},${target.lat}?overview=full&geometries=geojson`;
    const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return (await res.json()).routes[0].geometry.coordinates.map(([lng, lat]) => ({ lat, lng }));
  } catch {
    console.log('Road service unavailable, driving straight');
    return Array.from({ length: 11 }, (_, i) => ({
      lat: position.lat + ((target.lat - position.lat) * i) / 10, lng: position.lng + ((target.lng - position.lng) * i) / 10,
    }));
  }
};
const drive = async (target, steps = 24) => {
  const path = await roadTo(target);
  for (let i = 1; i <= steps; i++) {
    position = path[Math.round(((path.length - 1) * i) / steps)];
    await ping();
    await sleep(2500);
  }
};
const status = (actor, next) => call(`/api/orders/${order.id}/status`, { status: next }, actor);

await sleep(8000);
const body = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: order.id, amount: 240 } });
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex');
await call('/api/payments/webhook', body, null, { 'x-signature': `t=${t},v1=${v1}` });
await status(restaurant, 'ACCEPTED');
await ping();
await status(restaurant, 'READY');
let offer;
for (let i = 0; i < 20 && !offer; i++) {
  await sleep(500);
  offer = (await call(`/api/riders/${rider.id}/offers`, undefined, rider)).offers.find((o) => o.order_id === order.id);
}
if (!offer) throw new Error('No offer arrived');
await call(`/api/riders/${rider.id}/offers/${offer.offer_id}/accept`, {}, rider);
console.log('Rider driving to the restaurant');
await drive(near);
await status(rider, 'PICKED_UP');
console.log('Rider driving to the customer');
await drive(drop);
await status(rider, 'DELIVERED');
console.log('Delivered');
