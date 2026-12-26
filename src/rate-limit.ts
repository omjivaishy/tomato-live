import rateLimit from '@fastify/rate-limit';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { AppError } from './errors.ts';
import { redis } from './redis.ts';

const perMinute = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute' } });

/** Stricter or looser limits for particular routes. */
export const limits = {
  auth: perMinute(20), // slows down password guessing
  support: perMinute(20), // each call may cost a model request
  location: perMinute(60), // a rider pinging every 5s needs 12
  webhook: perMinute(3000), // signed, and one provider sends for every order
  none: { rateLimit: false as const },
};

/** Behind Render, Cloudflare sets this header to the real client address. */
const clientIp = (req: FastifyRequest) => String(req.headers['cf-connecting-ip'] ?? req.ip);

export async function registerRateLimit(app: FastifyInstance) {
  await app.register(rateLimit, {
    ...perMinute(1200).rateLimit,
    redis,
    skipOnError: true, // if Redis fails, let requests through
    // A verified user gets their own allowance; everyone else is counted by address.
    keyGenerator: (req) => {
      const token = req.headers.authorization?.replace(/^Bearer /, '');
      try {
        if (token) return `user:${app.jwt.verify<{ sub: string }>(token).sub}`;
      } catch { /* invalid token: fall back to the address */ }
      return `ip:${clientIp(req)}`;
    },
    errorResponseBuilder: (_req, context) =>
      new AppError(429, 'RATE_LIMITED', `Too many requests. Try again in ${context.after}.`),
  });
}
