import type pg from 'pg';
import { pool, transaction } from '../../db.ts';
import { AppError } from '../../errors.ts';
import { notifyOrder } from '../tracking/bus.ts';
import { activeJobs, batchRank, planRoute } from './batching.ts';
import { areaState } from './surge.ts';
import { lastLocation } from '../riders/locations.ts';

export const OFFER_SECONDS = 30;
const RETRY_SAME_RIDER_SECONDS = 60;

/*
 * Lock order in every transaction: order row first, then rider row. Rider capacity is
 * reserved when the offer is made, so parallel dispatchers can never overbook a rider.
 */
const lockOrder = async (db: pg.PoolClient, id: string) =>
  (await db.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id])).rows[0];

export const releaseSlot = (db: pg.PoolClient, riderId: string) =>
  db.query('UPDATE riders SET load = GREATEST(load - 1, 0) WHERE user_id = $1', [riderId]);

/** Offers a waiting order: first to a rider it can be batched with, else the nearest idle one. */
export async function dispatchOrder(orderId: string) {
  return transaction(async (db) => {
    const order = await lockOrder(db, orderId);
    if (!order || order.status !== 'READY' || order.rider_id) return null;
    const live = await db.query("SELECT 1 FROM offers WHERE order_id = $1 AND status IN ('PENDING','ACCEPTED')", [orderId]);
    if (live.rowCount) return null;

    const at = (await db.query('SELECT lat, lng FROM restaurants WHERE user_id = $1', [order.restaurant_id])).rows[0];
    const { surge, older, free, nearby } = await areaState(db, at, orderId);
    // In a rush, leave the free slots to the orders that have waited longer.
    if (!free || (surge && older >= free)) return null;
    const { rows: candidates } = await db.query(
      `SELECT r.user_id AS id FROM unnest($1::uuid[]) WITH ORDINALITY AS n(id, position)
       JOIN riders r ON r.user_id = n.id
       WHERE r.load < r.capacity AND NOT EXISTS (
         SELECT 1 FROM offers o WHERE o.order_id = $2 AND o.rider_id = r.user_id
         AND o.expires_at > now() - make_interval(secs => $3))
       ORDER BY n.position`,
      [nearby, orderId, RETRY_SAME_RIDER_SECONDS],
    );

    const jobs = await activeJobs(db, candidates.map((c) => c.id));
    const next = { status: 'READY', restaurant: at, drop: { lat: order.drop_lat ?? at.lat, lng: order.drop_lng ?? at.lng } };
    // The sort is stable, so riders of equal rank stay nearest first.
    const ranked = candidates.map((c) => ({ id: c.id as string, rank: batchRank(jobs.get(c.id) ?? [], next, surge) }))
      .sort((a, b) => a.rank - b.rank);

    for (const { id } of ranked) {
      // Re-checked atomically: another dispatcher may have taken the last slot.
      const reserved = await db.query('UPDATE riders SET load = load + 1 WHERE user_id = $1 AND load < capacity', [id]);
      if (!reserved.rowCount) continue;
      const { rows } = await db.query(
        'INSERT INTO offers (order_id, rider_id, expires_at) VALUES ($1,$2, now() + make_interval(secs => $3)) RETURNING id',
        [orderId, id, OFFER_SECONDS],
      );
      return { offerId: rows[0].id as string, riderId: id };
    }
    return null;
  });
}

export async function acceptOffer(offerId: string, riderId: string) {
  const result = await transaction(async (db) => {
    const offer = (await db.query('SELECT order_id FROM offers WHERE id = $1 AND rider_id = $2', [offerId, riderId])).rows[0];
    if (!offer) throw new AppError(404, 'OFFER_NOT_FOUND', 'Offer not found');
    const order = await lockOrder(db, offer.order_id);
    const current = (await db.query('SELECT status, expires_at > now() AS open FROM offers WHERE id = $1', [offerId])).rows[0];
    const accepted = { offer_id: offerId, order_id: order.id as string, status: 'ACCEPTED' };
    if (current.status === 'ACCEPTED') return accepted; // a repeated request is harmless
    if (current.status !== 'PENDING' || !current.open || order.status !== 'READY') {
      throw new AppError(409, 'OFFER_UNAVAILABLE', 'This offer is no longer available');
    }
    await db.query("UPDATE offers SET status = 'ACCEPTED' WHERE id = $1", [offerId]);
    await db.query('UPDATE orders SET rider_id = $2, updated_at = now() WHERE id = $1', [order.id, riderId]);
    return accepted;
  });
  await notifyOrder(result.order_id);
  return result;
}

/** Returns the order to dispatch again, or null if there was nothing to expire. */
export async function expireOffer(offerId: string) {
  return transaction(async (db) => {
    const offer = (await db.query('SELECT order_id FROM offers WHERE id = $1', [offerId])).rows[0];
    if (!offer) return null;
    await lockOrder(db, offer.order_id);
    const { rows } = await db.query(
      "UPDATE offers SET status = 'EXPIRED' WHERE id = $1 AND status = 'PENDING' AND expires_at <= now() RETURNING rider_id",
      [offerId],
    );
    if (!rows[0]) return null;
    await releaseSlot(db, rows[0].rider_id);
    return offer.order_id as string;
  });
}

export async function pendingOffers(riderId: string) {
  const { rows } = await pool.query(
    "SELECT id AS offer_id, order_id FROM offers WHERE rider_id = $1 AND status = 'PENDING' AND expires_at > now() ORDER BY expires_at",
    [riderId],
  );
  return rows;
}

/** The rider's stops in order, for the orders they have accepted. */
export async function riderRoute(riderId: string) {
  const { rows } = await pool.query(
    "SELECT order_id FROM offers WHERE rider_id = $1 AND status = 'ACCEPTED'", [riderId]);
  const accepted = new Set(rows.map((r) => r.order_id));
  const jobs = ((await activeJobs(pool, [riderId])).get(riderId) ?? []).filter((j) => accepted.has(j.orderId));
  const from = (await lastLocation(riderId)) ?? jobs[0]?.restaurant;
  return from ? planRoute(from, jobs) : [];
}
