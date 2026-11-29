import type { EpisodeDTO } from '@appodcast/shared';
import type { SkipReason } from './autoDownloadState';

export type { SkipReason } from './autoDownloadState';

/** Intervalo mínimo entre execuções (relógio monotônico). */
export const THROTTLE_MS = 10 * 60 * 1000;
/** Pausa entre um episódio e o próximo: não disputa a rede com o player nem com o resto do app. */
export const PAUSE_BETWEEN_MS = 500;
/** Folga que precisa sobrar no aparelho (cota do navegador) além do episódio. */
export const FREE_SPACE_MARGIN = 50 * 1024 * 1024;
/** Tempo máximo para listar os episódios de um tema. */
export const LIST_TIMEOUT_MS = 20_000;
/** Um download sem nenhum progresso por tanto tempo é abortado (conta como falha). */
export const STALL_MS = 60_000;
/** Teto de uma execução inteira: depois disso ela é abortada e o guarda liberado. */
export const RUN_TIMEOUT_MS = 60 * 60 * 1000;
/** Falhas seguidas de um episódio (na sessão) até a rotina desistir dele. */
export const MAX_FAILURES = 2;

/** Estado de um episódio no aparelho (visto pela rotina). */
export type EpState = 'none' | 'done' | 'stale' | 'missing' | 'busy';

export interface DownloadOutcome {
  ok: boolean;
  /** cancelado (pelo usuário, ou porque o tema foi desligado) */
  aborted?: boolean;
  /** o início foi recusado porque este episódio já está em andamento (não é falha nem cancelamento) */
  busy?: boolean;
  /** o usuário assumiu o download que a rotina iniciou: deixa de ser da rotina */
  takenOver?: boolean;
  /** cota do aparelho estourada */
  quota?: boolean;
  /** status HTTP da falha, quando houve resposta */
  status?: number;
}

export interface ConnectionInfo {
  type?: string;
  saveData?: boolean;
  effectiveType?: string;
}

export interface AutoDownloadDeps {
  isOnline: () => boolean;
  /** a sessão do app segue ativa (logout ou sessão offline para a rotina) */
  isActive: () => boolean;
  /** `navigator.connection`, ou null quando o navegador não tem a Network Information API (iOS Safari) */
  connection: () => ConnectionInfo | null;
  /** chaves dos temas marcados (a API usa `none` para "Sem tema") */
  enabledTopics: () => string[];
  isEnabled: (topicKey: string) => boolean;
  /** avisa quando as preferências mudam (para cancelar o item de um tema desligado) */
  subscribe: (listener: () => void) => () => void;
  /** episódios publicados do tema, lista COMPLETA (sem filtros); o sinal aborta ao estourar o tempo */
  listEpisodes: (topicKey: string, signal?: AbortSignal) => Promise<EpisodeDTO[]>;
  /** relê o índice local antes de decidir o que falta */
  refresh: () => Promise<void>;
  stateOf: (ep: EpisodeDTO) => EpState;
  /** baixa pela fila existente (um por vez); nunca lança; `onProgress` a cada avanço */
  download: (ep: EpisodeDTO, onProgress: () => void) => Promise<DownloadOutcome>;
  /** cancela um download SE ele ainda for da rotina automática (nunca o que o usuário assumiu) */
  cancel: (episodeId: string) => void;
  usage: () => Promise<{ bytes: number; quota?: number; originUsage?: number }>;
  /** limite em bytes; null = sem limite */
  limitBytes: () => number | null;
  isDismissed: (episodeId: string) => boolean;
  dismiss: (episodeId: string) => void;
  /** "Baixar agora usando seus dados móveis?" */
  ask: () => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  log: (msg: string, data?: unknown) => void;
  onCurrent?: (ep: EpisodeDTO | null) => void;
  /** vale só para esta sessão do app */
  session: { wifiAnswer?: boolean; failures?: Record<string, number> };
}

export interface RunResult {
  /** por que parou/pulou; null = terminou o que havia */
  reason: SkipReason | null;
  downloaded: string[];
  failed: string[];
  /** episódios que falharam demais nesta sessão e a rotina não tenta mais (baixar à mão) */
  parked: number;
  /** passou das checagens locais e consultou o servidor (só então a janela de 10 min é consumida) */
  started: boolean;
}

const REASON_LABELS: Record<SkipReason, string> = {
  cellular: 'sem Wi-Fi (dados móveis ou economia de dados ligada)',
  'sem-wifi-detectado': 'sem Wi-Fi confirmado (você não liberou os dados móveis)',
  limite: 'limite atingido',
  'sem-espaco': 'sem espaço no aparelho',
  desligado: 'desligado',
  offline: 'sem conexão',
  'erro-lista': 'não foi possível consultar o servidor',
  sessao: 'sessão expirada; abra o app de novo para entrar',
  erro: 'falhas ao baixar; tente baixar manualmente',
};

export function reasonLabel(reason: SkipReason | null): string | null {
  return reason ? REASON_LABELS[reason] : null;
}

/**
 * Classifica a conexão. Só Wi-Fi/Ethernet declarados (sem economia de dados e sem rede 2G) liberam sem
 * perguntar; celular/saveData bloqueiam; qualquer outra coisa (sem API, sem `type`, 'unknown', 'other'...)
 * é desconhecida e cai no mesmo caminho do iOS: perguntar uma vez por sessão.
 */
function classify(c: ConnectionInfo | null): 'blocked' | 'ok' | 'unknown' {
  if (c === null) return 'unknown';
  if (c.type === 'cellular' || c.saveData === true) return 'blocked';
  const slow = c.effectiveType === 'slow-2g' || c.effectiveType === '2g';
  return (c.type === 'wifi' || c.type === 'ethernet') && !slow ? 'ok' : 'unknown';
}

const statusOf = (e: unknown): number | undefined => (e as { status?: unknown } | null)?.status as number | undefined;

/** Episódios publicados do tema que ainda faltam (ou estão numa versão antiga), na ordem do tema. */
function pending(list: EpisodeDTO[], deps: AutoDownloadDeps, parked: Set<string>): EpisodeDTO[] {
  const failures = deps.session.failures ?? {};
  return list
    .filter((e) => e.state === 'published' && !deps.isDismissed(e.id))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .filter((e) => {
      const s = deps.stateOf(e);
      // 'stale' (já baixado numa versão antiga) atualiza; 'missing' (o sistema limpou) pede confirmação
      // do ouvinte, então a rotina não rebaixa; 'busy' o ouvinte já está baixando.
      if (s !== 'none' && s !== 'stale') return false;
      if ((failures[e.id] ?? 0) >= MAX_FAILURES) {
        parked.add(e.id);
        return false;
      }
      return true;
    });
}

function listWithTimeout(deps: AutoDownloadDeps, topic: string): Promise<EpisodeDTO[]> {
  const ac = new AbortController();
  return new Promise<EpisodeDTO[]>((resolve, reject) => {
    const t = setTimeout(() => {
      ac.abort();
      reject(new Error('Tempo esgotado ao listar o tema.'));
    }, LIST_TIMEOUT_MS);
    deps.listEpisodes(topic, ac.signal).then(resolve, reject).finally(() => clearTimeout(t));
  });
}

/** Baixa um episódio com vigia de estagnação (sem progresso por 60 s) e cancelamento da execução. */
function downloadWatched(deps: AutoDownloadDeps, ep: EpisodeDTO, signal?: AbortSignal): Promise<DownloadOutcome> {
  return new Promise<DownloadOutcome>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (o: DownloadOutcome) => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(o);
    };
    const giveUp = (o: DownloadOutcome) => {
      if (settled) return;
      deps.cancel(ep.id);
      finish(o);
    };
    const arm = () => {
      if (settled) return;
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => giveUp({ ok: false }), STALL_MS);
    };
    const onAbort = () => giveUp({ ok: false });
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    arm();
    deps.download(ep, arm).then(finish, (e) => {
      deps.log('download lançou', { id: ep.id, e });
      finish({ ok: false });
    });
  });
}

/**
 * Uma passada dos downloads automáticos. Nunca remove nada: só enfileira o que falta, um por vez.
 * Para (com o motivo) quando a conexão é celular/desconhecida e o ouvinte recusa, o limite de espaço
 * acaba, a cota estoura ou a sessão cai; a falha de um episódio não impede os outros.
 */
export async function runAutoDownload(deps: AutoDownloadDeps, opts: { signal?: AbortSignal } = {}): Promise<RunResult> {
  const result: RunResult = { reason: null, downloaded: [], failed: [], parked: 0, started: false };
  const stop = (reason: SkipReason): RunResult => ((result.reason = reason), result);
  const aborted = () => opts.signal?.aborted === true;
  const parked = new Set<string>();
  const failures = (deps.session.failures ??= {});

  if (!deps.isOnline()) return stop('offline');
  const topics = deps.enabledTopics();
  if (topics.length === 0) return stop('desligado');
  if (classify(deps.connection()) === 'blocked') return stop('cellular');
  result.started = true;

  let currentTopic: string | null = null;
  let currentId: string | null = null;
  // desligar o tema durante o download cancela SÓ o item que esta rotina iniciou (e ainda é dela)
  const unsubscribe = deps.subscribe(() => {
    if (currentTopic !== null && currentId !== null && !deps.isEnabled(currentTopic)) deps.cancel(currentId);
  });
  try {
    await deps.refresh();
    let listFailures = 0;
    let listed = 0;
    let needPause = false;
    for (const topic of topics) {
      if (aborted()) return stop('erro');
      if (!deps.isActive()) return stop('sessao');
      if (!deps.isEnabled(topic)) continue;
      let list: EpisodeDTO[];
      try {
        list = await listWithTimeout(deps, topic);
        listed++;
      } catch (e) {
        if (statusOf(e) === 401) return stop('sessao');
        listFailures++;
        deps.log('falha ao listar o tema', { topic, e });
        continue;
      }
      for (const ep of pending(list, deps, parked)) {
        if (aborted()) return stop('erro');
        if (!deps.isActive()) return stop('sessao');
        if (!deps.isEnabled(topic)) break;
        if (needPause) {
          await deps.sleep(PAUSE_BETWEEN_MS);
          if (!deps.isEnabled(topic)) break;
        }
        if (!deps.isOnline()) return stop('offline');
        const kind = classify(deps.connection());
        if (kind === 'blocked') return stop('cellular');

        const u = await deps.usage();
        const limit = deps.limitBytes();
        if (limit !== null && u.bytes + ep.sizeBytes > limit) return stop('limite');
        if (u.quota !== undefined && u.originUsage !== undefined) {
          if (u.quota - u.originUsage < ep.sizeBytes + FREE_SPACE_MARGIN) return stop('sem-espaco');
        }

        if (kind === 'unknown') {
          // sem como saber se é Wi-Fi: pergunta uma vez por sessão; qualquer falha ou supressão é "não"
          if (deps.session.wifiAnswer === undefined) {
            try {
              deps.session.wifiAnswer = (await deps.ask()) === true;
            } catch {
              deps.session.wifiAnswer = false;
            }
          }
          if (!deps.session.wifiAnswer) return stop('sem-wifi-detectado');
        }

        // rechecagem imediata: o ouvinte pode ter removido/baixado/dispensado algo durante as esperas
        if (aborted()) return stop('erro');
        if (!deps.isEnabled(topic)) break;
        if (deps.isDismissed(ep.id)) continue;
        const now = deps.stateOf(ep);
        if (now !== 'none' && now !== 'stale') continue;

        currentTopic = topic;
        currentId = ep.id;
        deps.onCurrent?.(ep);
        const out = await downloadWatched(deps, ep, opts.signal);
        currentTopic = null;
        currentId = null;
        deps.onCurrent?.(null);
        needPause = true;
        if (aborted()) return stop('erro');

        if (out.busy || out.takenOver) {
          // já em andamento / o ouvinte assumiu: nem falha, nem tombstone
        } else if (out.ok) {
          result.downloaded.push(ep.id);
          delete failures[ep.id];
        } else if (out.aborted) {
          // cancelado à mão (o tema continua ligado): não insiste; tema desligado: só segue
          if (deps.isEnabled(topic)) deps.dismiss(ep.id);
        } else {
          result.failed.push(ep.id);
          failures[ep.id] = (failures[ep.id] ?? 0) + 1;
          if (failures[ep.id]! >= MAX_FAILURES) parked.add(ep.id);
          if (out.status === 401) return stop('sessao');
          if (out.quota) return stop('sem-espaco');
        }
      }
    }
    if (listFailures > 0 && listed === 0) stop('erro-lista');
    else if (result.failed.length > 0 && result.downloaded.length === 0) stop('erro');
    return result;
  } catch (e) {
    deps.log('execução interrompida por erro', e);
    return stop('erro-lista');
  } finally {
    result.parked = parked.size;
    unsubscribe();
    deps.onCurrent?.(null);
  }
}

export interface AutoDownloaderOptions {
  /** relógio monotônico em ms (padrão `performance.now`); NÃO use a hora de parede */
  clock?: () => number;
  minIntervalMs?: number;
  /** teto de uma execução inteira (padrão 60 min) */
  runTimeoutMs?: number;
  /** a execução começou / terminou (a tela Downloads mostra o estado) */
  onStart?: () => void;
  onFinish?: (r: RunResult) => void;
}

/** Roda `runAutoDownload` no máximo uma vez a cada 10 min e nunca em paralelo consigo mesma. */
export class AutoDownloader {
  private busy = false;
  private lastDoneAt: number | null = null;
  private readonly clock: () => number;
  private readonly minInterval: number;

  constructor(
    private readonly deps: AutoDownloadDeps,
    private readonly opts: AutoDownloaderOptions = {},
  ) {
    this.clock = opts.clock ?? (() => performance.now());
    this.minInterval = opts.minIntervalMs ?? THROTTLE_MS;
  }

  get running(): boolean {
    return this.busy;
  }

  /**
   * null = ignorado (já está rodando, ou rodou há menos de 10 min). `force` (o ouvinte ligou um tema ou
   * tocou em "Verificar agora") ignora a janela de 10 min, mas nunca roda em paralelo. Uma execução que
   * passa de `runTimeoutMs` é abortada e o guarda é liberado (o gatilho seguinte começa do zero).
   */
  async run(opts: { force?: boolean } = {}): Promise<RunResult | null> {
    if (this.busy) return null;
    if (!opts.force && this.lastDoneAt !== null && this.clock() - this.lastDoneAt < this.minInterval) return null;
    this.busy = true;
    this.opts.onStart?.();
    const ac = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let r: RunResult;
    try {
      const watchdog = new Promise<RunResult>((resolve) => {
        timer = setTimeout(() => {
          ac.abort();
          resolve({ reason: 'erro', downloaded: [], failed: [], parked: 0, started: true });
        }, this.opts.runTimeoutMs ?? RUN_TIMEOUT_MS);
      });
      r = await Promise.race([runAutoDownload(this.deps, { signal: ac.signal }), watchdog]);
    } catch {
      r = { reason: 'erro-lista', downloaded: [], failed: [], parked: 0, started: true };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      this.busy = false;
    }
    // offline/celular/desligado não gastam a janela: o gatilho seguinte (voltou a rede/Wi-Fi) roda;
    // uma execução abortada pelo vigia também não: a próxima tenta de novo
    if (r.started && !ac.signal.aborted) this.lastDoneAt = this.clock();
    this.opts.onFinish?.(r);
    return r;
  }
}
