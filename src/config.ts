import 'dotenv/config';
import { z } from 'zod';

const env = z.object({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32),
  EVAL_ENABLED: z.enum(['true', 'false']).default('false'),
  PAYMENT_WEBHOOK_SECRET: z.string().min(1),
  SEED_PASSWORD: z.string().optional(),
}).parse(process.env);

export const config = { ...env, evalEnabled: env.EVAL_ENABLED === 'true' };
