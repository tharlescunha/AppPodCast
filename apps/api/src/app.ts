import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { sql } from 'drizzle-orm';
import type { Config } from './config.js';
import multipart from '@fastify/multipart';
import { authRoutes } from './auth/routes.js';
import { MAX_COVER_BYTES } from './covers/images.js';
import { episodeRoutes } from './episodes/routes.js';
import { homeRoutes } from './home/routes.js';
import { progressRoutes } from './progress/routes.js';
import { topicRoutes } from './topics/routes.js';
import { audioRoutes } from './media/audio-route.js';
import { uploadRoutes } from './uploads/routes.js';
import { createDb, type Db } from './db/client.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
  }
}

export async function buildApp(config: Config): Promise<FastifyInstance> {
  const opts: FastifyServerOptions = {
    logger: { level: config.logLevel },
    // Fastify aceita número de saltos em runtime, mas a tipagem não o lista
    trustProxy: config.trustProxy as FastifyServerOptions['trustProxy'],
  };
  const app = Fastify(opts);
  const { db, sql: client } = createDb(config.databaseUrl);

  app.decorate('db', db);
  app.decorate('config', config);
  app.addHook('onClose', async () => {
    await client.end();
  });

  // chamada direta (sem encapsulamento) para que app.requireAuth fique visível aos demais módulos
  await authRoutes(app);
  await app.register(multipart, { limits: { fileSize: MAX_COVER_BYTES, files: 1 } });
  await topicRoutes(app);
  await episodeRoutes(app);
  await uploadRoutes(app);
  await audioRoutes(app);
  await progressRoutes(app);
  await homeRoutes(app);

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
