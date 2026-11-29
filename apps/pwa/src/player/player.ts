import type { EpisodeDTO } from '@appodcast/shared';
import { audioUrl, notifyUnauthorized } from '../api';
import { resumePosition, type ProgressSync } from '../sync/progress-sync';
import { PlayQueue, type RepeatMode } from './queue';
import { SPEEDS, createRateStore, isAllowedRate, type RateStore } from './rates';
import { createSleepTimer, type SleepTimer } from './sleep-timer';

/** Velocidades oferecidas (ordem do botão que cicla). */
export { SPEEDS };
export const SEEK_SECONDS = 15;
/** `prev()` reinicia o episódio se já passou disto; antes disso volta ao anterior. */
export const PREV_RESTART_AFTER = 3;
/** Posição salva a menos de tantos segundos do fim recomeça do zero. */
const NEAR_END_SECONDS = 5;
/** Um pull só move o áudio carregado (pausado) se a posição do servidor difere de mais que isto. */
const PULL_SEEK_MIN_DIFF = 2;

const RATE_KEY = 'appodcast.player.rate';
const REPEAT_KEY = 'appodcast.player.repeat';

/** O que o Player usa do elemento <audio> (a produção passa o `Audio` real; os testes, um falso). */
export interface AudioLike extends EventTarget {
  src: string;
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly ended: boolean;
  playbackRate: number;
  defaultPlaybackRate: number;
  readonly error?: { code: number } | null;
  play(): Promise<void>;
  pause(): void;
  fastSeek?(time: number): void;
  removeAttribute?(name: string): void;
  load?(): void;
}

export type PlayerSync = Pick<ProgressSync, 'record' | 'flush' | 'resume' | 'markCompleted'> &
  Partial<Pick<ProgressSync, 'onPulled' | 'waitForPull' | 'isPulling'>>;
type Listenable = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface PlayerOptions {
  audio: AudioLike;
  sync: PlayerSync;
  urlFor?: (ep: EpisodeDTO) => string;
  fetchFn?: typeof fetch;
  /** null = sem persistência (padrão: localStorage, se existir) */
  storage?: StorageLike | null;
  onUnauthorized?: () => void;
  /**
   * O servidor respondeu 404 para o áudio (episódio apagado). O app remove o download offline
   * desse episódio por aqui; o Player em si não conhece o armazenamento offline.
   */
  onEpisodeGone?: (ep: EpisodeDTO) => void;
  /** Relógio monotônico do timer de soneca. */
  now?: () => number;
  env?: { window?: Listenable; document?: Listenable & { visibilityState?: string } };
}

export interface SleepState {
  active: boolean;
  endOfEpisode: boolean;
}

/** Estado que muda raramente (a posição fica em `getTick`, que muda ~4x por segundo). */
/** De onde vem a velocidade atual: do tema do episódio ('topic') ou da global ('global'). */
export type RateScope = 'topic' | 'global';

export interface PlaybackState {
  episode: EpisodeDTO | null;
  paused: boolean;
  buffering: boolean;
  rate: number;
  rateScope: RateScope;
  repeat: RepeatMode;
  /** mensagem (pt-BR) para o banner de erro; null = sem erro */
  error: string | null;
  /** o navegador recusou tocar sem um toque do usuário: a tela mostra um botão grande de play */
  needsGesture: boolean;
  duration: number;
  /** o botão "próximo" tem para onde ir */
  hasNext: boolean;
  sleep: SleepState;
}

export interface TickState {
  position: number;
  duration: number;
}

const MSG_OFFLINE = 'Sem conexão: não foi possível carregar o áudio.';
const MSG_FAILED = 'Não foi possível reproduzir este episódio.';
const MSG_GONE = 'Este episódio não está mais disponível.';
const MSG_BUSY = 'Episódio em atualização; tente de novo em instantes.';
const MSG_SERVER_ERROR = 'Este episódio está com erro no servidor; tente de novo mais tarde.';
/** Tempo máximo da conferência do estado do episódio depois de um 404 do áudio. */
const CONFIRM_TIMEOUT_MS = 8000;

function finitePositive(n: number): boolean {
  return Number.isFinite(n) && n > 0;
}

function sameState(a: PlaybackState, b: PlaybackState): boolean {
  return (
    a.episode === b.episode &&
    a.paused === b.paused &&
    a.buffering === b.buffering &&
    a.rate === b.rate &&
    a.rateScope === b.rateScope &&
    a.repeat === b.repeat &&
    a.error === b.error &&
    a.needsGesture === b.needsGesture &&
    a.duration === b.duration &&
    a.hasNext === b.hasNext &&
    a.sleep.active === b.sleep.active &&
    a.sleep.endOfEpisode === b.sleep.endOfEpisode
  );
}

export class Player {
  private readonly audio: AudioLike;
  private readonly sync: PlayerSync;
  private readonly urlFor: (ep: EpisodeDTO) => string;
  private readonly fetchFn: typeof fetch;
  private readonly storage: StorageLike | null;
  private readonly onUnauthorized: () => void;
  private readonly onEpisodeGone: (ep: EpisodeDTO) => void;
  private readonly sleepTimer: SleepTimer;

  private queue: PlayQueue | null = null;
  private ep: EpisodeDTO | null = null;
  /** Invalida resultados assíncronos (retomada, sonda de erro) de um episódio que já foi trocado. */
  private token = 0;
  private metaLoaded = false;
  /** A posição só é gravada depois de aplicar a retomada (senão um 0 inicial apagaria o progresso). */
  private resumeReady = false;
  private userSeeked = false;
  /**
   * Episódio restaurado (loadPaused): nada é gravado até o usuário tocar ou buscar. O seek da
   * restauração dispara timeupdate, e gravar essa posição (com carimbo novo) poderia sobrescrever
   * o progresso mais novo de outro aparelho.
   */
  private holdRecord = false;
  private pendingSeek: number | null = null;
  private resumePromise: Promise<number> = Promise.resolve(0);
  /** Incrementa a cada pedido/cancelamento de "tocar depois do pull em andamento". */
  private playSeq = 0;
  private waitingPlay = false;

  /** Velocidade em uso (a do tema do episódio atual, se houver; senão a global). */
  private rate = 1;
  /** Velocidade global (padrão dos temas sem velocidade própria). */
  private globalRate = 1;
  private rateScope: RateScope = 'global';
  private readonly rates: RateStore;
  private repeat: RepeatMode = 'off';
  private error: string | null = null;
  private needsGesture = false;
  private buffering = false;
  private pos = 0;
  private dur = 0;

  private snap: PlaybackState;
  private tickSnap: TickState = { position: 0, duration: 0 };
  private readonly listeners = new Set<() => void>();
  private readonly tickListeners = new Set<() => void>();

  constructor(opts: PlayerOptions) {
    this.audio = opts.audio;
    this.sync = opts.sync;
    this.urlFor = opts.urlFor ?? audioUrl;
    this.fetchFn = opts.fetchFn ?? ((...a) => fetch(...a));
    this.onUnauthorized = opts.onUnauthorized ?? notifyUnauthorized;
    this.onEpisodeGone = opts.onEpisodeGone ?? (() => undefined);
    this.storage = opts.storage !== undefined ? opts.storage : defaultStorage();
    this.sleepTimer = createSleepTimer(
      (fn, ms) => setTimeout(fn, ms),
      () => this.onSleepFire(),
      { now: opts.now, clearTimeoutFn: (id) => clearTimeout(id) },
    );

    this.rates = createRateStore(this.storage);
    const savedRate = Number(this.read(RATE_KEY));
    if (isAllowedRate(savedRate)) this.globalRate = savedRate;
    this.rate = this.globalRate;
    const savedRepeat = this.read(REPEAT_KEY);
    if (savedRepeat === 'off' || savedRepeat === 'episode' || savedRepeat === 'topic') this.repeat = savedRepeat;
    this.audio.defaultPlaybackRate = this.rate;
    this.audio.playbackRate = this.rate;

    // Um pull que traz posição mais nova de outro aparelho move o áudio carregado (só pausado).
    opts.sync.onPulled?.((rows) => this.onPulled(rows));

    this.snap = this.buildState();
    this.attach(opts.env);
  }

  // ---------------------------------------------------------------- estado observável

  getState(): PlaybackState {
    return this.snap;
  }
  getTick(): TickState {
    return this.tickSnap;
  }
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  subscribeTick(fn: () => void): () => void {
    this.tickListeners.add(fn);
    return () => this.tickListeners.delete(fn);
  }

  get position(): number {
    return this.pos;
  }
  get duration(): number {
    return this.dur;
  }
  get paused(): boolean {
    return this.audio.paused;
  }
  get currentRate(): number {
    return this.rate;
  }
  get currentRepeat(): RepeatMode {
    return this.repeat;
  }
  get episode(): EpisodeDTO | null {
    return this.ep;
  }
  get queueItems(): EpisodeDTO[] {
    return this.queue ? this.queue.items() : [];
  }
  sleepRemainingMs(): number {
    return this.sleepTimer.remainingMs();
  }
  /** Há áudio tocando agora (usado pela lógica de atualização do app). */
  isPlaying(): boolean {
    return !this.audio.paused && !this.audio.ended;
  }

  private buildState(): PlaybackState {
    return {
      episode: this.ep,
      paused: this.audio.paused,
      buffering: this.buffering,
      rate: this.rate,
      rateScope: this.rateScope,
      repeat: this.repeat,
      error: this.error,
      needsGesture: this.needsGesture,
      duration: this.dur,
      hasNext: this.queue ? this.queue.peekNext({ manual: true }) !== null : false,
      sleep: { active: this.sleepTimer.isActive(), endOfEpisode: this.sleepTimer.isEndOfEpisode() },
    };
  }

  private publish(): void {
    const next = this.buildState();
    if (sameState(this.snap, next)) return;
    this.snap = next;
    this.listeners.forEach((l) => l());
  }

  private publishTick(): void {
    if (this.tickSnap.position === this.pos && this.tickSnap.duration === this.dur) return;
    this.tickSnap = { position: this.pos, duration: this.dur };
    this.tickListeners.forEach((l) => l());
  }

  // ---------------------------------------------------------------- persistência

  private read(key: string): string | null {
    try {
      return this.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }
  private write(key: string, value: string): void {
    try {
      this.storage?.setItem(key, value);
    } catch {
      /* sem armazenamento */
    }
  }

  // ---------------------------------------------------------------- controles

  /**
   * Começa a tocar a fila (o episódio atual dela). SÍNCRONO até `audio.play()`: o iOS só aceita o
   * play dentro do gesto do usuário, então nada de `await` antes.
   */
  play(queue: PlayQueue): void {
    queue.setRepeat(this.repeat);
    this.queue = queue;
    const ep = queue.current();
    if (!ep) return;
    this.load(ep, true);
  }

  /**
   * Carrega o episódio atual da fila PAUSADO (reabrir o app no último episódio): nunca chama
   * `audio.play()`. A posição vem de `sync.resume` (espera o pull inicial, com limite) e é aplicada
   * no loadedmetadata; `record` só volta depois que o usuário tocar ou buscar.
   */
  loadPaused(queue: PlayQueue): void {
    queue.setRepeat(this.repeat);
    const ep = queue.current();
    if (!ep) return;
    this.queue = queue;
    this.load(ep, false);
    this.holdRecord = true;
  }

  /** Troca a lista (ex.: a lista completa do tema chega depois do play) sem mexer no que está tocando. */
  replaceQueueItems(items: EpisodeDTO[]): void {
    this.queue?.replaceItems(items);
    this.publish();
  }

  toggle(): void {
    if (!this.ep) return;
    if (this.error) {
      this.retry();
      return;
    }
    if (this.waitingPlay) {
      // segundo toque enquanto esperava o pull: cancela o "tocar"
      this.cancelWaitingPlay();
      this.publish();
      return;
    }
    if (this.needsGesture || this.audio.paused) {
      if (this.audio.ended) this.audio.currentTime = 0;
      // Episódio já carregado (app voltou do segundo plano) com sync em andamento: espera o pull
      // (no máx. 2,5 s) para tocar da posição mais nova de outro aparelho. O elemento já foi
      // liberado por um gesto antes; se o navegador recusar, cai em needsGesture (botão grande).
      const wait = this.metaLoaded && this.sync.isPulling?.() ? this.sync.waitForPull?.() : undefined;
      if (wait) {
        const seq = ++this.playSeq;
        const token = this.token;
        this.waitingPlay = true;
        this.buffering = true;
        this.publish();
        void wait.then(
          () => this.afterPullWait(seq, token),
          () => this.afterPullWait(seq, token),
        );
      } else {
        this.startPlay();
      }
    } else {
      this.audio.pause();
    }
  }

  private afterPullWait(seq: number, token: number): void {
    if (seq !== this.playSeq || token !== this.token || !this.waitingPlay) return;
    this.waitingPlay = false;
    this.startPlay();
  }

  private cancelWaitingPlay(): void {
    this.playSeq++;
    if (this.waitingPlay) {
      this.waitingPlay = false;
      this.buffering = false;
    }
  }

  /**
   * Linhas que o servidor trocou num pull. Se é o episódio carregado, está PAUSADO, a retomada já
   * foi aplicada e a posição difere de mais de 2 s, busca a posição do servidor. Nunca com o áudio
   * tocando e nunca por cima de uma busca pendente do usuário.
   */
  private onPulled(rows: Array<{ episodeId: string; positionSeconds: number; completed?: boolean }>): void {
    const ep = this.ep;
    if (!ep) return;
    const row = rows.find((r) => r.episodeId === ep.id);
    if (!row || !this.audio.paused || this.pendingSeek !== null) return;
    if (!this.metaLoaded) {
      // metadados ainda não chegaram: só o alvo da retomada muda (o seek acontece no loadedmetadata)
      if (!this.userSeeked) this.resumePromise = Promise.resolve(resumePosition(row, this.dur));
      return;
    }
    if (!this.resumeReady) return;
    const a = this.audio;
    const d = a.duration;
    let t = Math.max(0, resumePosition(row, Number.isFinite(d) ? d : this.dur));
    if (Number.isFinite(d)) {
      if (d - t <= NEAR_END_SECONDS) t = 0; // concluído em outro aparelho: do começo, como na retomada
      t = Math.min(t, Math.max(0, d - 1));
    }
    if (Math.abs(t - a.currentTime) <= PULL_SEEK_MIN_DIFF) return;
    a.currentTime = t;
    this.pos = t;
    this.publishTick();
  }

  /** Retoma a reprodução (ação `play` da Media Session). */
  resumePlayback(): void {
    if (!this.ep) return;
    if (this.audio.paused || this.needsGesture) this.toggle();
  }

  pause(): void {
    this.cancelWaitingPlay();
    this.audio.pause();
    this.publish();
  }

  seekBy(delta: number): void {
    if (!this.ep || !Number.isFinite(delta)) return;
    this.seekTo((this.metaLoaded ? this.audio.currentTime : this.pendingSeek ?? this.pos) + delta);
  }

  seekTo(seconds: number, opts: { fast?: boolean } = {}): void {
    if (!this.ep || !Number.isFinite(seconds)) return;
    const d = this.audio.duration;
    let t = Math.max(0, seconds);
    if (Number.isFinite(d)) t = Math.min(t, d);
    this.userSeeked = true;
    this.holdRecord = false;
    this.pos = t;
    if (!this.metaLoaded) {
      this.pendingSeek = t; // o navegador ainda não sabe buscar: aplica no loadedmetadata
    } else if (opts.fast && typeof this.audio.fastSeek === 'function') {
      this.audio.fastSeek(t);
    } else {
      this.audio.currentTime = t;
    }
    this.publishTick();
  }

  /**
   * Muda a velocidade para o TEMA do episódio atual (a global e os outros temas não mudam).
   * Sem episódio carregado, muda a global.
   */
  setRate(rate: number): void {
    if (!isAllowedRate(rate)) return;
    if (this.ep) {
      this.rates.set(this.ep.topicId, rate);
      this.rateScope = 'topic';
    } else {
      this.globalRate = rate;
      this.write(RATE_KEY, String(rate));
      this.rateScope = 'global';
    }
    this.applyRate(rate);
  }

  /** "Usar em todos os temas": vira a velocidade global e apaga a entrada do tema atual. */
  setRateForAll(rate: number): void {
    if (!isAllowedRate(rate)) return;
    this.globalRate = rate;
    this.write(RATE_KEY, String(rate));
    if (this.ep) this.rates.clear(this.ep.topicId);
    this.rateScope = 'global';
    this.applyRate(rate);
  }

  /** "Voltar ao padrão deste tema": apaga a entrada do tema atual e volta à velocidade global. */
  clearTopicRate(): void {
    if (this.ep) this.rates.clear(this.ep.topicId);
    this.rateScope = 'global';
    this.applyRate(this.globalRate);
  }

  private applyRate(rate: number): void {
    this.rate = rate;
    this.audio.defaultPlaybackRate = rate;
    this.audio.playbackRate = rate;
    this.publish();
  }

  /** Ao carregar um episódio: velocidade do tema dele se existir, senão a global. */
  private chooseRate(ep: EpisodeDTO): void {
    const own = this.rates.get(ep.topicId);
    this.rate = own ?? this.globalRate;
    this.rateScope = own !== undefined ? 'topic' : 'global';
  }

  cycleRate(): void {
    const i = (SPEEDS as readonly number[]).indexOf(this.rate);
    this.setRate(SPEEDS[(i + 1) % SPEEDS.length]!);
  }

  setRepeat(mode: RepeatMode): void {
    this.repeat = mode;
    this.queue?.setRepeat(mode);
    this.write(REPEAT_KEY, mode);
    this.publish();
  }

  cycleRepeat(): void {
    this.setRepeat(this.repeat === 'off' ? 'episode' : this.repeat === 'episode' ? 'topic' : 'off');
  }

  /** Botão "próximo": ignora o repeat 'episode'. No fim da lista sem repeat não faz nada. */
  next(): void {
    const n = this.queue?.next({ manual: true });
    if (n) this.load(n, true);
  }

  /** Mais de 3 s tocados: reinicia o episódio; senão volta ao anterior (no primeiro, reinicia). */
  prev(): void {
    if (!this.ep) return;
    const q = this.queue;
    if (this.audio.currentTime > PREV_RESTART_AFTER || !q || q.isEmpty()) {
      this.seekTo(0);
      return;
    }
    const p = q.prev();
    if (p.id === this.ep.id) this.seekTo(0);
    else this.load(p, true);
  }

  /** Tenta de novo o episódio atual (botão "Tentar de novo"; também é um gesto do usuário). */
  retry(): void {
    if (this.ep) this.load(this.ep, true);
  }

  stop(): void {
    this.cancelWaitingPlay();
    this.sleepTimer.cancel();
    this.audio.pause();
    this.flush();
    this.token++;
    this.ep = null;
    this.queue = null;
    this.error = null;
    this.needsGesture = false;
    this.buffering = false;
    this.pos = 0;
    this.dur = 0;
    this.metaLoaded = false;
    this.resumeReady = false;
    try {
      this.audio.removeAttribute?.('src');
      this.audio.load?.();
    } catch {
      /* ignora */
    }
    this.publish();
    this.publishTick();
  }

  // ---------------------------------------------------------------- timer de soneca

  startSleep(minutes: number): void {
    this.sleepTimer.start(minutes);
    this.publish();
  }
  startSleepAtEndOfEpisode(): void {
    this.sleepTimer.startAtEndOfEpisode();
    this.publish();
  }
  cancelSleep(): void {
    this.sleepTimer.cancel();
    this.publish();
  }

  private onSleepFire(): void {
    this.audio.pause();
    this.flush();
    this.publish();
  }

  // ---------------------------------------------------------------- carregar e tocar

  private flush(): void {
    void this.sync.flush().catch(() => undefined);
  }

  private load(ep: EpisodeDTO, autoplay: boolean): void {
    const a = this.audio;
    this.flush(); // posição do episódio anterior sai antes de trocar
    this.cancelWaitingPlay();
    this.token++;
    this.ep = ep;
    this.pos = 0;
    this.dur = ep.durationSeconds ?? 0;
    this.metaLoaded = false;
    this.resumeReady = false;
    this.userSeeked = false;
    this.holdRecord = false;
    this.pendingSeek = null;
    this.error = null;
    this.needsGesture = false;
    this.buffering = autoplay;
    this.chooseRate(ep);
    a.defaultPlaybackRate = this.rate;
    a.src = this.urlFor(ep);
    a.playbackRate = this.rate; // um src novo volta o elemento ao padrão
    this.resumePromise = this.sync.resume(ep.id, ep.durationSeconds).catch(() => 0);
    if (autoplay) this.startPlay();
    this.publish();
    this.publishTick();
  }

  private startPlay(): void {
    this.needsGesture = false;
    this.holdRecord = false;
    try {
      const p = this.audio.play();
      if (p && typeof p.catch === 'function') p.catch((e: unknown) => this.onPlayFailure(e));
    } catch (e) {
      this.onPlayFailure(e);
    }
    this.publish();
  }

  private onPlayFailure(err: unknown): void {
    const name = (err as { name?: string } | null)?.name;
    if (name === 'AbortError') return; // troca de src / pausa durante o carregamento
    if (name === 'NotAllowedError') {
      this.needsGesture = true;
      this.buffering = false;
      this.publish();
    }
    // NotSupportedError e afins: o evento `error` do elemento cuida
  }

  // ---------------------------------------------------------------- eventos do <audio>

  private attach(env: PlayerOptions['env']): void {
    const a = this.audio;
    a.addEventListener('loadedmetadata', this.onLoadedMetadata);
    a.addEventListener('durationchange', this.onDurationChange);
    a.addEventListener('timeupdate', this.onTimeUpdate);
    a.addEventListener('play', this.onStateEvent);
    a.addEventListener('playing', this.onPlaying);
    a.addEventListener('canplay', this.onPlaying);
    a.addEventListener('pause', this.onPause);
    a.addEventListener('ended', this.onEnded);
    a.addEventListener('waiting', this.onWaiting);
    a.addEventListener('stalled', this.onWaiting);
    a.addEventListener('error', this.onError);
    const win = env ? env.window : typeof window !== 'undefined' ? window : undefined;
    const doc = env ? env.document : typeof document !== 'undefined' ? document : undefined;
    win?.addEventListener('pagehide', () => this.flush());
    doc?.addEventListener('visibilitychange', () => {
      if (doc.visibilityState === 'hidden') this.flush();
    });
  }

  private readonly onStateEvent = (): void => this.publish();

  private readonly onPlaying = (): void => {
    this.buffering = false;
    this.publish();
  };

  private readonly onWaiting = (): void => {
    if (!this.audio.paused) {
      this.buffering = true;
      this.publish();
    }
  };

  private readonly onDurationChange = (): void => {
    const d = this.audio.duration;
    if (Number.isFinite(d) && d > 0 && d !== this.dur) {
      this.dur = d;
      this.publish();
      this.publishTick();
    }
  };

  private readonly onLoadedMetadata = (): void => {
    const token = this.token;
    this.metaLoaded = true;
    this.onDurationChange();
    void this.resumePromise.then((pos) => {
      if (token !== this.token) return;
      this.applyResume(pos);
    });
  };

  private applyResume(saved: number): void {
    const a = this.audio;
    const d = a.duration;
    if (this.pendingSeek !== null) {
      a.currentTime = this.pendingSeek;
      this.pendingSeek = null;
    } else if (!this.userSeeked && saved > 1) {
      // perto do fim (ou além) recomeça do zero; nunca busca além de duração - 1
      if (!Number.isFinite(d)) a.currentTime = saved;
      else if (d - saved > NEAR_END_SECONDS) a.currentTime = Math.min(saved, d - 1);
    }
    this.resumeReady = true;
    this.pos = a.currentTime;
    this.publishTick();
  }

  private readonly onTimeUpdate = (): void => {
    const t = this.audio.currentTime;
    if (Number.isFinite(t)) {
      this.pos = t;
      if (this.resumeReady && !this.holdRecord && this.ep) this.sync.record(this.ep.id, t);
    }
    this.sleepTimer.tick();
    this.publishTick();
  };

  private readonly onPause = (): void => {
    this.flush();
    this.publish();
  };

  private readonly onEnded = (): void => {
    const ep = this.ep;
    if (!ep) return;
    void this.sync.markCompleted(ep.id, this.dur || null).catch(() => undefined);
    this.flush();
    if (this.sleepTimer.consumeEndOfEpisode()) {
      // "fim do episódio": não avança; deixa o próximo carregado e parado
      const n = this.queue?.next({ manual: true });
      if (n && n.id !== ep.id) this.load(n, false);
      else this.publish();
      return;
    }
    const n = this.queue?.next();
    if (!n) {
      this.publish();
      return;
    }
    if (n.id === ep.id) {
      // repetir o episódio: mesmo src, volta ao começo
      this.audio.currentTime = 0;
      this.pos = 0;
      this.startPlay();
      this.publishTick();
    } else {
      this.load(n, true); // mesmo elemento: o iOS mantém o áudio vivo em segundo plano
    }
  };

  // ---------------------------------------------------------------- erro de áudio

  private readonly onError = (): void => {
    const ep = this.ep;
    if (!ep) return; // erro causado pelo nosso stop()
    if (this.audio.error?.code === 1) return; // MEDIA_ERR_ABORTED: troca de src, não é falha
    this.buffering = false;
    this.publish();
    void this.probe(ep, this.token);
  };

  /** O <audio> não diz o status HTTP: sonda a URL uma vez para separar apagado, sessão e rede. */
  private async probe(ep: EpisodeDTO, token: number): Promise<void> {
    let status: number | null = null;
    // Só o status interessa: depois dele o corpo é cancelado e a requisição abortada. Um servidor
    // ou proxy que ignore o Range e responda 200 não pode fazer o celular baixar o arquivo todo.
    const abort = new AbortController();
    try {
      const res = await this.fetchFn(this.urlFor(ep), {
        method: 'GET',
        headers: { Range: 'bytes=0-0' },
        credentials: 'same-origin',
        signal: abort.signal,
      });
      status = res.status;
      void Promise.resolve(res.body?.cancel()).catch(() => undefined);
    } catch {
      status = null;
    } finally {
      abort.abort();
    }
    if (token !== this.token) return;
    // 404 sozinho não prova que o episódio foi apagado (durante a troca de áudio ele some por instantes):
    // confirma o estado real antes de tirar da fila e apagar o download
    if (status === 404) void this.confirmGone(ep, token);
    else if (status === 409) this.setError(MSG_BUSY); // episode_busy: em conversão/troca, volta sozinho
    else if (status === 401) this.onUnauthorized();
    else this.setError(status === null ? MSG_OFFLINE : MSG_FAILED);
  }

  /**
   * O áudio respondeu 404: confere `GET /api/episodes/:id`. Só é "apagado" com 404 ou rascunho; em
   * conversão/enviando/erro ou com qualquer falha da conferência nada é removido nem pulado (erro
   * com "Tentar de novo").
   */
  private async confirmGone(ep: EpisodeDTO, token: number): Promise<void> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), CONFIRM_TIMEOUT_MS);
    let status: number | null = null;
    let state = '';
    try {
      const res = await this.fetchFn(`/api/episodes/${encodeURIComponent(ep.id)}`, {
        method: 'GET',
        credentials: 'same-origin',
        signal: abort.signal,
      });
      status = res.status;
      if (res.status === 200) {
        try {
          state = String(((await res.json()) as { state?: unknown }).state ?? '');
        } catch {
          state = '';
        }
      } else void Promise.resolve(res.body?.cancel()).catch(() => undefined);
    } catch {
      status = null;
    } finally {
      clearTimeout(timer);
    }
    if (token !== this.token) return;
    if (status === 404 || (status === 200 && state === 'draft')) this.episodeGone(ep);
    else if (status === 401) this.onUnauthorized();
    else if (status === 200) this.setError(state === 'error' ? MSG_SERVER_ERROR : MSG_BUSY);
    else this.setError(status === null ? MSG_OFFLINE : MSG_FAILED);
  }

  private setError(message: string): void {
    this.error = message;
    this.buffering = false;
    this.publish();
  }

  /** Episódio apagado no servidor: sai da fila e toca o próximo (ou para com aviso). */
  private episodeGone(ep: EpisodeDTO): void {
    try {
      this.onEpisodeGone(ep); // o download offline do episódio apagado não deve continuar tocando
    } catch {
      /* um erro aqui não pode impedir de seguir para o próximo */
    }
    const q = this.queue;
    const following = q?.peekNext({ manual: true }) ?? null;
    q?.remove(ep.id);
    if (q && following && following.id !== ep.id) {
      q.jumpTo(following.id);
      this.load(following, true);
      return;
    }
    this.audio.pause();
    this.setError(MSG_GONE);
  }
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
