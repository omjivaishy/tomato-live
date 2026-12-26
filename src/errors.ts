import type { FastifyError, FastifyInstance } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';

export class AppError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const body = (code: string, message: string, details?: unknown) => ({ error: { code, message, details } });

export function registerErrors(app: FastifyInstance) {
  app.setNotFoundHandler((_req, reply) => reply.code(404).send(body('NOT_FOUND', 'Route not found')));
  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      const details = err.validation.map((v) => ({ field: v.instancePath, message: v.message }));
      return reply.code(400).send(body('VALIDATION_ERROR', 'Invalid request', details));
    }
    if (err instanceof AppError) return reply.code(err.status).send(body(err.code, err.message));
    if (err.statusCode && err.statusCode < 500) {
      return reply.code(err.statusCode).send(body('BAD_REQUEST', err.message));
    }
    req.log.error(err);
    return reply.code(500).send(body('INTERNAL_ERROR', 'Something went wrong'));
  });
}
