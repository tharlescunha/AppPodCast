import type { EpisodeDTO } from '@appodcast/shared';
import type { SkipReason } from './autoDownloadState';

export type { SkipReason } from './autoDownloadState';

/** Intervalo mínimo entre execuções (relógio monotônico). */
export const THROTTLE_MS = 10 * 60 * 1000;
/** Pausa entre um episódio e o próximo: não disputa a rede com o player nem com o resto do app. */
export const PAUSE_BETWEEN_MS = 500;
/** Folga que precisa sobrar no aparelho (cota do navegador) além do episódio. */
export const FREE_SPACE_MARGIN = 50 * 1024 * 1024;

/** Estado de um episódio no aparelho (visto pela rotina). */
export type EpState = 'none' | 'done' | 'stale' | 'missing' | 'busy';

export interface DownloadOutcome {
  ok: boolean;
  /** cancelado (pelo usuário, ou porque o tema foi desligado) */
  aborted?: boolean;
  /** cota do aparelho estourada */
  quota?: boolean;
}

export interface ConnectionInfo {
  type?: string;
  saveData?: boolean;
}

export interface AutoDownloadDeps {
  isOnline: () => boolean;
  /** `navigator.connection`, ou null quando o navegador não tem a Network Information API (iOS Safari) */
  connection: () => ConnectionInfo | null;
  /** chaves dos temas marcados (a API usa `none` para "Sem tema") */
  enabledTopics: () => string[];
  isEnabled: (topicKey: string) => boolean;
  /** avisa quando as preferências mudam (para cancelar o item de um tema desligado) */
  subscribe: (listener: () => void) => () => void;
  /** episódios publicados do tema, lista COMPLETA (sem filtros) */
  listEpisodes: (topicKey: string) => Promise<EpisodeDTO[]>;
  /** relê o índice local antes de decidir o que falta */
  refresh: () => Promise<void>;
  stateOf: (ep: EpisodeDTO) => EpState;
  /** baixa pela fila existente (um por vez); nunca lança */
  download: (ep: EpisodeDTO) => Promise<DownloadOutcome>;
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
  session: { wifiAnswer?: boolean };
}

export interface RunResult {
  /** por que parou/pulou; null = terminou o que havia */
  reason: SkipReason | null;
  downloaded: string[];
  failed: string[];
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
};

export function reasonLabel(reason: SkipReason | null): string | null {
  return reason ? REASON_LABELS[reason] : null;
}

/** Celular ou economia de dados ligada (só quando o navegador informa). */
function connectionBlocked(c: ConnectionInfo | null): boolean {
  return c !== null && (c.type === 'cellular' || c.saveData === true);
}

/** Episódios publicados do tema que ainda faltam (ou estão numa versão antiga), na ordem do tema. */
function pending(list: EpisodeDTO[], deps: AutoDownloadDeps): EpisodeDTO[] {
  return list
    .filter((e) => e.state === 'published' && !deps.isDismissed(e.id))
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .filter((e) => {
      const s = deps.stateOf(e);
      // 'stale' (já baixado numa versão antiga) atualiza; 'missing' (o sistema limpou) pede confirmação
      // do ouvinte, então a rotina não rebaixa; 'busy' o ouvinte já está baixando.
      return s === 'none' || s === 'stale';
    });
}

/**
 * Uma passada dos downloads automáticos. Nunca remove nada: só enfileira o que falta, um por vez.
 * Para (com o motivo) quando a conexão é celular, o limite de espaço acaba ou a cota estoura; a falha
 * de um episódio não impede os outros.
 */
export async function runAutoDownload(deps: AutoDownloadDeps): Promise<RunResult> {
  const result: RunResult = { reason: null, downloaded: [], failed: [], started: false };
  const stop = (reason: SkipReason): RunResult => ((result.reason = reason), result);

  if (!deps.isOnline()) return stop('offline');
  const topics = deps.enabledTopics();
  if (topics.length === 0) return stop('desligado');
  if (connectionBlocked(deps.connection())) return stop('cellular');
  result.started = true;

  let currentTopic: string | null = null;
  let currentId: string | null = null;
  // desligar o tema durante o download cancela o item que está sendo baixado
  const unsubscribe = deps.subscribe(() => {
    if (currentTopic !== null && currentId !== null && !deps.isEnabled(currentTopic)) deps.cancel(currentId);
  });
  try {
    await deps.refresh();
    let listFailures = 0;
    let listed = 0;
    let needPause = false;
    for (const topic of topics) {
      if (!deps.isEnabled(topic)) continue;
      let list: EpisodeDTO[];
      try {
        list = await deps.listEpisodes(topic);
        listed++;
      } catch (e) {
        listFailures++;
        deps.log('falha ao listar o tema', { topic, e });
        continue;
      }
      for (const ep of pending(list, deps)) {
        if (!deps.isEnabled(topic)) break;
        if (needPause) {
          await deps.sleep(PAUSE_BETWEEN_MS);
          if (!deps.isEnabled(topic)) break;
        }
        if (!deps.isOnline()) return stop('offline');
        const conn = deps.connection();
        if (connectionBlocked(conn)) return stop('cellular');

        const u = await deps.usage();
        const limit = deps.limitBytes();
        if (limit !== null && u.bytes + ep.sizeBytes > limit) return stop('limite');
        if (u.quota !== undefined && u.originUsage !== undefined) {
          if (u.quota - u.originUsage < ep.sizeBytes + FREE_SPACE_MARGIN) return stop('sem-espaco');
        }

        if (conn === null) {
          // sem Network Information API não dá para saber se é Wi-Fi: pergunta uma vez por sessão
          if (deps.session.wifiAnswer === undefined) {
            try {
              deps.session.wifiAnswer = await deps.ask();
            } catch {
              deps.session.wifiAnswer = false;
            }
          }
          if (!deps.session.wifiAnswer) return stop('sem-wifi-detectado');
        }

        currentTopic = topic;
        currentId = ep.id;
        deps.onCurrent?.(ep);
        let out: DownloadOutcome;
        try {
          out = await deps.download(ep);
        } catch (e) {
          deps.log('download lançou', { id: ep.id, e });
          out = { ok: false };
        }
        currentTopic = null;
        currentId = null;
        deps.onCurrent?.(null);
        needPause = true;

        if (out.ok) {
          result.downloaded.push(ep.id);
        } else if (out.aborted) {
          // cancelado à mão (o tema continua ligado): não insiste; tema desligado: só segue
          if (deps.isEnabled(topic)) deps.dismiss(ep.id);
        } else {
          result.failed.push(ep.id);
          if (out.quota) return stop('sem-espaco');
        }
      }
    }
    if (listFailures > 0 && listed === 0) stop('erro-lista');
    return result;
  } catch (e) {
    deps.log('execução interrompida por erro', e);
    return stop('erro-lista');
  } finally {
    unsubscribe();
    deps.onCurrent?.(null);
  }
}

export interface AutoDownloaderOptions {
  /** relógio monotônico em ms (padrão `performance.now`); NÃO use a hora de parede */
  clock?: () => number;
  minIntervalMs?: number;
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
   * tocou em "Verificar agora") ignora a janela de 10 min, mas nunca roda em paralelo.
   */
  async run(opts: { force?: boolean } = {}): Promise<RunResult | null> {
    if (this.busy) return null;
    if (!opts.force && this.lastDoneAt !== null && this.clock() - this.lastDoneAt < this.minInterval) return null;
    this.busy = true;
    this.opts.onStart?.();
    let r: RunResult;
    try {
      r = await runAutoDownload(this.deps);
    } catch {
      r = { reason: 'erro-lista', downloaded: [], failed: [], started: true };
    }
    // offline/celular/desligado não gastam a janela: o gatilho seguinte (voltou a rede/Wi-Fi) roda
    if (r.started) this.lastDoneAt = this.clock();
    this.busy = false;
    this.opts.onFinish?.(r);
    return r;
  }
}
