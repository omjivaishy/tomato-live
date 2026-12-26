import { buildApp } from './app.ts';
import { config } from './config.ts';
import { migrate } from './db.ts';
import { seedDemoUsers } from './modules/auth/users.ts';

await migrate();
if (config.SEED_PASSWORD) await seedDemoUsers(config.SEED_PASSWORD);
const app = await buildApp();
await app.listen({ port: config.PORT, host: '0.0.0.0' });
