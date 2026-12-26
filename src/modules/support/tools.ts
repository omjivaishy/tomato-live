import { pool } from '../../db.ts';
import { AppError } from '../../errors.ts';
import { getOrder } from '../orders/service.ts';
import { trackingState } from '../tracking/state.ts';
import type { Role } from '../auth/guard.ts';
import { classifyDelay } from './delay.ts';

export type User = { sub: string; role: Role };

export async function orderFacts(orderId: string) {
  const state = await trackingState(orderId);
  const { rows } = await pool.query(
    `SELECT EXTRACT(EPOCH FROM now() - COALESCE(
       (SELECT max(created_at) FROM order_events e WHERE e.order_id = o.id AND e.status = o.status), o.created_at)) / 60 AS minutes
     FROM orders o WHERE o.id = $1`, [orderId]);
  const delay = classifyDelay({
    status: state.status, paymentStatus: state.payment_status, hasRider: Boolean(state.rider_id),
    riderOnline: Boolean(state.rider_location && Date.now() - state.rider_location.at < 60_000),
    minutesInStatus: Number(rows[0].minutes),
  });
  return {
    order_id: orderId, status: state.status, payment_status: state.payment_status,
    rider_assigned: Boolean(state.rider_id),
    eta_minutes: state.eta_seconds === null ? null : Math.ceil(state.eta_seconds / 60),
    delay,
  };
}

/** Customers may only ask about their own orders. Defaults to their latest one. */
export async function resolveOrder(user: User, orderId?: string) {
  if (orderId) return (await getOrder(orderId, user)).id;
  if (user.role !== 'customer') throw new AppError(400, 'VALIDATION_ERROR', 'order_id is required');
  const { rows } = await pool.query('SELECT id FROM orders WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 1', [user.sub]);
  if (!rows[0]) throw new AppError(404, 'ORDER_NOT_FOUND', 'You have no orders yet');
  return rows[0].id as string;
}

// The model gets no order_id parameter: the server has already chosen and authorised the order.
export const declarations = [
  { name: 'get_order_status', description: 'Current status, payment, rider assignment and ETA of the customer’s order' },
  { name: 'get_delay_reason', description: 'Whether the customer’s order is delayed, and why' },
];

export function runTool(name: string, facts: Awaited<ReturnType<typeof orderFacts>>): object {
  if (name === 'get_order_status') {
    const { delay, ...status } = facts;
    return status;
  }
  if (name === 'get_delay_reason') return facts.delay;
  return { error: 'Unknown tool' };
}
