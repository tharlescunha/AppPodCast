import type { EpisodeDTO, ProgressDTO } from '@appodcast/shared';
import { episodeCoverUrl } from '../covers/images.js';
import type { episodes, progress } from '../db/schema.js';
import { ttsProgressOf } from '../tts/jobs.js';
import { listenStatus } from './listen-status.js';

export function toProgressDTO(row: typeof progress.$inferSelect): ProgressDTO {
  return {
    episodeId: row.episodeId,
    positionSeconds: row.positionSeconds,
    completed: row.completed,
    playCount: row.playCount,
    clientUpdatedAt: row.clientUpdatedAt,
    lastPlayedAt: row.lastPlayedAt.toISOString(),
  };
}

export function toEpisodeDTO(
  row: typeof episodes.$inferSelect,
  progressRow: typeof progress.$inferSelect | null,
  /** `cover_path` do tema do episódio (a capa é herdada quando o episódio não tem a sua). */
  topicCoverPath: string | null = null,
  /** Job de voz do episódio (só estado e contadores), quando houver. */
  ttsJob: { status: string; doneChunks: number; totalChunks: number } | null = null,
): EpisodeDTO {
  const ttsProgress = row.state === 'processing' ? ttsProgressOf(ttsJob) : null;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    notes: row.notes,
    topicId: row.topicId,
    order: row.order,
    state: row.state,
    errorMessage: row.errorMessage,
    durationSeconds: row.durationSeconds,
    sizeBytes: row.sizeBytes,
    mime: row.mime,
    audioVersion: row.audioVersion,
    coverUrl: episodeCoverUrl(row.id, row.coverPath, topicCoverPath),
    createdAt: row.createdAt.toISOString(),
    progress: progressRow ? toProgressDTO(progressRow) : null,
    listenStatus: listenStatus(progressRow, row.durationSeconds),
    favorite: row.favorite,
    ...(ttsProgress ? { ttsProgress } : {}),
  };
}
