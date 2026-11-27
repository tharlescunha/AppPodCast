import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Config } from './config.js';
import { authRoutes } from './auth/routes.js';
import { createDb, type Db } from './db/client.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
  }
}

export async function buildApp(config: Config): Promise<FastifyInstance> {
  const app = Fastify({ logger: { level: config.logLevel } });
  const { db, sql: client } = createDb(config.databaseUrl);

  app.decorate('db', db);
  app.decorate('config', config);
  app.addHook('onClose', async () => {
    await client.end();
  });

  // chamada direta (sem encapsulamento) para que app.requireAuth fique visível aos demais módulos
  await authRoutes(app);

  app.get('/api/health', async (_req, reply) => {
    try {
      await db.execute(sql`select 1`);
      return { status: 'ok', db: true };
    } catch (err) {
      app.log.error({ err }, 'health: falha no banco');
      return reply.code(503).send({ status: 'error', db: false });
    }
  });

  return app;
}
