import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import { setupMediaSession, type MediaSessionPlayer } from './media-session';

class FakeMetadata {
  constructor(public init: { title?: string; artist?: string; album?: string; artwork?: Array<{ src: string; sizes: string }> }) {
    Object.assign(this, init);
  }
  title = '';
  artist = '';
  album = '';
  artwork: Array<{ src: string; sizes: string }> = [];
}

type Handler = (d?: Record<string, unknown>) => void;

function fakeNavigator(opts: { rejectActions?: string[] } = {}) {
  const handlers = new Map<string, Handler | null>();
  const positionCalls: unknown[] = [];
  const mediaSession = {
    metadata: null as FakeMetadata | null,
    playbackState: 'none' as string,
    setActionHandler(name: string, fn: Handler | null) {
      if (opts.rejectActions?.includes(name)) throw new TypeError(`unsupported ${name}`);
      handlers.set(name, fn);
    },
    setPositionState(s?: { duration: number; playbackRate: number; position: number }) {
      if (s) {
        const ok =
          Number.isFinite(s.duration) &&
          s.duration >= 0 &&
          s.position >= 0 &&
          s.position <= s.duration &&
          Number.isFinite(s.playbackRate) &&
          s.playbackRate !== 0;
        if (!ok) throw new TypeError('invalid position state');
      }
      positionCalls.push(s);
    },
  };
  return { navigator: { mediaSession } as unknown as Navigator, mediaSession, handlers, positionCalls };
}

function ep(over: Partial<EpisodeDTO> = {}): EpisodeDTO {
  return {
    id: 'e1',
    title: 'Episódio 1',
    topicId: 't1',
    coverUrl: '/api/episodes/e1/cover?size=512',
    audioVersion: 'v',
    durationSeconds: 300,
    ...over,
  } as EpisodeDTO;
}

function fakePlayer(initial: { episode: EpisodeDTO | null; paused?: boolean; position?: number; duration?: number; rate?: number }) {
  let state = {
    episode: initial.episode,
    paused: initial.paused ?? true,
    rate: initial.rate ?? 1,
    duration: initial.duration ?? 300,
  };
  let tick = { position: initial.position ?? 0, duration: initial.duration ?? 300 };
  const sl = new Set<() => void>();
  const tl = new Set<() => void>();
  const player = {
    getState: () => state as ReturnType<MediaSessionPlayer['getState']>,
    getTick: () => tick,
    subscribe: (fn: () => void) => {
      sl.add(fn);
      return () => sl.delete(fn);
    },
    subscribeTick: (fn: () => void) => {
      tl.add(fn);
      return () => tl.delete(fn);
    },
    resumePlayback: vi.fn(),
    pause: vi.fn(),
    prev: vi.fn(),
    next: vi.fn(),
    seekBy: vi.fn(),
    seekTo: vi.fn(),
    stop: vi.fn(),
  };
  return {
    player: player as unknown as MediaSessionPlayer,
    raw: player,
    setState(over: Partial<typeof state>) {
      state = { ...state, ...over };
      sl.forEach((f) => f());
    },
    setTick(over: Partial<typeof tick>) {
      tick = { ...tick, ...over };
      tl.forEach((f) => f());
    },
  };
}

const deps = (nav: Navigator, now = () => 0) => ({
  navigator: nav,
  MediaMetadataCtor: FakeMetadata as unknown as typeof MediaMetadata,
  now,
});

describe('setupMediaSession', () => {
  it('registra play, pause, previoustrack, nexttrack, seekbackward, seekforward, seekto e stop', () => {
    const n = fakeNavigator();
    setupMediaSession(fakePlayer({ episode: null }).player, deps(n.navigator));
    for (const a of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekbackward', 'seekforward', 'seekto', 'stop']) {
      expect(n.handlers.get(a), a).toBeTypeOf('function');
    }
  });

  it('cada ação chama o player (seek usa seekOffset ou 15 s; seekto trata fastSeek)', () => {
    const n = fakeNavigator();
    const f = fakePlayer({ episode: ep() });
    setupMediaSession(f.player, deps(n.navigator));
    n.handlers.get('play')!();
    n.handlers.get('pause')!();
    n.handlers.get('previoustrack')!();
    n.handlers.get('nexttrack')!();
    n.handlers.get('stop')!();
    expect(f.raw.resumePlayback).toHaveBeenCalled();
    expect(f.raw.pause).toHaveBeenCalled();
    expect(f.raw.prev).toHaveBeenCalled();
    expect(f.raw.next).toHaveBeenCalled();
    expect(f.raw.stop).toHaveBeenCalled();
    n.handlers.get('seekbackward')!({ seekOffset: 30 });
    n.handlers.get('seekbackward')!({});
    n.handlers.get('seekforward')!({ seekOffset: 10 });
    n.handlers.get('seekforward')!();
    expect(f.raw.seekBy.mock.calls).toEqual([[-30], [-15], [10], [15]]);
    n.handlers.get('seekto')!({ seekTime: 42, fastSeek: true });
    n.handlers.get('seekto')!({ seekTime: 50 });
    n.handlers.get('seekto')!({});
    expect(f.raw.seekTo.mock.calls).toEqual([
      [42, { fast: true }],
      [50, { fast: false }],
    ]);
  });

  it('metadados: título, artista (tema ou AppPodCast), álbum e capa 256/512', () => {
    const n = fakeNavigator();
    const f = fakePlayer({ episode: ep() });
    const ms = setupMediaSession(f.player, { ...deps(n.navigator), topicName: () => 'Direito Civil' });
    const m = n.mediaSession.metadata!;
    expect(m.title).toBe('Episódio 1');
    expect(m.artist).toBe('Direito Civil');
    expect(m.album).toBeTruthy();
    expect(m.artwork.map((a) => a.sizes)).toEqual(['256x256', '512x512']);
    expect(m.artwork[0]!.src).toContain('size=256');
    expect(m.artwork[1]!.src).toContain('size=512');
    ms.dispose();
  });

  it('sem tema e sem capa: artista AppPodCast e ícone do app como capa', () => {
    const n = fakeNavigator();
    setupMediaSession(fakePlayer({ episode: ep({ topicId: null, coverUrl: null }) }).player, deps(n.navigator));
    const m = n.mediaSession.metadata!;
    expect(m.artist).toBe('AppPodCast');
    expect(m.artwork).toEqual([{ src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' }]);
  });

  it('atualiza os metadados a cada troca de episódio e limpa quando não há episódio', () => {
    const n = fakeNavigator();
    const f = fakePlayer({ episode: ep() });
    setupMediaSession(f.player, deps(n.navigator));
    f.setState({ episode: ep({ id: 'e2', title: 'Episódio 2' }) });
    expect(n.mediaSession.metadata?.title).toBe('Episódio 2');
    f.setState({ episode: null });
    expect(n.mediaSession.metadata).toBeNull();
    expect(n.mediaSession.playbackState).toBe('none');
  });

  it('playbackState acompanha tocando/pausado', () => {
    const n = fakeNavigator();
    const f = fakePlayer({ episode: ep(), paused: true });
    setupMediaSession(f.player, deps(n.navigator));
    expect(n.mediaSession.playbackState).toBe('paused');
    f.setState({ paused: false });
    expect(n.mediaSession.playbackState).toBe('playing');
  });

  it('setPositionState com valores válidos e posição limitada à duração', () => {
    const n = fakeNavigator();
    const f = fakePlayer({ episode: ep(), position: 10, duration: 300, rate: 1.5, paused: false });
    setupMediaSession(f.player, deps(n.navigator));
    expect(n.positionCalls.at(-1)).toEqual({ duration: 300, playbackRate: 1.5, position: 10 });
    f.setTick({ position: 400 });
    f.setState({ rate: 1.5, paused: true }); // força nova atualização
    expect(n.positionCalls.at(-1)).toEqual({ duration: 300, playbackRate: 1.5, position: 300 });
  });

  it('setPositionState nunca recebe NaN/Infinity (nem lança)', () => {
    const n = fakeNavigator();
    const f = fakePlayer({ episode: ep(), position: Number.NaN, duration: Number.NaN });
    expect(() => setupMediaSession(f.player, deps(n.navigator))).not.toThrow();
    f.setTick({ position: Number.POSITIVE_INFINITY, duration: Number.POSITIVE_INFINITY });
    f.setState({ duration: Number.POSITIVE_INFINITY, paused: false });
    f.setTick({ position: -3, duration: 100 });
    f.setState({ duration: 100, rate: 0 });
    for (const c of n.positionCalls) {
      if (!c) continue;
      const s = c as { duration: number; position: number; playbackRate: number };
      expect(Number.isFinite(s.duration)).toBe(true);
      expect(Number.isFinite(s.position)).toBe(true);
      expect(s.position).toBeGreaterThanOrEqual(0);
      expect(s.position).toBeLessThanOrEqual(s.duration);
      expect(s.playbackRate).not.toBe(0);
    }
  });

  it('ticks só reenviam a posição em saltos ou de tempos em tempos', () => {
    const n = fakeNavigator();
    let t = 0;
    const f = fakePlayer({ episode: ep(), position: 0, duration: 300, paused: false });
    setupMediaSession(f.player, deps(n.navigator, () => t));
    const base = n.positionCalls.length;
    t = 250;
    f.setTick({ position: 0.25 });
    t = 500;
    f.setTick({ position: 0.5 });
    expect(n.positionCalls.length).toBe(base); // andou como esperado: nada a corrigir
    t = 750;
    f.setTick({ position: 120 }); // salto (seek)
    expect(n.positionCalls.length).toBe(base + 1);
  });

  it('ação não suportada não derruba a configuração (try/catch por ação)', () => {
    const n = fakeNavigator({ rejectActions: ['seekto', 'stop'] });
    expect(() => setupMediaSession(fakePlayer({ episode: ep() }).player, deps(n.navigator))).not.toThrow();
    expect(n.handlers.get('play')).toBeTypeOf('function');
    expect(n.handlers.has('seekto')).toBe(false);
  });

  it('sem navigator.mediaSession: não faz nada e não lança', () => {
    const f = fakePlayer({ episode: ep() });
    expect(() => setupMediaSession(f.player, deps({} as Navigator))).not.toThrow();
    expect(() => setupMediaSession(f.player, { navigator: undefined })).not.toThrow();
  });

  it('um handler que lança não propaga o erro para o navegador', () => {
    const n = fakeNavigator();
    const f = fakePlayer({ episode: ep() });
    f.raw.next.mockImplementation(() => {
      throw new Error('boom');
    });
    setupMediaSession(f.player, deps(n.navigator));
    expect(() => n.handlers.get('nexttrack')!()).not.toThrow();
  });
});
