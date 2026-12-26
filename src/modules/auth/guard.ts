import type { FastifyRequest } from 'fastify';
import { AppError } from '../../errors.ts';

export type Role = 'customer' | 'restaurant' | 'rider' | 'admin';

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: { sub: string; role: Role };
    user: { sub: string; role: Role };
  }
}

/** Use as onRequest so that 401/403 are returned before body validation. */
export const requireRole = (...roles: Role[]) => async (req: FastifyRequest) => {
  try {
    await req.jwtVerify();
  } catch {
    throw new AppError(401, 'UNAUTHORIZED', 'Missing or invalid token');
  }
  if (!roles.includes(req.user.role)) throw new AppError(403, 'FORBIDDEN', 'Your role cannot do this');
};
