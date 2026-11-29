import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { EpisodeDTO } from '@appodcast/shared';
import { ApiError, getEpisode, listEpisodes, listTopics } from '../api';
import { CoverImage } from '../components/CoverImage';
import { DownloadButton } from '../components/DownloadButton';
import { FavoriteButton } from '../components/FavoriteButton';
import { statusLabel } from '../components/EpisodeRow';
import { CheckIcon, ChevronIcon, PlayIcon } from '../components/Icons';
import { ProgressBar } from '../components/ProgressBar';
import { Markdown } from '../components/Markdown';
import { ErrorState } from '../components/States';
import { TopBar } from '../components/TopBar';
import { formatDuration, progressPercent } from '../format';
import { useLoad } from '../hooks';
import { settledLoad } from '../lib/favoritesApp';
import { downloadsEngine } from '../offline/downloadsStore';
import { getPlayerState, playEpisode, setPlayerList } from '../player/playerStore';
import { progressSync } from '../sync/instance';

const STATUS_TEXT = { unheard: 'Não ouvido', inprogress: 'Em andamento', heard: 'Ouvido' } as const;

/** Sem rede, um episódio baixado abre pelo DTO guardado no índice de downloads (descrição e roteiro incluídos). */
async function loadEpisode(id: string): Promise<EpisodeDTO> {
  try {
    return await getEpisode(id);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    try {
      const row = (await downloadsEngine().list()).find((r) => r.episode.id === id);
      if (row) return row.episode;
    } catch {
      /* índice indisponível: mostra o erro original */
    }
    throw err;
  }
}

export function Episode() {
  const { id = '' } = useParams();
  const ep = useLoad(() => settledLoad(() => loadEpisode(id)), [id]);
  const topics = useLoad(listTopics, []);
  const [busy, setBusy] = useState(false);
  // Estado otimista da ação "ouvido/não ouvido" (vale offline: a fila do sync reenvia depois).
  const [override, setOverride] = useState<'heard' | 'unheard' | null>(null);

  const e = ep.data;
  const status = e ? (override ?? e.listenStatus) : undefined;

  useEffect(() => setOverride(null), [id]);
  // O servidor já confirmou o mesmo estado: a tela volta a seguir os dados dele.
  useEffect(() => {
    if (override && ep.data?.listenStatus === override) setOverride(null);
  }, [ep.data, override]);
  const topic = e?.topicId ? topics.data?.find((t) => t.id === e.topicId) : undefined;

  async function toggleHeard() {
    if (!e || busy) return;
    setBusy(true);
    const wasHeard = status === 'heard';
    // Passa pelo sync (grava local na hora, fila durável, reenvio): nunca lança.
    if (wasHeard) await progressSync.markUnheard(e.id);
    else await progressSync.markCompleted(e.id, e.durationSeconds);
    setOverride(wasHeard ? 'unheard' : 'heard');
    setBusy(false);
    ep.reload();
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
            <p className={status === 'heard' ? 'status-pill ok' : 'status-pill'}>
              {status === 'heard' && <CheckIcon />}
              {STATUS_TEXT[status ?? e.listenStatus]}
              {status === 'inprogress' && statusLabel(e) ? ` · ${statusLabel(e)}` : ''}
            </p>
            {status === 'inprogress' && <ProgressBar percent={pct} />}
            <button type="button" className="btn btn-primary btn-lg" onClick={play}>
              <PlayIcon /> {status === 'inprogress' ? 'Continuar' : 'Reproduzir'}
            </button>
            <FavoriteButton ep={e} variant="full" />
            <DownloadButton ep={e} variant="full" />
            <button type="button" className="btn btn-lg" onClick={toggleHeard} disabled={busy}>
              {status === 'heard' ? 'Marcar como não ouvido' : 'Marcar como ouvido'}
            </button>
          </header>

          {e.description && (
            <section>
              <h2 className="section-title">Sobre</h2>
              <Markdown source={e.description} className="prose wrap" />
            </section>
          )}
          {e.notes && (
            <section>
              <details className="notes">
                <summary>Roteiro e notas</summary>
                <Markdown source={e.notes} className="prose wrap" />
              </details>
            </section>
          )}
        </>
      )}
    </div>
  );
}
