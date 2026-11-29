import { useCallback, useRef, useState } from 'react';
import { markMany, type BulkAction, type BulkItem, type BulkProgress, type BulkResult } from './bulk';
import { progressSync } from './instance';

export type BulkState =
  | { phase: 'idle' }
  | { phase: 'running'; action: BulkAction; progress: BulkProgress; cancelling: boolean }
  | { phase: 'done'; action: BulkAction; result: BulkResult };

/** Roda `markMany` com o ProgressSync do app e expõe progresso, cancelamento e resumo. */
export function useBulkMark(onItem?: (id: string) => void, onFinish?: () => void) {
  const [state, setState] = useState<BulkState>({ phase: 'idle' });
  const ctl = useRef<AbortController | null>(null);
  const cbs = useRef({ onItem, onFinish });
  cbs.current = { onItem, onFinish };

  const start = useCallback(async (items: BulkItem[], action: BulkAction) => {
    if (ctl.current || items.length === 0) return;
    const c = new AbortController();
    ctl.current = c;
    setState({
      phase: 'running',
      action,
      cancelling: false,
      progress: { processed: 0, total: items.length, done: 0, failed: 0 },
    });
    const result = await markMany(items, action, {
      sync: progressSync,
      signal: c.signal,
      onItem: (id) => cbs.current.onItem?.(id),
      onProgress: (progress) => setState((s) => (s.phase === 'running' ? { ...s, progress } : s)),
    });
    ctl.current = null;
    setState({ phase: 'done', action, result });
    cbs.current.onFinish?.();
  }, []);

  const cancel = useCallback(() => {
    ctl.current?.abort();
    setState((s) => (s.phase === 'running' ? { ...s, cancelling: true } : s));
  }, []);
  const dismiss = useCallback(() => setState({ phase: 'idle' }), []);

  return { state, start, cancel, dismiss };
}
