import { listEpisodes } from '../api';
import { AutoDownloader, type AutoDownloadDeps, type ConnectionInfo, type EpState } from './autoDownload';
import { autoDownloadPrefs, autoDownloadStatus } from './autoDownloadState';
import { Downloads } from './downloads';
import { downloadsEngine, downloadsStore, downloadStateOf, isQuotaError } from './downloadsStore';

interface NetworkInformationLike extends ConnectionInfo {
  addEventListener?: (type: 'change', fn: () => void) => void;
}

function connection(): NetworkInformationLike | null {
  if (typeof navigator === 'undefined') return null;
  return (navigator as unknown as { connection?: NetworkInformationLike }).connection ?? null;
}

/** Vale só até fechar o app: a resposta de "usar dados móveis?" não é lembrada depois. */
const session: AutoDownloadDeps['session'] = {};

function realDeps(): AutoDownloadDeps {
  const prefs = autoDownloadPrefs();
  const store = downloadsStore();
  const status = autoDownloadStatus();
  return {
    isActive: () => active,
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    connection,
    enabledTopics: () => prefs.enabledTopics(),
    isEnabled: (k) => prefs.isEnabled(k),
    subscribe: prefs.subscribe,
    // lista COMPLETA do tema (a API devolve só os publicados, já na ordem do tema); 'none' = sem tema
    listEpisodes: (k, signal) => listEpisodes({ topicId: k, signal }),
    refresh: () => store.refresh(),
    stateOf: (ep): EpState => {
      const kind = downloadStateOf(store.getSnapshot(), ep).kind;
      return kind === 'queued' || kind === 'downloading' ? 'busy' : kind;
    },
    download: async (ep, onProgress) => {
      // o store emite a cada avanço de bytes: serve de sinal de progresso para o vigia de estagnação
      let last = -1;
      const unsub = store.subscribe(() => {
        const a = store.getSnapshot().active[ep.id];
        if (a && a.received !== last) {
          last = a.received;
          onProgress();
        }
      });
      try {
        const o = await store.start(ep, { auto: true });
        return {
          ok: o.ok,
          aborted: o.aborted,
          busy: o.busy,
          takenOver: o.takenOver,
          quota: o.error !== undefined && isQuotaError(o.error),
          status: (o.error as { status?: number } | null | undefined)?.status,
        };
      } finally {
        unsub();
      }
    },
    cancel: (id) => store.cancelAuto(id),
    usage: () => downloadsEngine().usage(),
    limitBytes: () => prefs.limitBytes(),
    isDismissed: (id) => prefs.isDismissed(id),
    dismiss: (id) => prefs.dismiss(id),
    ask: async () =>
      window.confirm(
        'Baixar agora usando seus dados móveis?\n\nEste aparelho não informa se você está no Wi-Fi, então o download pode gastar seu plano de dados. Se você tocar em Cancelar, nada será baixado automaticamente até você abrir o app de novo.',
      ),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log: (msg, data) => console.debug(`[auto-download] ${msg}`, data ?? ''),
    onCurrent: (ep) => status.setCurrent(ep ? { id: ep.id, title: ep.title } : null),
    session,
  };
}

let downloader: AutoDownloader | null = null;
let active = false;
let rerun = false;

function getDownloader(): AutoDownloader {
  const status = autoDownloadStatus();
  return (downloader ??= new AutoDownloader(realDeps(), {
    onStart: () => status.setRunning(true),
    onFinish: (r) => {
      status.setRunning(false);
      // offline ao começar é silencioso: não troca o que o ouvinte vê na tela Downloads
      if (r.reason === 'offline' && !r.started) return;
      status.record({
        at: Date.now(),
        reason: r.reason,
        downloaded: r.downloaded.length,
        failed: r.failed.length,
        parked: r.parked,
      });
    },
  }));
}

/** Gatilho comum (abrir o app, voltar online, ficar visível, mudar a conexão): respeita os 10 min. */
function trigger(): void {
  if (!active || !Downloads.isSupported()) return;
  void getDownloader().run().catch(() => undefined);
}

/**
 * Verifica agora (ouvinte ligou um tema ou tocou em "Verificar agora"): ignora a janela de 10 min.
 * Se já há uma execução em andamento, roda de novo assim que ela terminar (para pegar o tema novo).
 */
export function runAutoDownloadNow(): void {
  if (!active || !Downloads.isSupported()) return;
  const d = getDownloader();
  if (d.running) {
    rerun = true;
    return;
  }
  void d
    .run({ force: true })
    .catch(() => undefined)
    .then(() => {
      if (rerun) {
        rerun = false;
        runAutoDownloadNow();
      }
    });
}

let listening = false;

/**
 * Liga os downloads automáticos. Chamado com a sessão confirmada (Layout): roda ao abrir o app e
 * de novo ao voltar online, ao ficar visível e quando a conexão muda (sempre com a janela de 10 min).
 * Só roda com o app aberto: um PWA não consegue baixar em segundo plano (no iOS, nunca).
 */
export function startAutoDownload(): void {
  active = true;
  trigger();
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('online', trigger);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') trigger();
  });
  connection()?.addEventListener?.('change', trigger);
}

/** A sessão acabou (saiu ou ficou offline): para de disparar. */
export function pauseAutoDownload(): void {
  active = false;
}
