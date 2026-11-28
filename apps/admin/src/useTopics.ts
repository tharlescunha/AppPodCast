import type { TopicDTO } from '@appodcast/shared';
import { useCallback, useEffect, useState } from 'react';
import { listTopics } from './api';

export interface TopicsState {
  topics: TopicDTO[];
  loading: boolean;
  error: boolean;
  reload: () => void;
  add: (topic: TopicDTO) => void;
}

/** Lista de temas para os seletores; falhar ao carregar nunca bloqueia a tela. */
export function useTopics(onLoaded?: (topics: TopicDTO[]) => void): TopicsState {
  const [topics, setTopics] = useState<TopicDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(false);
    listTopics()
      .then((t) => {
        if (!alive) return;
        setTopics(t);
        onLoaded?.(t);
      })
      .catch(() => alive && setError(true))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
    // onLoaded é de uso único na carga; não deve disparar nova busca
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  const add = useCallback((t: TopicDTO) => setTopics((cur) => [...cur, t]), []);
  return { topics, loading, error, reload, add };
}
