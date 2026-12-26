import type pg from 'pg';
import { km, type Point } from '../tracking/eta.ts';

const NORMAL = { pickupKm: 1, dropKm: 2 };
const SURGE = { pickupKm: 1.5, dropKm: 3 };

export type Job = { status: string; restaurant: Point; drop: Point };
export type ActiveJob = Job & { orderId: string };
export type Stop = { order_id: string; type: 'pickup' | 'drop'; lat: number; lng: number };

/** Can a rider who holds `held` take `next` on the same trip? Only before the first pickup. */
export const compatible = (held: Job, next: Job, limit = NORMAL) =>
  held.status === 'READY' && km(held.restaurant, next.restaurant) <= limit.pickupKm &&
  km(held.drop, next.drop) <= limit.dropKm;

/** 0: batch onto an existing trip, 1: idle rider, 2: has a free slot but is going elsewhere. */
export function batchRank(held: Job[], next: Job, surge = false) {
  if (!held.length) return 1;
  return held.every((job) => compatible(job, next, surge ? SURGE : NORMAL)) ? 0 : 2;
}

/** Offered or accepted orders that are still on the road, per rider. */
export async function activeJobs(db: pg.Pool | pg.PoolClient, riderIds: string[]) {
  const { rows } = await db.query(
    `SELECT f.rider_id, o.id, o.status, r.lat, r.lng, o.drop_lat, o.drop_lng
     FROM offers f JOIN orders o ON o.id = f.order_id JOIN restaurants r ON r.user_id = o.restaurant_id
     WHERE f.rider_id = ANY($1::uuid[]) AND f.status IN ('PENDING','ACCEPTED') AND o.status IN ('READY','PICKED_UP')`,
    [riderIds],
  );
  const jobs = new Map<string, ActiveJob[]>();
  for (const row of rows) {
    const restaurant = { lat: row.lat, lng: row.lng };
    const drop = { lat: row.drop_lat ?? row.lat, lng: row.drop_lng ?? row.lng };
    jobs.set(row.rider_id, [...(jobs.get(row.rider_id) ?? []), { orderId: row.id, status: row.status, restaurant, drop }]);
  }
  return jobs;
}

/** All pickups first, then the drops; always the nearest stop next. */
export function planRoute(from: Point, jobs: ActiveJob[]) {
  const stops: Stop[] = [];
  let at = from;
  const visit = (type: Stop['type'], points: { order_id: string; point: Point }[]) => {
    while (points.length) {
      points.sort((a, b) => km(at, a.point) - km(at, b.point));
      const { order_id, point } = points.shift()!;
      stops.push({ order_id, type, ...point });
      at = point;
    }
  };
  visit('pickup', jobs.filter((j) => j.status === 'READY').map((j) => ({ order_id: j.orderId, point: j.restaurant })));
  visit('drop', jobs.map((j) => ({ order_id: j.orderId, point: j.drop })));
  return stops;
}
