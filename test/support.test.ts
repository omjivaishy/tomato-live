import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import { buildApp } from '../src/app.ts';
import { config } from '../src/config.ts';
import { migrate, pool } from '../src/db.ts';
import { classifyDelay } from '../src/modules/support/delay.ts';
import { redis } from '../src/redis.ts';

let app: Awaited<ReturnType<typeof buildApp>>;
let customer: any, stranger: any, orderId: string;
const auth = (actor: any) => ({ authorization: `Bearer ${actor.token}` });
const post = (url: string, payload: object, headers = {}) => app.inject({ method: 'POST', url, payload, headers });
const ask = (actor: any) => post('/api/support/ask', { question: 'Where is my order?', order_id: orderId }, auth(actor));

beforeAll(async () => {
  await migrate();
  app = await buildApp({ logger: false });
  const actors = (await post('/api/eval/actors', { restaurants: 1, customers: 2, near: { lat: 10, lng: 10 } })).json();
  [customer, stranger] = actors.customers;
  orderId = (await post('/api/orders', { restaurant_id: actors.restaurants[0].id, total: 100 },
    { ...auth(customer), 'idempotency-key': randomUUID() })).json().id;
});
afterEach(() => {
  vi.unstubAllGlobals();
  config.LLM_API_KEY = undefined;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  redis.disconnect();
});

/** Pretends to be Gemini: first a tool call, then the given answer. */
function fakeGemini(answer: string) {
  const replies = [{ functionCall: { id: '1', name: 'get_order_status', args: {} } }, { text: answer }];
  const fake = vi.fn(async () => Response.json({ candidates: [{ content: { role: 'model', parts: [replies.shift()] } }] }));
  vi.stubGlobal('fetch', fake);
  config.LLM_API_KEY = 'test-key';
  return fake;
}

test('the model is grounded through a tool call', async () => {
  const fake = fakeGemini('Your order has been placed.');
  expect((await ask(customer)).json()).toMatchObject({ source: 'llm', status: 'PLACED', tools_used: ['get_order_status'] });
  const second = JSON.parse((fake.mock.calls[1] as any)[1].body);
  expect(second.contents.at(-1).parts[0].functionResponse.response.status).toBe('PLACED');
});

test('an invented status is replaced by the real one', async () => {
  fakeGemini('Good news, your order has been delivered!');
  const body = (await ask(customer)).json();
  expect(body.source).toBe('template');
  expect(body.answer).toContain('PLACED');
});

test('without a model key the answer still comes from data', async () => {
  expect((await ask(customer)).json()).toMatchObject({ source: 'template', delay_reason: 'ON_TIME' });
});

test('nobody can ask about another customer’s order', async () => {
  expect((await ask(stranger)).statusCode).toBe(403);
});

test('delay reasons follow the data', () => {
  const facts = { status: 'READY', paymentStatus: 'PAID', hasRider: false, riderOnline: false, minutesInStatus: 5 };
  expect(classifyDelay(facts).code).toBe('NO_RIDER_AVAILABLE');
  expect(classifyDelay({ ...facts, hasRider: true }).code).toBe('RIDER_SIGNAL_LOST');
});
