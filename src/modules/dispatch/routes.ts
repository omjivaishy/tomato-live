import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { AppError } from '../../errors.ts';
import { requireRole } from '../auth/guard.ts';
import { startDispatch } from './queue.ts';
import { surgeReport } from './surge.ts';
import { acceptOffer, pendingOffers, riderRoute } from './service.ts';

const security = [{ bearer: [] }];

export const dispatchRoutes: FastifyPluginAsyncZod = async (app) => {
  const stop = startDispatch((err) => app.log.error(err, 'dispatch error'));
  app.addHook('onClose', stop);

  app.get('/api/riders/:id/offers', {
    onRequest: requireRole('rider', 'admin'),
    schema: { tags: ['dispatch'], security, params: z.object({ id: z.uuid() }) },
  }, async (req) => {
    if (req.user.role === 'rider' && req.params.id !== req.user.sub) {
      throw new AppError(403, 'FORBIDDEN', 'These offers are not yours');
    }
    return { offers: await pendingOffers(req.params.id) };
  });

  app.get('/api/admin/surge', { onRequest: requireRole('admin'), schema: { tags: ['admin'], security } },
    async () => ({ areas: await surgeReport() }));

  app.get('/api/riders/:id/route', {
    onRequest: requireRole('rider', 'admin'),
    schema: { tags: ['dispatch'], security, params: z.object({ id: z.uuid() }) },
  }, async (req) => {
    if (req.user.role === 'rider' && req.params.id !== req.user.sub) {
      throw new AppError(403, 'FORBIDDEN', 'This route is not yours');
    }
    return { stops: await riderRoute(req.params.id) };
  });

  app.post('/api/riders/:id/offers/:offerId/accept', {
    onRequest: requireRole('rider'),
    schema: { tags: ['dispatch'], security, params: z.object({ id: z.uuid(), offerId: z.uuid() }) },
  }, async (req) => {
    if (req.params.id !== req.user.sub) throw new AppError(403, 'FORBIDDEN', 'These offers are not yours');
    return acceptOffer(req.params.offerId, req.user.sub);
  });
};
