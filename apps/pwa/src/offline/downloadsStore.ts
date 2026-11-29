import type { EpisodeDTO } from '@appodcast/shared';
import { useSyncExternalStore } from 'react';
import { ApiError, getEpisode, listEpisodes } from '../api';
import { autoDownloadPrefs, type AutoDownloadPrefs } from './autoDownloadState';
import {
  Downloads,
  DownloadError,
  type AbsentStatus,
  type DownloadedEpisode,
  type DownloadsUsage,
} from './downloads';

export interface ActiveDownload {
  /** o episódio sendo baixado (a tela Downloads mostra título e capa dele) */
  episode: EpisodeDTO;
  received: number;
  total: number;
  /** na fila (esperando o anterior terminar) ou baixando de fato */
  status: 'queued' | 'downloading';
}

/** Instantâneo imutável: só muda de identidade quando algo mudou (serve ao useSyncExternalStore). */
export interface DownloadsSnapshot {
  /** o navegador tem Cache Storage; sem isso os botões de download nem aparecem */
  supported: boolean;
  /** o índice já foi lido (antes disso `items` está vazio por falta de leitura, não por não ter nada) */
  ready: boolean;
  /** baixados, do mais antigo para o mais novo */
  items: DownloadedEpisode[];
  byId: Readonly<Record<string, DownloadedEpisode>>;
  active: Readonly<Record<string, ActiveDownload>>;
  /** mensagem do último erro por episódio (some ao tentar de novo ou ao concluir) */
  errors: Readonly<Record<string, string>>;
  /** ids baixados numa versão antiga do áudio (a última reconciliação com o servidor) */
  stale: readonly string[];
  /** ids cujo arquivo o sistema removeu */
  missing: readonly string[];
  /** a versão atual do episódio no servidor, para "Atualizar" e "Baixar de novo" */
  fresh: Readonly<Record<string, EpisodeDTO>>;
  usage: DownloadsUsage;
  /** a última conferência recebeu uma lista vazia do servidor e manteve os downloads por segurança */
  listUnconfirmed: boolean;
}

const ABSENT_CHECK_TIMEOUT_MS = 8000;

export type DownloadsLike = Pick<Downloads, 'download' | 'remove' | 'list' | 'usage' | 'reconcile'>;

export type DownloadKind = 'none' | 'queued' | 'downloading' | 'done' | 'stale' | 'missing';

/** Estado de download de UM episódio (`ep` é o DTO que a tela tem: do servidor, ou o guardado). */
export function downloadStateOf(
  snap: DownloadsSnapshot,
  ep: Pick<EpisodeDTO, 'id' | 'audioVersion' | 'sizeBytes'>,
): { kind: DownloadKind; percent: number; error?: string } {
  const error = snap.errors[ep.id];
  const act = snap.active[ep.id];
  if (act) {
    const percent = act.total > 0 ? Math.min(100, Math.floor((act.received / act.total) * 100)) : 0;
    return { kind: act.status, percent, error };
  }
  const row = snap.byId[ep.id];
  if (!row) return { kind: 'none', percent: 0, error };
  if (snap.missing.includes(ep.id)) return { kind: 'missing', percent: 0, error };
  if (row.version !== ep.audioVersion || snap.stale.includes(ep.id)) return { kind: 'stale', percent: 100, error };
  return { kind: 'done', percent: 100, error };
}

const PROGRESS_MS = 250; // a barra de progresso re-renderiza no máximo ~4x por segundo

/** Cota estourada: Chrome/Firefox/Safari a reportam com nomes e códigos diferentes. */
export function isQuotaError(e: unknown): boolean {
  const x = e as { name?: string; code?: number } | null;
  return (
    x?.name === 'QuotaExceededError' || x?.name === 'NS_ERROR_DOM_QUOTA_REACHED' || x?.code === 22 || x?.code === 1014
  );
}

export function messageOf(e: unknown): string {
  if (e instanceof DownloadError) return e.message;
  if (isQuotaError(e)) return 'Sem espaço no aparelho. Apague downloads e tente de novo.';
  return 'Não foi possível baixar. Confira a conexão e tente de novo.';
}

/** Como terminou um `start`: a rotina de downloads automáticos precisa saber (cota estourada, cancelado). */
export interface StartOutcome {
  ok: boolean;
  /** cancelado (o usuário, ou a rotina ao desligar o tema) */
  aborted?: boolean;
  /** início recusado: este episódio já está em andamento (não é falha nem cancelamento) */
  busy?: boolean;
  /** só com `auto`: o usuário assumiu o download que a rotina automática iniciou */
  takenOver?: boolean;
  /** o erro, quando falhou */
  error?: unknown;
}

export class DownloadsStore {
  private snap: DownloadsSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly aborts = new Map<string, AbortController>();
  /** downloads em andamento que a rotina automática iniciou e ainda são dela (o usuário não assumiu) */
  private readonly autoOwned = new Set<string>();
  private lastEmit = 0;
  private reconciling: Promise<void> | null = null;
  private started = false;

  constructor(
    private readonly downloads: DownloadsLike,
    private readonly opts: {
      supported?: boolean;
      listAll?: () => Promise<EpisodeDTO[]>;
      /** Busca um episódio pelo id (a conferência de ausentes da lista de publicados). */
      getOne?: (id: string, signal: AbortSignal) => Promise<EpisodeDTO>;
      now?: () => number;
      isOnline?: () => boolean;
    } = {},
  ) {
    this.snap = {
      supported: opts.supported ?? Downloads.isSupported(),
      ready: false,
      items: [],
      byId: {},
      active: {},
      errors: {},
      stale: [],
      missing: [],
      fresh: {},
      usage: { count: 0, bytes: 0 },
      listUnconfirmed: false,
    };
  }

  // ------------------------------------------------------------------ observável

  getSnapshot = (): DownloadsSnapshot => this.snap;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    if (!this.started) {
      this.started = true;
      void this.refresh();
    }
    return () => this.listeners.delete(fn);
  };

  private set(patch: Partial<DownloadsSnapshot>): void {
    this.snap = { ...this.snap, ...patch };
    this.lastEmit = (this.opts.now ?? Date.now)();
    this.listeners.forEach((l) => l());
  }

  // ------------------------------------------------------------------ leitura

  /** Relê o índice e o uso de espaço. */
  async refresh(): Promise<void> {
    if (!this.snap.supported) {
      this.set({ ready: true });
      return;
    }
    try {
      const [items, usage] = await Promise.all([this.downloads.list(), this.downloads.usage()]);
      const byId: Record<string, DownloadedEpisode> = {};
      for (const r of items) byId[r.id] = r;
      this.set({ items, byId, usage, ready: true });
    } catch {
      this.set({ ready: true });
    }
  }

  // ------------------------------------------------------------------ ações

  /** Baixa (ou atualiza/rebaixa) um episódio. Resolve quando termina; nunca lança (o erro vai para `errors`). */
  async start(ep: EpisodeDTO, opts: { auto?: boolean } = {}): Promise<StartOutcome> {
    if (!this.snap.supported) return { ok: false };
    if (this.aborts.has(ep.id)) {
      // um início manual sobre um download automático em andamento o ADOTA: deixa de ser da rotina
      if (!opts.auto) this.autoOwned.delete(ep.id);
      return { ok: false, busy: true };
    }
    if (opts.auto) this.autoOwned.add(ep.id);
    let outcome: StartOutcome = { ok: true };
    const ac = new AbortController();
    this.aborts.set(ep.id, ac);
    const { [ep.id]: _gone, ...restErrors } = this.snap.errors;
    void _gone;
    this.set({
      active: { ...this.snap.active, [ep.id]: { episode: ep, received: 0, total: ep.sizeBytes, status: 'queued' } },
      errors: restErrors,
    });
    try {
      await this.downloads.download(
        ep,
        (received, total) => {
          const prev = this.snap.active[ep.id];
          if (!prev) return;
          const first = prev.status === 'queued';
          const done = received >= total;
          const now = (this.opts.now ?? Date.now)();
          if (!first && !done && now - this.lastEmit < PROGRESS_MS) return;
          this.set({ active: { ...this.snap.active, [ep.id]: { episode: ep, received, total, status: 'downloading' } } });
        },
        ac.signal,
      );
      const { [ep.id]: _f, ...fresh } = this.snap.fresh;
      void _f;
      this.set({
        stale: this.snap.stale.filter((id) => id !== ep.id),
        missing: this.snap.missing.filter((id) => id !== ep.id),
        fresh,
      });
    } catch (e) {
      if (ac.signal.aborted) outcome = { ok: false, aborted: true };
      else {
        outcome = { ok: false, error: e };
        this.set({ errors: { ...this.snap.errors, [ep.id]: messageOf(e) } });
      }
    } finally {
      this.aborts.delete(ep.id);
      const stillAuto = this.autoOwned.delete(ep.id);
      if (opts.auto && !stillAuto) outcome = { ...outcome, takenOver: true };
      const { [ep.id]: _a, ...active } = this.snap.active;
      void _a;
      this.set({ active });
      await this.refresh();
    }
    return outcome;
  }

  /** Enfileira todos os que ainda não estão baixados (na versão atual) nem em andamento. */
  async startMany(eps: EpisodeDTO[]): Promise<void> {
    const todo = eps.filter((e) => {
      const k = downloadStateOf(this.snap, e).kind;
      return k === 'none' || k === 'stale' || k === 'missing';
    });
    await Promise.all(todo.map((e) => this.start(e)));
  }

  cancel(id: string): void {
    this.aborts.get(id)?.abort();
  }

  /** Cancela só se o download ainda for da rotina automática (nunca um que o usuário iniciou ou assumiu). */
  cancelAuto(id: string): void {
    if (this.autoOwned.has(id)) this.cancel(id);
  }

  async remove(id: string): Promise<void> {
    this.cancel(id);
    try {
      await this.downloads.remove(id);
    } finally {
      this.set({
        stale: this.snap.stale.filter((x) => x !== id),
        missing: this.snap.missing.filter((x) => x !== id),
      });
      await this.refresh();
    }
  }

  /**
   * Estado real de um episódio que não veio na lista de publicados: 404 = apagado, senão o DTO. Erro de
   * rede, 5xx, 401 ou tempo esgotado = 'unknown' (nunca remove o download).
   */
  private async checkAbsent(id: string): Promise<AbsentStatus> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), ABSENT_CHECK_TIMEOUT_MS);
    try {
      return await (this.opts.getOne ?? ((i, signal) => getEpisode(i, signal)))(id, ctrl.signal);
    } catch (e) {
      return e instanceof ApiError && e.status === 404 ? 'gone' : 'unknown';
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Confere os downloads com o servidor. Usa SEMPRE a lista completa e sem filtros de episódios
   * publicados (a Início e a Biblioteca filtrada mostram só um recorte: um episódio fora do recorte
   * não está apagado). Silencioso: sem rede ou com erro, não faz nada.
   */
  reconcileNow(): Promise<void> {
    if (this.reconciling) return this.reconciling;
    const online = this.opts.isOnline ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
    if (!this.snap.supported || !online()) return Promise.resolve();
    const run = async () => {
      if ((await this.downloads.list()).length === 0) return;
      const all = await (this.opts.listAll ?? (() => listEpisodes({})))();
      const r = await this.downloads.reconcile(all, (id) => this.checkAbsent(id));
      const byId = new Map(all.map((e) => [e.id, e]));
      const fresh: Record<string, EpisodeDTO> = {};
      for (const id of [...r.stale, ...r.missing]) {
        const e = byId.get(id);
        if (e) fresh[id] = e;
      }
      this.set({ stale: r.stale, missing: r.missing, fresh, listUnconfirmed: r.skipped === 'empty-list' });
      await this.refresh();
    };
    this.reconciling = run()
      .catch(() => undefined)
      .finally(() => {
        this.reconciling = null;
      });
    return this.reconciling;
  }
}

// ------------------------------------------------------------------ instância do app

let instance: DownloadsStore | null = null;
let downloadsInstance: Downloads | null = null;

/** O motor de downloads do app (criado no primeiro uso; o player o usa para limpar episódios apagados). */
export function downloadsEngine(): Downloads {
  return (downloadsInstance ??= new Downloads());
}

export function downloadsStore(): DownloadsStore {
  return (instance ??= new DownloadsStore(downloadsEngine()));
}

/**
 * Ações estáveis para a UI (não mudam entre renders). Estas são as ações MANUAIS do ouvinte: remover
 * grava o episódio como "dispensado" (o download automático não o baixa de novo) e baixar à mão
 * limpa essa marca. A rotina automática e o reconcile usam o store/motor direto, sem passar por aqui.
 */
export function createDownloadsActions(
  store: () => DownloadsStore,
  prefs: () => Pick<AutoDownloadPrefs, 'dismiss' | 'undismiss'>,
) {
  return {
    start: (ep: EpisodeDTO) => {
      prefs().undismiss([ep.id]);
      return store().start(ep);
    },
    startMany: (eps: EpisodeDTO[]) => {
      prefs().undismiss(eps.map((e) => e.id));
      return store().startMany(eps);
    },
    cancel: (id: string) => store().cancel(id),
    remove: (id: string) => {
      prefs().dismiss(id);
      return store().remove(id);
    },
    reconcileNow: () => store().reconcileNow(),
    refresh: () => store().refresh(),
  };
}

export const downloadsActions = createDownloadsActions(downloadsStore, autoDownloadPrefs);

/** Estado compartilhado dos downloads (um só para o app inteiro). */
export function useDownloads(): DownloadsSnapshot {
  const s = downloadsStore();
  return useSyncExternalStore(s.subscribe, s.getSnapshot, s.getSnapshot);
}

let syncStarted = false;
/**
 * Confere os downloads com o servidor agora e sempre que a rede volta. Chamado quando a sessão
 * está confirmada (Layout). Nunca baixa nada sozinho: só remove o que o servidor apagou e marca o que mudou.
 */
export function startDownloadsSync(): void {
  void downloadsStore().reconcileNow();
  if (syncStarted || typeof window === 'undefined') return;
  syncStarted = true;
  window.addEventListener('online', () => void downloadsStore().reconcileNow());
}
