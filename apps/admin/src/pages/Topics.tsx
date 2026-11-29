import type { EpisodeDTO, TopicDTO } from '@appodcast/shared';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  ApiError,
  createTopic,
  deleteTopic,
  listEpisodes,
  listTopics,
  reorderTopic,
  reorderTopics,
  updateTopic,
  uploadCover,
} from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CoverImage } from '../components/CoverImage';
import { StatusBadge } from '../components/StatusBadge';
import { moveItem } from '../topics';

export function Topics() {
  const [topics, setTopics] = useState<TopicDTO[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [createErrors, setCreateErrors] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<TopicDTO | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);

  const reload = useCallback(async () => {
    try {
      setTopics(await listTopics());
    } catch {
      setError('Não foi possível carregar os temas.');
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  async function create(e: FormEvent) {
    e.preventDefault();
    setCreateErrors({});
    setError(null);
    try {
      await createTopic({ name: name.trim(), description });
      setName('');
      setDescription('');
      await reload();
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        const fe = err.fieldErrors();
        setCreateErrors(Object.keys(fe).length ? fe : { name: 'Informe o nome do tema' });
      } else setError('Falha ao criar o tema.');
    }
  }

  async function moveTopic(i: number, d: -1 | 1) {
    if (!topics || moving) return;
    const next = moveItem(topics, i, d);
    if (!next) return;
    const before = topics;
    setTopics(next);
    setMoving(true);
    setError(null);
    try {
      await reorderTopics(next.map((x) => x.id));
    } catch {
      setTopics(before);
      setError('Não foi possível salvar a nova ordem dos temas.');
    } finally {
      setMoving(false);
    }
  }

  async function remove() {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await deleteTopic(toDelete.id);
      setToDelete(null);
      await reload();
    } catch {
      setError('Falha ao excluir o tema.');
      setToDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <h1 className="page-title">Temas</h1>
      <form className="card form topic-new" onSubmit={create} noValidate>
        <label className="field">
          <span>Novo tema</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Nome do tema" maxLength={100} aria-invalid={!!createErrors.name} />
          {createErrors.name && <em className="field-error">{createErrors.name}</em>}
        </label>
        <label className="field">
          <span>Descrição</span>
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Opcional" />
          {createErrors.description && <em className="field-error">{createErrors.description}</em>}
        </label>
        <button className="btn btn-primary" disabled={!name.trim()}>Criar tema</button>
      </form>

      {error && <p className="form-error" role="alert">{error}</p>}

      {topics === null ? (
        <p className="muted">Carregando…</p>
      ) : topics.length === 0 ? (
        <p className="empty">Nenhum tema ainda. Crie o primeiro acima.</p>
      ) : (
        <ul className="topic-list">
          {topics.map((t, i) => (
            <li key={t.id} className="card topic">
              {editing === t.id ? (
                <TopicEditor
                  topic={t}
                  onDone={async () => {
                    setEditing(null);
                    await reload();
                  }}
                />
              ) : (
                <div className="topic-head">
                  <div className="topic-move" role="group" aria-label={`Posição do tema ${t.name}`}>
                    <button className="btn btn-sm" aria-label={`Subir tema ${t.name}`} disabled={moving || i === 0} onClick={() => void moveTopic(i, -1)}>↑</button>
                    <button className="btn btn-sm" aria-label={`Descer tema ${t.name}`} disabled={moving || i === topics.length - 1} onClick={() => void moveTopic(i, 1)}>↓</button>
                  </div>
                  <CoverImage url={t.coverUrl} name={t.name} size={56} />
                  <div className="min0 grow">
                    <h2 className="topic-name clamp-2">{t.name}</h2>
                    {t.description && <p className="muted small clamp-2">{t.description}</p>}
                    <p className="muted small">{t.episodeCount} {t.episodeCount === 1 ? 'episódio' : 'episódios'}</p>
                  </div>
                  <div className="actions">
                    <button className="btn btn-sm" aria-expanded={openId === t.id} onClick={() => setOpenId(openId === t.id ? null : t.id)}>
                      Ordenar episódios
                    </button>
                    <button className="btn btn-sm" onClick={() => setEditing(t.id)}>Editar</button>
                    <button className="btn btn-sm btn-danger-ghost" onClick={() => setToDelete(t)}>Excluir</button>
                  </div>
                </div>
              )}
              {openId === t.id && editing !== t.id && <TopicOrder topic={t} onChanged={reload} />}
            </li>
          ))}
        </ul>
      )}

      {toDelete && (
        <ConfirmDialog
          title="Excluir tema?"
          confirmLabel="Excluir"
          busy={deleting}
          onConfirm={() => void remove()}
          onCancel={() => setToDelete(null)}
        >
          <p className="wrap">
            O tema <strong>{toDelete.name}</strong> será excluído. Os episódios dele não são apagados:
            ficam sem tema.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

function TopicEditor({ topic, onDone }: { topic: TopicDTO; onDone: () => Promise<void> }) {
  const [name, setName] = useState(topic.name);
  const [description, setDescription] = useState(topic.description);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [coverUrl, setCoverUrl] = useState(topic.coverUrl);
  const fileRef = useRef<HTMLInputElement>(null);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setMsg(null);
    try {
      await updateTopic(topic.id, { name: name.trim(), description });
      await onDone();
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        const fe = err.fieldErrors();
        setErrors(Object.keys(fe).length ? fe : { name: 'Informe o nome do tema' });
      } else setMsg('Falha ao salvar.');
    } finally {
      setBusy(false);
    }
  }

  async function cover(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setMsg(null);
    try {
      const t = await uploadCover('topic', topic.id, file);
      setCoverUrl(t.coverUrl);
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : 'Falha ao enviar a capa.');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <form className="topic-edit" onSubmit={save} noValidate>
      <div className="cover-col">
        <CoverImage url={coverUrl} name={name} size={96} />
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => void cover(e.target.files?.[0])} />
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => fileRef.current?.click()}>Trocar capa</button>
      </div>
      <div className="form grow">
        <label className="field">
          <span>Nome</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} aria-invalid={!!errors.name} />
          {errors.name && <em className="field-error">{errors.name}</em>}
        </label>
        <label className="field">
          <span>Descrição</span>
          <textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
          {errors.description && <em className="field-error">{errors.description}</em>}
        </label>
        {msg && <p className="form-error" role="alert">{msg}</p>}
        <div className="row">
          <button className="btn btn-primary" disabled={busy || !name.trim()}>Salvar</button>
          <button type="button" className="btn" disabled={busy} onClick={() => void onDone()}>Fechar</button>
        </div>
      </div>
    </form>
  );
}

function TopicOrder({ topic, onChanged }: { topic: TopicDTO; onChanged: () => Promise<void> }) {
  const [items, setItems] = useState<EpisodeDTO[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listEpisodes({ topicId: topic.id })
      .then((r) => setItems([...r].sort((a, b) => a.order - b.order)))
      .catch(() => setError('Não foi possível carregar os episódios.'));
  }, [topic.id]);

  async function move(i: number, d: -1 | 1) {
    if (!items) return;
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j]!, next[i]!];
    setItems(next);
    setBusy(true);
    setError(null);
    try {
      await reorderTopic(topic.id, next.map((e) => e.id));
      void onChanged();
    } catch {
      setItems(items);
      setError('Não foi possível salvar a nova ordem.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="order">
      {error && <p className="form-error" role="alert">{error}</p>}
      {items === null ? (
        <p className="muted small">Carregando…</p>
      ) : items.length === 0 ? (
        <p className="muted small">Este tema ainda não tem episódios.</p>
      ) : (
        <ol className="order-list">
          {items.map((e, i) => (
            <li key={e.id} className="order-row">
              <span className="muted small order-n">{i + 1}</span>
              <span className="truncate grow" title={e.title}>{e.title}</span>
              <StatusBadge state={e.state} />
              <button className="btn btn-sm" aria-label={`Subir ${e.title}`} disabled={busy || i === 0} onClick={() => void move(i, -1)}>↑</button>
              <button className="btn btn-sm" aria-label={`Descer ${e.title}`} disabled={busy || i === items.length - 1} onClick={() => void move(i, 1)}>↓</button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
