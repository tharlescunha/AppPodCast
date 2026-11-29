import { useState } from 'react';
import { useParams } from 'react-router-dom';
import { listEpisodes, listTopics } from '../api';
import { NO_TOPIC_DESCRIPTION, NO_TOPIC_NAME, NO_TOPIC_SLUG, apiTopicParam } from '../noTopic';
import { RefreshButton } from '../components/RefreshButton';
import { AutoDownloadToggle } from '../components/AutoDownloadToggle';
import { CoverImage } from '../components/CoverImage';
import { EpisodeRow } from '../components/EpisodeRow';
import { DownloadIcon, MoreIcon, PlayIcon } from '../components/Icons';
import { EmptyState, ErrorState, RowsSkeleton } from '../components/States';
import { TopBar } from '../components/TopBar';
import { TopicActionsSheet } from '../components/TopicActionsSheet';
import { formatBytes, formatDuration } from '../format';
import { useLoad } from '../hooks';
import { settledLoad } from '../lib/favoritesApp';
import { downloadsActions, downloadStateOf, useDownloads } from '../offline/downloadsStore';
import { confirmText, needsOfflineNote, progressText, shouldAnnounce, summaryText } from '../lib/bulkText';
import { getPlayerState, playEpisode } from '../player/playerStore';
import { pendingTargets, type BulkAction } from '../sync/bulk';
import { useBulkMark } from '../sync/useBulkMark';
import { useLocalProgress } from '../sync/useLocalProgress';

export function Topic() {
  const { id = '' } = useParams();
  const topics = useLoad(listTopics, []);
  // a API devolve os episódios do tema já na ordem do tema (order)
  const eps = useLoad(() => settledLoad(() => listEpisodes({ topicId: apiTopicParam(id) })), [id]);
  const noTopic = id === NO_TOPIC_SLUG;

  const dl = useDownloads();
  const topic = noTopic
    ? { name: NO_TOPIC_NAME, description: NO_TOPIC_DESCRIPTION, coverUrl: null }
    : topics.data?.find((t) => t.id === id);
  // a API já devolve a lista PUBLICADA inteira do tema (sem paginação): serve para o lote
  const items = eps.data;
  // estado local (inclusive marcações offline pendentes) por cima do servidor, só para as linhas
  const { view, refresh } = useLocalProgress(items);
  const rows = view ?? items;
  const [menuOpen, setMenuOpen] = useState(false);
  const bulk = useBulkMark(id, refresh, eps.reload);
  const running = bulk.state.phase === 'running';
  const menuDisabled = !rows || rows.length === 0 || running || bulk.blocked;
  // "Atualizar" recarrega o tema e a lista; sem rede os dados antigos continuam na tela
  const refreshLoad = {
    loading: eps.loading || topics.loading,
    error: eps.error ?? topics.error,
    reload: () => {
      eps.reload();
      topics.reload();
    },
  };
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
  function markAll(action: BulkAction) {
    setMenuOpen(false);
    // o episódio que está tocando não entra (o player regrava a posição dele a cada instante)
    const playingId = getPlayerState().current?.id;
    const all = pendingTargets(rows ?? [], action);
    const targets = all.filter((t) => t.id !== playingId);
    const keptCurrent = targets.length !== all.length;
    if (targets.length === 0) return;
    // sem rede, ou lista antiga na tela: avisa que sincroniza depois e que episódio novo não entra
    const offline = needsOfflineNote({ online: navigator.onLine !== false, stale: !!eps.error && !!eps.data });
    if (window.confirm(confirmText(targets.length, action, { keptCurrent, offline }))) {
      bulk.start(targets, action, offline);
    }
  }
  function cancelAll() {
    (items ?? []).forEach((e) => downloadsActions.cancel(e.id));
  }

  return (
    <div className="page page-sub">
      <TopBar
        actions={
          <>
          <RefreshButton load={refreshLoad} />
          <button
            type="button"
            className="icon-btn"
            aria-label="Mais ações"
            aria-haspopup="dialog"
            aria-disabled={menuDisabled}
            aria-describedby={bulk.blocked || running ? 'bulk-busy-note' : undefined}
            onClick={() => {
              if (!menuDisabled) setMenuOpen(true);
            }}
          >
            <MoreIcon />
          </button>
          {(bulk.blocked || running) && (
            <span id="bulk-busy-note" className="sr-only">
              Há uma marcação em andamento neste tema.
            </span>
          )}
          </>
        }
      />
      {notFound ? (
        <EmptyState title="Tema não encontrado">Ele pode ter sido removido.</EmptyState>
      ) : !noTopic && topics.error && !topics.data ? (
        <ErrorState error={topics.error} onRetry={topics.reload} />
      ) : (
        <>
          {bulk.state.phase !== 'idle' && <BulkPanel bulk={bulk} />}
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
              {(rows ?? items).map((ep) => (
                <EpisodeRow key={ep.id} ep={ep} onPlay={(e) => playEpisode(e, rows ?? items)} />
              ))}
            </ul>
          )}
        </>
      )}
      {menuOpen && rows && (
        <TopicActionsSheet
          heardPending={pendingTargets(rows, 'heard').filter((t) => t.id !== getPlayerState().current?.id).length}
          unheardPending={pendingTargets(rows, 'unheard').filter((t) => t.id !== getPlayerState().current?.id).length}
          onPick={markAll}
          onClose={() => setMenuOpen(false)}
        />
      )}
    </div>
  );
}

function BulkPanel({ bulk }: { bulk: ReturnType<typeof useBulkMark> }) {
  const st = bulk.state;
  if (st.phase === 'idle') return null;
  if (st.phase === 'running') {
    const { processed, total } = st.progress;
    const label = st.action === 'heard' ? 'Marcando como ouvidos' : 'Marcando como não ouvidos';
    return (
      <div className="bulk-panel" aria-busy="true">
        <p className="bulk-line">
          <span>{st.cancelling ? 'Cancelando...' : label}</span>
          <b className="bulk-count">{progressText(processed, total)}</b>
        </p>
        <div
          className="progress"
          role="progressbar"
          aria-label="Progresso da marcação"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={processed}
        >
          <span style={{ width: `${(processed / total) * 100}%` }} />
        </div>
        {/* anuncia a cada 10 episódios e no fim, nunca a cada um */}
        <p className="sr-only" aria-live="polite">
          {processed > 0 && shouldAnnounce(processed, total) ? progressText(processed, total) : ''}
        </p>
        <button type="button" className="btn" disabled={st.cancelling} onClick={bulk.cancel}>
          Cancelar
        </button>
      </div>
    );
  }
  return (
    <div className="bulk-panel">
      <p className={st.result.failed.length > 0 ? 'bulk-line form-error' : 'bulk-line'} role="status">
        {summaryText(st.result)}
      </p>
      <button type="button" className="btn" onClick={bulk.dismiss}>
        Fechar
      </button>
    </div>
  );
}
