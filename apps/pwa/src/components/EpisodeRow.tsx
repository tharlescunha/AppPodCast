import type { EpisodeDTO } from '@appodcast/shared';
import { Link } from 'react-router-dom';
import { formatDuration, progressPercent } from '../format';
import { splitHighlight } from '../lib/highlight';
import { CoverImage } from './CoverImage';
import { DownloadButton } from './DownloadButton';
import { FavoriteButton } from './FavoriteButton';
import { CheckIcon, PlayIcon } from './Icons';
import { ProgressBar } from './ProgressBar';

export function statusLabel(ep: EpisodeDTO): string | null {
  if (ep.listenStatus === 'heard') return 'Ouvido';
  if (ep.listenStatus === 'inprogress' && ep.progress) {
    const left = (ep.durationSeconds ?? 0) - ep.progress.positionSeconds;
    return ep.durationSeconds && left > 0 ? `Faltam ${formatDuration(left)}` : 'Em andamento';
  }
  return null;
}

export function EpisodeRow({
  ep,
  topicName,
  onPlay,
  highlight,
}: {
  ep: EpisodeDTO;
  topicName?: string;
  onPlay: (ep: EpisodeDTO) => void;
  /** Termo da busca: marca onde ele aparece no trecho do roteiro (ep.matchSnippet). */
  highlight?: string;
}) {
  const label = statusLabel(ep);
  const pct = ep.progress ? progressPercent(ep.progress.positionSeconds, ep.durationSeconds) : 0;
  return (
    <li className={ep.listenStatus === 'heard' ? 'ep-row heard' : 'ep-row'}>
      <Link to={`/episodio/${ep.id}`} className="ep-main">
        <CoverImage url={ep.coverUrl} name={ep.title} size={56} />
        <span className="ep-text">
          <span className="ep-title clamp-2">{ep.title}</span>
          <span className="ep-meta">
            {ep.listenStatus === 'heard' && (
              <>
                <CheckIcon />
                <span className="sr-only">Ouvido</span>
              </>
            )}
            {topicName && <span className="ep-topic truncate">{topicName}</span>}
            {topicName && <span aria-hidden="true">·</span>}
            <span className="ep-time">
              {ep.listenStatus === 'inprogress' ? (statusLabel(ep) ?? 'Em andamento') : formatDuration(ep.durationSeconds)}
            </span>
          </span>
          {ep.matchSnippet && (
            <span className="ep-snippet clamp-2">
              {splitHighlight(ep.matchSnippet, highlight ?? '').map((part, i) =>
                part.hit ? <mark key={i}>{part.text}</mark> : part.text,
              )}
            </span>
          )}
          {ep.listenStatus === 'inprogress' && <ProgressBar percent={pct} />}
        </span>
      </Link>
      <FavoriteButton ep={ep} />
      <DownloadButton ep={ep} variant="icon" />
      <button type="button" className="icon-btn play-btn" aria-label={`Reproduzir ${ep.title}`} onClick={() => onPlay(ep)}>
        <PlayIcon />
      </button>
    </li>
  );
}
