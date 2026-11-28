import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it } from 'vitest';
import type { DownloadedEpisode } from './downloads-index';
import { orderDownloads } from './order';

const row = (id: string, topicId: string | null, order: number, at: number): DownloadedEpisode => ({
  id,
  version: 'v1',
  bytes: 1,
  downloadedAt: at,
  episode: { id, topicId, order } as unknown as EpisodeDTO,
});

describe('orderDownloads', () => {
  it('agrupa por tema, na ordem do tema; temas pela data do primeiro download', () => {
    const rows = [
      row('b2', 'B', 2, 10),
      row('a3', 'A', 3, 20),
      row('b1', 'B', 1, 30),
      row('a1', 'A', 1, 40),
    ];
    expect(orderDownloads(rows).map((r) => r.id)).toEqual(['b1', 'b2', 'a1', 'a3']);
  });

  it('sem tema: cada um no seu lugar, pela data do download', () => {
    const rows = [row('x', null, 0, 30), row('t1', 'T', 1, 10), row('y', null, 0, 20), row('t2', 'T', 2, 40)];
    expect(orderDownloads(rows).map((r) => r.id)).toEqual(['t1', 't2', 'y', 'x']);
  });

  it('não altera a entrada e aceita lista vazia', () => {
    const rows = [row('b', 'T', 2, 1), row('a', 'T', 1, 2)];
    orderDownloads(rows);
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
    expect(orderDownloads([])).toEqual([]);
  });
});
