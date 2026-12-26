import { afterAll, beforeAll, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { migrate, pool } from '../src/db.ts';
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

test('register, login and read own profile', async () => {
  const user = { email: `c${Date.now()}@tomato.test`, password: 'password123' };
  const registered = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { ...user, role: 'customer' } });
  expect(registered.statusCode).toBe(201);
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: user });
  const me = await app.inject({ url: '/api/me', headers: { authorization: `Bearer ${login.json().token}` } });
  expect(me.json().role).toBe('customer');
});

test('errors use one format', async () => {
  const invalid = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { role: 'admin' } });
  expect(invalid.statusCode).toBe(400);
  expect(invalid.json().error.code).toBe('VALIDATION_ERROR');
  const anonymous = await app.inject({ url: '/api/me' });
  expect(anonymous.json().error.code).toBe('UNAUTHORIZED');
});

test('eval actors match the contract', async () => {
  const res = await app.inject({
    method: 'POST', url: '/api/eval/actors',
    payload: { riders: 3, restaurants: 2, customers: 1, near: { lat: 26.45, lng: 80.33 }, rider_capacity: 2 },
  });
  expect(res.statusCode).toBe(200);
  expect(res.json().riders).toHaveLength(3);
  expect(res.json().riders[0]).toMatchObject({ capacity: 2 });
});

test('docs are served', async () => {
  const res = await app.inject({ url: '/docs/json' });
  expect(Object.keys(res.json().paths)).toContain('/api/eval/actors');
});
