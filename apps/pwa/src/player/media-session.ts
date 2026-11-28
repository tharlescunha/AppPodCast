import type { EpisodeDTO } from '@appodcast/shared';
import { coverSize } from '../cover';
import { SEEK_SECONDS, type Player } from './player';

/** O que a Media Session precisa do Player (facilita testar com um falso). */
export type MediaSessionPlayer = Pick<
  Player,
  | 'getState'
  | 'getTick'
  | 'subscribe'
  | 'subscribeTick'
  | 'resumePlayback'
  | 'pause'
  | 'prev'
  | 'next'
  | 'seekBy'
  | 'seekTo'
  | 'stop'
>;

export interface MediaSessionDeps {
  /** padrão: `navigator` global (undefined em ambientes sem DOM) */
  navigator?: Navigator;
  MediaMetadataCtor?: typeof MediaMetadata;
  /** nome do tema do episódio (vira o "artista" na tela de bloqueio) */
  topicName?: (ep: EpisodeDTO) => string | undefined;
  /** relógio em ms só para decidir quando reenviar a posição */
  now?: () => number;
}

export interface MediaSessionHandle {
  /** Reaplica os metadados (ex.: o nome do tema chegou depois do episódio). */
  refreshMetadata(): void;
  dispose(): void;
}

const APP_NAME = 'AppPodCast';
const FALLBACK_ICON = '/icons/icon-512.png';
/** Reenvia a posição ao sistema pelo menos a cada tanto (o relógio da tela de bloqueio é interpolado). */
const POSITION_REFRESH_MS = 10_000;
const POSITION_JUMP_SECONDS = 1.5;

const NOOP: MediaSessionHandle = { refreshMetadata() {}, dispose() {} };

/**
 * Liga o Player à Media Session (tela de bloqueio, Bluetooth do carro, notificação do Android).
 * Tudo é detectado e protegido: navegadores lançam erro para ações ou valores que não suportam.
 */
export function setupMediaSession(player: MediaSessionPlayer, deps: MediaSessionDeps = {}): MediaSessionHandle {
  const nav = 'navigator' in deps ? deps.navigator : typeof navigator === 'undefined' ? undefined : navigator;
  const session = nav && 'mediaSession' in nav ? nav.mediaSession : undefined;
  if (!session) return NOOP;
  const MetaCtor =
    deps.MediaMetadataCtor ?? (typeof MediaMetadata === 'undefined' ? undefined : MediaMetadata);
  const now = deps.now ?? (() => Date.now());

  const handler = (action: MediaSessionAction, fn: (d: MediaSessionActionDetails) => void) => {
    try {
      session.setActionHandler(action, (details) => {
        try {
          fn(details ?? ({} as MediaSessionActionDetails));
        } catch {
          /* uma ação com defeito não pode derrubar o navegador */
        }
      });
    } catch {
      /* ação não suportada neste navegador */
    }
  };

  handler('play', () => player.resumePlayback());
  handler('pause', () => player.pause());
  handler('previoustrack', () => player.prev());
  handler('nexttrack', () => player.next());
  handler('seekbackward', (d) => player.seekBy(-(d.seekOffset ?? SEEK_SECONDS)));
  handler('seekforward', (d) => player.seekBy(d.seekOffset ?? SEEK_SECONDS));
  handler('seekto', (d) => {
    if (typeof d.seekTime === 'number') player.seekTo(d.seekTime, { fast: d.fastSeek === true });
  });
  handler('stop', () => player.stop());

  let metaEpisodeId: string | null = null;
  let last: { position: number; at: number } | null = null;

  function setMetadata(ep: EpisodeDTO | null): void {
    try {
      if (!ep || !MetaCtor) {
        session!.metadata = null;
        return;
      }
      const artwork = ep.coverUrl
        ? [256, 512].map((px) => ({ src: coverSize(ep.coverUrl, px) ?? ep.coverUrl!, sizes: `${px}x${px}` }))
        : [{ src: FALLBACK_ICON, sizes: '512x512', type: 'image/png' }];
      session!.metadata = new MetaCtor({
        title: ep.title,
        artist: deps.topicName?.(ep) || APP_NAME,
        album: APP_NAME,
        artwork,
      });
    } catch {
      /* metadados são enfeite: nunca quebram a reprodução */
    }
  }

  function setPosition(): void {
    const { position, duration } = player.getTick();
    const rate = player.getState().rate;
    last = { position, at: now() };
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return;
    if (!Number.isFinite(rate) || rate <= 0) return;
    try {
      session!.setPositionState({
        duration,
        playbackRate: rate,
        position: Math.max(0, Math.min(position, duration)),
      });
    } catch {
      /* valor recusado pelo navegador */
    }
  }

  function onState(): void {
    const st = player.getState();
    const id = st.episode?.id ?? null;
    if (id !== metaEpisodeId) {
      metaEpisodeId = id;
      setMetadata(st.episode);
    }
    try {
      session!.playbackState = st.episode ? (st.paused ? 'paused' : 'playing') : 'none';
    } catch {
      /* ignora */
    }
    if (st.episode) setPosition();
  }

  function onTick(): void {
    const st = player.getState();
    if (!st.episode) return;
    const { position } = player.getTick();
    if (last) {
      const elapsed = (now() - last.at) / 1000;
      const expected = last.position + (st.paused ? 0 : elapsed * st.rate);
      if (Math.abs(position - expected) <= POSITION_JUMP_SECONDS && now() - last.at < POSITION_REFRESH_MS) return;
    }
    setPosition();
  }

  const offState = player.subscribe(onState);
  const offTick = player.subscribeTick(onTick);
  onState();

  return {
    refreshMetadata() {
      setMetadata(player.getState().episode);
    },
    dispose() {
      offState();
      offTick();
    },
  };
}
