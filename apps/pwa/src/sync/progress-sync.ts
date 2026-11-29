import type { ProgressDTO } from '@appodcast/shared';
import type { ProgressStore, QueueAction } from './progress-store';

export interface ProgressApi {
  putProgress(
    episodeId: string,
    body: { positionSeconds: number; clientUpdatedAt: number },
  ): Promise<ProgressDTO>;
  getAllProgress(): Promise<ProgressDTO[]>;
  complete(episodeId: string): Promise<ProgressDTO>;
  reset(episodeId: string): Promise<ProgressDTO>;
}

type Listenable = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
/** Ambiente injetável de `start()` (testes em node não têm window/document). */
export interface SyncEnv {
  window?: Listenable;
  document?: Listenable & { visibilityState?: string };
}

export interface ProgressSyncOptions {
  /** Intervalo mínimo entre envios de posição por episódio (padrão 10 s). */
  throttleMs?: number;
  /** Chamado (sem lançar) quando o servidor recusa com 4xx não descartável (ex.: 400/403/413). */
  onError?: (err: unknown, ctx: { episodeId: string }) => void;
}

interface EpState {
  id: string;
  /** Cópia local (a mais recente que conhecemos, já mesclada). */
  row: ProgressDTO | null;
  /** Maior clientUpdatedAt já visto do servidor para este episódio. */
  known: number;
  /** clientUpdatedAt de um reset local ainda não confirmado pelo servidor (0 = nenhum). */
  resetAt: number;
  /** Há posição local ainda não enviada. */
  dirty: boolean;
  lastSentAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  /** Operações de rede do episódio, uma por vez e em ordem. */
  chain: Promise<unknown>;
  /** Gravações locais (IndexedDB), em ordem. */
  persistChain: Promise<unknown>;
  loaded: Promise<void> | null;
}

function statusOf(err: unknown): number | null {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === 'number' ? s : null;
}

/** Só 404 (episódio não existe) e 422 (corpo inválido) são descartados: reenviar nunca resolveria. */
function isPermanent(err: unknown): boolean {
  const s = statusOf(err);
  return s === 404 || s === 422;
}

/**
 * Posição de retomada de uma linha: a gravada; concluída e parada em >= 95% de uma duração
 * conhecida volta ao 0 (ouvir de novo começa do início). Usada por `resume()` e pelo player.
 */
export function resumePosition(
  row: { positionSeconds: number; completed?: boolean } | null | undefined,
  durationSeconds?: number | null,
): number {
  if (!row) return 0;
  if (row.completed && durationSeconds && durationSeconds > 0 && row.positionSeconds >= 0.95 * durationSeconds) {
    return 0;
  }
  return row.positionSeconds;
}

/** Máximo que um carimbo novo pode passar do último carimbo do servidor (relógio adiantado). */
export const MAX_AHEAD_MS = 60_000;
/** Quanto `resume()` espera por um pull em andamento antes de usar o que já tem. */
export const RESUME_WAIT_MS = 2500;
/** Intervalo mínimo entre syncs disparados por visible/focus/pageshow. */
export const VISIBLE_SYNC_MIN_MS = 5000;

/**
 * Sincronização de progresso offline-first. Regras de mesclagem (o servidor é a referência;
 * `clientUpdatedAt` é o relógio de desempate):
 *
 * 1. Carimbo de escrita do cliente, por episódio:
 *    `max(now(), conhecidoDoServidor + 1, últimoLocal + 1)` — monotônico e nunca abaixo do que o
 *    servidor já gravou (reset/complete usam a hora do SERVIDOR; um celular com relógio atrasado
 *    teria as escritas ignoradas por minutos). O "conhecido" vem de PUT/GET/reset/complete/pull.
 * 2. `pull` (GET) por episódio:
 *    - servidor MAIS NOVO (clientUpdatedAt maior): vence por inteiro, INCLUSIVE completed=false
 *      (é assim que um reset em outro aparelho desmarca "ouvido"); a fila local mais velha cai;
 *    - local mais novo ou igual: o local é mantido e `completed` é pegajoso
 *      (local OU remoto), exceto remoto concluído mais velho que um reset local ainda pendente;
 *      se o local é mais novo, é reenviado (respeitando ação pendente primeiro).
 * 3. Resposta de PUT: se o servidor devolveu a nossa escrita (aceita), vale a linha dele com
 *    `completed` pegajoso; se devolveu uma linha MAIS NOVA que a enviada (escrita velha), a linha do
 *    servidor vence por inteiro (como no pull); se já existe escrita local mais nova que a resposta
 *    (record durante o envio), o local fica, com `completed` pegajoso.
 * 4. Resposta de complete/reset é autoritativa (adotada por inteiro) salvo se já há escrita local
 *    posterior à ação.
 * 5. Ordem por episódio: ação pendente (complete/reset) sempre chega ao servidor antes de qualquer
 *    posição; reset supersede posições pendentes mais velhas.
 */
export class ProgressSync {
  private readonly states = new Map<string, EpState>();
  private readonly throttleMs: number;
  private readonly onError: NonNullable<ProgressSyncOptions['onError']>;
  /** Syncs/pulls em andamento (o `resume()` espera por eles, com limite). */
  private readonly pulling = new Set<Promise<unknown>>();
  private readonly pullListeners = new Set<(changed: ProgressDTO[]) => void>();
  private lastVisibleSyncAt = -Infinity;

  constructor(
    private readonly store: ProgressStore,
    private readonly api: ProgressApi,
    private readonly now: () => number = Date.now,
    opts: ProgressSyncOptions = {},
  ) {
    this.throttleMs = opts.throttleMs ?? 10_000;
    this.onError =
      opts.onError ??
      ((err, ctx) => console.warn(`[progress-sync] servidor recusou ${ctx.episodeId}:`, err));
  }

  // ---------------------------------------------------------------- estado

  private state(id: string): EpState {
    let st = this.states.get(id);
    if (!st) {
      st = {
        id,
        row: null,
        known: 0,
        resetAt: 0,
        dirty: false,
        lastSentAt: null,
        timer: null,
        chain: Promise.resolve(),
        persistChain: Promise.resolve(),
        loaded: null,
      };
      this.states.set(id, st);
    }
    return st;
  }

  private load(id: string): Promise<void> {
    const st = this.state(id);
    st.loaded ??= this.doLoad(st);
    return st.loaded;
  }

  private async doLoad(st: EpState): Promise<void> {
    const [stored, entry] = await Promise.all([this.store.get(st.id), this.store.peekQueue(st.id)]);
    if (entry?.action?.kind === 'reset') {
      st.resetAt = Math.max(st.resetAt, entry.action.progress.clientUpdatedAt);
    }
    if (!stored) return;
    if (!st.row) {
      st.row = stored;
      return;
    }
    // `record` chegou antes da leitura: a posição é a dele; o resto (concluído, contagem) é do disco.
    st.row = {
      ...st.row,
      completed: stored.completed,
      playCount: stored.playCount,
      clientUpdatedAt: Math.max(st.row.clientUpdatedAt, stored.clientUpdatedAt + 1),
    };
  }

  private persist(st: EpState): void {
    st.persistChain = st.persistChain
      .then(() => this.load(st.id))
      .then(() => (st.row ? this.store.put(st.row) : undefined))
      .catch(() => undefined);
  }

  /** Executa `fn` depois das operações de rede anteriores do episódio. */
  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const st = this.state(id);
    const p = st.chain.then(fn);
    st.chain = p.catch(() => undefined);
    return p;
  }

  /** Aguarda operações de rede e gravações locais em andamento (útil em testes e no encerramento). */
  async whenIdle(): Promise<void> {
    for (;;) {
      const snap = [...this.states.values()].flatMap((s) => [s.chain, s.persistChain]);
      await Promise.all(snap);
      const again = [...this.states.values()].flatMap((s) => [s.chain, s.persistChain]);
      if (again.length === snap.length && again.every((p, i) => p === snap[i])) return;
    }
  }

  private stamp(st: EpState): number {
    // novo = max(known+1, últimoLocal+1, base), com base = now() limitado a known+60 s quando já
    // conhecemos o servidor (um relógio adiantado não cunha carimbos no futuro distante).
    const base = st.known > 0 ? Math.min(this.now(), st.known + MAX_AHEAD_MS) : this.now();
    return Math.max(base, st.known + 1, (st.row?.clientUpdatedAt ?? 0) + 1);
  }

  // ---------------------------------------------------------------- gravação local + throttle

  /** Grava a posição localmente na hora e agenda o envio (no máx. 1 por `throttleMs` por episódio). */
  record(episodeId: string, positionSeconds: number): void {
    try {
      if (!Number.isFinite(positionSeconds)) return;
      const st = this.state(episodeId);
      const prev = st.row;
      st.row = {
        episodeId,
        positionSeconds: Math.max(0, positionSeconds),
        completed: prev?.completed ?? false,
        playCount: prev?.playCount ?? 0,
        clientUpdatedAt: this.stamp(st),
        lastPlayedAt: new Date(this.now()).toISOString(),
      };
      st.dirty = true;
      this.persist(st);
      void this.load(episodeId).catch(() => undefined);
      this.schedule(st);
    } catch {
      /* o player nunca pode quebrar por causa do progresso */
    }
  }

  /**
   * Throttle com borda de subida + final: o 1.º `record` da janela envia na hora; os seguintes só
   * marcam pendente e um único timer envia a ÚLTIMA posição quando a janela fecha.
   */
  private schedule(st: EpState): void {
    if (st.timer) return;
    const elapsed = st.lastSentAt === null ? Infinity : this.now() - st.lastSentAt;
    const wait = Math.min(this.throttleMs, Math.max(0, this.throttleMs - elapsed));
    if (wait === 0) {
      this.fire(st);
      return;
    }
    st.timer = setTimeout(() => {
      st.timer = null;
      this.fire(st);
    }, wait);
  }

  private fire(st: EpState): void {
    st.lastSentAt = this.now();
    void this.serial(st.id, () => this.sendPending(st.id)).catch(() => undefined);
  }

  /** Envia a posição local pendente (ou, havendo ação pendente, a ação e depois a posição). */
  private async sendPending(id: string): Promise<void> {
    const st = this.state(id);
    await this.load(id);
    if (!st.dirty || !st.row) return;
    st.dirty = false;
    const row = st.row;
    try {
      const entry = await this.store.peekQueue(id);
      if (entry?.action) {
        // Posição nunca passa na frente de uma ação pendente: entra na fila e o drain do episódio
        // envia ação -> posição. Falhas ficam na fila.
        await this.store.queue(row);
        await this.store.drainQueue((p, a) => this.sendEntry(p, a), id);
        return;
      }
      await this.sendEntry(row, null);
    } catch {
      await this.store.queue(st.row ?? row);
    }
  }

  /** Envia ao servidor (rejeita em falha transitória, para a fila manter a entrada). */
  private async sendEntry(p: ProgressDTO, action: QueueAction | null): Promise<void> {
    const st = this.state(p.episodeId);
    await this.load(p.episodeId);
    try {
      if (action === null) {
        let row = p;
        if (p.clientUpdatedAt <= st.known) {
          // Só a linha ATUAL do episódio pode ser recarimbada (relógio atrasado após reset/complete).
          // Uma escrita já superada por outra mais nova nunca volta à vida: descarta.
          if (st.row && st.row.clientUpdatedAt === p.clientUpdatedAt) row = this.restampIfStale(st, p);
          else return;
        }
        const resp = await this.api.putProgress(row.episodeId, {
          positionSeconds: row.positionSeconds,
          clientUpdatedAt: row.clientUpdatedAt,
        });
        this.applyPutResponse(st, resp, row);
        // posições enfileiradas até este carimbo foram superadas por esta escrita
        await this.store.clearQueuedPositions(row.episodeId, row.clientUpdatedAt);
      } else {
        const resp =
          action === 'complete' ? await this.api.complete(p.episodeId) : await this.api.reset(p.episodeId);
        this.applyActionResponse(st, resp, action, p);
      }
    } catch (err) {
      if (!isPermanent(err)) {
        const s = statusOf(err);
        if (s !== null && s >= 400 && s < 500 && s !== 401 && s !== 408 && s !== 429) {
          try {
            this.onError(err, { episodeId: p.episodeId });
          } catch {
            /* callback do app nunca derruba a sync */
          }
        }
        throw err; // fica na fila; sem laço quente: só o próximo gatilho tenta de novo
      }
      if (action === 'reset' && st.resetAt <= p.clientUpdatedAt) st.resetAt = 0;
    }
  }

  /** Escrita cujo carimbo não passa do que o servidor já gravou seria ignorada: sobe o carimbo. */
  private restampIfStale(st: EpState, p: ProgressDTO): ProgressDTO {
    if (p.clientUpdatedAt > st.known) return p;
    const next = { ...p, clientUpdatedAt: Math.max(this.now(), st.known + 1, p.clientUpdatedAt + 1) };
    if (st.row && st.row.clientUpdatedAt === p.clientUpdatedAt) {
      st.row = next;
      this.persist(st);
    }
    return next;
  }

  // ---------------------------------------------------------------- mesclagem

  private applyPutResponse(st: EpState, resp: ProgressDTO, sent: ProgressDTO): void {
    st.known = Math.max(st.known, resp.clientUpdatedAt);
    const local = st.row;
    if (local && local.clientUpdatedAt > sent.clientUpdatedAt) {
      // há escrita local mais nova (record durante o envio): fica, com completed pegajoso
      st.row = {
        ...local,
        completed: local.completed || (resp.completed && resp.clientUpdatedAt > st.resetAt),
        playCount: Math.max(local.playCount, resp.playCount),
      };
    } else if (
      resp.clientUpdatedAt > sent.clientUpdatedAt ||
      (resp.clientUpdatedAt < sent.clientUpdatedAt && resp.positionSeconds !== sent.positionSeconds)
    ) {
      // escrita recusada: o servidor tem linha mais nova (outro aparelho/reset) e vence por inteiro
      st.row = { ...resp };
      if (local) void this.store.clearQueuedPositions(st.id, local.clientUpdatedAt).catch(() => undefined);
      this.notifyPulled([st.row]); // o player pausado em outra posição precisa ir para a do servidor
    } else {
      // nossa escrita aceita (carimbo igual, ou MENOR porque o servidor limitou um carimbo futuro:
      // mesma posição): adota o carimbo do servidor, rebaixando o nosso. completed pegajoso.
      st.row = { ...resp, completed: resp.completed || !!local?.completed };
    }
    this.persist(st);
  }

  private applyActionResponse(st: EpState, resp: ProgressDTO, kind: QueueAction, intent: ProgressDTO): void {
    st.known = Math.max(st.known, resp.clientUpdatedAt);
    if (kind === 'reset' && st.resetAt <= intent.clientUpdatedAt) st.resetAt = 0;
    const local = st.row;
    if (!local || local.clientUpdatedAt <= intent.clientUpdatedAt) {
      st.row = { ...resp }; // autoritativo (reset => completed=false, posição 0)
      if (resp.positionSeconds !== intent.positionSeconds) this.notifyPulled([st.row]);
    } else {
      st.row = { ...local, playCount: Math.max(local.playCount, resp.playCount) };
    }
    this.persist(st);
  }

  // ---------------------------------------------------------------- API pública

  /** Envia já a última posição pendente de todos os episódios (pausa, fim, hidden, pagehide). */
  async flush(): Promise<void> {
    const jobs: Promise<unknown>[] = [];
    const touched: string[] = [];
    for (const st of this.states.values()) {
      if (st.timer) {
        clearTimeout(st.timer);
        st.timer = null;
      }
      if (!st.dirty) continue;
      st.lastSentAt = this.now();
      touched.push(st.id);
      jobs.push(this.serial(st.id, () => this.sendPending(st.id)).catch(() => undefined));
    }
    await Promise.all(jobs);
    await this.persisted(touched);
  }

  /** Reenvia a fila durável (ação antes da posição, do mais antigo ao mais novo). */
  async drain(): Promise<void> {
    try {
      await this.store.drainQueue((p, a) => this.serial(p.episodeId, () => this.sendEntry(p, a)));
    } catch {
      /* falhas ficam na fila */
    }
  }

  /** drain e depois pull (o que o evento `online` dispara; o app também pode chamar ao abrir). */
  async sync(): Promise<void> {
    await this.track(async () => {
      await this.drain();
      await this.pullInner();
    });
  }

  /** Registra uma operação de rede de "ida e volta" para o `resume()` poder esperar por ela. */
  private track<T>(fn: () => Promise<T>): Promise<T> {
    const p = fn();
    const done = p.then(
      () => undefined,
      () => undefined,
    );
    this.pulling.add(done);
    void done.then(() => this.pulling.delete(done));
    return p;
  }

  /** Espera (no máx. `ms`) o sync/pull em andamento; sem nenhum, resolve já. Nunca lança. */
  async waitForPull(ms: number = RESUME_WAIT_MS): Promise<void> {
    if (this.pulling.size === 0) return;
    const all = Promise.all([...this.pulling]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((r) => {
      timer = setTimeout(r, ms);
    });
    await Promise.race([all, timeout]);
    if (timer !== undefined) clearTimeout(timer);
  }

  /** Há sync/pull em andamento agora. */
  isPulling(): boolean {
    return this.pulling.size > 0;
  }

  /** Avisa (depois de cada pull) quais linhas o servidor trocou por inteiro. Devolve o cancelamento. */
  onPulled(fn: (changed: ProgressDTO[]) => void): () => void {
    this.pullListeners.add(fn);
    return () => void this.pullListeners.delete(fn);
  }

  /**
   * Mescla GET /api/progress (regras no comentário da classe). Falha de rede não lança.
   * Devolve os ids cuja linha o servidor trocou (mais nova que a local ou sem cópia local).
   */
  pull(): Promise<string[]> {
    return this.track(() => this.pullInner());
  }

  private async pullInner(): Promise<string[]> {
    let remote: ProgressDTO[];
    try {
      remote = await this.api.getAllProgress();
    } catch {
      return [];
    }
    await Promise.all(remote.map((r) => this.load(r.episodeId).catch(() => undefined)));
    const pendingActions = new Set<string>();
    try {
      for (const e of await this.store.listQueue()) if (e.action) pendingActions.add(e.episodeId);
    } catch {
      /* sem fila legível: segue sem intenções */
    }
    const resend: string[] = [];
    const clears: Promise<unknown>[] = [];
    const changed: ProgressDTO[] = [];
    for (const r of remote) {
      const st = this.state(r.episodeId);
      st.known = Math.max(st.known, r.clientUpdatedAt);
      const local = st.row;
      if (local && pendingActions.has(r.episodeId)) {
        // Intenção do usuário (ouvido/não ouvido) ainda não confirmada: a tela continua mostrando
        // a intenção e o replay (drain) decide no servidor. O pull não a descarta nem a sobrescreve.
        st.row = { ...local, playCount: Math.max(local.playCount, r.playCount) };
        this.persist(st);
        continue;
      }
      if (!local) {
        st.row = { ...r };
        changed.push(st.row);
      } else if (r.clientUpdatedAt > local.clientUpdatedAt) {
        st.row = { ...r };
        changed.push(st.row);
        st.dirty = false;
        // só POSIÇÕES que o servidor supera; ações pendentes nunca são removidas aqui
        clears.push(this.store.clearQueuedPositions(st.id, local.clientUpdatedAt));
      } else {
        st.row = {
          ...local,
          completed: local.completed || (r.completed && r.clientUpdatedAt > st.resetAt),
          playCount: Math.max(local.playCount, r.playCount),
        };
        if (local.clientUpdatedAt > r.clientUpdatedAt) {
          st.dirty = true;
          resend.push(st.id);
        }
      }
      this.persist(st);
    }
    await Promise.all(clears);
    await Promise.all(
      resend.map((id) => this.serial(id, () => this.sendPending(id)).catch(() => undefined)),
    );
    await this.persisted(remote.map((r) => r.episodeId));
    this.notifyPulled(changed);
    return changed.map((c) => c.episodeId);
  }

  /** Avisa os ouvintes que o servidor trocou estas linhas (pull, PUT rejeitado, ação com outra posição). */
  private notifyPulled(rows: ProgressDTO[]): void {
    if (rows.length === 0) return;
    for (const fn of [...this.pullListeners]) {
      try {
        fn(rows.map((r) => ({ ...r })));
      } catch {
        /* ouvinte do app nunca derruba a sync */
      }
    }
  }

  /** Espera as gravações locais pendentes dos episódios (a API pública só resolve com o disco em dia). */
  private async persisted(ids: string[]): Promise<void> {
    await Promise.all(ids.map((id) => this.state(id).persistChain));
  }

  /**
   * Posição para retomar: a cópia local já mesclada com o servidor. Se há sync/pull em andamento
   * (abertura do app, volta ao primeiro plano), espera por ele até `RESUME_WAIT_MS` — só o ALVO do
   * seek espera; o `audio.play()` do player já foi chamado dentro do gesto. Nunca lança.
   * Episódio concluído devolve a posição gravada (a conclusão grava posição = duração, e o player
   * recomeça do 0 quando a posição está a menos de 5 s do fim); sem progresso, 0.
   */
  async resume(episodeId: string, durationSeconds?: number | null): Promise<number> {
    try {
      await this.load(episodeId);
    } catch {
      /* usa o que houver em memória */
    }
    try {
      await this.waitForPull();
    } catch {
      /* segue com o local */
    }
    return resumePosition(this.state(episodeId).row, durationSeconds);
  }

  /**
   * Somente leitura: a cópia local (a mais recente que conhecemos, inclusive o que ainda está na
   * fila offline) dos episódios pedidos. Usada pelas listas para mostrar o estado local por cima
   * do DTO do servidor. Não altera nada; ids sem cópia local ficam de fora. Nunca lança.
   */
  async peek(ids: string[]): Promise<Map<string, ProgressDTO>> {
    const out = new Map<string, ProgressDTO>();
    await Promise.all(
      ids.map(async (id) => {
        try {
          await this.load(id);
          const row = this.state(id).row;
          if (row) out.set(id, row);
        } catch {
          /* sem leitura local: a lista segue com os dados do servidor */
        }
      }),
    );
    return out;
  }

  /**
   * Somente leitura: quantos destes episódios ainda têm uma ação (ouvido/não ouvido) na fila
   * durável, esperando o servidor. Falha de leitura conta como 0 para o episódio.
   */
  async queuedActions(ids: string[]): Promise<number> {
    const flags = await Promise.all(
      ids.map((id) =>
        this.store.peekQueue(id).then(
          (e) => (e?.action ? 1 : 0) as number,
          () => 0,
        ),
      ),
    );
    return flags.reduce((a, b) => a + b, 0);
  }

  /** `durationSeconds` (se conhecida) vira a posição local, como o servidor faz em /complete. */
  markCompleted(episodeId: string, durationSeconds?: number | null): Promise<void> {
    return this.intent(episodeId, 'complete', durationSeconds);
  }

  markUnheard(episodeId: string): Promise<void> {
    return this.intent(episodeId, 'reset');
  }

  /** Atualiza o local na hora, grava a intenção na fila durável e tenta enviá-la já. */
  private async intent(episodeId: string, kind: QueueAction, durationSeconds?: number | null): Promise<void> {
    try {
      const st = this.state(episodeId);
      await this.load(episodeId);
      const prev = st.row;
      const ts = this.stamp(st);
      const row: ProgressDTO = {
        episodeId,
        positionSeconds:
          kind === 'reset'
            ? 0
            : durationSeconds != null && Number.isFinite(durationSeconds) && durationSeconds > 0
              ? durationSeconds
              : (prev?.positionSeconds ?? 0),
        completed: kind === 'complete',
        playCount: prev?.playCount ?? 0,
        clientUpdatedAt: ts,
        lastPlayedAt: prev?.lastPlayedAt ?? new Date(this.now()).toISOString(),
      };
      st.row = row;
      st.dirty = false; // a ação supersede a posição pendente
      if (kind === 'reset') st.resetAt = ts;
      this.persist(st);
      await this.serial(episodeId, async () => {
        await this.store.queueAction(kind, row);
        await this.store.drainQueue((p, a) => this.sendEntry(p, a), episodeId);
      });
    } catch {
      /* local já atualizado; a fila reenvia depois */
    }
    await this.persisted([episodeId]);
  }

  /** Liga online / visibilitychange / pagehide. Devolve a função que desliga tudo. */
  start(env?: SyncEnv): () => void {
    const win = env ? env.window : typeof window !== 'undefined' ? window : undefined;
    const doc = env ? env.document : typeof document !== 'undefined' ? document : undefined;
    const onOnline = () => void this.sync().catch(() => undefined);
    const onHide = () => void this.flush().catch(() => undefined);
    // Voltou ao primeiro plano (o PWA ficou em memória enquanto outro aparelho avançou): drena e
    // busca o progresso do servidor. No máx. 1 vez por VISIBLE_SYNC_MIN_MS.
    const onShow = () => {
      const t = this.now();
      if (t - this.lastVisibleSyncAt < VISIBLE_SYNC_MIN_MS) return;
      this.lastVisibleSyncAt = t;
      void this.sync().catch(() => undefined);
    };
    const onVisibility = () => {
      if (doc?.visibilityState === 'hidden') onHide();
      else if (doc?.visibilityState === 'visible') onShow();
    };
    win?.addEventListener('online', onOnline);
    win?.addEventListener('pagehide', onHide);
    win?.addEventListener('pageshow', onShow);
    win?.addEventListener('focus', onShow);
    doc?.addEventListener('visibilitychange', onVisibility);
    return () => {
      win?.removeEventListener('online', onOnline);
      win?.removeEventListener('pagehide', onHide);
      win?.removeEventListener('pageshow', onShow);
      win?.removeEventListener('focus', onShow);
      doc?.removeEventListener('visibilitychange', onVisibility);
    };
  }
}
