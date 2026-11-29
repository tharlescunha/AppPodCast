import type { EpisodeDTO } from '@appodcast/shared';

/**
 * "Ouvir depois": lógica pura (sem React, sem rede) do favorito otimista.
 *
 * O servidor é a fonte da verdade, mas o toque no coração precisa responder na hora e em todas as
 * listas ao mesmo tempo (Início, Biblioteca, Tema, Episódio, player). Por isso o estado vive numa
 * camada de "overrides" por id, por cima dos DTOs carregados: vale o override quando existe, senão
 * o `favorite` do DTO (que pode faltar em downloads antigos: ausente = não favorito).
 */

export interface FavoriteOverride {
  value: boolean;
  /** Instante (ms) em que o valor foi gravado/confirmado: ordena "mais recente primeiro" e decide quando soltar. */
  at: number;
}
export type FavoriteOverrides = ReadonlyMap<string, FavoriteOverride>;

export const FAVORITE_OFFLINE_MESSAGE = 'Sem conexão: não foi possível favoritar';
export const FAVORITE_FAILED_MESSAGE = 'Não foi possível favoritar. Tente de novo.';
export const FAVORITE_GONE_MESSAGE = 'Este episódio não está mais disponível.';

export const HOME_FAVORITES_LIMIT = 10;

export function isFavorite(ep: { id: string; favorite?: boolean }, overrides: FavoriteOverrides): boolean {
  const o = overrides.get(ep.id);
  return o ? o.value : ep.favorite === true;
}

export function favoriteLabel(favorite: boolean): string {
  return favorite ? 'Remover dos favoritos' : 'Adicionar aos favoritos';
}

/** Mensagem curta em pt-BR para uma falha ao favoritar (sem rede: erro de rede ou navegador offline). */
export function favoriteErrorMessage(err: unknown, online: boolean): string {
  if (!online) return FAVORITE_OFFLINE_MESSAGE;
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status !== 'number') return FAVORITE_OFFLINE_MESSAGE; // fetch recusado: sem conexão
  if (status === 404) return FAVORITE_GONE_MESSAGE;
  return FAVORITE_FAILED_MESSAGE;
}

export interface ToggleDeps {
  online: boolean;
  patch(id: string, favorite: boolean): Promise<{ favorite: boolean }>;
  /** Grava (ou, com null, remove) o override do id. */
  apply(id: string, override: FavoriteOverride | null): void;
  now(): number;
}

export type ToggleResult = { ok: true; favorite: boolean } | { ok: false; message: string };

/**
 * Alterna o favorito: aplica o novo valor na hora, confirma com a resposta do servidor e, se
 * falhar, DESFAZ voltando ao override anterior (ou ao valor do DTO). Sem rede não tenta nada e não
 * pisca o coração: não há fila offline nesta versão.
 */
export async function toggleFavorite(
  id: string,
  currentlyFavorite: boolean,
  previous: FavoriteOverride | undefined,
  deps: ToggleDeps,
): Promise<ToggleResult> {
  if (!deps.online) return { ok: false, message: FAVORITE_OFFLINE_MESSAGE };
  const next = !currentlyFavorite;
  deps.apply(id, { value: next, at: deps.now() });
  try {
    const dto = await deps.patch(id, next);
    deps.apply(id, { value: dto.favorite === true, at: deps.now() });
    return { ok: true, favorite: dto.favorite === true };
  } catch (err) {
    deps.apply(id, previous ?? null);
    return { ok: false, message: favoriteErrorMessage(err, deps.online) };
  }
}

/**
 * Solta os overrides que uma leitura NOVA do servidor já cobre: gravados antes de a leitura
 * começar, sem pedido em andamento e fora de `keep` (episódios que o player ainda guarda em
 * memória com o DTO antigo). Devolve o mesmo mapa quando nada muda.
 */
export function settleOverrides(
  overrides: FavoriteOverrides,
  loadStartedAt: number,
  keep: ReadonlySet<string>,
  pending: ReadonlySet<string>,
): FavoriteOverrides {
  let next: Map<string, FavoriteOverride> | null = null;
  for (const [id, o] of overrides) {
    if (o.at <= loadStartedAt && !keep.has(id) && !pending.has(id)) {
      next ??= new Map(overrides);
      next.delete(id);
    }
  }
  return next ?? overrides;
}

/**
 * Seção "Ouvir depois" do Início: os favoritos que o servidor mandou mais os que foram favoritados
 * agora em outras listas da mesma tela, sem os que foram desfavoritados. Ordem: favoritados nesta
 * sessão (mais recente primeiro), depois a ordem do servidor (mais recente favoritado primeiro).
 */
export function mergeFavorites(
  loaded: readonly EpisodeDTO[],
  others: readonly (readonly EpisodeDTO[])[],
  overrides: FavoriteOverrides,
  limit = HOME_FAVORITES_LIMIT,
): EpisodeDTO[] {
  const seen = new Set<string>();
  const candidates: EpisodeDTO[] = [];
  for (const ep of [...loaded, ...others.flat()]) {
    if (seen.has(ep.id)) continue;
    seen.add(ep.id);
    if (isFavorite(ep, overrides)) candidates.push(ep);
  }
  const fresh = (ep: EpisodeDTO) => {
    const o = overrides.get(ep.id);
    return o?.value === true ? o.at : -1;
  };
  // sort estável: empata na ordem em que os candidatos entraram (servidor primeiro)
  return candidates
    .map((ep, i) => ({ ep, i }))
    .sort((a, b) => fresh(b.ep) - fresh(a.ep) || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.ep);
}

/** Lista do filtro "Favoritos": o que veio do servidor, menos o que foi desfavoritado agora. */
export function onlyFavorites(items: readonly EpisodeDTO[], overrides: FavoriteOverrides): EpisodeDTO[] {
  return items.filter((ep) => isFavorite(ep, overrides));
}

/** Filtro "Favoritos" da Biblioteca na URL (`?favoritos=1`). */
export const FAVORITES_PARAM = 'favoritos';
export function parseFavoritesFilter(value: string | null): boolean {
  return value === '1';
}
