import { pool } from '../../db.ts';
import { lastLocation } from '../riders/locations.ts';
import { etaSeconds } from './eta.ts';

export async function trackingState(orderId: string) {
  const { rows } = await pool.query(
    `SELECT o.id, o.status, o.payment_status, o.rider_id, o.drop_lat, o.drop_lng, r.lat, r.lng,
       (SELECT EXTRACT(EPOCH FROM now() - max(created_at)) FROM order_events e
        WHERE e.order_id = o.id AND e.status = 'ACCEPTED') AS since_accepted
     FROM orders o JOIN restaurants r ON r.user_id = o.restaurant_id WHERE o.id = $1`,
    [orderId],
  );
  const row = rows[0];
  const done = row.status === 'DELIVERED' || row.status === 'CANCELLED';
  const restaurant = { lat: row.lat, lng: row.lng };
  const drop = { lat: row.drop_lat ?? row.lat, lng: row.drop_lng ?? row.lng };
  // A finished order stops revealing where the rider is.
  const rider = row.rider_id && !done ? await lastLocation(row.rider_id) : null;
  const eta = etaSeconds({ status: row.status, restaurant, drop, rider, secondsSinceAccepted: Number(row.since_accepted ?? 0) });
  return {
    order_id: row.id as string, status: row.status as string, payment_status: row.payment_status as string,
    rider_id: row.rider_id as string | null, restaurant, drop, rider_location: rider, eta_seconds: eta, done,
  };
}
