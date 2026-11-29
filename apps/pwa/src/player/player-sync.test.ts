import 'fake-indexeddb/auto';
import type { EpisodeDTO } from '@appodcast/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServer } from '../sync/fake-server.test-helper';
import { ProgressStore } from '../sync/progress-store';
import { ProgressSync } from '../sync/progress-sync';
import { Player, type AudioLike } from './player';
import { PlayQueue } from './queue';

const T0 = 1_800_000_000_000;
let n = 0;

class Audio2 extends EventTarget implements AudioLike {
  src = '';
  currentTime = 0;
  duration = 1000;
  paused = true;
  ended = false;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  play(): Promise<void> {
    this.paused = false;
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.dispatchEvent(new Event('pause'));
  }
}

const ep = { id: 'e1', title: 'E', topicId: 't', order: 0, audioVersion: 'v', durationSeconds: 1000 } as unknown as EpisodeDTO;
const until = async (c: () => boolean) => {
  for (let i = 0; i < 500 && !c(); i++) await new Promise((r) => setImmediate(r));
  expect(c()).toBe(true);
};

describe('N1: PUT rejeitado pelo servidor move o player pausado', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  function devices() {
    const server = createFakeServer(() => Date.now());
    const mk = () => new ProgressSync(new ProgressStore({ dbName: `ps-db-${++n}` }), server.api, () => Date.now());
    return { server, a: mk(), b: mk() };
  }

  async function scenario() {
    const { server, a, b } = devices();
    const audio = new Audio2();
    const player = new Player({ audio, sync: a, storage: null, env: {}, urlFor: () => '/x' });
    // A offline: ouve o episódio baixado e pausa em 300 (flush falha, fica na fila)
    server.control.offline = true;
    player.play(new PlayQueue([ep], 'e1', 'off'));
    audio.dispatchEvent(new Event('loadedmetadata'));
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); // retomada aplicada
    audio.currentTime = 300;
    audio.dispatchEvent(new Event('timeupdate'));
    await a.whenIdle();
    audio.pause();
    await a.whenIdle();
    vi.advanceTimersByTime(60_000);
    // B avança para 900 (carimbo mais novo que o de A)
    server.control.offline = false;
    b.record('e1', 900);
    await b.flush();
    expect(server.rows.get('e1')!.positionSeconds).toBe(900);
    vi.advanceTimersByTime(60_000);
    return { server, a, audio, player };
  }

  it('A volta online: o drain tem a posição velha rejeitada e o player vai para 900; tocar não regride o servidor', async () => {
    const { server, a, audio, player } = await scenario();
    expect(audio.currentTime).toBe(300);
    await a.drain(); // 300 enfileirado é rejeitado (carimbo antigo)
    expect(audio.currentTime).toBe(900);
    player.toggle();
    expect(audio.paused).toBe(false);
    vi.advanceTimersByTime(1000);
    audio.currentTime = 901;
    audio.dispatchEvent(new Event('timeupdate'));
    await a.flush();
    await a.sync();
    expect(server.rows.get('e1')!.positionSeconds).toBeGreaterThanOrEqual(900);
    expect(server.puts.every((p) => p.positionSeconds !== 301)).toBe(true);
    expect(server.rows.get('e1')!.positionSeconds).not.toBe(300);
    await until(() => true);
  });

  it('nada é movido com o áudio tocando', async () => {
    const { a, audio, player } = await scenario();
    player.toggle(); // toca em 300
    audio.currentTime = 310;
    await a.drain();
    expect(audio.currentTime).toBe(310);
  });
});

describe('reabrir no último episódio (loadPaused) com ProgressSync real', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  const settle = async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  };

  it('posiciona na posição mais nova do servidor, fica pausado e não envia nenhuma posição até tocar', async () => {
    const server = createFakeServer(() => Date.now());
    const mk = () => new ProgressSync(new ProgressStore({ dbName: `ps-db-${++n}` }), server.api, () => Date.now());
    const a = mk();
    const b = mk();
    // A tinha 300 localmente; B avançou para 900 depois
    a.record('e1', 300);
    await a.flush();
    vi.advanceTimersByTime(60_000);
    b.record('e1', 900);
    await b.flush();
    server.puts.length = 0;

    const audio = new Audio2();
    const player = new Player({ audio, sync: a, storage: null, env: {}, urlFor: () => '/x' });
    void a.sync(); // início da sessão: sync/pull em andamento
    player.loadPaused(new PlayQueue([ep], 'e1', 'off'));
    audio.dispatchEvent(new Event('loadedmetadata'));
    await settle();
    expect(audio.currentTime).toBe(900);
    audio.dispatchEvent(new Event('timeupdate')); // o seek de restauração
    audio.dispatchEvent(new Event('timeupdate'));
    vi.advanceTimersByTime(60_000);
    await a.flush();
    await settle();
    expect(audio.paused).toBe(true);
    expect(server.puts).toEqual([]);
    expect(server.rows.get('e1')!.positionSeconds).toBe(900);

    // o usuário toca: agora grava normalmente
    player.toggle();
    audio.currentTime = 905;
    audio.dispatchEvent(new Event('timeupdate'));
    await a.flush();
    expect(server.rows.get('e1')!.positionSeconds).toBe(905);
  });
});
