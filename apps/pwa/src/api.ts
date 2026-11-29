import type { EpisodeDTO, ListenStatus, ListeningBatch, ListeningStatsDTO, ProgressDTO, TopicDTO } from '@appodcast/shared';
import { deviceTimeZone } from './stats/day';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let onUnauthorized: () => void = () => {
  if (window.location.pathname !== '/login') window.location.assign('/login');
};
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}
/** Dispara o tratamento de sessão expirada (usado fora de `request`, ex.: o player ao receber 401 no áudio). */
export function notifyUnauthorized(): void {
  onUnauthorized();
}

interface ReqOpts {
  method?: string;
  json?: unknown;
  /** 401 não redireciona (chamada de login / sonda de sessão). */
  noRedirect?: boolean;
  signal?: AbortSignal;
}

async function request<T>(path: string, opts: ReqOpts = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    credentials: 'same-origin',
    headers,
    body,
    signal: opts.signal,
  });
  if (res.ok) {
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  let data: { error?: string; message?: string } = {};
  try {
    data = (await res.json()) as typeof data;
  } catch {
    /* corpo vazio */
  }
  if (res.status === 401 && !opts.noRedirect) onUnauthorized();
  throw new ApiError(
    res.status,
    data.error ?? 'error',
    data.message ?? data.error ?? `Erro ${res.status}`,
  );
}

export const login = (username: string, password: string) =>
  request<{ username: string }>('/api/auth/login', {
    method: 'POST',
    json: { username, password },
    noRedirect: true,
  });
export const logout = () => request<{ ok: true }>('/api/auth/logout', { method: 'POST' });
export const me = () => request<{ username: string }>('/api/auth/me', { noRedirect: true });

export interface HomeData {
  continueListening: EpisodeDTO[];
  newest: EpisodeDTO[];
  /** "Ouvir depois": publicados favoritados, o mais recente primeiro (máx. 10) */
  favorites?: EpisodeDTO[];
  topics: TopicDTO[];
  /** episódios publicados sem tema (o card/filtro "Sem tema" só aparece se > 0) */
  noTopicCount?: number;
}
export const home = () => request<HomeData>('/api/home');

export interface ListParams {
  status?: ListenStatus;
  /** uuid do tema, ou 'none' para episódios sem tema */
  topicId?: string;
  q?: string;
  /** só os favoritos ("Ouvir depois"), do mais recente favoritado para o mais antigo */
  favorite?: boolean;
  /** aborta a requisição (os downloads automáticos têm tempo máximo por listagem) */
  signal?: AbortSignal;
}

/**
 * Lista episódios publicados. O PWA nunca envia `includeDrafts`: rascunhos,
 * processando e erro jamais devem aparecer para quem ouve.
 */
export async function listEpisodes(params: ListParams): Promise<EpisodeDTO[]> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.topicId) qs.set('topicId', params.topicId);
  if (params.favorite) qs.set('favorite', 'true');
  const q = params.q?.trim();
  if (q) qs.set('q', q);
  const query = qs.toString();
  const r = await request<{ items: EpisodeDTO[] }>(`/api/episodes${query ? `?${query}` : ''}`, {
    signal: params.signal,
  });
  return r.items;
}
export const getEpisode = (id: string, signal?: AbortSignal) =>
  request<EpisodeDTO>(`/api/episodes/${encodeURIComponent(id)}`, { signal });
/** "Ouvir depois": só o campo `favorite` é enviado (o servidor aceita em qualquer estado do episódio). */
export const setFavorite = (id: string, favorite: boolean) =>
  request<EpisodeDTO>(`/api/episodes/${encodeURIComponent(id)}`, { method: 'PATCH', json: { favorite } });
export const listTopics = () => request<TopicDTO[]>('/api/topics');

export const markHeard = (id: string) =>
  request<ProgressDTO>(`/api/progress/${encodeURIComponent(id)}/complete`, { method: 'POST' });
export const markUnheard = (id: string) =>
  request<ProgressDTO>(`/api/progress/${encodeURIComponent(id)}/reset`, { method: 'POST' });

export const putProgress = (id: string, body: { positionSeconds: number; clientUpdatedAt: number }) =>
  request<ProgressDTO>(`/api/progress/${encodeURIComponent(id)}`, { method: 'PUT', json: body });
export const getAllProgress = () => request<ProgressDTO[]>('/api/progress');

/** Aliases com os nomes que a sincronização usa (markHeard/markUnheard seguem valendo para a UI). */
export const completeProgress = markHeard;
export const resetProgress = markUnheard;

/** Satisfaz `ProgressApi` (sync/progress-sync.ts) com a API real. */
export const progressApi = {
  putProgress,
  getAllProgress,
  complete: completeProgress,
  reset: resetProgress,
};

/**
 * URL do áudio de um episódio. O `v` (audioVersion) só invalida caches (o servidor o ignora);
 * os downloads offline do SW (Task 16) ficam guardados exatamente sob esta URL.
 */
export function audioUrl(ep: { id: string; audioVersion: string }): string {
  return `/api/episodes/${encodeURIComponent(ep.id)}/audio?v=${encodeURIComponent(ep.audioVersion)}`;
}

/**
 * Envia um lote de escuta e devolve o status HTTP (rejeita só em falha de rede). Não usa `request`:
 * a fila decide sozinha o que fazer com cada status e um 401 não deve redirecionar a partir de um
 * envio em segundo plano. `keepalive` deixa o pedido sobreviver ao fechamento da página (limite ~64 KB).
 */
export async function postListening(batch: ListeningBatch, opts: { keepalive?: boolean } = {}): Promise<number> {
  const body = JSON.stringify(batch);
  const res = await fetch('/api/stats/listening', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body,
    keepalive: opts.keepalive === true && body.length < 60_000,
  });
  return res.status;
}

/** Estatísticas de escuta dos últimos `days` dias; `tz` diz ao servidor qual é "hoje" no aparelho. */
export function getListening(days: number, signal?: AbortSignal): Promise<ListeningStatsDTO> {
  const tz = deviceTimeZone();
  const qs = new URLSearchParams({ days: String(days) });
  if (tz) qs.set('tz', tz);
  return request<ListeningStatsDTO>(`/api/stats/listening?${qs.toString()}`, { signal });
}
