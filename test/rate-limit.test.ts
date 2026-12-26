import { randomUUID } from 'node:crypto';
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

const login = (ip: string) => app.inject({
  method: 'POST', url: '/api/auth/login', headers: { 'cf-connecting-ip': ip },
  payload: { email: 'nobody@tomato.test', password: 'wrong-password' },
});

test('password guessing is cut off, without blocking other addresses', async () => {
  const attacker = randomUUID();
  for (let i = 0; i < 20; i++) expect((await login(attacker)).statusCode).toBe(401);
  const blocked = await login(attacker);
  expect(blocked.statusCode).toBe(429);
  expect(blocked.json().error.code).toBe('RATE_LIMITED');
  expect((await login(randomUUID())).statusCode).toBe(401);
});
