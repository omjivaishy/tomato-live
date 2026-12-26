export type Point = { lat: number; lng: number };

const SPEED_KMH = 20;
const ROAD_FACTOR = 1.3; // roads are longer than a straight line
export const PREP_SECONDS = 15 * 60;
const MIN_PREP_SECONDS = 2 * 60;
const FIND_RIDER_SECONDS = 5 * 60;

export function km(a: Point, b: Point) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

const drive = (a: Point, b: Point) => (km(a, b) * ROAD_FACTOR * 3600) / SPEED_KMH;

export function etaSeconds(order: {
  status: string; restaurant: Point; drop: Point; rider: Point | null; secondsSinceAccepted: number;
  /** Stops from the rider to this drop, when the trip has other orders. */
  path?: Point[] | null;
}) {
  const { status, restaurant, drop, rider } = order;
  if (status === 'DELIVERED' || status === 'CANCELLED') return null;
  if (rider && order.path?.length) {
    return Math.round(order.path.reduce((sum, stop, i) => sum + drive(i ? order.path![i - 1] : rider, stop), 0));
  }
  if (status === 'PICKED_UP') return Math.round(drive(rider ?? restaurant, drop));
  let prep = 0;
  if (status === 'PLACED') prep = PREP_SECONDS;
  if (status === 'ACCEPTED') prep = Math.max(MIN_PREP_SECONDS, PREP_SECONDS - order.secondsSinceAccepted);
  const toRestaurant = rider ? drive(rider, restaurant) : FIND_RIDER_SECONDS;
  return Math.round(Math.max(prep, toRestaurant) + drive(restaurant, drop));
}
