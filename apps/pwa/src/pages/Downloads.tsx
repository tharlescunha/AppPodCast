import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { listTopics } from '../api';
import { confirmRedownload, confirmRemove } from '../components/DownloadButton';
import { CoverImage } from '../components/CoverImage';
import { CloseIcon, DownloadIcon, PlayIcon, TrashIcon } from '../components/Icons';
import { ProgressBar } from '../components/ProgressBar';
import { EmptyState } from '../components/States';
import { formatAgo, formatBytes, formatDuration } from '../format';
import { runAutoDownloadNow } from '../offline/autoDownloadApp';
import { reasonLabel } from '../offline/autoDownload';
import { useAutoDownloadPrefs, useAutoDownloadStatus } from '../offline/autoDownloadState';
import { downloadsActions, downloadStateOf, useDownloads, type DownloadsSnapshot } from '../offline/downloadsStore';
import type { DownloadedEpisode } from '../offline/downloads';
import { orderDownloads } from '../offline/order';
import { cachedTopicNames, cacheTopicNames } from '../offline/topicNames';
import { playEpisode } from '../player/playerStore';

function usageLine(snap: DownloadsSnapshot): string {
  const { count, bytes, quota, originUsage } = snap.usage;
  const base = `${count} ${count === 1 ? 'episódio' : 'episódios'} · ${formatBytes(bytes)}`;
  return quota && originUsage !== undefined
    ? `${base} · ${formatBytes(Math.max(0, quota - originUsage))} livres no aparelho`
    : base;
}

/** Estado dos downloads automáticos: última verificação, item atual e o motivo quando pulou. */
function AutoDownloadCard() {
  const prefs = useAutoDownloadPrefs();
  const st = useAutoDownloadStatus();
  const marked = Object.keys(prefs.topics).length;
  const label = reasonLabel(st.reason);
  const limit = prefs.limitGB === null ? 'sem limite' : `${prefs.limitGB} GB`;

  let line: string;
  if (marked === 0) line = 'Desligado. Em um tema, ligue “Manter os novos episódios baixados”.';
  else if (st.running && st.current) line = `Baixando agora: ${st.current.title}`;
  else if (st.running) line = 'Verificando episódios novos…';
  else if (st.lastRunAt === null) line = 'Ligado. Aguardando a primeira verificação.';
  else if (label) line = `Pausado: ${label}`;
  else if (st.downloaded > 0) line = `${st.downloaded} ${st.downloaded === 1 ? 'episódio baixado' : 'episódios baixados'} na última verificação.`;
  else line = 'Tudo em dia.';

  return (
    <section className="auto-card" aria-labelledby="h-auto-card">
      <h2 className="section-title" id="h-auto-card">
        Downloads automáticos
      </h2>
      <p role="status" aria-live="polite" className={label && marked > 0 && !st.running ? 'auto-line warn' : 'auto-line'}>
        {line}
      </p>
      {marked > 0 && st.parked > 0 && (
        <p className="auto-line warn">
          {st.parked} {st.parked === 1 ? 'episódio com erro' : 'episódios com erro'}; tente baixar manualmente.
        </p>
      )}
      {marked > 0 && (
        <p className="muted small">
          {marked} {marked === 1 ? 'tema marcado' : 'temas marcados'}
          {st.lastRunAt !== null && ` · última verificação ${formatAgo(st.lastRunAt, Date.now())}`}
          {st.failed > 0 && ` · ${st.failed} ${st.failed === 1 ? 'falhou' : 'falharam'}`}
          {` · limite de ${limit}`}
        </p>
      )}
      <p className="muted small">
        Só baixa com o app aberto: o iPhone não deixa baixar em segundo plano. Ajuste o limite em{' '}
        <Link to="/ajustes" className="auto-dl-link">
          Ajustes
        </Link>
        .
      </p>
      {marked > 0 && (
        <button type="button" className="btn" disabled={st.running} onClick={runAutoDownloadNow}>
          Verificar agora
        </button>
      )}
    </section>
  );
}

function Row({
  row,
  snap,
  topicName,
  onPlay,
}: {
  row: DownloadedEpisode;
  snap: DownloadsSnapshot;
  topicName?: string;
  onPlay: () => void;
}) {
  const ep = row.episode;
  const { kind, percent, error } = downloadStateOf(snap, ep);
  const busy = kind === 'queued' || kind === 'downloading';
  const missing = kind === 'missing';
  const fresh = snap.fresh[ep.id];

  function redownload() {
    const target = fresh ?? ep;
    if (confirmRedownload(ep.title, target.sizeBytes, 'missing')) void downloadsActions.start(target);
  }
  function update() {
    const target = fresh ?? ep;
    if (confirmRedownload(ep.title, target.sizeBytes, 'stale')) void downloadsActions.start(target);
  }
  function remove() {
    if (confirmRemove(ep.title)) void downloadsActions.remove(ep.id);
  }

  return (
    <li className="ep-row dl-item">
      <div className="ep-main">
        <CoverImage url={ep.coverUrl} name={ep.title} size={56} />
        <span className="ep-text">
          <span className="ep-title clamp-2">{ep.title}</span>
          <span className="ep-meta">
            {topicName && <span className="ep-topic truncate">{topicName}</span>}
            {topicName && <span aria-hidden="true">·</span>}
            <span className="ep-time">{formatBytes(row.bytes)}</span>
            <span aria-hidden="true">·</span>
            <span className="ep-time">{formatDuration(ep.durationSeconds)}</span>
          </span>
          {missing && <span className="dl-note warn">Download removido pelo sistema</span>}
          {kind === 'stale' && <span className="dl-note">Há uma versão nova deste episódio</span>}
          {busy && (
            <>
              <ProgressBar percent={percent} />
              <span className="dl-note">{kind === 'queued' ? 'Na fila…' : `Baixando ${percent}%`}</span>
            </>
          )}
          {error && (
            <span className="dl-note warn" role="alert">
              {error}
            </span>
          )}
        </span>
      </div>
      <div className="dl-actions">
        {busy ? (
          <button
            type="button"
            className="icon-btn"
            aria-label={`Cancelar o download de ${ep.title}`}
            onClick={() => downloadsActions.cancel(ep.id)}
          >
            <CloseIcon />
          </button>
        ) : missing ? (
          <button type="button" className="btn" onClick={redownload}>
            Baixar de novo
          </button>
        ) : (
          <>
            {kind === 'stale' && (
              <button
                type="button"
                className="btn"
                aria-label={`Atualizar o download de ${ep.title}`}
                onClick={update}
              >
                Atualizar
              </button>
            )}
            <button type="button" className="icon-btn play-btn" aria-label={`Reproduzir ${ep.title}`} onClick={onPlay}>
              <PlayIcon />
            </button>
          </>
        )}
        {!busy && (
          <button type="button" className="icon-btn" aria-label={`Remover o download de ${ep.title}`} onClick={remove}>
            <TrashIcon />
          </button>
        )}
      </div>
    </li>
  );
}

/**
 * Episódios baixados. Tudo vem do índice local (IndexedDB) e do Cache Storage: a tela inteira
 * funciona sem rede, inclusive tocar.
 */
export function Downloads() {
  const snap = useDownloads();
  const [names, setNames] = useState<Record<string, string>>(() => cachedTopicNames());

  // ao abrir (com rede): confere com o servidor e atualiza os nomes de tema guardados
  useEffect(() => {
    void downloadsActions.refresh();
    void downloadsActions.reconcileNow();
    listTopics().then(
      (all) => {
        cacheTopicNames(all);
        setNames(Object.fromEntries(all.map((t) => [t.id, t.name])));
      },
      () => undefined,
    );
  }, []);

  const rows = useMemo(() => orderDownloads(snap.items), [snap.items]);
  // o que dá para tocar agora: tudo menos o que o sistema removeu
  const playable = useMemo(
    () => rows.filter((r) => !snap.missing.includes(r.id)).map((r) => r.episode),
    [rows, snap.missing],
  );
  // baixando pela primeira vez (ainda sem linha no índice)
  const incoming = Object.values(snap.active).filter((a) => !snap.byId[a.episode.id]);

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Downloads</h1>
        {snap.supported && snap.ready && (
          <p className="muted small" aria-live="polite">
            {usageLine(snap)}
          </p>
        )}
      </header>

      {snap.supported && snap.ready && <AutoDownloadCard />}

      {snap.listUnconfirmed && (
        <p className="dl-note warn" role="status">
          Não foi possível confirmar a lista de episódios; seus downloads foram mantidos.
        </p>
      )}

      {!snap.supported ? (
        <EmptyState title="Downloads indisponíveis">
          Este navegador não permite guardar episódios para ouvir offline. Abra o app instalado pelo endereço seguro (https).
        </EmptyState>
      ) : !snap.ready ? (
        <p className="muted" aria-busy="true">
          Carregando…
        </p>
      ) : rows.length === 0 && incoming.length === 0 ? (
        <EmptyState
          title="Nenhum episódio baixado"
          action={
            <Link to="/biblioteca" className="btn">
              <DownloadIcon /> Escolher episódios
            </Link>
          }
        >
          Baixe episódios com o Wi-Fi ligado para ouvir sem internet, no carro ou no trânsito. Toque no ícone de download ao lado de cada episódio.
        </EmptyState>
      ) : (
        <>
          {incoming.length > 0 && (
            <section aria-labelledby="h-dl-active">
              <h2 className="section-title" id="h-dl-active">Baixando</h2>
              <ul className="ep-list">
                {incoming.map((a) => {
                  const st = downloadStateOf(snap, a.episode);
                  return (
                    <li key={a.episode.id} className="ep-row dl-item">
                      <div className="ep-main">
                        <CoverImage url={a.episode.coverUrl} name={a.episode.title} size={56} />
                        <span className="ep-text">
                          <span className="ep-title clamp-2">{a.episode.title}</span>
                          <ProgressBar percent={st.percent} />
                          <span className="dl-note">
                            {st.kind === 'queued' ? 'Na fila…' : `Baixando ${st.percent}%`} · {formatBytes(a.received)} de{' '}
                            {formatBytes(a.total)}
                          </span>
                        </span>
                      </div>
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={`Cancelar o download de ${a.episode.title}`}
                        onClick={() => downloadsActions.cancel(a.episode.id)}
                      >
                        <CloseIcon />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {rows.length > 0 && (
            <section aria-labelledby="h-dl-list">
              <h2 className="section-title" id="h-dl-list">Prontos para ouvir offline</h2>
              <ul className="ep-list">
                {rows.map((r) => (
                  <Row
                    key={r.id}
                    row={r}
                    snap={snap}
                    topicName={r.episode.topicId ? names[r.episode.topicId] : undefined}
                    onPlay={() => playEpisode(r.episode, playable)}
                  />
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
