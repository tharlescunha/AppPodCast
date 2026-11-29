import type { EpisodeDTO, ProgressDTO } from '@appodcast/shared';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { progressSync } from './instance';
import { overlayEpisodes } from './overlay';

/**
 * Lista de episódios com o estado LOCAL por cima do servidor (marcações em lote, inclusive
 * offline, aparecem na hora). `refresh(id)` relê um episódio depois de uma marcação.
 */
export function useLocalProgress(items: EpisodeDTO[] | undefined) {
  const [rows, setRows] = useState<ReadonlyMap<string, ProgressDTO>>(new Map());

  useEffect(() => {
    if (!items || items.length === 0) return;
    let live = true;
    void progressSync.peek(items.map((e) => e.id)).then((m) => {
      if (live) setRows(m);
    });
    return () => {
      live = false;
    };
  }, [items]);

  const refresh = useCallback((id: string) => {
    void progressSync.peek([id]).then((m) => {
      const row = m.get(id);
      if (row) setRows((prev) => new Map(prev).set(id, row));
    });
  }, []);

  const view = useMemo(() => overlayEpisodes(items, rows), [items, rows]);
  return { view, refresh };
}
