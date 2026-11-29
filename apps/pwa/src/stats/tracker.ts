import { ListenAccumulator } from './accumulator';
import { localDayOf } from './day';
import type { StatsOutbox } from './outbox';

type Listenable = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/** O que o rastreador usa do <audio>: só leitura. */
export interface TrackedAudio extends Listenable {
  readonly currentTime: number;
  readonly playbackRate: number;
}

export interface TrackerOptions {
  outbox: Pick<StatsOutbox, 'enqueue' | 'drain'>;
  /** Tema do episódio em reprodução (nulo: sem tema). */
  getTopicId: () => string | null;
  now?: () => number;
  today?: () => string;
  env?: { window?: Listenable; document?: Listenable & { visibilityState?: string } };
  /** Segundos de áudio acumulados que disparam um envio. */
  flushEverySeconds?: number;
}

export const FLUSH_EVERY_SECONDS = 30;

/**
 * Observador SEPARADO do player: escuta o <audio> por conta própria e nunca toca no registro de
 * posição nem no ProgressSync. Qualquer falha aqui é engolida (estatística não pode derrubar áudio).
 * Não condiciona nada à visibilidade da página: escuta com a tela bloqueada conta.
 * Devolve a função que remove todos os ouvintes (StrictMode / testes).
 */
export function attachListenTracker(audio: TrackedAudio, opts: TrackerOptions): () => void {
  const acc = new ListenAccumulator({
    now: opts.now ?? (() => performance.now()),
    today: opts.today ?? (() => localDayOf(new Date())),
  });
  const threshold = opts.flushEverySeconds ?? FLUSH_EVERY_SECONDS;
  const env = opts.env;
  const win = env ? env.window : typeof window !== 'undefined' ? window : undefined;
  const doc = env ? env.document : typeof document !== 'undefined' ? document : undefined;

  const flush = (keepalive = false): void => {
    try {
      const entries = acc.take();
      if (entries.length === 0) {
        void opts.outbox.drain({ keepalive }).catch(() => undefined);
        return;
      }
      void opts.outbox
        .enqueue(entries)
        .then((ids) => {
          if (ids.length === 0) acc.restore(entries);
          return opts.outbox.drain({ keepalive });
        })
        .catch(() => acc.restore(entries));
    } catch {
      /* nunca interrompe o player */
    }
  };

  const guard = (fn: () => void) => (): void => {
    try {
      fn();
    } catch {
      /* ignora */
    }
  };

  const onPlay = guard(() => acc.setPlaying(true));
  const onStop = guard(() => {
    acc.setPlaying(false);
    flush();
  });
  const onReset = guard(() => acc.reset());
  const onTime = guard(() => {
    acc.tick(audio.currentTime, audio.playbackRate, opts.getTopicId());
    if (acc.pendingSeconds >= threshold) flush();
  });
  const onPageHide = guard(() => flush(true));
  const onVisibility = guard(() => {
    if (doc?.visibilityState === 'hidden') flush();
  });
  const onOnline = guard(() => flush());

  const events: Array<[string, () => void]> = [
    ['play', onPlay],
    ['playing', onPlay],
    ['pause', onStop],
    ['ended', onStop],
    ['seeking', onReset],
    ['seeked', onReset],
    ['loadedmetadata', onReset],
    ['loadstart', onReset],
    ['emptied', onReset],
    ['timeupdate', onTime],
  ];
  for (const [name, fn] of events) audio.addEventListener(name, fn);
  win?.addEventListener('pagehide', onPageHide);
  win?.addEventListener('online', onOnline);
  doc?.addEventListener('visibilitychange', onVisibility);

  return () => {
    for (const [name, fn] of events) audio.removeEventListener(name, fn);
    win?.removeEventListener('pagehide', onPageHide);
    win?.removeEventListener('online', onOnline);
    doc?.removeEventListener('visibilitychange', onVisibility);
  };
}

/** Liga o rastreador sem nunca lançar: estatística não pode derrubar o player. Falha = sem estatística. */
export function safeAttachListenTracker(
  audio: TrackedAudio,
  opts: TrackerOptions,
  attach: typeof attachListenTracker = attachListenTracker,
): () => void {
  try {
    return attach(audio, opts);
  } catch {
    return () => undefined;
  }
}
