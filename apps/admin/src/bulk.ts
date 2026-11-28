import type { EpisodeDTO } from '@appodcast/shared';
import type { EpisodePatch } from './api';

export interface BulkDeps {
  updateEpisode: (id: string, patch: EpisodePatch) => Promise<EpisodeDTO>;
}

export interface BulkResult {
  ok: string[];
  failed: { id: string; message: string }[];
  /** Episódios devolvidos pela API, para a tela atualizar as linhas sem recarregar. */
  updated: EpisodeDTO[];
}

/**
 * Move episódios para um tema (ou tira do tema com `null`), um de cada vez, na ordem dos ids.
 * A falha de um não interrompe os demais. `onProgress(feitos, total)` é chamado antes do
 * primeiro e depois de cada item.
 */
export async function bulkMoveToTopic(
  ids: string[],
  topicId: string | null,
  deps: BulkDeps,
  onProgress?: (done: number, total: number) => void,
): Promise<BulkResult> {
  const result: BulkResult = { ok: [], failed: [], updated: [] };
  if (ids.length === 0) return result;
  onProgress?.(0, ids.length);
  let done = 0;
  for (const id of ids) {
    try {
      result.updated.push(await deps.updateEpisode(id, { topicId }));
      result.ok.push(id);
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : 'Falha ao mover.';
      result.failed.push({ id, message });
    }
    onProgress?.(++done, ids.length);
  }
  return result;
}
