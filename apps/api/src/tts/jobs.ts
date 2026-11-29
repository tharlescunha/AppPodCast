import { and, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { episodes, ttsJobs } from '../db/schema.js';

export interface NewTtsEpisode {
  title: string;
  /** Roteiro original (Markdown preservado): vai para as notas do episódio e para o job. */
  text: string;
  voice: string;
  topicId: string | null;
  totalChunks: number;
}

/**
 * Cria, numa transação, o episódio `processing` (sem áudio ainda; as notas guardam o texto) e o
 * job de síntese `queued`. Devolve o id do episódio.
 */
export async function createTtsEpisode(db: Db, input: NewTtsEpisode): Promise<string> {
  return db.transaction(async (tx) => {
    let order = 0;
    if (input.topicId) {
      const [m] = await tx
        .select({ max: sql<number>`coalesce(max(${episodes.order}), -1)::int` })
        .from(episodes)
        .where(eq(episodes.topicId, input.topicId));
      order = (m?.max ?? -1) + 1;
    }
    const [ep] = await tx
      .insert(episodes)
      .values({
        title: input.title,
        notes: input.text,
        state: 'processing',
        topicId: input.topicId,
        order,
      })
      .returning({ id: episodes.id });
    await tx.insert(ttsJobs).values({
      episodeId: ep!.id,
      voice: input.voice,
      text: input.text,
      totalChunks: input.totalChunks,
    });
    return ep!.id;
  });
}

/** Progresso (blocos feitos / total) de um job ainda em andamento; null caso contrário. */
export function ttsProgressOf(
  job: { status: string; doneChunks: number; totalChunks: number } | null | undefined,
): { done: number; total: number } | null {
  if (!job || (job.status !== 'queued' && job.status !== 'running')) return null;
  return { done: job.doneChunks, total: job.totalChunks };
}

/** Reenfileira o job de um episódio com erro (zera o progresso). Devolve true se havia job com erro. */
export async function requeueTtsJob(
  tx: Pick<Db, 'update'>,
  episodeId: string,
): Promise<boolean> {
  const rows = await tx
    .update(ttsJobs)
    .set({ status: 'queued', doneChunks: 0, error: null, updatedAt: new Date() })
    .where(and(eq(ttsJobs.episodeId, episodeId), eq(ttsJobs.status, 'error')))
    .returning({ id: ttsJobs.id });
  return rows.length > 0;
}
