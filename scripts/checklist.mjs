// Checks every graded area against a running server and prints PASS or FAIL.
// Usage: WEBHOOK_SECRET=... node scripts/checklist.mjs <url>     (takes about 2 minutes)
import { createHmac, randomUUID } from 'node:crypto';

const base = (process.argv[2] ?? 'http://localhost:3000').replace(/\/$/, '');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let failed = 0;
const check = (name, ok, info = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok ? '' : `  (${info})`}`);
};
const api = async (path, { actor, body, headers } = {}) => {
  const res = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    signal: AbortSignal.timeout(60_000),
    headers: {
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(actor && { authorization: `Bearer ${actor.token}` }),
      ...headers,
    },
    body: typeof body === 'object' ? JSON.stringify(body) : body,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, code: json.error?.code, json };
};

const near = { lat: 26.3 + Math.random() * 0.6, lng: 80 + Math.random() * 0.6 };
const created = await api('/api/eval/actors', { body: { riders: 2, restaurants: 1, customers: 2, near } });
if (created.status !== 200) throw new Error(`eval actors failed: ${created.status}. Is EVAL_ENABLED=true?`);
const { riders, restaurants: [restaurant], customers: [customer, stranger] } = created.json;
const move = (id, actor, status) => api(`/api/orders/${id}/status`, { actor, body: { status } });
const ping = (rider, at = near) => api(`/api/riders/${rider.id}/location`, { actor: rider, body: at });

console.log('API design and auth');
check('health', (await api('/health')).status === 200);
const docs = await api('/docs/json');
const paths = Object.keys(docs.json.paths ?? {});
const required = ['/api/orders', '/api/orders/{id}/status', '/api/riders/{id}/location', '/api/riders/{id}/offers',
  '/api/riders/{id}/offers/{offerId}/accept', '/api/orders/{id}', '/api/orders/{id}/track', '/api/eval/actors',
  '/api/payments/webhook', '/api/support/ask'];
const missing = required.filter((p) => !paths.includes(p));
check('all required endpoints in /docs', !missing.length, missing.join(', '));
check('no token gives 401', (await api('/api/me')).status === 401);
check('wrong role gives 403', (await api('/api/orders', { actor: riders[0], body: {} })).status === 403);
const invalid = await api('/api/orders', { actor: customer, body: {}, headers: { 'idempotency-key': 'x' } });
check('bad input gives 400 VALIDATION_ERROR', invalid.status === 400 && invalid.code === 'VALIDATION_ERROR', invalid.status);

console.log('State machine and idempotency');
const key = randomUUID();
const orderBody = { restaurant_id: restaurant.id, total: 200, drop: { lat: near.lat + 0.01, lng: near.lng } };
const place = (k = randomUUID(), body = orderBody) => api('/api/orders', { actor: customer, body, headers: { 'idempotency-key': k } });
const same = await Promise.all(Array.from({ length: 5 }, () => place(key)));
const id = same[0].json.id;
check('5 parallel requests with one key make one order', same.every((r) => r.json.id === id && id));
check('same key with a different body gives 409', (await place(key, { ...orderBody, total: 999 })).status === 409);
check('order JSON has id, status, total', same[0].json.status === 'PLACED' && same[0].json.total === 200);
check('PLACED to DELIVERED is rejected', (await move(id, restaurant, 'DELIVERED')).status === 409);
check('unpaid order cannot be accepted', (await move(id, restaurant, 'ACCEPTED')).code === 'PAYMENT_REQUIRED');
check('another customer cannot read it', (await api(`/api/orders/${id}`, { actor: stranger })).status === 403);

console.log('Payment webhook');
const pay = (eventId, { secret = process.env.WEBHOOK_SECRET, age = 0 } = {}) => {
  const body = JSON.stringify({ id: eventId, type: 'payment.succeeded', data: { order_id: id, amount: 200 } });
  const t = Math.floor(Date.now() / 1000) - age;
  const v1 = createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
  return api('/api/payments/webhook', { body, headers: { 'x-signature': `t=${t},v1=${v1}` } });
};
const eventId = randomUUID();
check('forged signature rejected', (await pay(eventId, { secret: 'wrong' })).status === 401);
check('old timestamp rejected', (await pay(eventId, { age: 3600 })).status === 401);
const paid = await pay(eventId);
check('signed payment accepted', paid.status === 200, paid.status);
check('replayed event changes nothing', (await pay(eventId)).json.duplicate === true);

console.log('Location store and dispatch');
check('rider ping accepted', (await ping(riders[0])).status === 200);
check('rider cannot ping for another rider', (await api(`/api/riders/${riders[1].id}/location`, { actor: riders[0], body: near })).status === 403);
await move(id, restaurant, 'ACCEPTED');
await move(id, restaurant, 'READY');
const offerFor = async (rider, seconds) => {
  for (let i = 0; i < seconds * 2; i++) {
    const found = (await api(`/api/riders/${rider.id}/offers`, { actor: rider })).json.offers?.find((o) => o.order_id === id);
    if (found) return found;
    await sleep(500);
  }
};
const first = await offerFor(riders[0], 10);
check('nearest rider gets an offer within 10s', first);
console.log('      waiting 35s for that offer to expire...');
await sleep(2000);
await ping(riders[1]);
await sleep(30_000);
await ping(riders[1]);
const second = await offerFor(riders[1], 10);
check('ignored offer moves to the next rider', second);
const late = first && await api(`/api/riders/${riders[0].id}/offers/${first.offer_id}/accept`, { actor: riders[0], body: {} });
check('expired offer cannot be accepted', late?.status === 409, late?.status);
const accepted = second && await api(`/api/riders/${riders[1].id}/offers/${second.offer_id}/accept`, { actor: riders[1], body: {} });
check('next rider can accept', accepted?.status === 200, accepted?.status);

console.log('Realtime tracking and ETA');
const stream = new AbortController();
const res = await fetch(`${base}/api/orders/${id}/track`, { headers: { authorization: `Bearer ${customer.token}` }, signal: stream.signal });
let text = '';
const reading = (async () => {
  for await (const chunk of res.body) text += Buffer.from(chunk).toString();
})().catch(() => {});
await sleep(1000);
await ping(riders[1], { lat: near.lat + 0.02, lng: near.lng });
await sleep(1000);
await ping(riders[1], { lat: near.lat + 0.005, lng: near.lng });
await sleep(1500);
const events = [...text.matchAll(/event: (\w+)\ndata: (.*)/g)].map((m) => ({ type: m[1], ...JSON.parse(m[2]) }));
const moves = events.filter((e) => e.type === 'location');
check('stream sends a snapshot', events[0]?.type === 'snapshot');
check('rider movement arrives', moves.length >= 2, moves.length);
check('ETA falls as the rider gets closer', moves.at(-1)?.eta_seconds < moves[0]?.eta_seconds);
stream.abort();
await reading;

console.log('AI support');
const answer = await api('/api/support/ask', { actor: customer, body: { question: 'Where is my order?', order_id: id } });
check('answers with the real status', answer.json.status === 'READY', answer.status);
console.log(`      ${answer.json.source}: ${answer.json.answer}`);
check('refuses another customer’s order', (await api('/api/support/ask', { actor: stranger, body: { question: 'Where?', order_id: id } })).status === 403);
await move(id, riders[1], 'PICKED_UP');
await move(id, riders[1], 'DELIVERED');

console.log('Offline detection');
await ping(riders[0]);
console.log('      waiting 65s for the rider to go silent...');
await sleep(65_000);
const next = (await place()).json.id;
const body = JSON.stringify({ id: randomUUID(), type: 'payment.succeeded', data: { order_id: next, amount: 200 } });
const t = Math.floor(Date.now() / 1000);
await api('/api/payments/webhook', { body, headers: { 'x-signature': `t=${t},v1=${createHmac('sha256', process.env.WEBHOOK_SECRET).update(`${t}.${body}`).digest('hex')}` } });
await move(next, restaurant, 'ACCEPTED');
await move(next, restaurant, 'READY');
await sleep(5000);
const silent = await Promise.all(riders.map((r) => api(`/api/riders/${r.id}/offers`, { actor: r })));
check('silent riders get no offers', silent.every((r) => !r.json.offers?.some((o) => o.order_id === next)));
await move(next, { token: restaurant.token }, 'CANCELLED');

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
