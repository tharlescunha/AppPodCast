import { memo, useRef, useState } from 'react';
import type { DragEvent, KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { StatusBadge } from '../components/StatusBadge';
import { formatBytes } from '../format';
import { uploadQueue, useUploadItems } from '../upload/instance';
import type { QueueItem } from '../upload/queue';
import { ACCEPTED_EXTENSIONS } from '../upload/uploader';

const ACCEPT = ACCEPTED_EXTENSIONS.map((e) => `.${e}`).join(',');

const percentOf = (i: QueueItem) => (i.size > 0 ? Math.min(100, Math.floor((i.sentBytes / i.size) * 100)) : 0);

function statusText(i: QueueItem): string {
  switch (i.status) {
    case 'waiting':
      return 'Na fila';
    case 'uploading':
      return 'Enviando…';
    case 'done':
      return i.episode?.state === 'processing' ? 'Convertendo no servidor…' : 'Concluído';
    case 'error':
      return 'Erro';
    case 'canceled':
      return 'Cancelado';
  }
}

const Row = memo(function Row({ item }: { item: QueueItem }) {
  const pct = item.status === 'done' ? 100 : percentOf(item);
  const showBar = item.status === 'uploading' || item.status === 'waiting' || item.status === 'done';
  const active = item.status === 'uploading' || item.status === 'waiting';
  return (
    <li className={`upload-item upload-${item.status}`}>
      <div className="upload-main">
        <div className="row upload-head">
          <span className="upload-name truncate" title={item.name}>{item.name}</span>
          <span className="muted small upload-size">{formatBytes(item.size)}</span>
        </div>
        {showBar && (
          <div
            className="progress"
            role="progressbar"
            aria-label={`Envio de ${item.name}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
            aria-valuetext={`${pct}%`}
          >
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
        )}
        <div className="row upload-meta small">
          <span className={item.status === 'error' ? 'upload-err' : 'muted'}>{statusText(item)}</span>
          {item.status === 'uploading' && <span className="muted">{pct}%</span>}
          {item.status === 'done' && item.episode && <StatusBadge state={item.episode.state} />}
        </div>
        {item.status === 'error' && item.error && <p className="error-note wrap">{item.error}</p>}
      </div>
      <div className="actions">
        {item.status === 'done' && item.episode && (
          <Link className="btn btn-sm" to={`/episodes/${item.episode.id}`}>Editar</Link>
        )}
        {item.status === 'error' && item.unconfirmed && (
          <>
            <Link className="btn btn-sm" to="/episodes">Ver episódios</Link>
            <button className="btn btn-sm" onClick={() => uploadQueue.restart(item.id)}>Reenviar mesmo assim</button>
          </>
        )}
        {((item.status === 'error' && !item.unconfirmed) || item.status === 'canceled') && (
          <button className="btn btn-sm" onClick={() => uploadQueue.retry(item.id)}>Tentar de novo</button>
        )}
        {active && (
          <button className="btn btn-sm btn-ghost" onClick={() => uploadQueue.cancel(item.id)}>Cancelar</button>
        )}
        {!active && (
          <button className="btn btn-sm btn-ghost" onClick={() => uploadQueue.remove(item.id)}>Remover</button>
        )}
      </div>
    </li>
  );
});

export function Upload() {
  const items = useUploadItems();
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);

  const take = (list: FileList | null) => {
    if (list && list.length) uploadQueue.add(Array.from(list));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    take(e.dataTransfer.files);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.current?.click();
    }
  };

  const done = items.filter((i) => i.status === 'done').length;
  const failed = items.filter((i) => i.status === 'error').length;
  const finished = items.some((i) => i.status === 'done' || i.status === 'canceled');

  return (
    <>
      <h1 className="page-title">Enviar</h1>
      <div
        className={`dropzone${over ? ' over' : ''}`}
        role="button"
        tabIndex={0}
        aria-label="Escolher arquivos de áudio para enviar"
        onClick={() => input.current?.click()}
        onKeyDown={onKey}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
      >
        <strong>Arraste os áudios até aqui</strong>
        <span className="muted">ou clique para escolher · {ACCEPTED_EXTENSIONS.join(', ')} · até 2 GiB cada</span>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            take(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {items.length > 0 && (
        <section aria-label="Fila de envio">
          <div className="row upload-summary">
            <h2 className="section-title grow" aria-live="polite">
              {done} de {items.length} enviados
              {failed > 0 && <span className="upload-err"> · {failed} com erro</span>}
            </h2>
            {finished && (
              <button className="btn btn-sm" onClick={() => uploadQueue.clearFinished()}>
                Limpar concluídos
              </button>
            )}
          </div>
          <ul className="card upload-list">
            {items.map((i) => (
              <Row key={i.id} item={i} />
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
