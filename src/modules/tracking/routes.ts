import { readFile } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requireRole } from '../auth/guard.ts';
import { getOrder } from '../orders/service.ts';
import { createBus, orderChannel, riderChannel } from './bus.ts';
import { etaSeconds } from './eta.ts';
import { trackingState } from './state.ts';

export const trackingRoutes: FastifyPluginAsyncZod = async (app) => {
  const bus = createBus();
  const streams = new Set<ServerResponse>();
  app.addHook('preClose', async () => streams.forEach((s) => s.end()));
  app.addHook('onClose', async () => bus.close());
  const page = await readFile(new URL('./track.html', import.meta.url), 'utf8');

  app.get('/track', { schema: { hide: true } }, async (_req, reply) => reply.type('text/html').send(page));

  app.get('/api/orders/:id/track', {
    onRequest: requireRole('customer', 'restaurant', 'rider', 'admin'),
    schema: { tags: ['tracking'], security: [{ bearer: [] }], params: z.object({ id: z.uuid() }) },
  }, async (req, reply) => {
    const { id } = req.params;
    await getOrder(id, req.user); // 403 or 404 before the stream opens

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
    streams.add(res);

    const unsubscribe: (() => void)[] = [];
    let state: Awaited<ReturnType<typeof trackingState>>;
    let riderId: string | null = null;
    let queue = Promise.resolve();
    // One task at a time, so events leave in order.
    const enqueue = (task: () => Promise<void> | void) => {
      queue = queue.then(async () => { if (!res.writableEnded) await task(); }).catch((err) => {
        req.log.error(err, 'tracking stream failed');
        res.end();
      });
    };
    const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    const onLocation = (message: string) => enqueue(() => {
      if (state.done) return;
      const rider = JSON.parse(message);
      const eta = etaSeconds({ ...state, rider, secondsSinceAccepted: 0 });
      // The kitchen countdown is only known to trackingState, so keep its ETA while cooking.
      send('location', { ...rider, eta_seconds: state.status === 'ACCEPTED' ? state.eta_seconds : eta });
    });
    const refresh = async (event: string) => {
      const next = await trackingState(id);
      const changed = !state || next.status !== state.status || next.rider_id !== state.rider_id ||
        next.payment_status !== state.payment_status;
      state = next;
      if (state.rider_id && state.rider_id !== riderId) {
        riderId = state.rider_id;
        unsubscribe.push(await bus.subscribe(riderChannel(riderId), onLocation));
      }
      if (event === 'status' && !changed) return;
      // `path` holds other customers' addresses, so it never leaves the server.
      const { done, path, ...data } = state;
      send(event, data);
      if (done) res.end();
    };

    const heartbeat = setInterval(() => enqueue(() => refresh('eta')), 15_000);
    res.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe.forEach((stop) => stop());
      streams.delete(res);
    });

    // Subscribe before the first read, so no change can slip in between.
    enqueue(async () => {
      unsubscribe.push(await bus.subscribe(orderChannel(id), () => enqueue(() => refresh('status'))));
      await refresh('snapshot');
    });
  });
};
