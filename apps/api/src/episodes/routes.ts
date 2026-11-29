import { createReadStream } from 'node:fs';
import { access, rm } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { buildMatchSnippet, episodeUpdateSchema } from '@appodcast/shared';
import { and, asc, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  COVER_SIZES,
  InvalidImageError,
  coverFile,
  deleteCovers,
  makeCoverPath,
  saveCover,
  type CoverSize,
} from '../covers/images.js';
import { episodes, progress, topics, ttsJobs } from '../db/schema.js';
import { requeueTtsJob } from '../tts/jobs.js';
import { toEpisodeDTO } from './dto.js';
import { statusCondition } from './queries.js';

const idSchema = z.string().uuid();
const queryCoverSchema = z.object({
  size: z.coerce
    .number()
    .refine((n): n is CoverSize => (COVER_SIZES as readonly number[]).includes(n))
    .default(512),
});
const listQuerySchema = z.object({
  status: z.enum(['unheard', 'inprogress', 'heard']).optional(),
  topicId: z.union([z.literal('none'), z.string().uuid()]).optional(),
  q: z.string().max(200).optional(),
  includeDrafts: z.enum(['true', 'false']).optional(),
  favorite: z.enum(['true', 'false']).optional(),
});
// só estado e contadores do job de voz (nunca o texto, que pode ter dezenas de KB por linha)
const ttsJobFields = {
  status: ttsJobs.status,
  doneChunks: ttsJobs.doneChunks,
  totalChunks: ttsJobs.totalChunks,
};
const reorderSchema = z.object({ episodeIds: z.array(z.string().uuid()) });

function validationError(reply: FastifyReply, error: z.ZodError) {
  return reply.code(422).send({ error: 'validation_error', details: error.flatten() });
}

/** Escapa curingas do LIKE (% _ \) para que o texto do usuário seja literal. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

export async function episodeRoutes(app: FastifyInstance): Promise<void> {
  const { db } = app;
  const auth = { preHandler: app.requireAuth };

  async function loadDto(id: string) {
    const [r] = await db
      .select({ episode: episodes, progress, topicCover: topics.coverPath, ttsJob: ttsJobFields })
      .from(episodes)
      .leftJoin(progress, eq(progress.episodeId, episodes.id))
      .leftJoin(topics, eq(topics.id, episodes.topicId))
      .leftJoin(ttsJobs, eq(ttsJobs.episodeId, episodes.id))
      .where(eq(episodes.id, id));
    return r ? toEpisodeDTO(r.episode, r.progress, r.topicCover, r.ttsJob) : null;
  }

  app.get('/api/episodes', auth, async (req, reply) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) return validationError(reply, parsed.error);
    const { status, topicId, q, includeDrafts, favorite } = parsed.data;

    const conds: SQL[] = [];
    if (includeDrafts !== 'true') conds.push(eq(episodes.state, 'published'));
    if (topicId === 'none') conds.push(sql`${episodes.topicId} is null`);
    else if (topicId) conds.push(eq(episodes.topicId, topicId));
    if (status) conds.push(statusCondition(status));
    if (favorite === 'true') conds.push(eq(episodes.favorite, true));
    const term = q?.trim();
    const pattern = term ? `%${escapeLike(term)}%` : null;
    if (term) {
      conds.push(
        or(
          sql`unaccent(${episodes.title}) ilike unaccent(${pattern})`,
          sql`unaccent(${episodes.description}) ilike unaccent(${pattern})`,
          sql`unaccent(${episodes.notes}) ilike unaccent(${pattern})`,
        )!,
      );
    }
    // o termo casa só no roteiro (nem título nem descrição)? então a listagem leva um trecho dele
    const notesOnly = pattern
      ? sql<boolean>`not (unaccent(${episodes.title}) ilike unaccent(${pattern}) or unaccent(${episodes.description}) ilike unaccent(${pattern}))`
      : sql<boolean>`false`;

    const byTopic = topicId !== undefined && topicId !== 'none';
    const rows = await db
      .select({ episode: episodes, progress, topicCover: topics.coverPath, notesOnly, ttsJob: ttsJobFields })
      .from(episodes)
      .leftJoin(progress, eq(progress.episodeId, episodes.id))
      .leftJoin(topics, eq(topics.id, episodes.topicId))
      .leftJoin(ttsJobs, eq(ttsJobs.episodeId, episodes.id))
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(
        ...(favorite === 'true'
          ? [sql`${episodes.favoritedAt} desc nulls last`, desc(episodes.createdAt)]
          : byTopic
            ? [asc(episodes.order), desc(episodes.createdAt)]
            : [desc(episodes.createdAt)]),
      );
    return {
      items: rows.map((r) => {
        const dto = toEpisodeDTO(r.episode, r.progress, r.topicCover, r.ttsJob);
        if (term && r.notesOnly) {
          const matchSnippet = buildMatchSnippet(r.episode.notes, term);
          if (matchSnippet) dto.matchSnippet = matchSnippet;
        }
        return dto;
      }),
    };
  });

  app.get('/api/stats', auth, async () => {
    const [row] = await db
      .select({
        n: sql<number>`count(*)::int`,
        seconds: sql<number>`coalesce(sum(${episodes.durationSeconds}), 0)::float8`,
        bytes: sql<number>`coalesce(sum(${episodes.sizeBytes}), 0)::float8`,
        heard: sql<number>`(count(*) filter (where ${progress.completed} = true))::int`,
      })
      .from(episodes)
      .leftJoin(progress, eq(progress.episodeId, episodes.id))
      .where(eq(episodes.state, 'published'));
    const n = row?.n ?? 0;
    return {
      episodes: n,
      totalSeconds: row?.seconds ?? 0,
      totalBytes: row?.bytes ?? 0,
      heardPercent: n > 0 ? Math.round((100 * (row?.heard ?? 0)) / n) : 0,
    };
  });

  app.get('/api/episodes/:id', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const dto = await loadDto(id.data);
    if (!dto) return reply.code(404).send({ error: 'not_found' });
    return dto;
  });

  app.patch('/api/episodes/:id', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const parsed = episodeUpdateSchema.safeParse(req.body);
    if (!parsed.success) return validationError(reply, parsed.error);
    const [existing] = await db.select().from(episodes).where(eq(episodes.id, id.data));
    if (!existing) return reply.code(404).send({ error: 'not_found' });

    const d = parsed.data;
    if (d.state !== undefined && existing.state !== 'draft' && existing.state !== 'published') {
      return reply.code(409).send({
        error: 'invalid_state',
        message: 'O episódio ainda não está pronto para ser publicado.',
      });
    }
    // favoritar só marca o episódio: não mexe em updatedAt nem exige estado pronto
    const onlyFavorite = d.favorite !== undefined && Object.keys(d).length === 1;
    const patch: Partial<Omit<typeof episodes.$inferInsert, 'favoritedAt'>> & {
      favoritedAt?: SQL | null;
    } = onlyFavorite ? {} : { updatedAt: new Date() };
    if (d.favorite === true) {
      patch.favorite = true;
      // já favorito: mantém o instante original
      patch.favoritedAt = sql`coalesce(${episodes.favoritedAt}, now())`;
    } else if (d.favorite === false) {
      patch.favorite = false;
      patch.favoritedAt = null;
    }
    if (d.title !== undefined) patch.title = d.title;
    if (d.description !== undefined) patch.description = d.description;
    if (d.notes !== undefined) patch.notes = d.notes;
    if (d.state !== undefined) patch.state = d.state;
    if (d.topicId !== undefined && d.topicId !== existing.topicId) {
      if (d.topicId !== null) {
        const [t] = await db.select({ id: topics.id }).from(topics).where(eq(topics.id, d.topicId));
        if (!t) {
          return reply.code(422).send({
            error: 'validation_error',
            details: { formErrors: [], fieldErrors: { topicId: ['Tema não encontrado'] } },
          });
        }
        // vai para o fim da lista do novo tema
        const [m] = await db
          .select({ max: sql<number>`coalesce(max(${episodes.order}), -1)::int` })
          .from(episodes)
          .where(eq(episodes.topicId, d.topicId));
        patch.order = (m?.max ?? -1) + 1;
      } else {
        patch.order = 0;
      }
      patch.topicId = d.topicId;
    }
    await db.update(episodes).set(patch).where(eq(episodes.id, id.data));
    return await loadDto(id.data);
  });

  app.delete('/api/episodes/:id', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    // progress e uploads caem em cascata
    const [row] = await db.delete(episodes).where(eq(episodes.id, id.data)).returning();
    if (!row) return reply.code(404).send({ error: 'not_found' });
    const mediaDir = app.config.mediaDir;
    if (row.audioPath) {
      const root = resolve(mediaDir);
      const file = resolve(root, row.audioPath);
      const rel = relative(root, file);
      // nunca apaga fora da pasta de mídia
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) await rm(file, { force: true });
    }
    await deleteCovers(mediaDir, 'episode', row.id);
    return reply.code(204).send();
  });

  app.post('/api/episodes/:id/retry', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    // transição atômica: só 'error' volta para a fila. Episódio de texto para áudio com job em
    // erro reenfileira o job de voz (o worker de conversão ignora enquanto ele não termina);
    // os demais voltam direto para a conversão.
    const row = await db.transaction(async (tx) => {
      const [r] = await tx
        .update(episodes)
        .set({ state: 'processing', errorMessage: null, updatedAt: new Date() })
        .where(and(eq(episodes.id, id.data), eq(episodes.state, 'error')))
        .returning({ id: episodes.id });
      if (r) await requeueTtsJob(tx, id.data);
      return r;
    });
    if (!row) {
      const [existing] = await db
        .select({ id: episodes.id })
        .from(episodes)
        .where(eq(episodes.id, id.data));
      if (!existing) return reply.code(404).send({ error: 'not_found' });
      return reply.code(409).send({
        error: 'invalid_state',
        message: 'Só episódios com erro podem ser reprocessados.',
      });
    }
    return await loadDto(id.data);
  });

  app.put('/api/episodes/:id/cover', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const [existing] = await db
      .select({ id: episodes.id })
      .from(episodes)
      .where(eq(episodes.id, id.data));
    if (!existing) return reply.code(404).send({ error: 'not_found' });
    if (!req.isMultipart()) {
      return reply.code(422).send({ error: 'invalid_image', message: 'Envie a imagem como multipart/form-data.' });
    }
    const file = await req.file();
    if (!file) {
      return reply.code(422).send({ error: 'invalid_image', message: 'Nenhuma imagem foi enviada.' });
    }
    const buffer = await file.toBuffer();
    try {
      await saveCover(app.config.mediaDir, 'episode', id.data, buffer);
    } catch (err) {
      if (err instanceof InvalidImageError) {
        return reply.code(422).send({ error: 'invalid_image', message: err.message });
      }
      throw err;
    }
    await db
      .update(episodes)
      .set({ coverPath: makeCoverPath('episode', id.data), updatedAt: new Date() })
      .where(eq(episodes.id, id.data));
    return await loadDto(id.data);
  });

  app.get('/api/episodes/:id/cover', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const q = queryCoverSchema.safeParse(req.query);
    if (!q.success) return validationError(reply, q.error);
    const [row] = await db.select().from(episodes).where(eq(episodes.id, id.data));
    if (!row) return reply.code(404).send({ error: 'not_found' });

    const candidates: string[] = [];
    if (row.coverPath) candidates.push(coverFile(app.config.mediaDir, 'episode', row.id, q.data.size));
    if (row.topicId) {
      const [t] = await db.select().from(topics).where(eq(topics.id, row.topicId));
      if (t?.coverPath) candidates.push(coverFile(app.config.mediaDir, 'topic', t.id, q.data.size));
    }
    for (const path of candidates) {
      try {
        await access(path);
      } catch {
        continue;
      }
      return reply
        .header('Content-Type', 'image/webp')
        .header('Cache-Control', 'private, max-age=86400')
        .send(createReadStream(path));
    }
    return reply.code(404).send({ error: 'not_found' });
  });

  app.post('/api/topics/:id/reorder', auth, async (req, reply) => {
    const id = idSchema.safeParse((req.params as { id: string }).id);
    if (!id.success) return reply.code(404).send({ error: 'not_found' });
    const parsed = reorderSchema.safeParse(req.body);
    if (!parsed.success) return validationError(reply, parsed.error);
    const ids = parsed.data.episodeIds;
    const topicId = id.data;
    const [topic] = await db.select({ id: topics.id }).from(topics).where(eq(topics.id, topicId));
    if (!topic) return reply.code(404).send({ error: 'not_found' });
    if (new Set(ids).size !== ids.length) {
      return reply.code(422).send({ error: 'validation_error', message: 'IDs de episódio repetidos.' });
    }
    // verificação e renumeração na mesma transação; a linha do tema fica travada para
    // serializar reordenações concorrentes
    const ok = await db.transaction(async (tx) => {
      await tx.execute(sql`select 1 from ${topics} where ${topics.id} = ${topicId} for no key update`);
      const current = await tx
        .select({ id: episodes.id })
        .from(episodes)
        .where(eq(episodes.topicId, topicId))
        .orderBy(asc(episodes.order), desc(episodes.createdAt), asc(episodes.id));
      const members = new Set(current.map((c) => c.id));
      if (!ids.every((x) => members.has(x))) return false;
      const listed = new Set(ids);
      const finalOrder = [...ids, ...current.map((c) => c.id).filter((x) => !listed.has(x))];
      for (const [i, epId] of finalOrder.entries()) {
        await tx
          .update(episodes)
          .set({ order: i })
          .where(and(eq(episodes.id, epId), eq(episodes.topicId, topicId)));
      }
      return true;
    });
    if (!ok) {
      return reply
        .code(422)
        .send({ error: 'validation_error', message: 'Há episódios que não pertencem a este tema.' });
    }
    return { ok: true };
  });
}
