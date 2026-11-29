import { markMany, type BulkAction, type BulkItem, type BulkProgress, type BulkResult, type BulkSync } from './bulk';

export type { BulkSync };

/** Temas com lote em andamento (neste carregamento do app): impede dois lotes sobre os mesmos ids. */
const running = new Set<string>();
export const isBulkRunning = (key: string): boolean => running.has(key);

export interface StartBulkOptions {
  sync: BulkSync;
  /** Reavaliado antes de cada escrita (ex.: o episódio que está tocando agora). */
  skip?: (id: string) => boolean;
  /** Quantos destes ids ficaram com ação pendente na fila durável (leitura do sync). */
  queued?: (ids: string[]) => Promise<number>;
  /** Estava sem rede ao começar: serve de sinal se a leitura da fila falhar. */
  offlineAtStart?: boolean;
  onProgress?: (p: BulkProgress) => void;
  onItem?: (id: string) => void;
}

export interface BulkRun {
  /** Para depois do episódio em andamento (a fila durável já tem o que foi marcado). */
  abort(): void;
  done: Promise<BulkResult & { queued?: number }>;
}

/**
 * Lote com registro por tema e cancelamento seguro: depois de `abort()` nenhum ouvinte é mais
 * chamado (a tela já saiu). Devolve null se já há lote deste tema em andamento.
 */
export function startBulk(key: string, items: BulkItem[], action: BulkAction, opts: StartBulkOptions): BulkRun | null {
  if (running.has(key)) return null;
  running.add(key);
  const ctl = new AbortController();
  const okIds: string[] = [];
  const live = () => !ctl.signal.aborted;
  const done = (async () => {
    try {
      const r = await markMany(items, action, {
        sync: opts.sync,
        signal: ctl.signal,
        skip: opts.skip,
        onItem: (id, ok) => {
          if (ok) okIds.push(id);
          if (live()) opts.onItem?.(id);
        },
        onProgress: (p) => {
          if (live()) opts.onProgress?.(p);
        },
      });
      let queued: number | undefined;
      if (okIds.length > 0) {
        try {
          queued = opts.queued ? await opts.queued(okIds) : opts.offlineAtStart ? okIds.length : 0;
        } catch {
          queued = opts.offlineAtStart ? okIds.length : 0;
        }
      }
      return { ...r, queued };
    } finally {
      running.delete(key);
    }
  })();
  return { abort: () => ctl.abort(), done };
}
