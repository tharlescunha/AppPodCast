import type { EpisodeDTO, ListenStatus, ProgressDTO } from '@appodcast/shared';

function statusOfRow(row: ProgressDTO): ListenStatus {
  if (row.completed) return 'heard';
  return row.positionSeconds > 0 ? 'inprogress' : 'unheard';
}

/**
 * Mostra o estado LOCAL (a linha gravada pelo ProgressSync, inclusive o que ainda está na fila
 * offline) por cima do que veio do servidor, mas só quando a linha local é mais nova: o
 * `clientUpdatedAt` é o mesmo relógio de desempate do sync, então uma escrita de outro aparelho
 * (carimbo maior) continua vencendo e o servidor, depois de confirmar, volta a ser a fonte.
 */
export function overlayEpisode(ep: EpisodeDTO, local: ProgressDTO | null | undefined): EpisodeDTO {
  if (!local) return ep;
  const serverAt = ep.progress?.clientUpdatedAt;
  if (serverAt !== undefined && local.clientUpdatedAt <= serverAt) return ep;
  const listenStatus = statusOfRow(local);
  return { ...ep, progress: local, listenStatus };
}

export function overlayEpisodes(
  eps: EpisodeDTO[] | undefined,
  rows: ReadonlyMap<string, ProgressDTO>,
): EpisodeDTO[] | undefined {
  if (!eps || rows.size === 0) return eps;
  let changed = false;
  const out = eps.map((e) => {
    const next = overlayEpisode(e, rows.get(e.id));
    if (next !== e) changed = true;
    return next;
  });
  return changed ? out : eps;
}
