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
  /** Só na listagem com `q`, quando o termo casa nas notas (e não no título/descrição): trecho em texto simples. */
  matchSnippet?: string;
}

export interface TopicDTO {
  id: string;
  name: string;
  description: string;
  coverUrl: string | null;
  episodeCount: number;
  createdAt: string;
}
