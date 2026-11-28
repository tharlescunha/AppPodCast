import { useSyncExternalStore } from 'react';
import type { EpisodeDTO } from '@appodcast/shared';

/**
 * STUB da Task 13. A Task 15 troca o INTERIOR deste módulo pelo motor de áudio real
 * (HTMLAudioElement, Media Session, progresso). Os nomes e as assinaturas exportados
 * aqui (`playEpisode`, `setPlayerList`, `isPlaying`, `getPlayerState`, `usePlayerState`, `PlayerState`) são o contrato
 * com as telas e devem permanecer estáveis.
 */
export interface PlayerState {
  current: EpisodeDTO | null;
  /** lista de onde o episódio foi aberto (ordem de reprodução) */
  list: EpisodeDTO[];
}

let state: PlayerState = { current: null, list: [] };
const listeners = new Set<() => void>();

function set(next: PlayerState): void {
  state = next;
  listeners.forEach((l) => l());
}

export function getPlayerState(): PlayerState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePlayerState(): PlayerState {
  return useSyncExternalStore(subscribe, getPlayerState, getPlayerState);
}

/** Há áudio tocando agora? (stub: false; a Task 15 lê o estado real do <audio>). */
export function isPlaying(): boolean {
  return false;
}

/** Troca a lista de reprodução sem mudar o episódio atual (ex.: lista resolvida depois do play). */
export function setPlayerList(list: EpisodeDTO[]): void {
  set({ ...state, list });
}

/** Toca `ep` dentro de `list` (a lista de onde foi aberto: tema, biblioteca, início). */
export function playEpisode(ep: EpisodeDTO, list: EpisodeDTO[]): void {
  set({ current: ep, list });
}
