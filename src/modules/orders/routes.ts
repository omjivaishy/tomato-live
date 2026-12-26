import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireRole } from '../auth/guard.ts';
import { changeStatus, createOrder, getOrder } from './service.ts';
import { STATUSES } from './state.ts';

const security = [{ bearer: [] }];
const params = z.object({ id: z.uuid() });
const everyone = requireRole('customer', 'restaurant', 'rider', 'admin');

const newOrder = z.object({
  restaurant_id: z.uuid(),
  items: z.array(z.object({
    name: z.string().min(1).max(100),
    qty: z.number().int().min(1).max(50),
    price: z.number().min(0).max(100000),
  })).min(1).max(50).optional(),
  total: z.number().positive().max(10000000).optional(),
  drop: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
}).refine((o) => o.items || o.total, { message: 'Send items or total' });

export const orderRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post('/api/orders', {
    onRequest: requireRole('customer'),
    schema: {
      tags: ['orders'], security, body: newOrder,
      headers: z.object({ 'idempotency-key': z.string().min(1).max(200) }),
    },
  }, async (req, reply) =>
    reply.code(201).send(await createOrder(req.user.sub, req.headers['idempotency-key'], req.body)));

  app.get('/api/orders/:id', { onRequest: everyone, schema: { tags: ['orders'], security, params } },
    async (req) => getOrder(req.params.id, req.user));

  app.post('/api/orders/:id/status', {
    onRequest: everyone,
    schema: { tags: ['orders'], security, params, body: z.object({ status: z.enum(STATUSES) }) },
  }, async (req) => changeStatus(req.params.id, req.body.status, req.user));
};
