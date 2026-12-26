import type pg from 'pg';
import { pool } from '../../db.ts';
import { nearestRiders } from '../riders/locations.ts';
import { km, type Point } from '../tracking/eta.ts';

export const RADIUS_KM = 5;
export const SURGE_RADIUS_KM = 8;
const AREA_KM = 2;
const MIN_SURGE_ORDERS = 3; // a single order without a rider is not a rush

export const isSurge = (waiting: number, freeSlots: number) => waiting >= MIN_SURGE_ORDERS && waiting > freeSlots;

/** Ready orders without a rider or offer around a point. `older` is relative to `orderId`. */
async function waitingOrders(db: pg.Pool | pg.PoolClient, at: Point, orderId: string | null) {
  const { rows } = await db.query(
    `SELECT r.lat, r.lng, COALESCE(o.updated_at < (SELECT updated_at FROM orders WHERE id = $1), false)
       AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.expires_at > now() - interval '60 seconds') AS older
     FROM orders o JOIN restaurants r ON r.user_id = o.restaurant_id
     WHERE o.status = 'READY' AND o.rider_id IS NULL AND o.updated_at > now() - interval '30 minutes'
       AND NOT EXISTS (SELECT 1 FROM offers f WHERE f.order_id = o.id AND f.status IN ('PENDING','ACCEPTED'))
     ORDER BY o.updated_at LIMIT 1000`,
    [orderId],
  );
  return rows.filter((row) => km(at, row) <= AREA_KM) as { older: boolean }[];
}

async function freeSlots(db: pg.Pool | pg.PoolClient, at: Point, radius: number) {
  const nearby = (await nearestRiders(at.lat, at.lng, radius, 1000)).map((r) => r.id);
  const { rows } = await db.query(
    'SELECT COALESCE(sum(capacity - load), 0)::int AS free FROM riders WHERE user_id = ANY($1::uuid[])', [nearby]);
  return { nearby, free: rows[0].free as number };
}

/** How busy the area around a restaurant is, and which riders may be considered. */
export async function areaState(db: pg.Pool | pg.PoolClient, at: Point, orderId: string | null = null) {
  const waiting = await waitingOrders(db, at, orderId);
  let riders = await freeSlots(db, at, RADIUS_KM);
  const surge = isSurge(waiting.length, riders.free);
  if (surge) riders = await freeSlots(db, at, SURGE_RADIUS_KM);
  return { surge, waiting: waiting.length, older: waiting.filter((w) => w.older).length, ...riders };
}

/** Restaurants that have orders waiting, for the admin view. */
export async function surgeReport() {
  const { rows } = await pool.query(
    `SELECT DISTINCT r.user_id AS restaurant_id, r.lat, r.lng FROM orders o JOIN restaurants r ON r.user_id = o.restaurant_id
     WHERE o.status = 'READY' AND o.rider_id IS NULL AND o.updated_at > now() - interval '30 minutes' LIMIT 50`);
  return Promise.all(rows.map(async (row) => {
    const { surge, waiting, free } = await areaState(pool, row);
    return { restaurant_id: row.restaurant_id as string, surge, waiting_orders: waiting, free_slots: free };
  }));
}
