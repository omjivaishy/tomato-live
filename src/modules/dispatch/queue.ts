import { Queue, Worker } from 'bullmq';
import { config } from '../../config.ts';
import { pool } from '../../db.ts';
import { dispatchOrder, expireOffer, OFFER_SECONDS } from './service.ts';

const url = new URL(config.REDIS_URL);
const connection = {
  host: url.hostname,
  port: Number(url.port || 6379),
  username: url.username || undefined,
  password: decodeURIComponent(url.password) || undefined,
  tls: url.protocol === 'rediss:' ? {} : undefined,
  db: Number(url.pathname.slice(1) || 0),
  maxRetriesPerRequest: null,
};
const cleanup = { removeOnComplete: true, removeOnFail: true };

let queue: Queue | undefined;

// The sweeper stops querying when nobody uses the API, so a serverless database can sleep.
const IDLE_AFTER_MS = 35 * 60_000; // longer than the 30 minutes a waiting order is retried
let lastActivity = Date.now();
export const touch = () => { lastActivity = Date.now(); };

export async function enqueueDispatch(orderId: string) {
  await queue?.add('dispatch', { orderId }, { ...cleanup, jobId: `dispatch-${orderId}` });
}

export function startDispatch(onError: (err: unknown) => void) {
  queue = new Queue('dispatch', { connection });
  const worker = new Worker('dispatch', async (job) => {
    if (job.name === 'dispatch') {
      const offer = await dispatchOrder(job.data.orderId);
      if (offer) {
        await queue!.add('expire', { offerId: offer.offerId }, { ...cleanup, delay: OFFER_SECONDS * 1000 + 250 });
      }
    } else {
      const orderId = await expireOffer(job.data.offerId);
      if (orderId) await enqueueDispatch(orderId);
    }
  }, { connection, concurrency: 8 });
  queue.on('error', onError);
  worker.on('error', onError);
  worker.on('failed', (_job, err) => onError(err));

  // Safety net: recovers lost jobs and retries orders that are still waiting for a rider.
  const sweeper = setInterval(async () => {
    if (Date.now() - lastActivity > IDLE_AFTER_MS) return;
    try {
      const overdue = await pool.query("SELECT id FROM offers WHERE status = 'PENDING' AND expires_at <= now() LIMIT 500");
      for (const { id } of overdue.rows) await expireOffer(id);
      const waiting = await pool.query(
        `SELECT id FROM orders o WHERE status = 'READY' AND rider_id IS NULL AND updated_at > now() - interval '30 minutes'
         AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.status IN ('PENDING','ACCEPTED'))
         ORDER BY updated_at LIMIT 500`,
      );
      for (const { id } of waiting.rows) await enqueueDispatch(id);
    } catch (err) {
      onError(err);
    }
  }, 2000);

  return async () => {
    clearInterval(sweeper);
    await worker.close();
    await queue?.close();
    queue = undefined;
  };
}
