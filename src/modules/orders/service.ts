import { createHash } from 'node:crypto';
import type pg from 'pg';
import { pool, transaction } from '../../db.ts';
import { AppError } from '../../errors.ts';
import { enqueueDispatch } from '../dispatch/queue.ts';
import { notifyOrder } from '../tracking/bus.ts';
import { releaseSlot } from '../dispatch/service.ts';
import type { Role } from '../auth/guard.ts';
import { TRANSITIONS, type Status } from './state.ts';

type User = { sub: string; role: Role };
export type NewOrder = {
  restaurant_id: string;
  items?: { name: string; qty: number; price: number }[];
  total?: number;
  drop?: { lat: number; lng: number };
};

const toJson = (row: any) => ({
  id: row.id as string,
  status: row.status as Status,
  total: Number(row.total),
  payment_status: row.payment_status as string,
  customer_id: row.customer_id as string,
  restaurant_id: row.restaurant_id as string,
  rider_id: row.rider_id as string | null,
  items: row.items,
  drop: { lat: row.drop_lat, lng: row.drop_lng },
  created_at: row.created_at,
});

async function find(db: pg.Pool | pg.PoolClient, id: string, lock = false) {
  const { rows } = await db.query(`SELECT * FROM orders WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  if (!rows[0]) throw new AppError(404, 'ORDER_NOT_FOUND', 'Order not found');
  return rows[0];
}

function assertParticipant(order: any, user: User) {
  const owner = { customer: order.customer_id, restaurant: order.restaurant_id, rider: order.rider_id, admin: user.sub };
  if (owner[user.role] !== user.sub) throw new AppError(403, 'FORBIDDEN', 'This order is not yours');
}

export async function getOrder(id: string, user: User) {
  const order = await find(pool, id);
  assertParticipant(order, user);
  return toJson(order);
}

export async function createOrder(customerId: string, key: string, input: NewOrder) {
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const cents = input.items
    ? input.items.reduce((sum, i) => sum + i.qty * Math.round(i.price * 100), 0)
    : Math.round(input.total! * 100);

  return transaction(async (db) => {
    // A parallel request with the same key waits here until the first one commits.
    const claim = await db.query(
      'INSERT INTO idempotency_keys (user_id, key, request_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [customerId, key, hash],
    );
    if (!claim.rowCount) {
      const { rows } = await db.query(
        'SELECT request_hash, order_id FROM idempotency_keys WHERE user_id = $1 AND key = $2', [customerId, key]);
      if (rows[0].request_hash !== hash) {
        throw new AppError(409, 'IDEMPOTENCY_KEY_REUSED', 'This key was used for a different request');
      }
      return toJson(await find(db, rows[0].order_id));
    }

    const restaurant = (await db.query('SELECT lat, lng FROM restaurants WHERE user_id = $1', [input.restaurant_id])).rows[0];
    if (!restaurant) throw new AppError(404, 'RESTAURANT_NOT_FOUND', 'Restaurant not found');
    const drop = input.drop ?? restaurant;
    const { rows } = await db.query(
      `INSERT INTO orders (customer_id, restaurant_id, total, items, drop_lat, drop_lng)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [customerId, input.restaurant_id, cents / 100, JSON.stringify(input.items ?? []), drop.lat, drop.lng],
    );
    await db.query('UPDATE idempotency_keys SET order_id = $3 WHERE user_id = $1 AND key = $2', [customerId, key, rows[0].id]);
    await db.query('INSERT INTO order_events (order_id, status, actor_id) VALUES ($1,$2,$3)', [rows[0].id, 'PLACED', customerId]);
    return toJson(rows[0]);
  });
}

export async function changeStatus(id: string, next: Status, user: User) {
  const updated = await transaction(async (db) => {
    const order = await find(db, id, true);
    assertParticipant(order, user);
    const allowed = TRANSITIONS[order.status as Status][next];
    if (!allowed) throw new AppError(409, 'ILLEGAL_TRANSITION', `Cannot move from ${order.status} to ${next}`);
    if (!allowed.includes(user.role)) throw new AppError(403, 'FORBIDDEN', 'Your role cannot make this change');
    if (next === 'ACCEPTED' && order.payment_status !== 'PAID') {
      throw new AppError(409, 'PAYMENT_REQUIRED', 'The order is not paid yet');
    }
    if (next === 'PICKED_UP' && !order.rider_id) {
      throw new AppError(409, 'NO_RIDER', 'No rider is assigned');
    }
    const { rows } = await db.query('UPDATE orders SET status = $2, updated_at = now() WHERE id = $1 RETURNING *', [id, next]);
    await db.query('INSERT INTO order_events (order_id, status, actor_id) VALUES ($1,$2,$3)', [id, next, user.sub]);
    if (next === 'DELIVERED') await releaseSlot(db, order.rider_id);
    if (next === 'CANCELLED') {
      const freed = await db.query(
        "UPDATE offers SET status = 'CANCELLED' WHERE order_id = $1 AND status IN ('PENDING','ACCEPTED') RETURNING rider_id", [id]);
      for (const offer of freed.rows) await releaseSlot(db, offer.rider_id);
    }
    return toJson(rows[0]);
  });
  // Queued only after the commit. If this fails, the sweeper picks the order up.
  if (next === 'READY') await enqueueDispatch(id).catch(() => {});
  await notifyOrder(id);
  return updated;
}
