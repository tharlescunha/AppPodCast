import type { EpisodeState } from '@appodcast/shared';

const LABELS: Record<EpisodeState, string> = {
  uploading: 'Enviando',
  processing: 'Convertendo',
  draft: 'Rascunho',
  published: 'Publicado',
  error: 'Erro',
};

export function StatusBadge({ state }: { state: EpisodeState }) {
  return <span className={`badge badge-${state}`}>{LABELS[state]}</span>;
}
