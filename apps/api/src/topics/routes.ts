import { createReadStream } from 'node:fs';
import { access } from 'node:fs/promises';
import { topicInputSchema, type TopicDTO } from '@appodcast/shared';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  COVER_SIZES,
  InvalidImageError,
  coverFile,
  coverUrlFor,
  deleteCovers,
  makeCoverPath,
  saveCover,
  type CoverSize,
} from '../covers/images.js';
import type { Db } from '../db/client.js';
import { episodes, topics } from '../db/schema.js';

const idSchema = z.string().uuid();
const reorderSchema = z.object({ topicIds: z.array(idSchema) });
const queryCoverSchema = z.object({
  size: z.coerce
    .number()
    .refine((n): n is CoverSize => (COVER_SIZES as readonly number[]).includes(n))
    .default(512),
});

function toDto(row: typeof topics.$inferSelect, episodeCount: number): TopicDTO {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    coverUrl: coverUrlFor('topic', row.id, row.coverPath),
    episodeCount,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Temas com contagem de episódios (só publicados, salvo includeDrafts). */
export async function listTopicDtos(db: Db, includeDrafts: boolean): Promise<TopicDTO[]> {
  const rows = await db.select().from(topics).orderBy(asc(topics.order), asc(topics.name), asc(topics.createdAt));
  const counts = new Map<string, number>();
  if (rows.length > 0) {
    const ids = rows.map((r) => r.id);
    const grouped = await db
      .select({ topicId: episodes.topicId, n: count() })
      .from(episodes)
      .where(
        includeDrafts
          ? inArray(episodes.topicId, ids)
          : and(inArray(episodes.topicId, ids), eq(episodes.state, 'published')),
      )
      .groupBy(episodes.topicId);
    for (const g of grouped) if (g.topicId) counts.set(g.topicId, g.n);
  }
  return rows.map((r) => toDto(r, counts.get(r.id) ?? 0));
}

function validationError(reply: FastifyReply, error: z.ZodError) {
  return reply.code(422).send({ error: 'validation_error', details: error.flatten() });
}

export async function topicRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;
  const auth = { preHandler: app.requireAuth };

  async function countFor(topicId: string, includeDrafts: boolean): Promise<number> {
    const [row] = await db
      .select({ n: count() })
      .from(episodes)
      .where(
        includeDrafts
          ? eq(episodes.topicId, topicId)
          : and(eq(episodes.topicId, topicId), eq(episodes.state, 'published')),
      );
    return row?.n ?? 0;
  }

  app.get('/api/topics', auth, async (req) => {
    const includeDrafts = (req.query as { includeDrafts?: string }).includeDrafts === 'true';
    return listTopicDtos(db, includeDrafts);
  });

  app.post('/api/topics', auth, async (req, reply) => {
    const parsed = topicInputSchema.safeParse(req.body);
    if (!parsed.success) return validationError(reply, parsed.error);
    const [row] = await db
      .insert(topics)
      .values({
        name: parsed.data.name,
        description: parsed.data.description ?? '',
        // novos temas entram no fim da lista
        order: sql`(select coalesce(max(${topics.order}), -1) + 1 from ${topics})`,
      })
      .returning();
    return reply.code(201).send(toDto(row!, 0));
  });

  app.post('/api/topics/reorder', auth, async (req, reply) => {
    const parsed = reorderSchema.safeParse(req.body);
    if (!parsed.success) return validationError(reply, parsed.error);
    const ids = parsed.data.topicIds;
    if (new Set(ids).size !== ids.length) {
      return reply.code(422).send({ error: 'validation_error', message: 'IDs de tema repetidos.' });
    }
    // verificação e renumeração na mesma transação; o lock serializa reordenações concorrentes.
    // Lista parcial: o resto vem depois, na ordem em que já estava.
    const ok = await db.transaction(async (tx) => {
      const current = await tx
        .select({ id: topics.id })
        .from(topics)
        .orderBy(asc(topics.order), asc(topics.name), asc(topics.createdAt))
        .for('no key update');
      const members = new Set(current.map((c) => c.id));
      if (!ids.every((x) => members.has(x))) return false;
      const listed = new Set(ids);
      const finalOrder = [...ids, ...current.map((c) => c.id).filter((x) => !listed.has(x))];
      for (const [i, topicId] of finalOrder.entries()) {
        await tx.update(topics).set({ order: i }).where(eq(topics.id, topicId));
      }
      return true;
    });
    if (!ok) {
      return reply.code(422).send({ error: 'validation_error', message: 'Há temas que não existem.' });
    }
    return { ok: true };
  });

  app.patch('/api/topics/:id', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const parsed = topicInputSchema.partial().safeParse(req.body);
    if (!parsed.success) return validationError(reply, parsed.error);
    const patch: Partial<typeof topics.$inferInsert> = {};
    if (parsed.data.name !== undefined) patch.name = parsed.data.name;
    if (parsed.data.description !== undefined) patch.description = parsed.data.description;
    const [row] =
      Object.keys(patch).length > 0
        ? await db.update(topics).set(patch).where(eq(topics.id, id.data)).returning()
        : await db.select().from(topics).where(eq(topics.id, id.data));
    if (!row) return reply.code(404).send({ error: 'not_found' });
    return toDto(row, await countFor(row.id, false));
  });

  app.delete('/api/topics/:id', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    // episodes.topic_id é ON DELETE SET NULL: os episódios ficam sem tema
    // listen_stats.topic_id também é SET NULL, mas já pode existir uma linha nula no mesmo dia (índice
    // único parcial): antes de apagar, o histórico do tema é somado ao balde 'sem tema'.
    const row = await db.transaction(async (tx) => {
      await tx.execute(
        sql`insert into listen_stats (day, topic_id, seconds)
            select day, null, seconds from listen_stats where topic_id = ${id.data}
            on conflict (day) where topic_id is null
            do update set seconds = listen_stats.seconds + excluded.seconds`,
      );
      await tx.execute(sql`delete from listen_stats where topic_id = ${id.data}`);
      const [deleted] = await tx.delete(topics).where(eq(topics.id, id.data)).returning();
      return deleted;
    });
    if (!row) return reply.code(404).send({ error: 'not_found' });
    await deleteCovers(app.config.mediaDir, 'topic', row.id);
    return reply.code(204).send();
  });

  app.put('/api/topics/:id/cover', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const [existing] = await db.select().from(topics).where(eq(topics.id, id.data));
    if (!existing) return reply.code(404).send({ error: 'not_found' });
    if (!req.isMultipart()) {
      return reply.code(422).send({ error: 'invalid_image', message: 'Envie a imagem como multipart/form-data.' });
    }
    const file = await req.file();
    if (!file) {
      return reply.code(422).send({ error: 'invalid_image', message: 'Nenhuma imagem foi enviada.' });
    }
    const buffer = await file.toBuffer(); // lança 413 se passar do limite
    try {
      await saveCover(app.config.mediaDir, 'topic', id.data, buffer);
    } catch (err) {
      if (err instanceof InvalidImageError) {
        return reply.code(422).send({ error: 'invalid_image', message: err.message });
      }
      throw err;
    }
    const [row] = await db
      .update(topics)
      .set({ coverPath: makeCoverPath('topic', id.data) })
      .where(eq(topics.id, id.data))
      .returning();
    return toDto(row!, await countFor(id.data, false));
  });

  app.get('/api/topics/:id/cover', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const q = queryCoverSchema.safeParse(req.query);
    if (!q.success) {
      return reply.code(422).send({ error: 'validation_error', details: q.error.flatten() });
    }
    const [row] = await db.select().from(topics).where(eq(topics.id, id.data));
    if (!row?.coverPath) return reply.code(404).send({ error: 'not_found' });
    const path = coverFile(app.config.mediaDir, 'topic', id.data, q.data.size);
    try {
      await access(path);
    } catch {
      return reply.code(404).send({ error: 'not_found' });
    }
    return reply
      .header('Content-Type', 'image/webp')
      .header('Cache-Control', 'private, max-age=86400')
      .send(createReadStream(path));
  });
}
