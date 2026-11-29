import { useCallback, useEffect, useRef, useState } from 'react';
import { getPlayerState } from '../player/playerStore';
import type { BulkAction, BulkItem, BulkProgress, BulkResult } from './bulk';
import { isBulkRunning, startBulk, type BulkRun } from './bulkRunner';
import { progressSync } from './instance';

export type BulkState =
  | { phase: 'idle' }
  | { phase: 'running'; action: BulkAction; progress: BulkProgress; cancelling: boolean }
  | { phase: 'done'; action: BulkAction; result: BulkResult };

/**
 * Lote por tema (`key`). Ao desmontar OU trocar de tema o lote é abortado (o episódio em
 * andamento termina; o que já foi marcado está na fila durável) e a tela volta a "idle", então um
 * painel do tema A nunca aparece no tema B. Um lote do mesmo tema já em andamento (outra
 * montagem) bloqueia um segundo (`blocked`). O episódio que está tocando é pulado, reavaliado
 * antes de cada escrita.
 */
export function useBulkMark(key: string, onItem?: (id: string) => void, onFinish?: () => void) {
  const [state, setState] = useState<BulkState>({ phase: 'idle' });
  const [, tick] = useState(0);
  const run = useRef<BulkRun | null>(null);
  const cbs = useRef({ onItem, onFinish });
  cbs.current = { onItem, onFinish };

  useEffect(() => {
    setState({ phase: 'idle' });
    return () => {
      run.current?.abort();
      run.current = null;
    };
  }, [key]);

  const own = state.phase === 'running';
  const blocked = !own && isBulkRunning(key);
  useEffect(() => {
    if (!blocked) return;
    const t = setInterval(() => tick((n) => n + 1), 400);
    return () => clearInterval(t);
  }, [blocked]);

  const start = useCallback(
    (items: BulkItem[], action: BulkAction, offlineAtStart: boolean) => {
      if (run.current || items.length === 0) return;
      const r = startBulk(key, items, action, {
        sync: progressSync,
        skip: (id) => getPlayerState().current?.id === id,
        queued: (ids) => progressSync.queuedActions(ids),
        offlineAtStart,
        onItem: (id) => cbs.current.onItem?.(id),
        onProgress: (progress) => setState((s) => (s.phase === 'running' ? { ...s, progress } : s)),
      });
      if (!r) return; // já há um lote deste tema
      run.current = r;
      setState({
        phase: 'running',
        action,
        cancelling: false,
        progress: { processed: 0, total: items.length, done: 0, failed: 0 },
      });
      void r.done.then((result) => {
        if (run.current !== r) return; // desmontou ou trocou de tema: nada de setState
        run.current = null;
        setState({ phase: 'done', action, result });
        cbs.current.onFinish?.();
      });
    },
    [key],
  );

  const cancel = useCallback(() => {
    run.current?.abort();
    setState((s) => (s.phase === 'running' ? { ...s, cancelling: true } : s));
  }, []);
  const dismiss = useCallback(() => setState({ phase: 'idle' }), []);

  return { state, start, cancel, dismiss, blocked };
}
