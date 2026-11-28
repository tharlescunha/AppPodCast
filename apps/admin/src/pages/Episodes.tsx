import type { EpisodeDTO, EpisodeState, ListenStatus, TopicDTO } from '@appodcast/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, deleteEpisode, listEpisodes, listTopics, retryEpisode, updateEpisode } from '../api';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CoverImage } from '../components/CoverImage';
import { StatusBadge } from '../components/StatusBadge';
import { formatBytes, formatDuration } from '../format';

const POLL_MS = 4000;

export function Episodes() {
  const [items, setItems] = useState<EpisodeDTO[] | null>(null);
  const [topics, setTopics] = useState<TopicDTO[]>([]);
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [topicId, setTopicId] = useState('');
  const [listen, setListen] = useState<ListenStatus | ''>('');
  const [state, setState] = useState<EpisodeState | ''>('');
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<EpisodeDTO | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    listTopics().then(setTopics).catch(() => undefined);
  }, []);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      const r = await listEpisodes({
        q: debouncedQ,
        topicId: topicId || undefined,
        status: listen || undefined,
      });
      if (mine === seq.current) {
        setItems(r);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current && !(e instanceof ApiError && e.status === 401)) {
        setError('Não foi possível carregar os episódios.');
      }
    }
  }, [debouncedQ, topicId, listen]);

  useEffect(() => {
    void load();
  }, [load]);

  const active = items?.some((e) => e.state === 'processing' || e.state === 'uploading') ?? false;
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(t);
  }, [active, load]);

  const topicName = useMemo(() => new Map(topics.map((t) => [t.id, t.name])), [topics]);
  const shown = useMemo(() => (items ?? []).filter((e) => !state || e.state === state), [items, state]);

  function replace(e: EpisodeDTO) {
    setItems((cur) => cur?.map((x) => (x.id === e.id ? e : x)) ?? cur);
  }

  async function toggle(e: EpisodeDTO) {
    setBusyId(e.id);
    try {
      replace(await updateEpisode(e.id, { state: e.state === 'published' ? 'draft' : 'published' }));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Falha ao alterar a publicação.');
    } finally {
      setBusyId(null);
    }
  }

  async function retry(e: EpisodeDTO) {
    setBusyId(e.id);
    try {
      replace(await retryEpisode(e.id));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Falha ao tentar de novo.');
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDelete() {
    if (!toDelete) return;
    setDeleting(true);
    try {
      await deleteEpisode(toDelete.id);
      setItems((cur) => cur?.filter((x) => x.id !== toDelete.id) ?? cur);
      setToDelete(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Falha ao excluir.');
      setToDelete(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <div className="page-head">
        <h1 className="page-title">Episódios</h1>
        <Link to="/upload" className="btn btn-primary">Enviar áudio</Link>
      </div>

      <div className="toolbar">
        <input
          type="search"
          placeholder="Buscar por título ou descrição"
          aria-label="Buscar episódios"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select aria-label="Filtrar por tema" value={topicId} onChange={(e) => setTopicId(e.target.value)}>
          <option value="">Todos os temas</option>
          <option value="none">Sem tema</option>
          {topics.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
        <select aria-label="Filtrar por estado" value={state} onChange={(e) => setState(e.target.value as EpisodeState | '')}>
          <option value="">Todos os estados</option>
          <option value="published">Publicado</option>
          <option value="draft">Rascunho</option>
          <option value="processing">Convertendo</option>
          <option value="uploading">Enviando</option>
          <option value="error">Com erro</option>
        </select>
        <select aria-label="Filtrar por escuta" value={listen} onChange={(e) => setListen(e.target.value as ListenStatus | '')}>
          <option value="">Qualquer escuta</option>
          <option value="unheard">Não ouvido</option>
          <option value="inprogress">Em andamento</option>
          <option value="heard">Ouvido</option>
        </select>
      </div>

      {error && <p className="form-error" role="alert">{error}</p>}

      {items === null ? (
        <p className="muted">Carregando…</p>
      ) : shown.length === 0 ? (
        <p className="empty">
          {items.length === 0 && !debouncedQ && !topicId && !listen
            ? 'Nenhum episódio ainda.'
            : 'Nenhum episódio com esses filtros.'}
        </p>
      ) : (
        <div className="card table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Episódio</th>
                <th>Tema</th>
                <th className="num">Duração</th>
                <th className="num">Tamanho</th>
                <th>Status</th>
                <th>Publicado</th>
                <th><span className="sr-only">Ações</span></th>
              </tr>
            </thead>
            <tbody>
              {shown.map((e) => {
                const canToggle = e.state === 'draft' || e.state === 'published';
                return (
                  <tr key={e.id}>
                    <td>
                      <div className="title-cell">
                        <CoverImage url={e.coverUrl} name={e.title} size={40} />
                        <Link to={`/episodes/${e.id}`} className="clamp-2" title={e.title}>{e.title}</Link>
                      </div>
                      {e.state === 'error' && (
                        <p className="error-note">{e.errorMessage ?? 'Falha na conversão.'}</p>
                      )}
                    </td>
                    <td className="muted topic-cell"><span className="truncate">{e.topicId ? (topicName.get(e.topicId) ?? '—') : 'Sem tema'}</span></td>
                    <td className="num">{formatDuration(e.durationSeconds)}</td>
                    <td className="num">{e.sizeBytes ? formatBytes(e.sizeBytes) : '—'}</td>
                    <td><StatusBadge state={e.state} /></td>
                    <td>
                      <button
                        role="switch"
                        aria-checked={e.state === 'published'}
                        aria-label={`Publicado: ${e.title}`}
                        className="switch"
                        disabled={!canToggle || busyId === e.id}
                        onClick={() => void toggle(e)}
                      />
                    </td>
                    <td className="actions">
                      {e.state === 'error' && (
                        <button className="btn btn-sm" disabled={busyId === e.id} onClick={() => void retry(e)}>
                          Tentar de novo
                        </button>
                      )}
                      <Link to={`/episodes/${e.id}`} className="btn btn-sm">Editar</Link>
                      <button className="btn btn-sm btn-danger-ghost" onClick={() => setToDelete(e)}>Excluir</button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {toDelete && (
        <ConfirmDialog
          title="Excluir episódio?"
          confirmLabel="Excluir"
          busy={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setToDelete(null)}
        >
          <p className="wrap">
            <strong>{toDelete.title}</strong> será excluído. O arquivo de áudio também será apagado
            e não é possível desfazer.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}
