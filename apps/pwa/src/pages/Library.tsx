import type { ListenStatus } from '@appodcast/shared';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { home, listEpisodes } from '../api';
import { RefreshButton } from '../components/RefreshButton';
import { EpisodeRow } from '../components/EpisodeRow';
import { SearchIcon } from '../components/Icons';
import { EmptyState, ErrorState, RowsSkeleton } from '../components/States';
import { useDebounced, useLoad } from '../hooks';
import { NO_TOPIC_NAME, NO_TOPIC_SLUG, parseTopicFilter, showNoTopic } from '../noTopic';
import { playEpisode } from '../player/playerStore';

const FILTERS: { value: ListenStatus | ''; label: string }[] = [
  { value: '', label: 'Todos' },
  { value: 'unheard', label: 'Não ouvidos' },
  { value: 'inprogress', label: 'Em andamento' },
  { value: 'heard', label: 'Ouvidos' },
];

function parseStatus(v: string | null): ListenStatus | undefined {
  return v === 'unheard' || v === 'inprogress' || v === 'heard' ? v : undefined;
}

export function Library() {
  const [params, setParams] = useSearchParams();
  const status = parseStatus(params.get('status'));
  const topicFilter = parseTopicFilter(params.get('tema'));
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 300);

  // useLoad descarta respostas antigas (guarda de sequência): digitar rápido ou trocar de
  // filtro nunca deixa uma resposta lenta sobrescrever a mais recente.
  const list = useLoad(() => listEpisodes({ status, q, topicId: topicFilter }), [status, q, topicFilter]);
  // nomes dos temas e quantos episódios estão sem tema (a opção "Sem tema" só existe se > 0)
  const meta = useLoad(home, []);
  const topicNames = new Map((meta.data?.topics ?? []).map((t) => [t.id, t.name]));
  const noTopicOption = showNoTopic(meta.data?.noTopicCount) || topicFilter === 'none';

  const items = list.data;
  // "Atualizar" recarrega a lista (com o filtro atual) e os nomes dos temas
  const refreshLoad = {
    loading: list.loading || meta.loading,
    error: list.error ?? meta.error,
    reload: () => {
      list.reload();
      meta.reload();
    },
  };
  const searching = q !== '' || status !== undefined || topicFilter !== undefined;

  function setFilter(next: { status?: ListenStatus; tema?: boolean }) {
    const p: Record<string, string> = {};
    if (next.status) p.status = next.status;
    if (next.tema) p.tema = NO_TOPIC_SLUG;
    setParams(p, { replace: true });
  }

  return (
    <div className="page">
      <header className="page-head page-head-row">
        <h1 className="page-title">Biblioteca</h1>
        <RefreshButton load={refreshLoad} />
      </header>

      <div className="search">
        <SearchIcon />
        <input
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Buscar episódios"
          aria-label="Buscar episódios"
          enterKeyHint="search"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
      </div>

      <div className="chips" role="group" aria-label="Filtrar por situação">
        {FILTERS.map((f) => {
          const active = (status ?? '') === f.value;
          return (
            <button
              key={f.label}
              type="button"
              className={active ? 'chip active' : 'chip'}
              aria-pressed={active}
              onClick={() => setFilter({ status: f.value || undefined, tema: topicFilter === 'none' })}
            >
              {f.label}
            </button>
          );
        })}
      </div>

      {noTopicOption && (
        <div className="chips" role="group" aria-label="Filtrar por tema">
          <button
            type="button"
            className={topicFilter === 'none' ? 'chip active' : 'chip'}
            aria-pressed={topicFilter === 'none'}
            onClick={() => setFilter({ status, tema: topicFilter !== 'none' })}
          >
            {NO_TOPIC_NAME}
          </button>
        </div>
      )}

      {list.error && !items ? (
        <ErrorState error={list.error} onRetry={list.reload} />
      ) : !items ? (
        <RowsSkeleton />
      ) : items.length === 0 ? (
        <EmptyState title={searching ? 'Nenhum episódio encontrado' : 'A biblioteca está vazia'}>
          {searching
            ? 'Tente outra busca ou outro filtro.'
            : 'Os episódios publicados aparecem aqui.'}
        </EmptyState>
      ) : (
        <ul className={list.loading ? 'ep-list stale' : 'ep-list'}>
          {items.map((ep) => (
            <EpisodeRow
              key={ep.id}
              ep={ep}
              topicName={ep.topicId ? topicNames.get(ep.topicId) : undefined}
              onPlay={(e) => playEpisode(e, items)}
              highlight={q}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
