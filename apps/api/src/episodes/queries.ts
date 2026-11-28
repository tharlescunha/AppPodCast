import type { EpisodeDTO, ListenStatus } from '@appodcast/shared';
import { eq, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { episodes, progress, topics } from '../db/schema.js';
import { toEpisodeDTO } from './dto.js';

/** Condição SQL (sobre episodes LEFT JOIN progress) equivalente a `listenStatus`. */
export function statusCondition(status: ListenStatus): SQL {
  if (status === 'heard') return sql`${progress.completed} = true`;
  if (status === 'inprogress') {
    return sql`(${progress.completed} = false and ${progress.positionSeconds} > 0)`;
  }
  return sql`(${progress.episodeId} is null or (${progress.completed} = false and ${progress.positionSeconds} <= 0))`;
}

/** Episódios (com progresso) filtrados/ordenados, já como DTO. */
export async function queryEpisodeDtos(
  db: Db,
  opts: { where?: SQL; orderBy: SQL[]; limit?: number },
): Promise<EpisodeDTO[]> {
  const q = db
    .select({ episode: episodes, progress, topicCover: topics.coverPath })
    .from(episodes)
    .leftJoin(progress, eq(progress.episodeId, episodes.id))
    .leftJoin(topics, eq(topics.id, episodes.topicId))
    .where(opts.where)
    .orderBy(...opts.orderBy);
  const rows = await (opts.limit ? q.limit(opts.limit) : q);
  return rows.map((r) => toEpisodeDTO(r.episode, r.progress, r.topicCover));
}
