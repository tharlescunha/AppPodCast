import type { EpisodeState } from '@appodcast/shared';

const LABELS: Record<EpisodeState, string> = {
  uploading: 'Enviando',
  processing: 'Convertendo',
  draft: 'Rascunho',
  published: 'Publicado',
  error: 'Erro',
};

export function StatusBadge({
  state,
  generatingVoice,
}: {
  state: EpisodeState;
  /** Episódio de texto para áudio ainda sintetizando a voz (antes da conversão). */
  generatingVoice?: boolean;
}) {
  const label = state === 'processing' && generatingVoice ? 'Gerando voz' : LABELS[state];
  return <span className={`badge badge-${state}`}>{label}</span>;
}
