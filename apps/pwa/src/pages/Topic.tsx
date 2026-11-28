import { useParams } from 'react-router-dom';
import { listEpisodes, listTopics } from '../api';
import { CoverImage } from '../components/CoverImage';
import { EpisodeRow } from '../components/EpisodeRow';
import { PlayIcon } from '../components/Icons';
import { EmptyState, ErrorState, RowsSkeleton } from '../components/States';
import { TopBar } from '../components/TopBar';
import { formatDuration } from '../format';
import { useLoad } from '../hooks';
import { playEpisode } from '../player/playerStore';

export function Topic() {
  const { id = '' } = useParams();
  const topics = useLoad(listTopics, []);
  // a API devolve os episódios do tema já na ordem do tema (order)
  const eps = useLoad(() => listEpisodes({ topicId: id }), [id]);

  const topic = topics.data?.find((t) => t.id === id);
  const items = eps.data;
  const notFound = topics.data && !topic;
  const total = items?.reduce((s, e) => s + (e.durationSeconds ?? 0), 0) ?? 0;

  return (
    <div className="page page-sub">
      <TopBar />
      {notFound ? (
        <EmptyState title="Tema não encontrado">Ele pode ter sido removido.</EmptyState>
      ) : topics.error && !topics.data ? (
        <ErrorState error={topics.error} onRetry={topics.reload} />
      ) : (
        <>
          <header className="hero">
            {topic ? (
              <CoverImage url={topic.coverUrl} name={topic.name} className="hero-cover" hint={240} />
            ) : (
              <span className="skeleton hero-cover" />
            )}
            <h1 className="page-title clamp-3">{topic?.name ?? ' '}</h1>
            {topic?.description && <p className="muted wrap desc">{topic.description}</p>}
            {items && items.length > 0 && (
              <p className="muted small">
                {items.length} {items.length === 1 ? 'episódio' : 'episódios'} · {formatDuration(total)}
              </p>
            )}
            <button
              type="button"
              className="btn btn-primary btn-lg"
              disabled={!items || items.length === 0}
              onClick={() => items && items[0] && playEpisode(items[0], items)}
            >
              <PlayIcon /> Reproduzir tudo
            </button>
          </header>

          {eps.error && !items ? (
            <ErrorState error={eps.error} onRetry={eps.reload} />
          ) : !items ? (
            <RowsSkeleton rows={4} />
          ) : items.length === 0 ? (
            <EmptyState title="Nenhum episódio neste tema">Ainda não há nada publicado aqui.</EmptyState>
          ) : (
            <ul className="ep-list">
              {items.map((ep) => (
                <EpisodeRow key={ep.id} ep={ep} onPlay={(e) => playEpisode(e, items)} />
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
