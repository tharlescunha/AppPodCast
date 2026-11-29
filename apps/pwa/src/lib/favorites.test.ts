import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api';
import { createFavoriteStore } from './favoriteStore';
import {
  FAVORITE_FAILED_MESSAGE,
  FAVORITE_GONE_MESSAGE,
  FAVORITE_OFFLINE_MESSAGE,
  favoriteErrorMessage,
  favoriteLabel,
  isFavorite,
  mergeFavorites,
  onlyFavorites,
  parseFavoritesFilter,
  settleOverrides,
  toggleFavorite,
  type FavoriteOverride,
  type FavoriteOverrides,
} from './favorites';

function ep(id: string, favorite?: boolean): EpisodeDTO {
  return { id, title: id, favorite } as unknown as EpisodeDTO;
}
const ov = (entries: [string, FavoriteOverride][]): FavoriteOverrides => new Map(entries);

describe('isFavorite / favoriteLabel', () => {
  it('override vence o DTO; DTO antigo sem o campo conta como não favorito', () => {
    expect(isFavorite(ep('a', true), ov([]))).toBe(true);
    expect(isFavorite(ep('a', false), ov([]))).toBe(false);
    expect(isFavorite(ep('a'), ov([]))).toBe(false);
    expect(isFavorite(ep('a', false), ov([['a', { value: true, at: 1 }]]))).toBe(true);
    expect(isFavorite(ep('a', true), ov([['a', { value: false, at: 1 }]]))).toBe(false);
  });
  it('rótulos em pt-BR', () => {
    expect(favoriteLabel(false)).toBe('Adicionar aos favoritos');
    expect(favoriteLabel(true)).toBe('Remover dos favoritos');
  });
});

describe('favoriteErrorMessage', () => {
  it('sem rede (navegador offline ou fetch recusado) usa o texto de conexão', () => {
    expect(favoriteErrorMessage(new TypeError('Failed to fetch'), true)).toBe(
      'Sem conexão: não foi possível favoritar',
    );
    expect(favoriteErrorMessage(new ApiError(500, 'x', 'y'), false)).toBe(FAVORITE_OFFLINE_MESSAGE);
  });
  it('erro do servidor e episódio apagado têm texto próprio', () => {
    expect(favoriteErrorMessage(new ApiError(500, 'x', 'y'), true)).toBe(FAVORITE_FAILED_MESSAGE);
    expect(favoriteErrorMessage(new ApiError(404, 'not_found', 'y'), true)).toBe(FAVORITE_GONE_MESSAGE);
  });
});

describe('toggleFavorite (otimista com rollback)', () => {
  function setup(patch: (id: string, f: boolean) => Promise<{ favorite: boolean }>, online = true) {
    const applied: [string, FavoriteOverride | null][] = [];
    let t = 100;
    const deps = {
      online,
      patch: vi.fn(patch),
      apply: (id: string, o: FavoriteOverride | null) => applied.push([id, o]),
      now: () => ++t,
    };
    return { deps, applied };
  }

  it('aplica na hora e confirma com a resposta do servidor', async () => {
    const { deps, applied } = setup(async () => ({ favorite: true }));
    const r = await toggleFavorite('a', false, undefined, deps);
    expect(r).toEqual({ ok: true, favorite: true });
    expect(deps.patch).toHaveBeenCalledWith('a', true);
    expect(applied).toEqual([
      ['a', { value: true, at: 101 }],
      ['a', { value: true, at: 102 }],
    ]);
  });

  it('desfavoritar manda false', async () => {
    const { deps } = setup(async () => ({ favorite: false }));
    expect(await toggleFavorite('a', true, undefined, deps)).toEqual({ ok: true, favorite: false });
    expect(deps.patch).toHaveBeenCalledWith('a', false);
  });

  it('falha de rede: desfaz (remove o override) e devolve a mensagem de conexão', async () => {
    const { deps, applied } = setup(async () => {
      throw new TypeError('Failed to fetch');
    });
    const r = await toggleFavorite('a', false, undefined, deps);
    expect(r).toEqual({ ok: false, message: 'Sem conexão: não foi possível favoritar' });
    expect(applied.at(-1)).toEqual(['a', null]);
  });

  it('falha do servidor: volta ao override anterior', async () => {
    const prev = { value: true, at: 5 };
    const { deps, applied } = setup(async () => {
      throw new ApiError(500, 'x', 'y');
    });
    const r = await toggleFavorite('a', true, prev, deps);
    expect(r).toEqual({ ok: false, message: FAVORITE_FAILED_MESSAGE });
    expect(applied.at(-1)).toEqual(['a', prev]);
  });

  it('offline: não tenta, não altera nada e avisa', async () => {
    const { deps, applied } = setup(async () => ({ favorite: true }), false);
    const r = await toggleFavorite('a', false, undefined, deps);
    expect(r).toEqual({ ok: false, message: FAVORITE_OFFLINE_MESSAGE });
    expect(deps.patch).not.toHaveBeenCalled();
    expect(applied).toEqual([]);
  });
});

describe('settleOverrides', () => {
  const keep = new Set<string>();
  const pending = new Set<string>();
  it('solta o que foi gravado antes da leitura, menos pendentes e os guardados pelo player', () => {
    const o = ov([
      ['old', { value: true, at: 10 }],
      ['newer', { value: true, at: 50 }],
      ['playing', { value: true, at: 10 }],
      ['busy', { value: true, at: 10 }],
    ]);
    const r = settleOverrides(o, 20, new Set(['playing']), new Set(['busy']));
    expect([...r.keys()].sort()).toEqual(['busy', 'newer', 'playing']);
  });
  it('devolve o mesmo mapa quando nada muda', () => {
    const o = ov([['a', { value: true, at: 99 }]]);
    expect(settleOverrides(o, 20, keep, pending)).toBe(o);
  });
});

describe('mergeFavorites (seção "Ouvir depois")', () => {
  it('sem favoritos a seção fica vazia (o Início não a mostra)', () => {
    expect(mergeFavorites([], [[ep('n1', false)]], ov([]))).toEqual([]);
    expect(mergeFavorites([ep('s1', true)], [], ov([['s1', { value: false, at: 1 }]]))).toEqual([]);
  });
  it('sem overrides é a lista do servidor, no máximo 10', () => {
    const loaded = Array.from({ length: 12 }, (_, i) => ep(`s${i}`, true));
    expect(mergeFavorites(loaded, [], ov([])).map((e) => e.id)).toEqual(loaded.slice(0, 10).map((e) => e.id));
  });
  it('favoritar em outra lista da tela entra no topo; desfavoritar sai; sem duplicar', () => {
    const loaded = [ep('s1', true), ep('s2', true)];
    const newest = [ep('n1', false), ep('s1', true), ep('n2', false)];
    const o = ov([
      ['n1', { value: true, at: 200 }],
      ['n2', { value: true, at: 300 }],
      ['s2', { value: false, at: 250 }],
    ]);
    expect(mergeFavorites(loaded, [newest], o).map((e) => e.id)).toEqual(['n2', 'n1', 's1']);
  });
});

describe('onlyFavorites / filtro na URL', () => {
  it('filtra pela visão com overrides', () => {
    const items = [ep('a', true), ep('b', true), ep('c', false)];
    expect(onlyFavorites(items, ov([['b', { value: false, at: 1 }], ['c', { value: true, at: 1 }]])).map((e) => e.id)).toEqual(['a', 'c']);
  });
  it('?favoritos=1 liga; qualquer outra coisa desliga', () => {
    expect(parseFavoritesFilter('1')).toBe(true);
    expect(parseFavoritesFilter('0')).toBe(false);
    expect(parseFavoritesFilter(null)).toBe(false);
    expect(parseFavoritesFilter('true')).toBe(false);
  });
});

describe('createFavoriteStore', () => {
  function make(patch: (id: string, f: boolean) => Promise<{ favorite: boolean }>, online = () => true) {
    let t = 0;
    return createFavoriteStore({ online, patch, now: () => ++t });
  }

  it('o coração muda na hora, fica marcado pendente e confirma ao responder', async () => {
    let resolve!: (v: { favorite: boolean }) => void;
    const store = make(() => new Promise((r) => (resolve = r)));
    const p = store.toggle(ep('a', false));
    expect(store.getSnapshot().overrides.get('a')?.value).toBe(true);
    expect(store.getSnapshot().pending.has('a')).toBe(true);
    resolve({ favorite: true });
    expect(await p).toBe(true);
    expect(store.getSnapshot().pending.has('a')).toBe(false);
    expect(store.getSnapshot().notice).toBeNull();
  });

  it('segundo toque durante o pedido é ignorado (um PATCH só)', async () => {
    let resolve!: (v: { favorite: boolean }) => void;
    const patch = vi.fn(() => new Promise<{ favorite: boolean }>((r) => (resolve = r)));
    const store = make(patch);
    const first = store.toggle(ep('a', false));
    expect(await store.toggle(ep('a', false))).toBe(false);
    resolve({ favorite: true });
    await first;
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('falha desfaz e publica o aviso; offline não chama a rede', async () => {
    const store = make(async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(await store.toggle(ep('a', true))).toBe(false);
    expect(store.getSnapshot().overrides.has('a')).toBe(false);
    expect(store.getSnapshot().notice?.message).toBe('Sem conexão: não foi possível favoritar');
    const first = store.getSnapshot().notice!.seq;
    await store.toggle(ep('a', true));
    expect(store.getSnapshot().notice!.seq).toBeGreaterThan(first);

    const patch = vi.fn();
    const off = make(patch, () => false);
    expect(await off.toggle(ep('b', false))).toBe(false);
    expect(patch).not.toHaveBeenCalled();
    expect(off.getSnapshot().overrides.size).toBe(0);
    off.dismissNotice(off.getSnapshot().notice!.seq);
    expect(off.getSnapshot().notice).toBeNull();
  });

  it('settle solta o override confirmado depois de uma leitura nova', async () => {
    const store = make(async () => ({ favorite: true }));
    await store.toggle(ep('a', false));
    expect(store.getSnapshot().overrides.has('a')).toBe(true);
    store.settle(1000, new Set(['a']));
    expect(store.getSnapshot().overrides.has('a')).toBe(true); // o player ainda usa o DTO antigo
    store.settle(1000, new Set());
    expect(store.getSnapshot().overrides.has('a')).toBe(false);
  });
});
