import type { EpisodeDTO } from '@appodcast/shared';
import { useSyncExternalStore } from 'react';
import { setFavorite } from '../api';
import { getPlayerState } from '../player/playerStore';
import { createFavoriteStore } from './favoriteStore';
import { isFavorite } from './favorites';

/** Instância do app: PATCH real, `navigator.onLine` e relógio de parede. */
export const favoriteStore = createFavoriteStore({
  online: () => typeof navigator === 'undefined' || navigator.onLine !== false,
  patch: setFavorite,
  now: () => Date.now(),
});

export const useFavoriteSnapshot = () =>
  useSyncExternalStore(favoriteStore.subscribe, favoriteStore.getSnapshot, favoriteStore.getSnapshot);

/** Estado do coração de um episódio (já com o override otimista) e a ação de alternar. */
export function useFavorite(ep: { id: string; favorite?: boolean }) {
  const snap = useFavoriteSnapshot();
  return {
    favorite: isFavorite(ep, snap.overrides),
    pending: snap.pending.has(ep.id),
    toggle: () => void favoriteStore.toggle(ep),
  };
}

/**
 * Envolve uma leitura de lista: quando ela termina, o servidor já reflete o que o usuário
 * favoritou antes dela começar, então os overrides antigos saem (menos os de episódios que o
 * player ainda guarda em memória com o DTO antigo).
 */
export async function settledLoad<T>(fn: () => Promise<T>): Promise<T> {
  const startedAt = Date.now();
  const result = await fn();
  const { current, list } = getPlayerState();
  const keep = new Set<string>(list.map((e: EpisodeDTO) => e.id));
  if (current) keep.add(current.id);
  setTimeout(() => favoriteStore.settle(startedAt, keep), 0);
  return result;
}
