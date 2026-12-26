export type Facts = {
  status: string; paymentStatus: string; hasRider: boolean; riderOnline: boolean;
  minutesInStatus: number;
};

const result = (code: string, delayed: boolean, explanation: string) => ({ code, delayed, explanation });

/** Decided by rules from real data, never by the language model. */
export function classifyDelay(f: Facts) {
  if (f.status === 'DELIVERED') return result('DELIVERED', false, 'The order has been delivered.');
  if (f.status === 'CANCELLED') return result('CANCELLED', false, 'The order was cancelled.');
  if (f.hasRider && !f.riderOnline) return result('RIDER_SIGNAL_LOST', true, 'We have not received the rider’s location for over a minute.');
  if (f.status === 'PLACED' && f.paymentStatus !== 'PAID' && f.minutesInStatus > 5) {
    return result('AWAITING_PAYMENT', true, 'The payment has not been confirmed yet.');
  }
  if (f.status === 'PLACED' && f.minutesInStatus > 5) return result('RESTAURANT_NOT_ACCEPTED', true, 'The restaurant has not accepted the order yet.');
  if (f.status === 'ACCEPTED' && f.minutesInStatus > 20) return result('KITCHEN_SLOW', true, 'The food is taking longer than usual to prepare.');
  if (f.status === 'READY' && !f.hasRider && f.minutesInStatus > 2) return result('NO_RIDER_AVAILABLE', true, 'The food is ready, but no rider has accepted it yet.');
  if (f.status === 'READY' && f.hasRider && f.minutesInStatus > 10) return result('PICKUP_SLOW', true, 'A rider is assigned but has not picked up the food yet.');
  if (f.status === 'PICKED_UP' && f.minutesInStatus > 30) return result('TRAVEL_SLOW', true, 'The trip to you is taking longer than usual.');
  return result('ON_TIME', false, 'No delay is detected right now.');
}
