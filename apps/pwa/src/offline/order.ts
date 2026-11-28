import type { DownloadedEpisode } from './downloads-index';

/**
 * Ordem de reprodução dos downloads: episódios do mesmo tema ficam juntos, na ordem do tema
 * (`episode.order`); os temas aparecem na ordem do primeiro download de cada um, e episódios sem
 * tema entram cada um no seu lugar pela data do download.
 */
export function orderDownloads(rows: DownloadedEpisode[]): DownloadedEpisode[] {
  const groups = new Map<string, DownloadedEpisode[]>();
  for (const r of rows) {
    const key = r.episode.topicId ?? `solo:${r.id}`;
    const g = groups.get(key);
    if (g) g.push(r);
    else groups.set(key, [r]);
  }
  const earliest = (g: DownloadedEpisode[]) => Math.min(...g.map((r) => r.downloadedAt));
  return [...groups.values()]
    .sort((a, b) => earliest(a) - earliest(b) || a[0]!.id.localeCompare(b[0]!.id))
    .flatMap((g) =>
      g.sort((a, b) => a.episode.order - b.episode.order || a.downloadedAt - b.downloadedAt || a.id.localeCompare(b.id)),
    );
}
