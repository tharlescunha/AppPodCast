import type { EpisodeDTO } from '@appodcast/shared';
import { useEffect, useRef, useState } from 'react';
import { getEpisode } from '../api';
import { AUDIO_ACCEPT, canReplaceAudio, describeReplaceError, fileProblem } from '../replaceAudio';
import { formatBytes } from '../format';
import { isAbortError, uploadFile } from '../upload/uploader';
import { ConfirmDialog } from './ConfirmDialog';

/**
 * Botão "Trocar áudio…" da edição do episódio: diálogo com o efeito da troca, opção de zerar o
 * progresso, seletor de um arquivo, barra de progresso e cancelamento. O envio usa `uploadFile`
 * (partes retentáveis) e não passa pela fila global; sair da página ou fechar a aba durante o
 * envio cancela e avisa.
 */
export function ReplaceAudio({
  episode,
  disabled,
  onReplaced,
}: {
  episode: EpisodeDTO;
  disabled?: boolean;
  /** Episódio já recarregado do servidor; `done` é false quando a troca ficou sem confirmação. */
  onReplaced(episode: EpisodeDTO, done: boolean): void;
}) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reset, setReset] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [pct, setPct] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // sair da página no meio do envio cancela o upload (e libera o espaço no servidor)
  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => {
    if (!uploading) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [uploading]);

  const blocked = disabled || !canReplaceAudio(episode.state);

  function close() {
    setOpen(false);
    setFile(null);
    setProblem(null);
    setReset(false);
    setPct(0);
    setError(null);
  }

  function choose(f: File | undefined) {
    setError(null);
    if (!f) {
      setFile(null);
      setProblem(null);
      return;
    }
    const p = fileProblem(f);
    setProblem(p);
    setFile(p ? null : f);
  }

  async function start() {
    if (!file || uploading) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setUploading(true);
    setError(null);
    setPct(0);
    try {
      const done = await uploadFile(
        file,
        { fetch: (...args) => fetch(...args) },
        {
          signal: ctrl.signal,
          replace: { episodeId: episode.id, resetProgress: reset },
          onProgress: (sent, total) => setPct(total > 0 ? Math.min(100, Math.floor((sent / total) * 100)) : 0),
        },
      );
      const fresh = await getEpisode(episode.id).catch(() => done);
      close();
      onReplaced(fresh, true);
    } catch (e) {
      if (isAbortError(e)) {
        setError('Envio cancelado. O episódio não foi alterado.');
      } else {
        const failure = describeReplaceError(e);
        setError(failure.text);
        if (failure.unconfirmed) {
          // pode ter dado certo: mostra o que o servidor tem agora
          const fresh = await getEpisode(episode.id).catch(() => null);
          if (fresh) onReplaced(fresh, false);
        }
      }
    } finally {
      abortRef.current = null;
      setUploading(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn"
        disabled={blocked}
        title={blocked ? 'Disponível quando o episódio não estiver em conversão' : undefined}
        onClick={() => setOpen(true)}
      >
        Trocar áudio…
      </button>
      {open && (
        <ConfirmDialog
          title="Trocar o áudio deste episódio?"
          confirmLabel="Trocar áudio"
          busyLabel="Enviando…"
          confirmClass="btn btn-primary"
          confirmDisabled={!file || uploading}
          onConfirm={() => void start()}
          onCancel={() => (uploading ? abortRef.current?.abort() : close())}
        >
          <div className="replace-body">
            <p className="wrap">
              O áudio de <strong>{episode.title}</strong> será substituído pelo arquivo que você escolher.
            </p>
            <ul>
              <li>Título, descrição, notas, tema e capa continuam como estão.</li>
              <li>O áudio antigo é apagado e não dá para desfazer.</li>
              <li>
                Os celulares com este episódio baixado vão mostrar &quot;Atualizar&quot; para baixar a nova
                versão.
              </li>
              <li>Arquivos WAV e FLAC passam por conversão e o episódio fica indisponível até ela terminar.</li>
            </ul>
            <label className="replace-check">
              <input
                type="checkbox"
                checked={reset}
                disabled={uploading}
                onChange={(e) => setReset(e.target.checked)}
              />
              <span>Zerar o progresso de escuta</span>
            </label>
            <label className="replace-file">
              <span>Novo arquivo de áudio</span>
              <input
                type="file"
                accept={AUDIO_ACCEPT}
                disabled={uploading}
                aria-describedby={problem ? 'replace-problem' : undefined}
                onChange={(e) => choose(e.target.files?.[0])}
              />
            </label>
            {file && (
              <p className="small wrap">
                {file.name} · {formatBytes(file.size)}
              </p>
            )}
            {problem && (
              <p id="replace-problem" className="form-error" role="alert">
                {problem}
              </p>
            )}
            {uploading && (
              <div
                className="progress"
                role="progressbar"
                aria-label="Envio do novo áudio"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                aria-valuetext={`${pct}%`}
              >
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
            )}
            {uploading && <p className="muted small">Enviando… {pct}%. Cancelar interrompe o envio.</p>}
            {error && (
              <p className="form-error wrap" role="alert">
                {error}
              </p>
            )}
          </div>
        </ConfirmDialog>
      )}
    </>
  );
}
