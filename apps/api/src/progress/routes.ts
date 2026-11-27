import { progressInputSchema } from '@appodcast/shared';
import { eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { episodes, progress } from '../db/schema.js';
import { toProgressDTO } from '../episodes/dto.js';
import { applyProgress, type ProgressRow } from './rules.js';

const idSchema = z.string().uuid();

type ProgressSelect = typeof progress.$inferSelect;

export async function progressRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;
  const auth = { preHandler: app.requireAuth };

  /**
   * Seção crítica por episódio: o advisory lock transacional serializa escritores
   * concorrentes (inclusive quando a linha ainda não existe, onde FOR UPDATE não ajuda),
   * então a regra "só a escrita mais nova vence" vale independente da ordem de chegada.
   * Devolve null se o episódio não existe.
   */
  async function mutate(
    episodeId: string,
    fn: (
      stored: ProgressRow | null,
      durationSeconds: number | null,
      nowMs: number,
    ) => ProgressRow,
  ): Promise<ProgressSelect | null> {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${episodeId}, 0))`);
      const [ep] = await tx
        .select({ durationSeconds: episodes.durationSeconds })
        .from(episodes)
        .where(eq(episodes.id, episodeId));
      if (!ep) return null;
      const [current] = await tx.select().from(progress).where(eq(progress.episodeId, episodeId));
      const nowMs = Date.now();
      const next = fn(current ?? null, ep.durationSeconds, nowMs);
      // escrita ignorada (applyProgress devolve o próprio stored): nada a gravar
      if (current && next === current) return current;
      const values = {
        positionSeconds: next.positionSeconds,
        completed: next.completed,
        playCount: next.playCount,
        clientUpdatedAt: next.clientUpdatedAt,
        lastPlayedAt: new Date(nowMs),
      };
      const [saved] = await tx
        .insert(progress)
        .values({ episodeId, ...values })
        .onConflictDoUpdate({ target: progress.episodeId, set: values })
        .returning();
      return saved!;
    });
  }

  app.get('/api/progress', auth, async () => {
    const rows = await db.select().from(progress);
    return rows.map(toProgressDTO);
  });

  app.put('/api/progress/:episodeId', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { episodeId: string }).episodeId);
    if (!id.success) return notFound(reply);
    const parsed = progressInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply
        .code(422)
        .send({ error: 'validation_error', details: parsed.error.flatten() });
    }
    const row = await mutate(id.data, (stored, duration, nowMs) =>
      applyProgress(stored, parsed.data, duration, nowMs),
    );
    if (!row) return notFound(reply);
    return toProgressDTO(row);
  });

  // "Marcar como não ouvido": sempre vale. clientUpdatedAt = agora faz com que escritas
  // offline antigas, enviadas depois, sejam ignoradas. playCount é mantido de propósito
  // (histórico de quantas vezes foi concluído).
  app.post('/api/progress/:episodeId/reset', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { episodeId: string }).episodeId);
    if (!id.success) return notFound(reply);
    const row = await mutate(id.data, (stored, _duration, nowMs) => ({
      positionSeconds: 0,
      completed: false,
      playCount: stored?.playCount ?? 0,
      clientUpdatedAt: Math.max(nowMs, stored?.clientUpdatedAt ?? 0),
    }));
    if (!row) return notFound(reply);
    return toProgressDTO(row);
  });

  // "Marcar como ouvido": posição = duração (se conhecida); playCount só na transição.
  app.post('/api/progress/:episodeId/complete', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { episodeId: string }).episodeId);
    if (!id.success) return notFound(reply);
    const row = await mutate(id.data, (stored, duration, nowMs) => ({
      positionSeconds: duration ?? stored?.positionSeconds ?? 0,
      completed: true,
      playCount: (stored?.playCount ?? 0) + (stored?.completed ? 0 : 1),
      clientUpdatedAt: Math.max(nowMs, stored?.clientUpdatedAt ?? 0),
    }));
    if (!row) return notFound(reply);
    return toProgressDTO(row);
  });
}

function notFound(reply: FastifyReply) {
  return reply.code(404).send({ error: 'not_found' });
}
