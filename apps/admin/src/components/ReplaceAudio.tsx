import type { EpisodeDTO } from '@appodcast/shared';
import { useEffect, useRef, useState } from 'react';
import { getEpisode } from '../api';
import {
  abortedWhileCompleting,
  AUDIO_ACCEPT,
  canReplaceAudio,
  describeReplaceError,
  fileProblem,
} from '../replaceAudio';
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
  // o `complete` final está em voo: o servidor pode concluir, então já não dá para cancelar com segurança
  const [completing, setCompleting] = useState(false);
  const completingRef = useRef(false);
  const [askCancel, setAskCancel] = useState(false);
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
    setAskCancel(false);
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
    setAskCancel(false);
    completingRef.current = false;
    setCompleting(false);
    try {
      const done = await uploadFile(
        file,
        { fetch: (...args) => fetch(...args) },
        {
          signal: ctrl.signal,
          replace: { episodeId: episode.id, resetProgress: reset },
          onCompleting: () => {
            completingRef.current = true;
            setCompleting(true);
            setAskCancel(false);
          },
          onProgress: (sent, total) => setPct(total > 0 ? Math.min(100, Math.floor((sent / total) * 100)) : 0),
        },
      );
      const fresh = await getEpisode(episode.id).catch(() => done);
      close();
      onReplaced(fresh, true);
    } catch (e) {
      if (isAbortError(e) && !completingRef.current) {
        setError('Envio cancelado. O episódio não foi alterado.');
      } else {
        // abortado com o `complete` em voo conta como não confirmado: o servidor pode ter trocado o áudio
        const failure = isAbortError(e) ? abortedWhileCompleting() : describeReplaceError(e);
        setError(failure.text);
        if (failure.unconfirmed) {
          // pode ter dado certo: mostra o que o servidor tem agora
          const fresh = await getEpisode(episode.id).catch(() => null);
          if (fresh) onReplaced(fresh, false);
        }
      }
    } finally {
      abortRef.current = null;
      completingRef.current = false;
      setCompleting(false);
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
          busy={uploading}
          confirmDisabled={!file}
          onConfirm={() => void start()}
          onCancel={close}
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
              <li>
                Arquivos WAV e FLAC passam por conversão: o episódio sai do feed e da lista do celular até ela
                terminar. Os downloads offline já feitos são mantidos e mostram &quot;Atualizar&quot; depois.
              </li>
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
            {uploading && <p className="muted small">Enviando… {pct}%</p>}
            {uploading && !askCancel && (
              <button
                type="button"
                className="btn btn-sm"
                disabled={completing}
                title={completing ? 'Concluindo o envio: não dá mais para cancelar' : undefined}
                onClick={() => setAskCancel(true)}
              >
                Cancelar envio
              </button>
            )}
            {uploading && completing && <p className="muted small">Concluindo no servidor…</p>}
            {uploading && askCancel && !completing && (
              <div className="row" role="group" aria-label="Confirmar cancelamento do envio">
                <span>Cancelar o envio? O episódio não será alterado.</span>
                <button type="button" className="btn btn-sm btn-danger" onClick={() => abortRef.current?.abort()}>
                  Sim, cancelar
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setAskCancel(false)}>
                  Continuar enviando
                </button>
              </div>
            )}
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
