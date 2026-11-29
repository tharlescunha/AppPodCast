import { useEffect, useState, useSyncExternalStore } from 'react';
import type { EpisodeDTO } from '@appodcast/shared';
import { listEpisodes, listTopics } from '../api';
import { downloadsEngine, downloadsStore } from '../offline/downloadsStore';
import { progressSync } from '../sync/instance';
import { statsOutbox } from '../stats/instance';
import { safeAttachListenTracker } from '../stats/tracker';
import { clearLastEpisode, readLastEpisode, restoreLastEpisode, writeLastEpisode } from './lastEpisode';
import { setupMediaSession, type MediaSessionHandle } from './media-session';
import { Player, type PlaybackState, type TickState } from './player';
import { PlayQueue } from './queue';

/**
 * Motor de áudio do app. O <audio> e o Player vivem no nível do MÓDULO (fora da árvore React):
 * trocar de rota nunca interrompe a reprodução. Os nomes `PlayerState`, `getPlayerState`,
 * `usePlayerState`, `playEpisode`, `setPlayerList` e `isPlaying` são o contrato com as telas.
 */
export interface PlayerState {
  current: EpisodeDTO | null;
  /** lista de onde o episódio foi aberto (ordem de reprodução) */
  list: EpisodeDTO[];
}

// ------------------------------------------------------------------ motor (criado no 1.º uso)

let player: Player | null = null;
let media: MediaSessionHandle | null = null;
const topicNames = new Map<string, string>();
let topicsLoading = false;
let topicsVersion = 0;
const topicListeners = new Set<() => void>();

function engine(): Player {
  if (player) return player;
  const audio = new Audio();
  audio.preload = 'metadata';
  audio.setAttribute('playsinline', '');
  player = new Player({
    audio,
    sync: progressSync,
    // 404 no áudio = episódio apagado no servidor: o download offline dele também sai
    onEpisodeGone: (ep) => void downloadsStore().remove(ep.id).catch(() => undefined),
  });
  // estatística de escuta: observador separado do <audio> (não toca no registro de posição)
  safeAttachListenTracker(audio, { outbox: statsOutbox, getTopicId: () => player?.episode?.topicId ?? null });
  media = setupMediaSession(player, {
    topicName: (ep) => (ep.topicId ? topicNames.get(ep.topicId) : undefined),
  });
  player.subscribe(onPlayerChange);
  player.subscribeTick(onTick);
  return player;
}

/** Nome do tema para a Media Session e a tela do player (melhor esforço; sem rede, fica "AppPodCast"). */
function ensureTopicName(ep: EpisodeDTO | null): void {
  if (!ep?.topicId || topicNames.has(ep.topicId) || topicsLoading) return;
  topicsLoading = true;
  listTopics().then(
    (all) => {
      topicsLoading = false;
      all.forEach((t) => topicNames.set(t.id, t.name));
      topicsVersion++;
      topicListeners.forEach((l) => l());
      media?.refreshMetadata();
    },
    () => {
      topicsLoading = false;
    },
  );
}

// ------------------------------------------------------------------ contrato antigo: { current, list }

let contract: PlayerState = { current: null, list: [] };
const contractListeners = new Set<() => void>();

function sameList(a: EpisodeDTO[], b: EpisodeDTO[]): boolean {
  return a.length === b.length && a.every((e, i) => e === b[i]);
}

function recomputeContract(): void {
  if (!player) return;
  const current = player.episode;
  const list = player.queueItems;
  if (contract.current === current && sameList(contract.list, list)) return;
  contract = { current, list };
  // lembra o último episódio e a lista de onde veio (reabrir o app já nele, pausado)
  if (current) writeLastEpisode({ episodeId: current.id, listIds: list.map((e) => e.id) });
  contractListeners.forEach((l) => l());
}

function onPlayerChange(): void {
  recomputeContract();
  ensureTopicName(player?.episode ?? null);
}

export function getPlayerState(): PlayerState {
  return contract;
}

function subscribeContract(listener: () => void): () => void {
  contractListeners.add(listener);
  return () => contractListeners.delete(listener);
}

export function usePlayerState(): PlayerState {
  return useSyncExternalStore(subscribeContract, getPlayerState, getPlayerState);
}

/** Há áudio tocando agora? Lê o estado real do <audio> (não criado ainda = não). */
export function isPlaying(): boolean {
  return player ? player.isPlaying() : false;
}

/** Troca a lista de reprodução sem mudar o episódio atual nem reiniciar o áudio. */
export function setPlayerList(list: EpisodeDTO[]): void {
  engine().replaceQueueItems(list);
  recomputeContract();
}

/**
 * Toca `ep` dentro de `list` (a lista de onde foi aberto: tema, biblioteca, início).
 * SÍNCRONO até `audio.play()`: chame direto do clique (o iOS recusa o play fora do gesto).
 */
export function playEpisode(ep: EpisodeDTO, list: EpisodeDTO[]): void {
  const p = engine();
  if (p.episode?.id === ep.id && !p.getState().error) {
    // já é o episódio atual: só retoma (se estava pausado) e atualiza a lista
    p.replaceQueueItems(list);
    p.resumePlayback();
    recomputeContract();
    return;
  }
  p.play(PlayQueue.from(ep, list, p.currentRepeat));
  recomputeContract();
  ensureTopicName(ep);
}

let restoring = false;

/**
 * Reabre o app já no último episódio, PAUSADO e na posição salva (nunca toca sozinho). Chamado depois
 * que a sessão foi confirmada e o sync iniciou: a posição vem de `progressSync.resume`, que espera
 * o pull inicial. Não faz nada se o usuário já começou outro episódio.
 */
export async function restoreLastPlayed(): Promise<void> {
  if (restoring || player?.episode) return;
  restoring = true;
  try {
    await restoreLastEpisode({
      read: () => readLastEpisode(),
      clear: () => clearLastEpisode(),
      fetchPublished: () => listEpisodes({}),
      offlineEpisodes: async () => (await downloadsEngine().list()).map((r) => r.episode),
      canRestore: () => !player?.episode,
      loadPaused: (current, list) => {
        const p = engine();
        p.loadPaused(PlayQueue.from(current, list, p.currentRepeat));
        recomputeContract();
        ensureTopicName(current);
      },
    });
  } catch {
    /* restaurar é melhor esforço: o app abre normalmente */
  } finally {
    restoring = false;
  }
}

/** Saída (logout ou sessão expirada): para o áudio e esquece o último episódio. */
export function forgetPlayedOnSignOut(): void {
  player?.stop();
  clearLastEpisode();
}

// ------------------------------------------------------------------ controles para a UI

export const playerControls = {
  toggle: () => engine().toggle(),
  seekBy: (s: number) => engine().seekBy(s),
  seekTo: (s: number) => engine().seekTo(s),
  next: () => engine().next(),
  prev: () => engine().prev(),
  cycleRate: () => engine().cycleRate(),
  setRate: (r: number) => engine().setRate(r),
  setRateForAll: (r: number) => engine().setRateForAll(r),
  clearTopicRate: () => engine().clearTopicRate(),
  cycleRepeat: () => engine().cycleRepeat(),
  retry: () => engine().retry(),
  startSleep: (min: number) => engine().startSleep(min),
  startSleepAtEndOfEpisode: () => engine().startSleepAtEndOfEpisode(),
  cancelSleep: () => engine().cancelSleep(),
};

// ------------------------------------------------------------------ hooks de estado

const IDLE_STATE: PlaybackState = {
  episode: null,
  paused: true,
  buffering: false,
  rate: 1,
  rateScope: 'global',
  repeat: 'off',
  error: null,
  needsGesture: false,
  duration: 0,
  hasNext: false,
  sleep: { active: false, endOfEpisode: false },
};

function subscribePlayback(listener: () => void): () => void {
  return engine().subscribe(listener);
}
const getPlayback = (): PlaybackState => (player ? player.getState() : IDLE_STATE);

/** Estado que muda raramente (tocando/pausado, velocidade, erro...). Não re-renderiza a cada segundo. */
export function usePlayback(): PlaybackState {
  return useSyncExternalStore(subscribePlayback, getPlayback, getPlayback);
}

// posição: o Player publica a cada timeupdate; aqui limitamos a ~4 atualizações por segundo
const TICK_MS = 250;
let uiTick: TickState = { position: 0, duration: 0 };
let lastTickAt = 0;
const tickListeners = new Set<() => void>();

function onTick(): void {
  const t = player!.getTick();
  const at = performance.now();
  const jumped = Math.abs(t.position - uiTick.position) > 1.5 || t.duration !== uiTick.duration;
  if (!jumped && at - lastTickAt < TICK_MS) return;
  lastTickAt = at;
  uiTick = t;
  tickListeners.forEach((l) => l());
}

function subscribeTick(listener: () => void): () => void {
  engine();
  tickListeners.add(listener);
  return () => tickListeners.delete(listener);
}
const getUiTick = (): TickState => uiTick;

/** Posição e duração (re-renderiza no máximo ~4x por segundo). */
export function usePlaybackTick(): TickState {
  return useSyncExternalStore(subscribeTick, getUiTick, getUiTick);
}

/** Tempo restante do timer de soneca, atualizado 1x por segundo enquanto ele está ativo. */
export function useSleepRemainingMs(): number {
  const { sleep } = usePlayback();
  const [ms, setMs] = useState(() => (player ? player.sleepRemainingMs() : 0));
  useEffect(() => {
    if (!sleep.active || sleep.endOfEpisode) {
      setMs(0);
      return;
    }
    const read = () => setMs(player ? player.sleepRemainingMs() : 0);
    read();
    const id = setInterval(read, 1000);
    return () => clearInterval(id);
  }, [sleep.active, sleep.endOfEpisode]);
  return ms;
}

function subscribeTopics(listener: () => void): () => void {
  topicListeners.add(listener);
  return () => topicListeners.delete(listener);
}

/** Nome do tema de um episódio (undefined até carregar ou se não tem tema). */
export function usePlayerTopicName(topicId: string | null | undefined): string | undefined {
  useSyncExternalStore(subscribeTopics, () => topicsVersion, () => topicsVersion);
  return topicId ? topicNames.get(topicId) : undefined;
}
