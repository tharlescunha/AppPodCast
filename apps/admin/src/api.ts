import type {
  EpisodeDTO,
  EpisodeState,
  FeedSettingsDTO,
  ListenStatus,
  ListeningStatsDTO,
  TopicDTO,
  TtsRequestInput,
  TtsStatusDTO,
} from '@appodcast/shared';

export interface Stats {
  episodes: number;
  totalSeconds: number;
  totalBytes: number;
  heardPercent: number;
}

interface FlatErrors {
  formErrors?: string[];
  fieldErrors?: Record<string, string[] | undefined>;
}

/** Mensagens padrão do zod (inglês) em pt-BR; as que já vêm em português passam direto. */
export function translateMessage(m: string): string {
  let r: RegExpMatchArray | null;
  if ((r = m.match(/at most (\d+) character/))) return `Máximo de ${r[1]} caracteres`;
  if (/at least 1 character|^Required$/.test(m)) return 'Obrigatório';
  if (/Invalid uuid|Invalid/.test(m)) return 'Valor inválido';
  return m;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }

  /** Mensagens de validação (422) por campo: primeira mensagem de cada um. */
  fieldErrors(): Record<string, string> {
    const out: Record<string, string> = {};
    const fe = (this.details as FlatErrors | undefined)?.fieldErrors;
    if (fe) for (const [k, v] of Object.entries(fe)) if (v && v[0]) out[k] = translateMessage(v[0]);
    return out;
  }
}

let onUnauthorized: () => void = () => {
  const base = import.meta.env?.BASE_URL ?? '/admin/';
  if (!window.location.pathname.endsWith('/login')) window.location.assign(`${base}login`);
};
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn;
}

interface ReqOpts {
  method?: string;
  json?: unknown;
  form?: FormData;
  /** 401 não redireciona (chamada de login / sonda de sessão). */
  noRedirect?: boolean;
}

async function request<T>(path: string, opts: ReqOpts = {}): Promise<T> {
  const headers: Record<string, string> = {};
  let body: BodyInit | undefined;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  } else if (opts.form) body = opts.form;
  const res = await fetch(path, {
    method: opts.method ?? 'GET',
    credentials: 'same-origin',
    headers,
    body,
  });
  if (res.ok) {
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  let data: { error?: string; message?: string; details?: unknown } = {};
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
    data.details,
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

export interface ListParams {
  status?: ListenStatus;
  topicId?: string;
  q?: string;
}
export async function listEpisodes(params: ListParams): Promise<EpisodeDTO[]> {
  const qs = new URLSearchParams();
  if (params.status) qs.set('status', params.status);
  if (params.topicId) qs.set('topicId', params.topicId);
  if (params.q && params.q.trim()) qs.set('q', params.q.trim());
  qs.set('includeDrafts', 'true');
  const r = await request<{ items: EpisodeDTO[] }>(`/api/episodes?${qs.toString()}`);
  return r.items;
}
export const getEpisode = (id: string) => request<EpisodeDTO>(`/api/episodes/${id}`);

export interface EpisodePatch {
  title?: string;
  description?: string;
  notes?: string;
  topicId?: string | null;
  state?: Extract<EpisodeState, 'draft' | 'published'>;
}
export const updateEpisode = (id: string, patch: EpisodePatch) =>
  request<EpisodeDTO>(`/api/episodes/${id}`, { method: 'PATCH', json: patch });
export const deleteEpisode = (id: string) =>
  request<void>(`/api/episodes/${id}`, { method: 'DELETE' });
export const retryEpisode = (id: string) =>
  request<EpisodeDTO>(`/api/episodes/${id}/retry`, { method: 'POST' });

export const listTopics = () => request<TopicDTO[]>('/api/topics?includeDrafts=true');
export const createTopic = (input: { name: string; description?: string }) =>
  request<TopicDTO>('/api/topics', { method: 'POST', json: input });
export const updateTopic = (id: string, input: { name?: string; description?: string }) =>
  request<TopicDTO>(`/api/topics/${id}`, { method: 'PATCH', json: input });
export const deleteTopic = (id: string) => request<void>(`/api/topics/${id}`, { method: 'DELETE' });
export const reorderTopics = (topicIds: string[]) =>
  request<{ ok: true }>('/api/topics/reorder', { method: 'POST', json: { topicIds } });
export const reorderTopic = (id: string, episodeIds: string[]) =>
  request<{ ok: true }>(`/api/topics/${id}/reorder`, { method: 'POST', json: { episodeIds } });

export function uploadCover(kind: 'episode', id: string, file: File): Promise<EpisodeDTO>;
export function uploadCover(kind: 'topic', id: string, file: File): Promise<TopicDTO>;
export function uploadCover(kind: 'episode' | 'topic', id: string, file: File) {
  const form = new FormData();
  form.append('file', file);
  const path = kind === 'topic' ? `/api/topics/${id}/cover` : `/api/episodes/${id}/cover`;
  return request<EpisodeDTO | TopicDTO>(path, { method: 'PUT', form });
}

export const getStats = () => request<Stats>('/api/stats');
export const audioUrl = (id: string) => `/api/episodes/${id}/audio`;

export const getFeedSettings = () => request<FeedSettingsDTO>('/api/feed/settings');
export const setFeedEnabled = (enabled: boolean) =>
  request<FeedSettingsDTO>('/api/feed/settings', { method: 'PUT', json: { enabled } });
export const regenerateFeed = () => request<FeedSettingsDTO>('/api/feed/regenerate', { method: 'POST', json: {} });

export const getTtsStatus = () => request<TtsStatusDTO>('/api/tts/status');
export const createTtsEpisode = (input: TtsRequestInput) =>
  request<EpisodeDTO>('/api/tts', { method: 'POST', json: input });

/** Estatísticas de escuta (a mesma rota do app); `tz` diz ao servidor qual é "hoje" neste navegador. */
export function getListening(days: number): Promise<ListeningStatsDTO> {
  let tz: string | undefined;
  try {
    tz = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    tz = undefined;
  }
  const qs = new URLSearchParams({ days: String(days) });
  if (tz) qs.set('tz', tz);
  return request<ListeningStatsDTO>(`/api/stats/listening?${qs.toString()}`);
}
