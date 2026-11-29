export type EpisodeState = 'uploading' | 'processing' | 'draft' | 'published' | 'error';
export type ListenStatus = 'unheard' | 'inprogress' | 'heard';

export interface ProgressDTO {
  episodeId: string;
  positionSeconds: number;
  completed: boolean;
  playCount: number;
  clientUpdatedAt: number;
  lastPlayedAt: string;
}

export interface EpisodeDTO {
  id: string;
  title: string;
  description: string;
  notes: string;
  topicId: string | null;
  order: number;
  state: EpisodeState;
  errorMessage: string | null;
  durationSeconds: number | null;
  sizeBytes: number;
  mime: string;
  audioVersion: string;
  coverUrl: string | null;
  createdAt: string;
  progress: ProgressDTO | null;
  listenStatus: ListenStatus;
  /** "Ouvir depois" (nos downloads offline antigos o campo pode faltar: tratar como false). */
  favorite: boolean;
  /** Só na listagem com `q`, quando o termo casa nas notas (e não no título/descrição): trecho em texto simples. */
  matchSnippet?: string;
  /** Só em episódio gerado a partir de texto ainda em processamento: blocos sintetizados / total. */
  ttsProgress?: { done: number; total: number };
}

export interface TopicDTO {
  id: string;
  name: string;
  description: string;
  coverUrl: string | null;
  episodeCount: number;
  createdAt: string;
}

/** Feed RSS privado: configuração mostrada no painel (as URLs só existem com o feed ligado). */
export interface FeedTopicUrlDTO {
  id: string;
  name: string;
  url: string;
}

export interface FeedSettingsDTO {
  enabled: boolean;
  /** Presente SOMENTE com o feed ligado; contém o token secreto. */
  urls?: { all: string; topics: FeedTopicUrlDTO[] };
  /** Base usada nas URLs (PUBLIC_BASE_URL ou deduzida de Host/X-Forwarded-Proto). */
  baseUrl: string;
  /** true quando a base vem de PUBLIC_BASE_URL (a deduzida pode estar errada atrás de proxies). */
  baseUrlConfigured: boolean;
}

export interface TtsVoiceDTO {
  id: string;
  name: string;
}

/** `GET /api/tts/status`: nunca é erro; `available: false` quando o serviço `tts` não está no ar. */
export interface TtsStatusDTO {
  available: boolean;
  voices?: TtsVoiceDTO[];
  limits: { maxChars: number };
  /** Presente quando indisponível: como habilitar. */
  hint?: string;
}
