import type { EpisodeDTO, TtsStatusDTO } from '@appodcast/shared';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, createTtsEpisode, getEpisode, getTtsStatus, retryEpisode } from '../api';
import { MarkdownField } from '../components/MarkdownField';
import { TopicSelect } from '../components/TopicSelect';
import {
  ENABLE_COMMAND,
  counterInfo,
  describePhase,
  estimateLabel,
  generateError,
  validateForm,
  type FormErrors,
} from '../tts';
import { useTopics } from '../useTopics';

const POLL_MS = 2000;

type StatusState = { kind: 'loading' } | { kind: 'failed' } | { kind: 'ok'; status: TtsStatusDTO };

function Progress({ episode, onRetry, retrying, onAnother }: {
  episode: EpisodeDTO;
  onRetry: () => void;
  retrying: boolean;
  onAnother: () => void;
}) {
  const phase = describePhase(episode);
  return (
    <section className="card form tts-page" aria-labelledby="tts-progress-title">
      <h2 id="tts-progress-title" className="section-title">{episode.title}</h2>
      {phase.kind !== 'error' && phase.kind !== 'done' && (
        <>
          <div
            className="progress"
            role="progressbar"
            aria-label="Progresso da geração do áudio"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={phase.percent ?? undefined}
            aria-valuetext={phase.text}
          >
            <div
              className={phase.percent === null ? 'progress-fill progress-indeterminate' : 'progress-fill'}
              style={phase.percent === null ? undefined : { width: `${phase.percent}%` }}
            />
          </div>
          <p className="muted">
            Pode sair desta página: a geração continua no servidor e o episódio aparece em{' '}
            <Link to="/episodes">Episódios</Link>.
          </p>
        </>
      )}
      <p role="status" aria-live="polite" className={phase.kind === 'done' ? 'form-ok' : phase.kind === 'error' ? 'form-error' : undefined}>
        {phase.text}
      </p>
      <div className="row">
        {phase.kind === 'error' && (
          <button type="button" className="btn btn-primary" disabled={retrying} onClick={onRetry}>
            {retrying ? 'Reenviando…' : 'Tentar de novo'}
          </button>
        )}
        {phase.kind === 'done' && (
          <Link to={`/episodes/${episode.id}`} className="btn btn-primary">Editar e publicar</Link>
        )}
        <Link to="/episodes" className="btn">Ver na lista de episódios</Link>
        {(phase.kind === 'done' || phase.kind === 'error') && (
          <button type="button" className="btn btn-ghost" onClick={onAnother}>Criar outro</button>
        )}
      </div>
    </section>
  );
}

export function CreateFromText() {
  const [status, setStatus] = useState<StatusState>({ kind: 'loading' });
  const { topics, loading: topicsLoading, error: topicsError, reload: reloadTopics, add: addTopic } = useTopics();
  const [title, setTitle] = useState('');
  const [topicId, setTopicId] = useState<string | null>(null);
  const [voice, setVoice] = useState('');
  const [text, setText] = useState('');
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [creatingTopic, setCreatingTopic] = useState(false);
  const submitLock = useRef(false);
  const [created, setCreated] = useState<EpisodeDTO | null>(null);
  const [gone, setGone] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [pollFailed, setPollFailed] = useState(false);
  const titleId = useId();
  const voiceId = useId();

  const loadStatus = useCallback(async () => {
    setStatus({ kind: 'loading' });
    try {
      const s = await getTtsStatus();
      setStatus({ kind: 'ok', status: s });
      setVoice((cur) => cur || s.voices?.[0]?.id || '');
    } catch {
      setStatus({ kind: 'failed' });
    }
  }, []);
  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const available = status.kind === 'ok' && status.status.available;
  const voices = status.kind === 'ok' ? (status.status.voices ?? []) : [];
  const counter = counterInfo(text);

  // acompanha o episódio criado até sair de `processing` (voz por blocos -> conversão -> rascunho)
  const episodeId = created?.id;
  const active = created?.state === 'processing';
  useEffect(() => {
    if (!episodeId || !active || gone) return;
    let alive = true;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const ep = await getEpisode(episodeId);
        if (!alive) return;
        setCreated(ep);
        setPollFailed(false);
      } catch (err) {
        if (!alive) return;
        if (err instanceof ApiError && err.status === 404) setGone(true);
        else if (!(err instanceof ApiError && err.status === 401)) setPollFailed(true);
      } finally {
        busy = false;
      }
    }, POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [episodeId, active, gone]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submitLock.current) return; // duplo clique / Enter repetido
    setTouched(true);
    const v = validateForm({ title, text, voice, available });
    setErrors(v);
    if (Object.keys(v).length > 0) return;
    submitLock.current = true;
    setSubmitting(true);
    try {
      const ep = await createTtsEpisode({ title: title.trim(), text, voice, topicId });
      setCreated(ep);
      setGone(false);
      setPollFailed(false);
    } catch (err) {
      setErrors(generateError(err));
      if (err instanceof ApiError && err.status === 503) void loadStatus();
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  }

  async function retry() {
    if (!created || retrying) return;
    setRetrying(true);
    try {
      setCreated(await retryEpisode(created.id));
      setPollFailed(false);
    } catch {
      setPollFailed(true);
    } finally {
      setRetrying(false);
    }
  }

  function another() {
    setCreated(null);
    setGone(false);
    setTitle('');
    setText('');
    setErrors({});
    setTouched(false);
  }

  const live = touched ? validateForm({ title, text, voice, available }) : errors;
  const err = { ...live, ...errors };
  const canSubmit = available && !submitting && !creatingTopic;

  return (
    <>
      <h1 className="page-title">Criar do texto</h1>
      <p className="muted lead">
        Cole um roteiro de estudo e gere o episódio com uma voz em português do Brasil. A voz roda no seu próprio
        servidor: nenhum texto sai dele e não há chaves de API.
      </p>

      {status.kind === 'loading' && <p className="muted" role="status">Verificando o serviço de voz…</p>}

      {status.kind === 'failed' && (
        <div className="card notice-error" role="alert">
          <p>Não foi possível verificar o serviço de voz.</p>
          <div className="row">
            <button type="button" className="btn" onClick={() => void loadStatus()}>Tentar de novo</button>
          </div>
        </div>
      )}

      {status.kind === 'ok' && !status.status.available && (
        <section className="card form tts-page" aria-labelledby="tts-off-title">
          <h2 id="tts-off-title" className="section-title">O serviço de voz não está habilitado</h2>
          <p>
            Este recurso é opcional. Para ligar, rode no servidor (na pasta do AppPodCast):
          </p>
          <pre className="cmd"><code>{ENABLE_COMMAND}</code></pre>
          <p className="muted small">
            Na primeira vez o Docker baixa e monta a imagem do Piper com as vozes: leva alguns minutos e ocupa cerca de
            0,5 GB de disco (precisa de ~1 GB livres durante a montagem). Depois, a voz sobe junto com o resto.
            Quando terminar, verifique de novo.
          </p>
          <div className="row">
            <button type="button" className="btn btn-primary" onClick={() => void loadStatus()}>Verificar de novo</button>
          </div>
        </section>
      )}

      {created ? (
        gone ? (
          <div className="card notice-error" role="alert">
            <p>Este episódio foi excluído.</p>
            <div className="row"><button type="button" className="btn" onClick={another}>Criar outro</button></div>
          </div>
        ) : (
          <>
            <Progress episode={created} onRetry={() => void retry()} retrying={retrying} onAnother={another} />
            {pollFailed && (
              <p className="muted small" role="status">Sem resposta do servidor agora; continuo tentando…</p>
            )}
          </>
        )
      ) : (
        status.kind === 'ok' && (
          <form className="card form tts-form" onSubmit={(e) => void submit(e)} noValidate aria-label="Criar episódio do texto">
            <div className="field">
              <label htmlFor={titleId} className="field-label">Título</label>
              <input
                id={titleId}
                value={title}
                maxLength={200}
                onChange={(e) => {
                  setTitle(e.target.value);
                  setErrors((cur) => ({ ...cur, title: undefined }));
                }}
                aria-invalid={!!err.title}
                aria-describedby={err.title ? `${titleId}-err` : undefined}
                autoComplete="off"
              />
              {err.title && <em id={`${titleId}-err`} className="field-error">{err.title}</em>}
            </div>

            <div className="grid-2">
              <TopicSelect
                label="Tema"
                value={topicId}
                onChange={setTopicId}
                topics={topics}
                onTopicCreated={addTopic}
                onCreatingChange={setCreatingTopic}
                loading={topicsLoading}
                loadError={topicsError}
                onRetry={reloadTopics}
              />
              <div className="field">
                <label htmlFor={voiceId} className="field-label">Voz</label>
                <select
                  id={voiceId}
                  value={voice}
                  disabled={!available}
                  onChange={(e) => setVoice(e.target.value)}
                  aria-invalid={!!err.voice}
                >
                  {voices.length === 0 && <option value="">—</option>}
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
                {err.voice && <em className="field-error">{err.voice}</em>}
              </div>
            </div>

            <MarkdownField
              label="Texto"
              hint="Markdown simples: títulos viram pausas e listas são lidas item a item; blocos de código e links não são lidos."
              value={text}
              onChange={(v) => {
                setText(v);
                setErrors((cur) => ({ ...cur, text: undefined }));
              }}
              rows={14}
              error={err.text}
            />

            <div className="tts-meta">
              <span className={counter.over ? 'form-error' : 'muted'}>
                <span className="sr-only">Caracteres: </span>
                {counter.text}
              </span>
              <span className="muted">Duração: {estimateLabel(counter.count)}</span>
            </div>

            {err.form && <p className="form-error" role="alert">{err.form}</p>}

            <div className="row">
              <button type="submit" className="btn btn-primary" disabled={!canSubmit}>
                {submitting ? 'Gerando…' : 'Gerar áudio'}
              </button>
              {!available && <span className="muted small">Habilite o serviço de voz para gerar.</span>}
            </div>
          </form>
        )
      )}
    </>
  );
}
