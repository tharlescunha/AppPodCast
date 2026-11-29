import { useParams } from 'react-router-dom';
import { listEpisodes, listTopics } from '../api';
import { NO_TOPIC_DESCRIPTION, NO_TOPIC_NAME, NO_TOPIC_SLUG, apiTopicParam } from '../noTopic';
import { AutoDownloadToggle } from '../components/AutoDownloadToggle';
import { CoverImage } from '../components/CoverImage';
import { EpisodeRow } from '../components/EpisodeRow';
import { DownloadIcon, PlayIcon } from '../components/Icons';
import { EmptyState, ErrorState, RowsSkeleton } from '../components/States';
import { TopBar } from '../components/TopBar';
import { formatBytes, formatDuration } from '../format';
import { useLoad } from '../hooks';
import { downloadsActions, downloadStateOf, useDownloads } from '../offline/downloadsStore';
import { playEpisode } from '../player/playerStore';

export function Topic() {
  const { id = '' } = useParams();
  const topics = useLoad(listTopics, []);
  // a API devolve os episódios do tema já na ordem do tema (order)
  const eps = useLoad(() => listEpisodes({ topicId: apiTopicParam(id) }), [id]);
  const noTopic = id === NO_TOPIC_SLUG;

  const dl = useDownloads();
  const topic = noTopic
    ? { name: NO_TOPIC_NAME, description: NO_TOPIC_DESCRIPTION, coverUrl: null }
    : topics.data?.find((t) => t.id === id);
  const items = eps.data;
  const notFound = !noTopic && topics.data && !topic;
  const total = items?.reduce((s, e) => s + (e.durationSeconds ?? 0), 0) ?? 0;

  // "Baixar tema inteiro": só o que ainda não está baixado (na versão atual) entra na fila
  const kinds = (items ?? []).map((e) => downloadStateOf(dl, e).kind);
  const doneCount = kinds.filter((k) => k === 'done').length;
  const activeCount = kinds.filter((k) => k === 'queued' || k === 'downloading').length;
  const failed = (items ?? []).some((e) => dl.errors[e.id]);
  const pending = (items ?? []).filter((_, i) => kinds[i] === 'none' || kinds[i] === 'stale' || kinds[i] === 'missing');
  const pendingBytes = pending.reduce((s, e) => s + e.sizeBytes, 0);

  function downloadAll() {
    if (!items || pending.length === 0) return;
    const ok = window.confirm(
      `Baixar ${pending.length} ${pending.length === 1 ? 'episódio' : 'episódios'} (${formatBytes(pendingBytes)})? Se você não estiver no Wi-Fi, isso usa seus dados móveis.`,
    );
    if (ok) void downloadsActions.startMany(items);
  }
  function cancelAll() {
    (items ?? []).forEach((e) => downloadsActions.cancel(e.id));
  }

  return (
    <div className="page page-sub">
      <TopBar />
      {notFound ? (
        <EmptyState title="Tema não encontrado">Ele pode ter sido removido.</EmptyState>
      ) : !noTopic && topics.error && !topics.data ? (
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
            {dl.supported && items && items.length > 0 && (
              <div className="dl-full">
                {activeCount > 0 ? (
                  <button type="button" className="btn btn-lg" onClick={cancelAll}>
                    Baixando {doneCount} de {items.length} · Cancelar
                  </button>
                ) : pending.length === 0 ? (
                  <p className="status-pill ok" role="status">
                    Tema baixado · {doneCount} de {items.length}
                  </p>
                ) : (
                  <button type="button" className="btn btn-lg" onClick={downloadAll}>
                    <DownloadIcon /> Baixar tema inteiro
                    {doneCount > 0 ? ` · ${doneCount} de ${items.length} já baixados` : ` · ${formatBytes(pendingBytes)}`}
                  </button>
                )}
                {failed && activeCount === 0 && (
                  <p className="form-error" role="alert">
                    Alguns downloads falharam. Toque de novo para tentar os que faltam.
                  </p>
                )}
              </div>
            )}
            {dl.supported && topic && (
              <AutoDownloadToggle topicId={id} episodes={items} downloadedCount={doneCount} />
            )}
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
