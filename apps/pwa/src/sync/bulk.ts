import type { EpisodeDTO } from '@appodcast/shared';

/** O que o lote usa do ProgressSync (injetável nos testes). */
export interface BulkSync {
  markCompleted(episodeId: string, durationSeconds?: number | null): Promise<void>;
  markUnheard(episodeId: string): Promise<void>;
}

export type BulkAction = 'heard' | 'unheard';

export interface BulkItem {
  id: string;
  durationSeconds?: number | null;
}

export interface BulkProgress {
  /** Episódios já tratados (feitos + falhas). */
  processed: number;
  total: number;
  done: number;
  failed: number;
}

export interface BulkResult {
  total: number;
  done: number;
  /** Ids que lançaram erro (os outros seguiram). */
  failed: string[];
  /** Ids pulados porque o episódio está tocando agora (não se mexe na posição dele). */
  kept: string[];
  cancelled: boolean;
  /** Quantos marcados ficaram na fila durável para sincronizar (preenchido por startBulk). */
  queued?: number;
}

export interface BulkOptions {
  sync: BulkSync;
  onProgress?: (p: BulkProgress) => void;
  /** Chamado depois de cada episódio (ok=false se lançou): a tela relê o estado local. */
  onItem?: (id: string, ok: boolean) => void;
  /** Reavaliado ANTES de cada escrita: true = não mexer neste episódio (conta como mantido). */
  skip?: (id: string) => boolean;
  /** Cancelar para depois do episódio em andamento. */
  signal?: AbortSignal;
}

/** Episódios que realmente mudam de estado (os que já estão no estado alvo não geram escrita). */
export function pendingTargets(
  eps: Array<Pick<EpisodeDTO, 'id' | 'listenStatus' | 'durationSeconds'>>,
  action: BulkAction,
): BulkItem[] {
  return eps
    .filter((e) => (action === 'heard' ? e.listenStatus !== 'heard' : e.listenStatus !== 'unheard'))
    .map((e) => ({ id: e.id, durationSeconds: e.durationSeconds }));
}

/**
 * Marca vários episódios como ouvidos/não ouvidos, UM POR VEZ e em ordem, pelas operações
 * existentes do ProgressSync (que gravam local, enfileiram de forma durável e funcionam offline).
 * A falha de um não interrompe os demais; cancelar para depois do episódio atual.
 */
export async function markMany(items: BulkItem[], action: BulkAction, opts: BulkOptions): Promise<BulkResult> {
  const result: BulkResult = { total: items.length, done: 0, failed: [], kept: [], cancelled: false };
  let processed = 0;
  for (const item of items) {
    if (opts.signal?.aborted) {
      result.cancelled = true;
      break;
    }
    if (opts.skip?.(item.id)) {
      result.kept.push(item.id);
      processed++;
      try {
        opts.onProgress?.({ processed, total: items.length, done: result.done, failed: result.failed.length });
      } catch {
        /* ouvinte com defeito */
      }
      continue;
    }
    let ok = true;
    try {
      if (action === 'heard') await opts.sync.markCompleted(item.id, item.durationSeconds);
      else await opts.sync.markUnheard(item.id);
    } catch {
      ok = false;
    }
    processed++;
    if (ok) result.done++;
    else result.failed.push(item.id);
    try {
      opts.onItem?.(item.id, ok);
      opts.onProgress?.({ processed, total: items.length, done: result.done, failed: result.failed.length });
    } catch {
      /* um ouvinte com defeito não derruba o lote */
    }
  }
  return result;
}
