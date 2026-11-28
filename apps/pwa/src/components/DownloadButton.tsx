import type { EpisodeDTO } from '@appodcast/shared';
import { downloadsActions, downloadStateOf, useDownloads } from '../offline/downloadsStore';
import { formatBytes } from '../format';
import { CheckIcon, CloseIcon, DownloadIcon } from './Icons';

/** Pergunta antes de apagar (o arquivo some do aparelho; baixar de novo gasta dados). */
export function confirmRemove(title: string): boolean {
  return window.confirm(`Remover o download de “${title}”? Para ouvir sem internet, será preciso baixar de novo.`);
}

/** Pergunta antes de baixar de novo / atualizar: gasta dados se não estiver no Wi-Fi. */
export function confirmRedownload(title: string, bytes: number, kind: 'stale' | 'missing'): boolean {
  const what = kind === 'stale' ? 'Atualizar o download de' : 'Baixar de novo';
  return window.confirm(
    `${what} “${title}” (${formatBytes(bytes)})? Se você não estiver no Wi-Fi, isso usa seus dados móveis.`,
  );
}

/**
 * Botão de download de um episódio, com os estados Baixar / Baixando 43% / Baixado + remover /
 * Atualizar. `icon` (44px) vai nas linhas de lista; `full` na tela do episódio.
 */
export function DownloadButton({ ep, variant }: { ep: EpisodeDTO; variant: 'icon' | 'full' }) {
  const snap = useDownloads();
  if (!snap.supported) return null;
  const { kind, percent, error } = downloadStateOf(snap, ep);
  const busy = kind === 'queued' || kind === 'downloading';

  const start = () => {
    if ((kind === 'stale' || kind === 'missing') && !confirmRedownload(ep.title, ep.sizeBytes, kind)) return;
    void downloadsActions.start(ep);
  };
  const cancel = () => downloadsActions.cancel(ep.id);
  const remove = () => {
    if (confirmRemove(ep.title)) void downloadsActions.remove(ep.id);
  };

  if (variant === 'icon') {
    if (busy) {
      return (
        <button
          type="button"
          className="icon-btn dl-btn"
          aria-label={`Baixando ${ep.title}: ${percent}%. Toque para cancelar`}
          onClick={cancel}
        >
          <span className="dl-ring" style={{ ['--pct' as string]: percent }}>
            <CloseIcon />
          </span>
        </button>
      );
    }
    if (kind === 'done') {
      return (
        <button
          type="button"
          className="icon-btn dl-btn done"
          aria-label={`Baixado: ${ep.title}. Toque para remover`}
          onClick={remove}
        >
          <CheckIcon />
        </button>
      );
    }
    const label =
      kind === 'stale'
        ? `Atualizar o download de ${ep.title}`
        : kind === 'missing'
          ? `Baixar de novo ${ep.title}`
          : error
            ? `Falhou. Tentar baixar ${ep.title} de novo`
            : `Baixar ${ep.title}`;
    return (
      <button
        type="button"
        className={error ? 'icon-btn dl-btn failed' : kind === 'stale' ? 'icon-btn dl-btn stale' : 'icon-btn dl-btn'}
        aria-label={label}
        onClick={start}
      >
        <DownloadIcon />
      </button>
    );
  }

  return (
    <div className="dl-full">
      {busy ? (
        <div className="dl-row">
          <button type="button" className="btn btn-lg" onClick={cancel} aria-label={`Baixando ${percent}%. Toque para cancelar`}>
            <CloseIcon /> {kind === 'queued' ? 'Na fila…' : `Baixando ${percent}%`}
          </button>
        </div>
      ) : kind === 'done' ? (
        <div className="dl-row">
          <span className="status-pill ok" role="status">
            <CheckIcon /> Baixado · {formatBytes(snap.byId[ep.id]?.bytes ?? ep.sizeBytes)}
          </span>
          <button type="button" className="btn" onClick={remove}>
            Remover download
          </button>
        </div>
      ) : (
        <button type="button" className="btn btn-lg" onClick={start}>
          <DownloadIcon />{' '}
          {kind === 'stale'
            ? 'Atualizar download'
            : kind === 'missing'
              ? 'Baixar de novo'
              : `Baixar para ouvir offline · ${formatBytes(ep.sizeBytes)}`}
        </button>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
