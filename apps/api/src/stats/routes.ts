import {
  LISTEN_DEFAULT_TZ,
  LISTEN_MAX_PAST_DAYS,
  addDays,
  listeningBatchSchema,
  type ListeningStatsDTO,
} from '@appodcast/shared';
import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { listenBatches, listenStats, topics } from '../db/schema.js';
import { requireJsonObject } from '../feed/routes.js';
import { computeStreak, dayInAcceptedWindow, fillDays, isValidTimeZone, localDay } from './rules.js';

const BATCH_RETENTION_DAYS = 60;
const querySchema = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  tz: z.string().default(LISTEN_DEFAULT_TZ),
});

export async function statsRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;

  // O lote é somado UMA vez por batchId (reenvio após falha de rede devolve duplicate sem somar).
  app.post(
    '/api/stats/listening',
    { preHandler: [app.requireAuth, requireJsonObject] },
    async (req, reply) => {
      const parsed = listeningBatchSchema.safeParse(req.body);
      if (!parsed.success) {
        return reply.code(422).send({ error: 'validation_error', details: parsed.error.flatten() });
      }
      const { batchId, entries } = parsed.data;
      const now = new Date();
      if (!entries.every((e) => dayInAcceptedWindow(e.day, now))) {
        return reply.code(422).send({
          error: 'validation_error',
          message: `Dia fora da janela aceita (no máximo 2 dias à frente e ${LISTEN_MAX_PAST_DAYS} para trás).`,
        });
      }

      const duplicate = await db.transaction(async (tx) => {
        const claimed = await tx
          .insert(listenBatches)
          .values({ batchId })
          .onConflictDoNothing()
          .returning({ id: listenBatches.batchId });
        if (claimed.length === 0) return true;
        await tx
          .delete(listenBatches)
          .where(sql`${listenBatches.createdAt} < now() - make_interval(days => ${BATCH_RETENTION_DAYS})`);

        // tema desconhecido/apagado vira "sem tema"; agrega por (dia, tema) numa ordem fixa (sem deadlock)
        const ids = [...new Set(entries.map((e) => e.topicId).filter((v): v is string => v !== null))];
        const known = new Set(
          ids.length
            ? (await tx.select({ id: topics.id }).from(topics).where(inArray(topics.id, ids))).map((r) => r.id)
            : [],
        );
        const agg = new Map<string, { day: string; topicId: string | null; seconds: number }>();
        for (const e of entries) {
          const topicId = e.topicId !== null && known.has(e.topicId) ? e.topicId : null;
          const key = `${e.day}|${topicId ?? ''}`;
          const cur = agg.get(key);
          if (cur) cur.seconds += e.seconds;
          else agg.set(key, { day: e.day, topicId, seconds: e.seconds });
        }
        const rows = [...agg.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v);
        for (const r of rows) {
          const bump = { seconds: sql`${listenStats.seconds} + excluded.seconds` };
          if (r.topicId === null) {
            await tx
              .insert(listenStats)
              .values(r)
              .onConflictDoUpdate({ target: listenStats.day, targetWhere: isNull(listenStats.topicId), set: bump });
          } else {
            await tx.insert(listenStats).values(r).onConflictDoUpdate({
              target: [listenStats.day, listenStats.topicId],
              targetWhere: sql`${listenStats.topicId} is not null`,
              set: bump,
            });
          }
        }
        return false;
      });
      return duplicate ? { ok: true, duplicate: true } : { ok: true };
    },
  );

  // "Hoje" vem do `tz` do pedido: os dias gravados já são locais do aparelho e não são recalculados.
  app.get('/api/stats/listening', { preHandler: app.requireAuth }, async (req, reply) => {
    const q = querySchema.safeParse(req.query);
    if (!q.success || !isValidTimeZone(q.data.tz)) {
      return reply.code(422).send({ error: 'validation_error', message: 'days (1 a 365) ou tz inválido.' });
    }
    const { days, tz } = q.data;
    const today = localDay(new Date(), tz);
    const from = addDays(today, -(days - 1));
    // a sequência pode ser mais longa que a janela pedida: lê até o limite de retenção do cliente
    const streakFrom = addDays(today, -LISTEN_MAX_PAST_DAYS);

    const perDay = await db
      .select({ day: listenStats.day, seconds: sql<number>`sum(${listenStats.seconds})::int` })
      .from(listenStats)
      .where(and(gte(listenStats.day, streakFrom), lte(listenStats.day, today)))
      .groupBy(listenStats.day);
    const map = new Map(perDay.map((r) => [r.day, r.seconds]));

    const perTopic = await db
      .select({
        topicId: listenStats.topicId,
        name: topics.name,
        seconds: sql<number>`sum(${listenStats.seconds})::int`,
      })
      .from(listenStats)
      .leftJoin(topics, eq(topics.id, listenStats.topicId))
      .where(and(gte(listenStats.day, from), lte(listenStats.day, today)))
      .groupBy(listenStats.topicId, topics.name)
      .orderBy(sql`sum(${listenStats.seconds}) desc`);

    const series = fillDays(map, today, days);
    const dto: ListeningStatsDTO = {
      days: series,
      topics: perTopic.map((t) => ({
        topicId: t.topicId,
        name: t.topicId === null ? 'Sem tema' : (t.name ?? '(tema removido)'),
        seconds: t.seconds,
      })),
      totalSeconds: series.reduce((a, d) => a + d.seconds, 0),
      streakDays: computeStreak(map, today),
    };
    return dto;
  });
}
