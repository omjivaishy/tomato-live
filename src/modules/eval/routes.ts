import { randomUUID } from 'node:crypto';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { transaction } from '../../db.ts';
import { limits } from '../../rate-limit.ts';

const count = z.number().int().min(0).max(500).default(0);
const ids = (n: number) => Array.from({ length: n }, () => randomUUID());

/** Test hook. Registered only when EVAL_ENABLED=true. */
export const evalRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post('/api/eval/actors', {
    config: limits.none, // test hook
    schema: {
      tags: ['eval'],
      body: z.object({
        riders: count,
        restaurants: count,
        customers: count,
        near: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
        rider_capacity: z.number().int().min(1).max(10).default(2),
      }),
    },
  }, async (req) => {
    const { near, rider_capacity: capacity } = req.body;
    const riders = ids(req.body.riders);
    const restaurants = ids(req.body.restaurants);
    const customers = ids(req.body.customers);

    await transaction(async (db) => {
      for (const [role, list] of [['rider', riders], ['restaurant', restaurants], ['customer', customers]] as const) {
        await db.query('INSERT INTO users (id, role) SELECT unnest($1::uuid[]), $2', [list, role]);
      }
      await db.query('INSERT INTO riders (user_id, capacity) SELECT unnest($1::uuid[]), $2', [riders, capacity]);
      await db.query('INSERT INTO restaurants (user_id, lat, lng) SELECT unnest($1::uuid[]), $2, $3', [
        restaurants, near.lat, near.lng,
      ]);
    });

    const token = (sub: string, role: 'rider' | 'restaurant' | 'customer') => app.jwt.sign({ sub, role });
    return {
      riders: riders.map((id) => ({ id, token: token(id, 'rider'), capacity })),
      restaurants: restaurants.map((id) => ({ id, token: token(id, 'restaurant') })),
      customers: customers.map((id) => ({ id, token: token(id, 'customer') })),
    };
  });
};
