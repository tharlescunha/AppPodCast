import type { ListenStatus } from '@appodcast/shared';
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { listEpisodes, listTopics } from '../api';
import { EpisodeRow } from '../components/EpisodeRow';
import { SearchIcon } from '../components/Icons';
import { EmptyState, ErrorState, RowsSkeleton } from '../components/States';
import { useDebounced, useLoad } from '../hooks';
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
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 300);

  // useLoad descarta respostas antigas (guarda de sequência): digitar rápido ou trocar de
  // filtro nunca deixa uma resposta lenta sobrescrever a mais recente.
  const list = useLoad(() => listEpisodes({ status, q }), [status, q]);
  const topics = useLoad(listTopics, []);
  const topicNames = new Map((topics.data ?? []).map((t) => [t.id, t.name]));

  const items = list.data;
  const searching = q !== '' || status !== undefined;

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">Biblioteca</h1>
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
              onClick={() => setParams(f.value ? { status: f.value } : {}, { replace: true })}
            >
              {f.label}
            </button>
          );
        })}
      </div>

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
            />
          ))}
        </ul>
      )}
    </div>
  );
}
