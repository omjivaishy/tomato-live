import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { pool } from '../../db.ts';
import { AppError } from '../../errors.ts';
import { limits } from '../../rate-limit.ts';
import { requireRole } from './guard.ts';
import { verifyPassword } from './password.ts';
import { createUser } from './users.ts';

const credentials = { email: z.email(), password: z.string().min(8).max(100) };

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  app.post('/api/auth/register', {
    config: limits.auth,
    schema: {
      tags: ['auth'],
      body: z.object({
        ...credentials,
        role: z.enum(['customer', 'restaurant', 'rider']),
        lat: z.number().min(-90).max(90).optional(),
        lng: z.number().min(-180).max(180).optional(),
      }).refine((b) => b.role !== 'restaurant' || (b.lat !== undefined && b.lng !== undefined), {
        message: 'lat and lng are required for restaurants',
      }),
    },
  }, async (req, reply) => {
    const { role, email, password, lat = 0, lng = 0 } = req.body;
    const id = await createUser(role, email, password, { lat, lng });
    if (!id) throw new AppError(409, 'EMAIL_TAKEN', 'Email is already registered');
    return reply.code(201).send({ id, token: app.jwt.sign({ sub: id, role }) });
  });

  app.post('/api/auth/login', {
    config: limits.auth,
    schema: { tags: ['auth'], body: z.object(credentials) },
  }, async (req) => {
    const { rows } = await pool.query('SELECT id, role, password_hash FROM users WHERE email = $1', [
      req.body.email.toLowerCase(),
    ]);
    const user = rows[0];
    if (!user?.password_hash || !(await verifyPassword(req.body.password, user.password_hash))) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Wrong email or password');
    }
    return { id: user.id, role: user.role, token: app.jwt.sign({ sub: user.id, role: user.role }) };
  });

  app.get('/api/me', {
    onRequest: requireRole('customer', 'restaurant', 'rider', 'admin'),
    schema: { tags: ['auth'], security: [{ bearer: [] }] },
  }, async (req) => ({ id: req.user.sub, role: req.user.role }));
};
