import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../errors.ts';
import { limits } from '../../rate-limit.ts';
import { requireRole } from '../auth/guard.ts';
import { nearestRiders, removeOffline, saveLocation } from './locations.ts';

// Redis GEO cannot store latitudes beyond about 85 degrees.
const lat = z.number().min(-85).max(85);
const lng = z.number().min(-180).max(180);
const security = [{ bearer: [] }];

export const riderRoutes: FastifyPluginAsyncZod = async (app) => {
  const sweeper = setInterval(() => {
    removeOffline().catch((err) => app.log.error(err, 'offline sweep failed'));
  }, 10_000);
  app.addHook('onClose', async () => clearInterval(sweeper));

  app.post('/api/riders/:id/location', {
    config: limits.location,
    onRequest: requireRole('rider'),
    schema: { tags: ['riders'], security, params: z.object({ id: z.uuid() }), body: z.object({ lat, lng }) },
  }, async (req) => {
    if (req.params.id !== req.user.sub) throw new AppError(403, 'FORBIDDEN', 'You can only send your own location');
    await saveLocation(req.user.sub, req.body.lat, req.body.lng);
    return { ok: true };
  });

  app.get('/api/admin/riders/nearby', {
    onRequest: requireRole('admin'),
    schema: {
      tags: ['admin'], security,
      querystring: z.object({
        lat: z.coerce.number().min(-85).max(85),
        lng: z.coerce.number().min(-180).max(180),
        radius_km: z.coerce.number().positive().max(50).default(5),
      }),
    },
  }, async (req) => ({ riders: await nearestRiders(req.query.lat, req.query.lng, req.query.radius_km) }));
};
