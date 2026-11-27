import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { episodes, progress } from '../db/schema.js';
import { queryEpisodeDtos, statusCondition } from '../episodes/queries.js';
import { listTopicDtos } from '../topics/routes.js';

const HOME_LIMIT = 10;

export async function homeRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;

  // Só episódios publicados aparecem aqui (rascunhos/processando/erro nunca).
  app.get('/api/home', { preHandler: app.requireAuth }, async () => {
    const published = eq(episodes.state, 'published');
    const [continueListening, newest, topics] = await Promise.all([
      queryEpisodeDtos(db, {
        where: and(published, statusCondition('inprogress')),
        orderBy: [desc(progress.lastPlayedAt)],
        limit: HOME_LIMIT,
      }),
      queryEpisodeDtos(db, {
        where: and(published, statusCondition('unheard')),
        orderBy: [desc(episodes.createdAt)],
        limit: HOME_LIMIT,
      }),
      listTopicDtos(db, false),
    ]);
    return { continueListening, newest, topics };
  });
}
