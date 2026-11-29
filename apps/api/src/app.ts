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
import { feedRoutes } from './feed/routes.js';
import { redactFeedUrl } from './feed/token.js';
import { audioRoutes } from './media/audio-route.js';
import { uploadRoutes } from './uploads/routes.js';
import { createDb, type Db } from './db/client.js';

declare module 'fastify' {
  interface FastifyInstance {
    db: Db;
    config: Config;
  }
}

export interface BuildAppOptions {
  /** Destino dos logs (testes capturam a saída do pino); padrão: stdout. */
  logStream?: NodeJS.WritableStream;
}

export async function buildApp(config: Config, buildOpts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const opts: FastifyServerOptions = {
    logger: {
      level: config.logLevel,
      ...(buildOpts.logStream ? { stream: buildOpts.logStream } : {}),
      serializers: {
        // O token do feed RSS é a credencial da URL: nunca vai para o log (nem 404/429/erros).
        // Mesmos campos do serializador padrão do Fastify, com a URL redigida.
        req(request) {
          return {
            method: request.method,
            url: redactFeedUrl(request.url),
            host: request.host,
            remoteAddress: request.ip,
            remotePort: request.socket?.remotePort,
          };
        },
      },
    },
    // O token do feed (43 caracteres) cabe folgado; o limite maior evita que um token gigante caia
    // no 404 padrão do roteador (corpo diferente do 404 uniforme do feed).
    routerOptions: { maxParamLength: 512 },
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
  await feedRoutes(app);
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
