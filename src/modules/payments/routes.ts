import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { config } from '../../config.ts';
import { transaction } from '../../db.ts';
import { AppError } from '../../errors.ts';
import { notifyOrder } from '../tracking/bus.ts';
import { limits } from '../../rate-limit.ts';
import { verify } from './signature.ts';

const event = z.object({
  id: z.string().min(1).max(200),
  type: z.literal('payment.succeeded'),
  data: z.object({ order_id: z.uuid(), amount: z.number() }),
});

export const paymentRoutes: FastifyPluginAsync = async (app) => {
  // The signature covers the exact bytes, so keep the body raw (only inside this plugin).
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.post('/api/payments/webhook', { config: limits.webhook, schema: { tags: ['payments'] } }, async (req) => {
    const raw = req.body as Buffer;
    const header = req.headers['x-signature'];
    if (!Buffer.isBuffer(raw) || typeof header !== 'string' || !verify(config.PAYMENT_WEBHOOK_SECRET, header, raw)) {
      throw new AppError(401, 'INVALID_SIGNATURE', 'Signature is missing, wrong or expired');
    }
    let json: unknown;
    try {
      json = JSON.parse(raw.toString('utf8'));
    } catch {
      throw new AppError(400, 'VALIDATION_ERROR', 'Body is not valid JSON');
    }
    const parsed = event.safeParse(json);
    if (!parsed.success) throw new AppError(400, 'VALIDATION_ERROR', 'Unsupported event');
    const { id, data } = parsed.data;

    const result = await transaction(async (db) => {
      const order = (await db.query('SELECT total FROM orders WHERE id = $1 FOR UPDATE', [data.order_id])).rows[0];
      if (!order) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
      if (Math.round(data.amount * 100) !== Math.round(Number(order.total) * 100)) {
        throw new AppError(422, 'AMOUNT_MISMATCH', 'Amount does not match the order total');
      }
      const added = await db.query(
        'INSERT INTO payment_events (event_id, order_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, data.order_id]);
      if (!added.rowCount) return { received: true, duplicate: true };
      await db.query("UPDATE orders SET payment_status = 'PAID', updated_at = now() WHERE id = $1", [data.order_id]);
      return { received: true, duplicate: false };
    });
    await notifyOrder(data.order_id);
    return result;
  });
};
