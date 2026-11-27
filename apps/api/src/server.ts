import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { seedAdmin } from './auth/seed.js';
import { runMigrations } from './db/migrate.js';

const config = loadConfig(process.env);
await runMigrations(config.databaseUrl);
const app = await buildApp(config);
await seedAdmin(app.db, config);

const shutdown = async () => {
  await app.close();
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

await app.listen({ port: config.port, host: '0.0.0.0' });
