import { redis } from '../../redis.ts';

const GEO = 'riders:geo';
const SEEN = 'riders:seen';
export const OFFLINE_AFTER_MS = 60_000;

/** Two small writes per ping, sent in one round trip. */
export async function saveLocation(riderId: string, lat: number, lng: number) {
  await redis.multi().geoadd(GEO, lng, lat, riderId).zadd(SEEN, Date.now(), riderId).exec();
}

/** Nearest first. Silent riders are filtered here too, so results never wait for the sweeper. */
export async function nearestRiders(lat: number, lng: number, radiusKm: number, limit = 50) {
  await removeOffline();
  const found = (await redis.geosearch(
    GEO, 'FROMLONLAT', lng, lat, 'BYRADIUS', radiusKm, 'km', 'ASC', 'COUNT', limit, 'WITHDIST',
  )) as [string, string][];
  return found.map(([id, km]) => ({ id, distance_km: Number(km) }));
}

// A script, so that a ping arriving during the cleanup cannot be deleted by mistake.
const REMOVE_STALE = `
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], '-inf', ARGV[1])
for _, id in ipairs(stale) do
  redis.call('ZREM', KEYS[1], id)
  redis.call('ZREM', KEYS[2], id)
end
return #stale`;

export async function removeOffline(now = Date.now()) {
  return (await redis.eval(REMOVE_STALE, 2, GEO, SEEN, now - OFFLINE_AFTER_MS)) as number;
}
