import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { getEpisode, listEpisodes, listTopics, markHeard, markUnheard } from '../api';
import { CoverImage } from '../components/CoverImage';
import { DownloadButton } from '../components/DownloadButton';
import { statusLabel } from '../components/EpisodeRow';
import { CheckIcon, ChevronIcon, PlayIcon } from '../components/Icons';
import { ProgressBar } from '../components/ProgressBar';
import { ErrorState } from '../components/States';
import { TopBar } from '../components/TopBar';
import { formatDuration, progressPercent } from '../format';
import { useLoad } from '../hooks';
import { getPlayerState, playEpisode, setPlayerList } from '../player/playerStore';

const STATUS_TEXT = { unheard: 'Não ouvido', inprogress: 'Em andamento', heard: 'Ouvido' } as const;

export function Episode() {
  const { id = '' } = useParams();
  const ep = useLoad(() => getEpisode(id), [id]);
  const topics = useLoad(listTopics, []);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState(false);

  const e = ep.data;
  const topic = e?.topicId ? topics.data?.find((t) => t.id === e.topicId) : undefined;

  async function toggleHeard() {
    if (!e || busy) return;
    setBusy(true);
    setActionError(false);
    try {
      await (e.listenStatus === 'heard' ? markUnheard(e.id) : markHeard(e.id));
      ep.reload();
    } catch {
      setActionError(true);
    } finally {
      setBusy(false);
    }
  }

  function play() {
    if (!e) return;
    // Síncrono dentro do clique (o iOS exige o gesto do usuário para iniciar o áudio).
    playEpisode(e, [e]);
    // Depois, sem bloquear: troca a lista pelo tema do episódio (na ordem do tema).
    if (e.topicId) {
      listEpisodes({ topicId: e.topicId }).then(
        (siblings) => {
          if (siblings.some((s) => s.id === e.id) && getPlayerState().current?.id === e.id) {
            setPlayerList(siblings);
          }
        },
        () => undefined, // continua tocando só este episódio
      );
    }
  }

  if (ep.error && !e) {
    return (
      <div className="page page-sub">
        <TopBar />
        <ErrorState error={ep.error} onRetry={ep.reload} />
      </div>
    );
  }

  const pct = e?.progress ? progressPercent(e.progress.positionSeconds, e.durationSeconds) : 0;

  return (
    <div className="page page-sub">
      <TopBar />
      {!e ? (
        <div className="hero" aria-busy="true" aria-label="Carregando">
          <span className="skeleton hero-cover" />
          <span className="skeleton" style={{ height: 26, width: '80%' }} />
          <span className="skeleton" style={{ height: 14, width: '40%' }} />
        </div>
      ) : (
        <>
          <header className="hero">
            <CoverImage url={e.coverUrl} name={e.title} className="hero-cover" hint={240} />
            <h1 className="page-title wrap">{e.title}</h1>
            <p className="muted small meta-line">
              {topic && (
                <>
                  <Link to={`/tema/${topic.id}`} className="topic-link">
                    {topic.name}
                    <ChevronIcon />
                  </Link>
                  <span aria-hidden="true">·</span>
                </>
              )}
              <span>{formatDuration(e.durationSeconds)}</span>
            </p>
            <p className={e.listenStatus === 'heard' ? 'status-pill ok' : 'status-pill'}>
              {e.listenStatus === 'heard' && <CheckIcon />}
              {STATUS_TEXT[e.listenStatus]}
              {e.listenStatus === 'inprogress' && statusLabel(e) ? ` · ${statusLabel(e)}` : ''}
            </p>
            {e.listenStatus === 'inprogress' && <ProgressBar percent={pct} />}
            <button type="button" className="btn btn-primary btn-lg" onClick={play}>
              <PlayIcon /> {e.listenStatus === 'inprogress' ? 'Continuar' : 'Reproduzir'}
            </button>
            <DownloadButton ep={e} variant="full" />
            <button type="button" className="btn btn-lg" onClick={toggleHeard} disabled={busy}>
              {e.listenStatus === 'heard' ? 'Marcar como não ouvido' : 'Marcar como ouvido'}
            </button>
            {actionError && (
              <p className="form-error" role="alert">
                Não foi possível atualizar. Tente de novo.
              </p>
            )}
          </header>

          {e.description && (
            <section>
              <h2 className="section-title">Sobre</h2>
              <p className="prose wrap">{e.description}</p>
            </section>
          )}
          {e.notes && (
            <section>
              <details className="notes">
                <summary>Roteiro e notas</summary>
                <p className="prose wrap">{e.notes}</p>
              </details>
            </section>
          )}
        </>
      )}
    </div>
  );
}
