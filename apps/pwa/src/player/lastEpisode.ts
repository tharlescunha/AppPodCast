import type { EpisodeDTO } from '@appodcast/shared';
import { ApiError } from '../api';

/** Último episódio aberto e a lista de onde veio (para reabrir o app já no mini-player, pausado). */
export const LAST_EPISODE_KEY = 'appodcast.lastEpisode';
const MAX_LIST = 500;

export interface LastEpisode {
  episodeId: string;
  listIds: string[];
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const defaultStore = (): Store | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

export function readLastEpisode(store: Store | undefined = defaultStore()): LastEpisode | null {
  try {
    const raw = store?.getItem(LAST_EPISODE_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { episodeId?: unknown; listIds?: unknown } | null;
    if (!v || typeof v.episodeId !== 'string' || !v.episodeId || !Array.isArray(v.listIds)) return null;
    const listIds = v.listIds.filter((x): x is string => typeof x === 'string').slice(0, MAX_LIST);
    return { episodeId: v.episodeId, listIds };
  } catch {
    return null;
  }
}

export function writeLastEpisode(v: LastEpisode, store: Store | undefined = defaultStore()): void {
  try {
    store?.setItem(LAST_EPISODE_KEY, JSON.stringify({ episodeId: v.episodeId, listIds: v.listIds.slice(0, MAX_LIST) }));
  } catch {
    /* sem armazenamento: só não lembramos */
  }
}

export function clearLastEpisode(store: Store | undefined = defaultStore()): void {
  try {
    store?.removeItem(LAST_EPISODE_KEY);
  } catch {
    /* sem armazenamento */
  }
}

export interface RestoreDeps {
  read(): LastEpisode | null;
  clear(): void;
  /** Episódios publicados (a API). Lança se não deu para consultar. */
  fetchPublished(): Promise<EpisodeDTO[]>;
  /** DTOs dos episódios baixados (índice offline). */
  offlineEpisodes(): Promise<EpisodeDTO[]>;
  /** Falso se o usuário já começou outra coisa enquanto esperávamos a rede. */
  canRestore(): boolean;
  loadPaused(current: EpisodeDTO, list: EpisodeDTO[]): void;
}

export type RestoreResult = 'restored' | 'cleared' | 'nothing' | 'skipped';

/**
 * Reabre no último episódio, PAUSADO. Só apaga a lembrança quando a API respondeu e o episódio
 * não está mais publicado; sem rede (ou erro do servidor) usa os episódios baixados, e se nem
 * assim o encontra, não mostra nada e mantém a lembrança para a próxima abertura.
 */
export async function restoreLastEpisode(deps: RestoreDeps): Promise<RestoreResult> {
  const saved = deps.read();
  if (!saved) return 'nothing';
  let eps: EpisodeDTO[];
  let authoritative = true;
  try {
    eps = await deps.fetchPublished();
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return 'nothing';
    authoritative = false;
    try {
      eps = await deps.offlineEpisodes();
    } catch {
      return 'nothing';
    }
  }
  if (!deps.canRestore()) return 'skipped';
  const byId = new Map(eps.map((e) => [e.id, e]));
  const current = byId.get(saved.episodeId);
  if (!current) {
    if (!authoritative) return 'nothing';
    deps.clear();
    return 'cleared';
  }
  const list = saved.listIds.map((id) => byId.get(id)).filter((e): e is EpisodeDTO => e !== undefined);
  deps.loadPaused(current, list);
  return 'restored';
}
