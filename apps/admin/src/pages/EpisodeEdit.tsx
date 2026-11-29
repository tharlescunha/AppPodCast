import type { EpisodeDTO, TopicDTO } from '@appodcast/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ApiError,
  audioUrl,
  deleteEpisode,
  getEpisode,
  listTopics,
  retryEpisode,
  updateEpisode,
  uploadCover,
} from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CoverImage } from '../components/CoverImage';
import { MarkdownField } from '../components/MarkdownField';
import { ReplaceAudio } from '../components/ReplaceAudio';
import { StatusBadge } from '../components/StatusBadge';
import { formatBytes, formatDuration } from '../format';

export function EpisodeEdit() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [ep, setEp] = useState<EpisodeDTO | null>(null);
  const [topics, setTopics] = useState<TopicDTO[]>([]);
  const [notFound, setNotFound] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [notes, setNotes] = useState('');
  const [topicId, setTopicId] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  function fill(e: EpisodeDTO) {
    setEp(e);
    setTitle(e.title);
    setDescription(e.description);
    setNotes(e.notes);
    setTopicId(e.topicId ?? '');
  }

  useEffect(() => {
    getEpisode(id)
      .then(fill)
      .catch((e) => e instanceof ApiError && e.status === 404 && setNotFound(true));
    listTopics().then(setTopics).catch(() => undefined);
  }, [id]);

  // acompanha a conversão
  useEffect(() => {
    if (!ep || (ep.state !== 'processing' && ep.state !== 'uploading')) return;
    const t = setInterval(() => {
      getEpisode(id)
        .then((e) => setEp((cur) => (cur ? { ...cur, state: e.state, errorMessage: e.errorMessage, durationSeconds: e.durationSeconds, sizeBytes: e.sizeBytes, audioVersion: e.audioVersion } : e)))
        .catch(() => undefined);
    }, 4000);
    return () => clearInterval(t);
  }, [ep, id]);

  const dirty =
    !!ep &&
    (title !== ep.title || description !== ep.description || notes !== ep.notes || topicId !== (ep.topicId ?? ''));

  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    setFieldErrors({});
    try {
      await fn();
    } catch (err) {
      if (err instanceof ApiError) {
        const fe = err.fieldErrors();
        setFieldErrors(fe);
        setMessage({ kind: 'err', text: Object.keys(fe).length ? 'Corrija os campos destacados.' : err.message });
      } else setMessage({ kind: 'err', text: 'Algo deu errado. Tente de novo.' });
    } finally {
      setBusy(false);
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      fill(await updateEpisode(id, { title, description, notes, topicId: topicId || null }));
      setMessage({ kind: 'ok', text: 'Alterações salvas.' });
    });
  };

  const togglePublish = () =>
    run(async () => {
      if (!ep) return;
      const next = ep.state === 'published' ? 'draft' : 'published';
      const updated = await updateEpisode(id, { state: next });
      setEp(updated);
      setMessage({ kind: 'ok', text: next === 'published' ? 'Episódio publicado.' : 'Episódio despublicado.' });
    });

  const onCover = (file: File | undefined) => {
    if (!file) return;
    void run(async () => {
      const updated = await uploadCover('episode', id, file);
      setEp((cur) => (cur ? { ...cur, coverUrl: updated.coverUrl } : cur));
      setMessage({ kind: 'ok', text: 'Capa atualizada.' });
    });
    if (fileRef.current) fileRef.current.value = '';
  };

  if (notFound) return <p className="empty">Episódio não encontrado. <Link to="/episodes">Voltar</Link></p>;
  if (!ep) return <p className="muted">Carregando…</p>;

  const canPublish = ep.state === 'draft' || ep.state === 'published';
  return (
    <>
      <div className="page-head">
        <div className="min0">
          <Link to="/episodes" className="muted small">← Episódios</Link>
          <h1 className="page-title wrap">{ep.title}</h1>
        </div>
        <StatusBadge state={ep.state} />
      </div>

      {ep.state === 'error' && (
        <div className="card notice-error">
          <p className="wrap"><strong>Falha na conversão.</strong> {ep.errorMessage ?? ''}</p>
          <div className="row">
            <button className="btn" disabled={busy} onClick={() => void run(async () => setEp(await retryEpisode(id)))}>Tentar de novo</button>
            <button className="btn btn-danger-ghost" onClick={() => setConfirmDel(true)}>Excluir</button>
          </div>
        </div>
      )}
      {(ep.state === 'processing' || ep.state === 'uploading') && (
        <p className="notice">
          {ep.state === 'processing' ? 'Convertendo o áudio…' : 'Envio em andamento…'} esta página atualiza sozinha.
        </p>
      )}

      <div className="edit-grid">
        <form className="card form" onSubmit={save} noValidate>
          <label className="field">
            <span>Título</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} aria-invalid={!!fieldErrors.title} />
            {fieldErrors.title && <em className="field-error">{fieldErrors.title}</em>}
          </label>
          <MarkdownField
            label="Descrição"
            hint="(Markdown simples)"
            rows={5}
            value={description}
            onChange={setDescription}
            error={fieldErrors.description}
          />
          <MarkdownField
            label="Notas / roteiro"
            hint="(Markdown simples)"
            rows={10}
            value={notes}
            onChange={setNotes}
            error={fieldErrors.notes}
          />
          <label className="field">
            <span>Tema</span>
            <select value={topicId} onChange={(e) => setTopicId(e.target.value)}>
              <option value="">Sem tema</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
            {fieldErrors.topicId && <em className="field-error">{fieldErrors.topicId}</em>}
          </label>
          <div className="row form-foot">
            <button className="btn btn-primary" disabled={busy || !dirty}>Salvar</button>
            {canPublish && (
              <button type="button" className="btn" disabled={busy || dirty} onClick={() => void togglePublish()} title={dirty ? 'Salve antes de publicar' : undefined}>
                {ep.state === 'published' ? 'Despublicar' : 'Publicar'}
              </button>
            )}
            <button type="button" className="btn btn-danger-ghost push-right" onClick={() => setConfirmDel(true)}>Excluir</button>
          </div>
          {message && <p className={message.kind === 'ok' ? 'form-ok' : 'form-error'} role="status">{message.text}</p>}
        </form>

        <aside className="side">
          <div className="card side-card">
            <h2 className="side-title">Capa</h2>
            <CoverImage url={ep.coverUrl} name={ep.title} size={160} />
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => onCover(e.target.files?.[0])} />
            <button className="btn" disabled={busy} onClick={() => fileRef.current?.click()}>Trocar capa</button>
            <p className="muted small">Imagem de até 10 MB.</p>
          </div>
          <div className="card side-card">
            <h2 className="side-title">Áudio</h2>
            {ep.state === 'draft' || ep.state === 'published' ? (
              <audio controls preload="none" src={`${audioUrl(ep.id)}?v=${encodeURIComponent(ep.audioVersion)}`} className="audio" />
            ) : (
              <p className="muted small">Disponível quando a conversão terminar.</p>
            )}
            <ReplaceAudio
              episode={ep}
              disabled={busy}
              onReplaced={(fresh, done) => {
                setEp(fresh);
                setFieldErrors({});
                setMessage(done ? { kind: 'ok', text: 'Áudio trocado.' } : null);
              }}
            />
            <dl className="meta">
              <dt>Duração</dt><dd>{formatDuration(ep.durationSeconds)}</dd>
              <dt>Tamanho</dt><dd>{ep.sizeBytes ? formatBytes(ep.sizeBytes) : '—'}</dd>
              <dt>Criado em</dt><dd>{new Date(ep.createdAt).toLocaleDateString('pt-BR')}</dd>
            </dl>
          </div>
        </aside>
      </div>

      {confirmDel && (
        <ConfirmDialog
          title="Excluir episódio?"
          confirmLabel="Excluir"
          busy={busy}
          onCancel={() => setConfirmDel(false)}
          onConfirm={() =>
            void run(async () => {
              await deleteEpisode(id);
              navigate('/episodes', { replace: true });
            })
          }
        >
          <p className="wrap">
            <strong>{ep.title}</strong> será excluído. O arquivo de áudio também será apagado e
            não é possível desfazer.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
