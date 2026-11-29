import {
  isFavorite,
  settleOverrides,
  toggleFavorite,
  type FavoriteOverride,
  type FavoriteOverrides,
  type ToggleDeps,
} from './favorites';

export interface FavoriteSnapshot {
  overrides: FavoriteOverrides;
  /** ids com pedido em andamento (o botão ignora toques até terminar) */
  pending: ReadonlySet<string>;
  /** último erro a mostrar (o `seq` muda a cada erro, mesmo com a mesma mensagem) */
  notice: { seq: number; message: string } | null;
}

export interface FavoriteStoreDeps {
  online(): boolean;
  patch: ToggleDeps['patch'];
  now(): number;
}

/** Armazém dos favoritos otimistas (sem React): `subscribe`/`getSnapshot` servem ao useSyncExternalStore. */
export function createFavoriteStore(deps: FavoriteStoreDeps) {
  let snap: FavoriteSnapshot = { overrides: new Map(), pending: new Set(), notice: null };
  let seq = 0;
  const listeners = new Set<() => void>();
  const set = (next: FavoriteSnapshot) => {
    snap = next;
    listeners.forEach((l) => l());
  };

  function apply(id: string, o: FavoriteOverride | null): void {
    const overrides = new Map(snap.overrides);
    if (o) overrides.set(id, o);
    else overrides.delete(id);
    set({ ...snap, overrides });
  }

  return {
    subscribe(l: () => void): () => void {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: (): FavoriteSnapshot => snap,

    /** Alterna o favorito de `ep` (otimista, com rollback). Sem efeito se já há pedido para ele. */
    async toggle(ep: { id: string; favorite?: boolean }): Promise<boolean> {
      if (snap.pending.has(ep.id)) return false;
      const current = isFavorite(ep, snap.overrides);
      const previous = snap.overrides.get(ep.id);
      set({ ...snap, pending: new Set(snap.pending).add(ep.id) });
      const result = await toggleFavorite(ep.id, current, previous, {
        online: deps.online(),
        patch: deps.patch,
        now: deps.now,
        apply,
      });
      const pending = new Set(snap.pending);
      pending.delete(ep.id);
      set({
        ...snap,
        pending,
        notice: result.ok ? snap.notice : { seq: ++seq, message: result.message },
      });
      return result.ok;
    },

    /** Uma leitura nova do servidor (começada em `loadStartedAt`) já reflete o que foi gravado antes dela. */
    settle(loadStartedAt: number, keep: ReadonlySet<string>): void {
      const overrides = settleOverrides(snap.overrides, loadStartedAt, keep, snap.pending);
      if (overrides !== snap.overrides) set({ ...snap, overrides });
    },

    dismissNotice(seqToClear: number): void {
      if (snap.notice?.seq === seqToClear) set({ ...snap, notice: null });
    },
  };
}

export type FavoriteStore = ReturnType<typeof createFavoriteStore>;
