import type { EpisodeDTO, ProgressDTO } from '@appodcast/shared';
import { describe, expect, it } from 'vitest';
import { overlayEpisode, overlayEpisodes } from './overlay';

const prog = (over: Partial<ProgressDTO> = {}): ProgressDTO => ({
  episodeId: 'a',
  positionSeconds: 0,
  completed: false,
  playCount: 0,
  clientUpdatedAt: 100,
  lastPlayedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});
const ep = (over: Partial<EpisodeDTO> = {}): EpisodeDTO =>
  ({ id: 'a', durationSeconds: 600, progress: null, listenStatus: 'unheard', ...over }) as EpisodeDTO;

describe('overlayEpisode', () => {
  it('sem linha local devolve o mesmo objeto', () => {
    const e = ep();
    expect(overlayEpisode(e, undefined)).toBe(e);
  });

  it('local concluído e mais novo: vira ouvido, com a linha local', () => {
    const local = prog({ completed: true, positionSeconds: 600, clientUpdatedAt: 200 });
    const r = overlayEpisode(ep(), local);
    expect(r.listenStatus).toBe('heard');
    expect(r.progress).toBe(local);
  });

  it('local zerado e mais novo sobre ouvido do servidor: vira não ouvido', () => {
    const server = prog({ completed: true, positionSeconds: 600, clientUpdatedAt: 100 });
    const local = prog({ completed: false, positionSeconds: 0, clientUpdatedAt: 300 });
    const r = overlayEpisode(ep({ progress: server, listenStatus: 'heard' }), local);
    expect(r.listenStatus).toBe('unheard');
  });

  it('local com posição e não concluído: em andamento', () => {
    const r = overlayEpisode(ep(), prog({ positionSeconds: 30, clientUpdatedAt: 5 }));
    expect(r.listenStatus).toBe('inprogress');
  });

  it('servidor mais novo que o local vence (outro aparelho)', () => {
    const e = ep({ progress: prog({ completed: true, clientUpdatedAt: 500 }), listenStatus: 'heard' });
    const r = overlayEpisode(e, prog({ completed: false, clientUpdatedAt: 400 }));
    expect(r).toBe(e);
  });

  it('mesmo carimbo: o servidor já tem a escrita, nada muda', () => {
    const e = ep({ progress: prog({ completed: true, clientUpdatedAt: 100 }), listenStatus: 'heard' });
    expect(overlayEpisode(e, prog({ completed: true, clientUpdatedAt: 100 }))).toBe(e);
  });
});

describe('overlayEpisodes', () => {
  it('só troca os episódios que têm linha local; mantém a ordem e a identidade dos demais', () => {
    const a = ep({ id: 'a' });
    const b = ep({ id: 'b' });
    const rows = new Map([['b', prog({ episodeId: 'b', completed: true, positionSeconds: 600, clientUpdatedAt: 9 })]]);
    const out = overlayEpisodes([a, b], rows);
    expect(out![0]).toBe(a);
    expect(out![1]!.listenStatus).toBe('heard');
  });
  it('sem linhas devolve a mesma lista', () => {
    const l = [ep()];
    expect(overlayEpisodes(l, new Map())).toBe(l);
    expect(overlayEpisodes(undefined, new Map())).toBeUndefined();
  });
});
