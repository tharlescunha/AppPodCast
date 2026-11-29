import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import {
  LAST_EPISODE_KEY,
  clearLastEpisode,
  readLastEpisode,
  restoreLastEpisode,
  writeLastEpisode,
  type RestoreDeps,
} from './lastEpisode';

const ep = (id: string) => ({ id, title: `Ep ${id}`, topicId: null }) as unknown as EpisodeDTO;

function store(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}
const throwing = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};

describe('armazenamento do último episódio', () => {
  it('grava e lê {episodeId, listIds}', () => {
    const s = store();
    writeLastEpisode({ episodeId: 'b', listIds: ['a', 'b'] }, s);
    expect(JSON.parse(s.m.get(LAST_EPISODE_KEY)!)).toEqual({ episodeId: 'b', listIds: ['a', 'b'] });
    expect(readLastEpisode(s)).toEqual({ episodeId: 'b', listIds: ['a', 'b'] });
  });
  it('clear remove', () => {
    const s = store();
    writeLastEpisode({ episodeId: 'b', listIds: ['b'] }, s);
    clearLastEpisode(s);
    expect(readLastEpisode(s)).toBeNull();
  });
  it('lixo, tipos errados ou storage bloqueado -> null / sem lançar', () => {
    expect(readLastEpisode(store({ [LAST_EPISODE_KEY]: '{nao json' }))).toBeNull();
    expect(readLastEpisode(store({ [LAST_EPISODE_KEY]: '{"episodeId":1,"listIds":[]}' }))).toBeNull();
    expect(readLastEpisode(store({ [LAST_EPISODE_KEY]: '{"episodeId":"a","listIds":"x"}' }))).toBeNull();
    expect(readLastEpisode(throwing)).toBeNull();
    expect(() => writeLastEpisode({ episodeId: 'a', listIds: [] }, throwing)).not.toThrow();
    expect(() => clearLastEpisode(throwing)).not.toThrow();
  });
  it('ignora ids que não são texto na lista e limita o tamanho', () => {
    const many = Array.from({ length: 800 }, (_, i) => `e${i}`);
    const s = store({ [LAST_EPISODE_KEY]: JSON.stringify({ episodeId: 'a', listIds: ['a', 5, null, ...many] }) });
    const r = readLastEpisode(s)!;
    expect(r.listIds[0]).toBe('a');
    expect(r.listIds.every((x) => typeof x === 'string')).toBe(true);
    expect(r.listIds.length).toBeLessThanOrEqual(500);
  });
});

function deps(over: Partial<RestoreDeps> & { saved?: ReturnType<typeof readLastEpisode> } = {}) {
  const loaded: Array<{ current: string; list: string[] }> = [];
  const clear = vi.fn();
  const { saved, ...rest } = over;
  const d: RestoreDeps = {
    read: () => saved ?? { episodeId: 'b', listIds: ['a', 'b', 'c'] },
    clear,
    fetchPublished: async () => [ep('a'), ep('b'), ep('c'), ep('z')],
    offlineEpisodes: async () => [],
    canRestore: () => true,
    loadPaused: (current, list) => loaded.push({ current: current.id, list: list.map((e) => e.id) }),
    ...rest,
  };
  return { d, loaded, clear };
}

describe('restoreLastEpisode', () => {
  it('sem nada guardado: nada acontece', async () => {
    const { d, loaded } = deps({ read: () => null, fetchPublished: vi.fn() });
    expect(await restoreLastEpisode(d)).toBe('nothing');
    expect(loaded).toEqual([]);
    expect(d.fetchPublished).not.toHaveBeenCalled();
  });

  it('carrega pausado o episódio lembrado com a lista guardada, na ordem guardada', async () => {
    const { d, loaded } = deps({ saved: { episodeId: 'b', listIds: ['c', 'b', 'a'] } });
    expect(await restoreLastEpisode(d)).toBe('restored');
    expect(loaded).toEqual([{ current: 'b', list: ['c', 'b', 'a'] }]);
  });

  it('ids removidos saem da lista; o episódio continua', async () => {
    const { d, loaded } = deps({ saved: { episodeId: 'b', listIds: ['gone', 'a', 'b'] } });
    await restoreLastEpisode(d);
    expect(loaded).toEqual([{ current: 'b', list: ['a', 'b'] }]);
  });

  it('episódio removido/despublicado: limpa o armazenamento sem erro e não carrega', async () => {
    const { d, loaded, clear } = deps({ saved: { episodeId: 'gone', listIds: ['gone', 'a'] } });
    expect(await restoreLastEpisode(d)).toBe('cleared');
    expect(clear).toHaveBeenCalledTimes(1);
    expect(loaded).toEqual([]);
  });

  it('o usuário já começou outra coisa durante a espera: não carrega por cima', async () => {
    let can = true;
    const { d, loaded } = deps({
      fetchPublished: async () => {
        can = false;
        return [ep('a'), ep('b')];
      },
      canRestore: () => can,
    });
    expect(await restoreLastEpisode(d)).toBe('skipped');
    expect(loaded).toEqual([]);
  });

  it('API fora do ar: usa os episódios baixados (índice offline) e não limpa nada', async () => {
    const { d, loaded, clear } = deps({
      saved: { episodeId: 'b', listIds: ['a', 'b', 'c'] },
      fetchPublished: async () => {
        throw new TypeError('Failed to fetch');
      },
      offlineEpisodes: async () => [ep('c'), ep('b')],
    });
    expect(await restoreLastEpisode(d)).toBe('restored');
    expect(loaded).toEqual([{ current: 'b', list: ['b', 'c'] }]);
    expect(clear).not.toHaveBeenCalled();
  });

  it('offline e o episódio não está baixado: não mostra nada e mantém o que lembrava', async () => {
    const { d, loaded, clear } = deps({
      fetchPublished: async () => {
        throw new TypeError('Failed to fetch');
      },
      offlineEpisodes: async () => [ep('c')],
    });
    expect(await restoreLastEpisode(d)).toBe('nothing');
    expect(loaded).toEqual([]);
    expect(clear).not.toHaveBeenCalled();
  });

  it('erro 5xx também é tratado como "sem rede" (não limpa)', async () => {
    const { d, clear } = deps({
      fetchPublished: async () => {
        throw new ApiError(503, 'error', 'indisponível');
      },
    });
    expect(await restoreLastEpisode(d)).toBe('nothing');
    expect(clear).not.toHaveBeenCalled();
  });

  it('401: não limpa nem carrega (o app vai para o login)', async () => {
    const { d, loaded, clear } = deps({
      fetchPublished: async () => {
        throw new ApiError(401, 'unauthorized', 'x');
      },
      offlineEpisodes: async () => [ep('b')],
    });
    expect(await restoreLastEpisode(d)).toBe('nothing');
    expect(loaded).toEqual([]);
    expect(clear).not.toHaveBeenCalled();
  });

  it('falha do índice offline também não lança', async () => {
    const { d } = deps({
      fetchPublished: async () => {
        throw new TypeError('x');
      },
      offlineEpisodes: async () => {
        throw new Error('idb');
      },
    });
    expect(await restoreLastEpisode(d)).toBe('nothing');
  });
});
