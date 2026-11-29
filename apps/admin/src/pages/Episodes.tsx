import type { EpisodeDTO, EpisodeState, ListenStatus } from '@appodcast/shared';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, deleteEpisode, listEpisodes, retryEpisode, updateEpisode } from '../api';
import { bulkMoveToTopic, moveDecision } from '../bulk';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { CoverImage } from '../components/CoverImage';
import { StatusBadge } from '../components/StatusBadge';
import { TopicSelect } from '../components/TopicSelect';
import { formatBytes, formatDuration } from '../format';
import { sortTopics } from '../topics';
import { useTopics } from '../useTopics';

const POLL_MS = 4000;

export function Episodes() {
  const [items, setItems] = useState<EpisodeDTO[] | null>(null);
  const { topics, loading: topicsLoading, error: topicsError, reload: reloadTopics, add: addTopic } = useTopics();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // undefined = ainda não escolheu (Mover desabilitado); null = "Sem tema" (pede confirmação)
  const [target, setTarget] = useState<string | null | undefined>(undefined);
  const [creatingTopic, setCreatingTopic] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const [summary, setSummary] = useState<{ ok: number; failed: { id: string; title: string; message: string }[] } | null>(null);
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

  // some da seleção o que saiu da lista (filtro mudou, excluído)
  const shownIds = useMemo(() => new Set(shown.map((e) => e.id)), [shown]);
  const selectedShown = useMemo(() => [...selected].filter((id) => shownIds.has(id)), [selected, shownIds]);
  const allSelected = shown.length > 0 && selectedShown.length === shown.length;

  function toggleOne(id: string) {
    setSelected((cur) => {
      const next = new Set(cur);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }
  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(shown.map((e) => e.id)));
  }

  // a barra some sem seleção e leva junto a criação inline de tema: não deixa o estado preso
  useEffect(() => {
    if (selectedShown.length === 0) setCreatingTopic(false);
  }, [selectedShown.length]);

  function onMoveClick() {
    const d = moveDecision(target, selectedShown.length, creatingTopic);
    if (progress || d.kind === 'disabled') return;
    if (d.kind === 'confirm-remove') setConfirmRemove(d.message);
    else void move(d.topicId);
  }

  async function move(destination: string | null) {
    const ids = selectedShown;
    if (ids.length === 0 || progress) return;
    setConfirmRemove(null);
    setSummary(null);
    const titles = new Map((items ?? []).map((e) => [e.id, e.title]));
    const r = await bulkMoveToTopic(ids, destination, { updateEpisode }, (d, t) => setProgress([d, t]));
    setProgress(null);
    setTarget(undefined); // a próxima movimentação exige escolher o tema de novo
    const byId = new Map(r.updated.map((e) => [e.id, e]));
    setItems((cur) => cur?.map((x) => byId.get(x.id) ?? x) ?? cur);
    void load(); // com filtro por tema, quem saiu dele deixa a lista
    setSelected((cur) => new Set([...cur].filter((id) => !r.ok.includes(id))));
    setSummary({
      ok: r.ok.length,
      failed: r.failed.map((f) => ({ ...f, title: titles.get(f.id) ?? f.id })),
    });
  }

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
          {sortTopics(topics).map((t) => (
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

      {summary && (
        <div className="card bulk-summary" role="status">
          <strong>
            {summary.ok} {summary.ok === 1 ? 'movido' : 'movidos'}
            {summary.failed.length > 0 && `, ${summary.failed.length} ${summary.failed.length === 1 ? 'falhou' : 'falharam'}`}
          </strong>
          {summary.failed.length > 0 && (
            <ul>
              {summary.failed.map((f) => (
                <li key={f.id} className="wrap">{f.title}: {f.message}</li>
              ))}
            </ul>
          )}
        </div>
      )}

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
                <th className="check-cell">
                  <label>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Selecionar todos (filtro atual)"
                    />
                  </label>
                </th>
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
                    <td className="check-cell">
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.has(e.id)}
                          onChange={() => toggleOne(e.id)}
                          aria-label={`Selecionar ${e.title}`}
                        />
                      </label>
                    </td>
                    <td>
                      <div className="title-cell">
                        <CoverImage url={e.coverUrl} name={e.title} size={40} />
                        <Link to={`/episodes/${e.id}`} className="clamp-2" title={e.title}>{e.title}</Link>
                      </div>
                      {e.state === 'processing' && e.ttsProgress && (
                        <p className="muted small">
                          Gerando a voz: {e.ttsProgress.done} de {e.ttsProgress.total} blocos
                        </p>
                      )}
                      {e.state === 'error' && (
                        <p className="error-note">{e.errorMessage ?? 'Falha na conversão.'}</p>
                      )}
                    </td>
                    <td className="muted topic-cell"><span className="truncate">{e.topicId ? (topicName.get(e.topicId) ?? '—') : 'Sem tema'}</span></td>
                    <td className="num">{formatDuration(e.durationSeconds)}</td>
                    <td className="num">{e.sizeBytes ? formatBytes(e.sizeBytes) : '—'}</td>
                    <td><StatusBadge state={e.state} generatingVoice={!!e.ttsProgress} /></td>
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

      {selectedShown.length > 0 && (
        <div className="card bulk-bar" role="region" aria-label="Mover episódios selecionados">
          <span className="bulk-count">
            {selectedShown.length} {selectedShown.length === 1 ? 'selecionado' : 'selecionados'}
          </span>
          <TopicSelect
            label="Mover para o tema"
            hideLabel
            value={target}
            onChange={setTarget}
            placeholder="Escolha o tema…"
            onCreatingChange={setCreatingTopic}
            topics={topics}
            onTopicCreated={addTopic}
            loading={topicsLoading}
            loadError={topicsError}
            onRetry={reloadTopics}
            disabled={progress !== null}
          />
          <button
            className="btn btn-primary"
            disabled={progress !== null || moveDecision(target, selectedShown.length, creatingTopic).kind === 'disabled'}
            onClick={onMoveClick}
          >
            {progress ? `Movendo ${Math.min(progress[0] + 1, progress[1])} de ${progress[1]}…` : 'Mover'}
          </button>
          <button className="btn btn-ghost" disabled={progress !== null} onClick={() => setSelected(new Set())}>
            Limpar seleção
          </button>
        </div>
      )}

      {confirmRemove && (
        <ConfirmDialog
          title="Remover o tema?"
          confirmLabel="Remover tema"
          onConfirm={() => void move(null)}
          onCancel={() => setConfirmRemove(null)}
        >
          <p>{confirmRemove}</p>
        </ConfirmDialog>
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
