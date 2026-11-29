import type { EpisodeDTO } from '@appodcast/shared';
import { Link } from 'react-router-dom';
import { getListening, home } from '../api';
import { RefreshButton } from '../components/RefreshButton';
import { CoverImage } from '../components/CoverImage';
import { EpisodeRow, statusLabel } from '../components/EpisodeRow';
import { ProgressBar } from '../components/ProgressBar';
import { CardsSkeleton, EmptyState, ErrorState, RowsSkeleton } from '../components/States';
import { TopicCard } from '../components/TopicCard';
import { useLoad } from '../hooks';
import { mergeFavorites } from '../lib/favorites';
import { settledLoad, useFavoriteSnapshot } from '../lib/favoritesApp';
import { progressPercent } from '../format';
import { formatListened, streakText, weekSummary } from '../lib/stats';
import { ChevronIcon } from '../components/Icons';
import { noTopicCard, showNoTopic } from '../noTopic';
import { playEpisode } from '../player/playerStore';

function greeting(d = new Date()): string {
  const h = d.getHours();
  if (h < 5) return 'Boa madrugada';
  if (h < 12) return 'Bom dia';
  if (h < 18) return 'Boa tarde';
  return 'Boa noite';
}

/** Cartão pequeno que leva a "Sua escuta"; some em silêncio se a busca falhar (sem rede). */
function ListeningCard() {
  const { data } = useLoad(() => getListening(14).catch(() => null), []);
  if (!data) return null;
  const week = weekSummary(data.days).thisWeek;
  const text = week > 0 || data.streakDays > 0 ? `Esta semana: ${formatListened(week)}` : 'Ainda não há escuta registrada';
  return (
    <Link to="/escuta" className="stats-card">
      <span>
        <strong>Sua escuta</strong>
        <span className="muted small">{data.streakDays > 0 ? `${text} · ${streakText(data.streakDays)}` : text}</span>
      </span>
      <ChevronIcon />
    </Link>
  );
}

function ContinueCard({ ep, list }: { ep: EpisodeDTO; list: EpisodeDTO[] }) {
  const pct = ep.progress ? progressPercent(ep.progress.positionSeconds, ep.durationSeconds) : 0;
  return (
    <li className="cont-card">
      <Link to={`/episodio/${ep.id}`} className="cont-link">
        <CoverImage url={ep.coverUrl} name={ep.title} className="cont-cover" />
        <span className="cont-title clamp-2">{ep.title}</span>
        <span className="muted small truncate">{statusLabel(ep)}</span>
        <ProgressBar percent={pct} />
      </Link>
      <button
        type="button"
        className="cont-play"
        aria-label={`Continuar ${ep.title}`}
        onClick={() => playEpisode(ep, list)}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true">
          <path d="M8 5.2v13.6a.6.6 0 0 0 .92.5l10.6-6.8a.6.6 0 0 0 0-1L8.92 4.7a.6.6 0 0 0-.92.5z" />
        </svg>
      </button>
    </li>
  );
}

export function Home() {
  const { data, error, loading, reload } = useLoad(() => settledLoad(home), []);
  const { overrides } = useFavoriteSnapshot();
  // "Ouvir depois": os favoritos do servidor mais o que foi favoritado agora nas outras seções
  const favorites = data
    ? mergeFavorites(data.favorites ?? [], [data.continueListening, data.newest], overrides)
    : [];
  const topicNames = new Map((data?.topics ?? []).map((t) => [t.id, t.name]));
  // tema sem episódios publicados não tem o que ouvir: não aparece na grade
  const topics = (data?.topics ?? []).filter((t) => t.episodeCount > 0);
  const orphans = data?.noTopicCount ?? 0;
  const empty =
    data &&
    !data.continueListening.length &&
    !data.newest.length &&
    !favorites.length &&
    !topics.length && !showNoTopic(orphans);

  return (
    <div className="page">
      <header className="page-head page-head-row">
        <div>
          <p className="muted">{greeting()}</p>
          <h1 className="page-title">O que vamos ouvir?</h1>
        </div>
        <RefreshButton load={{ loading, error, reload }} />
      </header>

      {error && !data ? (
        <ErrorState error={error} onRetry={reload} />
      ) : loading && !data ? (
        <>
          <RowsSkeleton rows={3} />
          <CardsSkeleton />
        </>
      ) : empty ? (
        <EmptyState title="Nada para ouvir ainda">
          Quando você publicar episódios no painel, eles aparecem aqui.
        </EmptyState>
      ) : (
        data && (
          <>
            <ListeningCard />
            {data.continueListening.length > 0 && (
              <section aria-labelledby="h-cont">
                <h2 className="section-title" id="h-cont">Continuar ouvindo</h2>
                <ul className="h-scroll">
                  {data.continueListening.map((ep) => (
                    <ContinueCard key={ep.id} ep={ep} list={data.continueListening} />
                  ))}
                </ul>
              </section>
            )}
            {favorites.length > 0 && (
              <section aria-labelledby="h-fav">
                <h2 className="section-title" id="h-fav">Ouvir depois</h2>
                <ul className="ep-list">
                  {favorites.map((ep) => (
                    <EpisodeRow
                      key={ep.id}
                      ep={ep}
                      topicName={ep.topicId ? topicNames.get(ep.topicId) : undefined}
                      onPlay={(e) => playEpisode(e, favorites)}
                    />
                  ))}
                </ul>
              </section>
            )}
            {data.newest.length > 0 && (
              <section aria-labelledby="h-new">
                <h2 className="section-title" id="h-new">Novos</h2>
                <ul className="ep-list">
                  {data.newest.map((ep) => (
                    <EpisodeRow
                      key={ep.id}
                      ep={ep}
                      topicName={ep.topicId ? topicNames.get(ep.topicId) : undefined}
                      onPlay={(e) => playEpisode(e, data.newest)}
                    />
                  ))}
                </ul>
              </section>
            )}
            {(topics.length > 0 || showNoTopic(orphans)) && (
              <section aria-labelledby="h-topics">
                <h2 className="section-title" id="h-topics">Temas</h2>
                <div className="topic-grid">
                  {topics.map((t) => (
                    <TopicCard key={t.id} topic={t} />
                  ))}
                  {showNoTopic(orphans) && <TopicCard topic={noTopicCard(orphans)} />}
                </div>
              </section>
            )}
          </>
        )
      )}
    </div>
  );
}
