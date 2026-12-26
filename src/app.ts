import fastifyJwt from '@fastify/jwt';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify from 'fastify';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { config } from './config.ts';
import { pool } from './db.ts';
import { registerErrors } from './errors.ts';
import { authRoutes } from './modules/auth/routes.ts';
import { evalRoutes } from './modules/eval/routes.ts';
import { orderRoutes } from './modules/orders/routes.ts';
import { paymentRoutes } from './modules/payments/routes.ts';
import { riderRoutes } from './modules/riders/routes.ts';
import { dispatchRoutes } from './modules/dispatch/routes.ts';
import { trackingRoutes } from './modules/tracking/routes.ts';
import { supportRoutes } from './modules/support/routes.ts';
import { limits, registerRateLimit } from './rate-limit.ts';
import { touch } from './modules/dispatch/queue.ts';
import { redis } from './redis.ts';

export async function buildApp({ logger = true } = {}) {
  const app = Fastify({ logger });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrors(app);
  app.addHook('onRequest', async (req) => { if (req.url.startsWith('/api/')) touch(); });

  await app.register(fastifyJwt, { secret: config.JWT_SECRET, sign: { expiresIn: '12h' } });
  await app.register(swagger, {
    openapi: {
      info: { title: 'Tomato Live', version: '1.0.0' },
      components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } } },
    },
    transform: jsonSchemaTransform,
  });
  await app.register(swaggerUi, { routePrefix: '/docs' });

  app.get('/', { schema: { hide: true } }, async (_req, reply) => reply.redirect('/docs'));
  await registerRateLimit(app); // before the routes it protects

  app.get('/health', { config: limits.none }, async () => {
    await Promise.all([pool.query('SELECT 1'), redis.ping()]);
    return { ok: true };
  });
  await app.register(authRoutes);
  await app.register(orderRoutes);
  await app.register(riderRoutes);
  await app.register(dispatchRoutes);
  await app.register(trackingRoutes);
  await app.register(supportRoutes);
  await app.register(paymentRoutes);
  if (config.evalEnabled) await app.register(evalRoutes);
  return app;
}
