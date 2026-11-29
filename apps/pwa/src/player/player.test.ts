import type { EpisodeDTO, ProgressDTO } from '@appodcast/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Player, type AudioLike } from './player';
import { PlayQueue } from './queue';

function ep(id: string): EpisodeDTO {
  return { id, title: `Ep ${id}`, topicId: 't', order: 0, audioVersion: 'v1', durationSeconds: 600 } as unknown as EpisodeDTO;
}

class FakeAudio extends EventTarget implements AudioLike {
  private _src = '';
  currentTime = 0;
  duration = Number.NaN;
  paused = true;
  ended = false;
  playbackRate = 1;
  defaultPlaybackRate = 1;
  volume = 1;
  error: { code: number } | null = null;
  playCalls = 0;
  playError: Error | null = null;

  get src(): string {
    return this._src;
  }
  set src(v: string) {
    this._src = v;
    this.currentTime = 0;
    this.ended = false;
    this.playbackRate = this.defaultPlaybackRate; // como o navegador: um novo src volta ao padrão
  }
  play(): Promise<void> {
    this.playCalls++;
    if (this.playError) return Promise.reject(this.playError);
    this.paused = false;
    this.ended = false;
    this.emit('play');
    this.emit('playing');
    return Promise.resolve();
  }
  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.emit('pause');
  }
  removeAttribute(): void {
    this._src = '';
  }
  load(): void {}
  emit(type: string): void {
    this.dispatchEvent(new Event(type));
  }
  /** O navegador chega ao fim: timeupdate, pause e ended. */
  finish(): void {
    this.currentTime = this.duration;
    this.ended = true;
    this.paused = true;
    this.emit('timeupdate');
    this.emit('pause');
    this.emit('ended');
  }
}

class FakeSync {
  records: Array<[string, number]> = [];
  flushes = 0;
  completed: string[] = [];
  resumeAt = new Map<string, number>();
  record(id: string, pos: number): void {
    this.records.push([id, pos]);
  }
  async flush(): Promise<void> {
    this.flushes++;
  }
  async resume(id: string): Promise<number> {
    return this.resumeAt.get(id) ?? 0;
  }
  async markCompleted(id: string): Promise<void> {
    this.completed.push(id);
  }
  pullListeners: Array<(rows: ProgressDTO[]) => void> = [];
  onPulled(fn: (rows: ProgressDTO[]) => void): () => void {
    this.pullListeners.push(fn);
    return () => undefined;
  }
  /** simula um pull que trouxe estas linhas */
  pulled(rows: Array<{ episodeId: string; positionSeconds: number; completed?: boolean }>): void {
    this.pullListeners.forEach((l) => l(rows as ProgressDTO[]));
  }
  pulling: Promise<void> | null = null;
  isPulling(): boolean {
    return this.pulling !== null;
  }
  waitForPull(): Promise<void> {
    return this.pulling ?? Promise.resolve();
  }
}

class FakeTarget extends EventTarget {
  visibilityState = 'visible';
}

function memoryStorage(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    map: m,
  };
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

interface Ctx {
  audio: FakeAudio;
  sync: FakeSync;
  win: FakeTarget;
  doc: FakeTarget;
  storage: ReturnType<typeof memoryStorage>;
  fetchFn: ReturnType<typeof vi.fn>;
  unauthorized: ReturnType<typeof vi.fn>;
  player: Player;
}

function setup(
  over: {
    storage?: ReturnType<typeof memoryStorage>;
    fetchStatus?: number | 'offline';
    onEpisodeGone?: (ep: EpisodeDTO) => void;
    /** espiona o cancelamento do corpo da resposta da sonda */
    bodyCancel?: ReturnType<typeof vi.fn>;
    /** resposta de GET /api/episodes/:id (a conferência depois de um 404); padrão: igual à da sonda */
    episodeReply?: { status: number; state?: string } | 'offline';
  } = {},
): Ctx {
  const audio = new FakeAudio();
  const sync = new FakeSync();
  const win = new FakeTarget();
  const doc = new FakeTarget();
  const storage = over.storage ?? memoryStorage();
  const fetchFn = vi.fn(async (input?: RequestInfo | URL) => {
    if (String(input).startsWith('/api/episodes/') && over.episodeReply !== undefined) {
      if (over.episodeReply === 'offline') throw new TypeError('Failed to fetch');
      const r = over.episodeReply;
      return {
        status: r.status,
        body: null,
        json: async () => ({ state: r.state }),
      } as unknown as Response;
    }
    if (over.fetchStatus === 'offline') throw new TypeError('Failed to fetch');
    return {
      status: over.fetchStatus ?? 200,
      body: over.bodyCancel ? { cancel: over.bodyCancel } : null,
    } as unknown as Response;
  });
  const unauthorized = vi.fn();
  const player = new Player({
    audio,
    sync,
    storage,
    fetchFn: fetchFn as unknown as typeof fetch,
    onUnauthorized: unauthorized,
    onEpisodeGone: over.onEpisodeGone,
    env: { window: win, document: doc },
    urlFor: (e) => `/a/${e.id}`,
  });
  return { audio, sync, win, doc, storage, fetchFn, unauthorized, player };
}

async function loaded(c: Ctx, duration = 600) {
  c.audio.duration = duration;
  c.audio.emit('loadedmetadata');
  await tick();
}

const q = (ids: string[], start = ids[0]!, repeat: 'off' | 'episode' | 'topic' = 'off') =>
  new PlayQueue(ids.map(ep), start, repeat);

describe('Player: retomada e progresso', () => {
  it('play(queue) usa o src do episódio e toca na mesma chamada (síncrono)', () => {
    const c = setup();
    c.player.play(q(['a', 'b']));
    expect(c.audio.src).toBe('/a/a');
    expect(c.audio.playCalls).toBe(1);
    expect(c.player.getState().episode?.id).toBe('a');
  });

  it('retoma da posição sincronizada ao chegar o loadedmetadata', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 120);
    c.player.play(q(['a']));
    await loaded(c);
    expect(c.audio.currentTime).toBe(120);
  });

  it('episódio concluído (resume = 0) começa do zero', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 0);
    c.player.play(q(['a']));
    await loaded(c);
    expect(c.audio.currentTime).toBe(0);
  });

  it('posição perto do fim ou além da duração volta ao zero', async () => {
    for (const pos of [598, 700]) {
      const c = setup();
      c.sync.resumeAt.set('a', pos);
      c.player.play(q(['a']));
      await loaded(c);
      expect(c.audio.currentTime).toBe(0);
    }
  });

  it('não grava posição antes da retomada (evita sobrescrever o progresso com 0)', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 120);
    c.player.play(q(['a']));
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([]);
    await loaded(c);
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([['a', 120]]);
  });

  it('chama record a cada timeupdate', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.currentTime = 10;
    c.audio.emit('timeupdate');
    c.audio.currentTime = 10.5;
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([
      ['a', 10],
      ['a', 10.5],
    ]);
    expect(c.player.position).toBe(10.5);
  });

  it('flush em pausa, fim, visibilitychange hidden e pagehide', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    const base = c.sync.flushes;
    c.audio.pause();
    expect(c.sync.flushes).toBe(base + 1);
    c.win.dispatchEvent(new Event('pagehide'));
    expect(c.sync.flushes).toBe(base + 2);
    c.doc.visibilityState = 'visible';
    c.doc.dispatchEvent(new Event('visibilitychange'));
    expect(c.sync.flushes).toBe(base + 2);
    c.doc.visibilityState = 'hidden';
    c.doc.dispatchEvent(new Event('visibilitychange'));
    expect(c.sync.flushes).toBe(base + 3);
    c.audio.finish();
    expect(c.sync.flushes).toBeGreaterThan(base + 3);
  });

  it('um novo play(queue) libera o progresso do episódio anterior primeiro', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    const before = c.sync.flushes;
    c.player.play(q(['b']));
    expect(c.sync.flushes).toBe(before + 1);
    expect(c.audio.src).toBe('/a/b');
  });
});

describe('Player: pull de outro aparelho (C1)', () => {
  it('pausado e carregado: um pull com posição 30 s mais nova move o áudio', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 100);
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.pause();
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 300 }]);
    expect(c.audio.currentTime).toBe(300);
    expect(c.player.getTick().position).toBe(300);
  });

  it('nunca busca com o áudio tocando', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    expect(c.audio.paused).toBe(false);
    c.audio.currentTime = 10;
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 300 }]);
    expect(c.audio.currentTime).toBe(10);
  });

  it('diferença de até 2 s, outro episódio ou sem episódio: ignora', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 100);
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.pause();
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 101.5 }]);
    expect(c.audio.currentTime).toBe(100);
    c.sync.pulled([{ episodeId: 'zzz', positionSeconds: 500 }]);
    expect(c.audio.currentTime).toBe(100);
  });

  it('posição do servidor perto do fim (concluído lá) leva ao começo', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 100);
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.pause();
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 598 }]);
    expect(c.audio.currentTime).toBe(0);
  });

  it('não passa por cima de uma busca pendente do usuário (antes do loadedmetadata)', async () => {
    const c = setup();
    c.player.play(q(['a']));
    c.audio.pause();
    c.player.seekTo(50); // metadados ainda não chegaram: fica pendente
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 300 }]);
    await loaded(c);
    expect(c.audio.currentTime).toBe(50);
  });

  it('antes dos metadados, um pull ajusta o alvo da retomada', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 100);
    c.player.play(q(['a']));
    c.audio.pause();
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 400 }]);
    await loaded(c);
    expect(c.audio.currentTime).toBe(400);
  });

  it('N5: antes dos metadados, concluído em outro aparelho a >= 95% volta ao zero (não a 96%)', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 100);
    c.player.play(q(['a']));
    c.audio.pause();
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 580, completed: true }]); // ep(): 600 s
    await loaded(c);
    expect(c.audio.currentTime).toBe(0);
  });

  it('N5: carregado e pausado, concluído em outro aparelho a >= 95% vai a 0; não concluído a 96% vai a 96%', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 100);
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.pause();
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 580, completed: false }]);
    expect(c.audio.currentTime).toBe(580);
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 590, completed: true }]);
    expect(c.audio.currentTime).toBe(0);
  });

  it('toggle com o episódio carregado e pull em andamento espera o pull e toca da posição nova', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 100);
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.pause();
    const before = c.audio.playCalls;
    let done!: () => void;
    c.sync.pulling = new Promise<void>((r) => (done = r));
    c.player.toggle();
    expect(c.audio.playCalls).toBe(before); // ainda esperando
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 300 }]);
    expect(c.audio.currentTime).toBe(300);
    done();
    await tick();
    expect(c.audio.playCalls).toBe(before + 1);
    expect(c.audio.paused).toBe(false);
    expect(c.audio.currentTime).toBe(300);
  });

  it('segundo toque durante a espera cancela o play', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.pause();
    const before = c.audio.playCalls;
    let done!: () => void;
    c.sync.pulling = new Promise<void>((r) => (done = r));
    c.player.toggle();
    c.player.toggle();
    done();
    await tick();
    expect(c.audio.playCalls).toBe(before);
    expect(c.audio.paused).toBe(true);
    expect(c.player.getState().buffering).toBe(false);
  });

  it('sem pull em andamento o toggle toca na hora (gesto do usuário)', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.pause();
    const before = c.audio.playCalls;
    c.player.toggle();
    expect(c.audio.playCalls).toBe(before + 1);
  });
});

describe('Player: fim do episódio e navegação', () => {
  it('ended: marca concluído e avança usando o mesmo elemento de áudio', async () => {
    const c = setup();
    c.player.play(q(['a', 'b']));
    await loaded(c);
    const audioRef = c.audio;
    c.audio.finish();
    expect(c.sync.completed).toEqual(['a']);
    expect(c.audio.src).toBe('/a/b');
    expect(c.audio.playCalls).toBe(2);
    expect(c.audio).toBe(audioRef);
    expect(c.player.getState().episode?.id).toBe('b');
  });

  it("último episódio com repeat 'off': marca concluído e para", async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.finish();
    expect(c.sync.completed).toEqual(['a']);
    expect(c.audio.playCalls).toBe(1);
    expect(c.player.getState().paused).toBe(true);
    expect(c.player.getState().episode?.id).toBe('a');
  });

  it("repeat 'episode' repete o mesmo episódio do começo", async () => {
    const c = setup();
    c.player.play(q(['a', 'b']));
    c.player.setRepeat('episode');
    await loaded(c);
    c.audio.finish();
    expect(c.audio.src).toBe('/a/a');
    expect(c.audio.currentTime).toBe(0);
    expect(c.audio.playCalls).toBe(2);
  });

  it("repeat 'topic' volta ao primeiro depois do último", async () => {
    const c = setup();
    c.player.play(q(['a', 'b'], 'b'));
    c.player.setRepeat('topic');
    await loaded(c);
    c.audio.finish();
    expect(c.audio.src).toBe('/a/a');
    expect(c.player.getState().episode?.id).toBe('a');
  });

  it("botão próximo ignora o repeat 'episode'", async () => {
    const c = setup();
    c.player.play(q(['a', 'b']));
    c.player.setRepeat('episode');
    await loaded(c);
    c.player.next();
    expect(c.audio.src).toBe('/a/b');
  });

  it('próximo no fim da lista (off) não faz nada', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    c.player.next();
    expect(c.audio.src).toBe('/a/a');
    expect(c.audio.playCalls).toBe(1);
    expect(c.player.getState().hasNext).toBe(false);
  });

  it('prev com mais de 3 s reinicia o episódio atual', async () => {
    const c = setup();
    c.player.play(q(['a', 'b'], 'b'));
    await loaded(c);
    c.audio.currentTime = 10;
    c.player.prev();
    expect(c.audio.currentTime).toBe(0);
    expect(c.audio.src).toBe('/a/b');
  });

  it('prev com até 3 s vai para o episódio anterior; no primeiro, reinicia', async () => {
    const c = setup();
    c.player.play(q(['a', 'b'], 'b'));
    await loaded(c);
    c.audio.currentTime = 2;
    c.player.prev();
    expect(c.audio.src).toBe('/a/a');
    await loaded(c);
    c.audio.currentTime = 1;
    c.player.prev();
    expect(c.audio.src).toBe('/a/a');
    expect(c.audio.currentTime).toBe(0);
  });

  it('seekBy e seekTo respeitam 0 e a duração', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.currentTime = 100;
    c.player.seekBy(15);
    expect(c.audio.currentTime).toBe(115);
    c.player.seekBy(-15);
    expect(c.audio.currentTime).toBe(100);
    c.player.seekBy(-500);
    expect(c.audio.currentTime).toBe(0);
    c.player.seekTo(10_000);
    expect(c.audio.currentTime).toBe(600);
    c.player.seekTo(Number.NaN);
    expect(c.audio.currentTime).toBe(600);
  });

  it('toggle alterna entre tocar e pausar', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    c.player.toggle();
    expect(c.audio.paused).toBe(true);
    expect(c.player.getState().paused).toBe(true);
    c.player.toggle();
    expect(c.audio.paused).toBe(false);
    expect(c.player.getState().paused).toBe(false);
  });

  it('buffering: waiting ligado enquanto toca, playing desliga', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.emit('waiting');
    expect(c.player.getState().buffering).toBe(true);
    c.audio.emit('playing');
    expect(c.player.getState().buffering).toBe(false);
    c.audio.emit('stalled');
    expect(c.player.getState().buffering).toBe(true);
    c.audio.emit('canplay');
    expect(c.player.getState().buffering).toBe(false);
  });

  it('subscribe notifica mudanças de estado e subscribeTick notifica a posição', async () => {
    const c = setup();
    const onState = vi.fn();
    const onTick = vi.fn();
    c.player.subscribe(onState);
    c.player.subscribeTick(onTick);
    c.player.play(q(['a']));
    await loaded(c);
    expect(onState).toHaveBeenCalled();
    onState.mockClear();
    c.audio.currentTime = 5;
    c.audio.emit('timeupdate');
    expect(onTick).toHaveBeenCalled();
    expect(onState).not.toHaveBeenCalled();
  });
});

describe('Player: erros', () => {
  it('404 do áudio: tira o episódio da fila e toca o próximo', async () => {
    const c = setup({ fetchStatus: 404 });
    const queue = q(['a', 'b']);
    c.player.play(queue);
    await loaded(c);
    c.audio.error = { code: 4 };
    c.audio.emit('error');
    await tick();
    // sonda do áudio + conferência do estado do episódio
    expect(c.fetchFn).toHaveBeenCalledTimes(2);
    expect(String(c.fetchFn.mock.calls[1]![0])).toBe('/api/episodes/a');
    const [url, init] = c.fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/a/a');
    expect(init.method === 'HEAD' || (init.headers as Record<string, string>)?.Range === 'bytes=0-0').toBe(true);
    expect(queue.items().map((e) => e.id)).toEqual(['b']);
    expect(c.audio.src).toBe('/a/b');
    expect(c.player.getState().episode?.id).toBe('b');
    expect(c.player.getState().error).toBeNull();
  });

  it('404 sem próximo: para com mensagem', async () => {
    const c = setup({ fetchStatus: 404 });
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.error = { code: 4 };
    c.audio.emit('error');
    await tick();
    expect(c.player.getState().error).toMatch(/não está mais disponível/);
    expect(c.player.getState().paused).toBe(true);
  });

  it('404 do áudio: avisa o gancho onEpisodeGone (o download offline desse episódio é removido)', async () => {
    const gone = vi.fn();
    const c = setup({ fetchStatus: 404, onEpisodeGone: gone });
    c.player.play(q(['a', 'b']));
    await loaded(c);
    c.audio.error = { code: 4 };
    c.audio.emit('error');
    await tick();
    expect(gone).toHaveBeenCalledTimes(1);
    expect((gone.mock.calls[0]![0] as EpisodeDTO).id).toBe('a');
  });

  it('404 sem próximo também remove o download; erro de rede/500/401 não removem nada', async () => {
    const gone = vi.fn();
    const c = setup({ fetchStatus: 404, onEpisodeGone: gone });
    c.player.play(q(['a']));
    await loaded(c);
    c.audio.error = { code: 4 };
    c.audio.emit('error');
    await tick();
    expect(gone).toHaveBeenCalledTimes(1);
    for (const status of [500, 401, 'offline'] as const) {
      const g = vi.fn();
      const d = setup({ fetchStatus: status, onEpisodeGone: g });
      d.player.play(q(['a']));
      await loaded(d);
      d.audio.error = { code: 4 };
      d.audio.emit('error');
      await tick();
      expect(g, String(status)).not.toHaveBeenCalled();
    }
  });

  it('um gancho onEpisodeGone que lança não impede de pular para o próximo', async () => {
    const c = setup({
      fetchStatus: 404,
      onEpisodeGone: () => {
        throw new Error('boom');
      },
    });
    c.player.play(q(['a', 'b']));
    await loaded(c);
    c.audio.error = { code: 4 };
    c.audio.emit('error');
    await tick();
    expect(c.player.getState().episode?.id).toBe('b');
  });

  it('a sonda cancela o corpo da resposta assim que sabe o status (um servidor que ignora Range não baixa o arquivo)', async () => {
    for (const status of [200, 206, 404, 500]) {
      const cancel = vi.fn(async () => undefined);
      const c = setup({ fetchStatus: status, bodyCancel: cancel });
      c.player.play(q(['a', 'b']));
      await loaded(c);
      c.audio.error = { code: 4 };
      c.audio.emit('error');
      await tick();
      // 404: a sonda e a conferência do episódio cancelam o corpo (uma vez cada)
      expect(cancel, String(status)).toHaveBeenCalledTimes(status === 404 ? 2 : 1);
      const init = c.fetchFn.mock.calls[0]![1] as unknown as RequestInit;
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.signal?.aborted).toBe(true);
    }
  });

  describe('404 do áudio durante a troca de áudio (episódio em conversão)', () => {
    async function fail(c: Ctx) {
      c.player.play(q(['a', 'b']));
      await loaded(c);
      c.audio.error = { code: 4 };
      c.audio.emit('error');
      await tick();
      await tick();
    }

    it('404 + GET diz processing/uploading/error: nada é removido nem pulado; erro em português', async () => {
      for (const state of ['processing', 'uploading', 'error']) {
        const gone = vi.fn();
        const c = setup({ fetchStatus: 404, episodeReply: { status: 200, state }, onEpisodeGone: gone });
        const queue = q(['a', 'b']);
        c.player.play(queue);
        await loaded(c);
        c.audio.error = { code: 4 };
        c.audio.emit('error');
        await tick();
        await tick();
        expect(gone, state).not.toHaveBeenCalled();
        expect(queue.items().map((e) => e.id), state).toEqual(['a', 'b']);
        expect(c.player.getState().episode?.id).toBe('a');
        expect(c.player.getState().error, state).toMatch(state === 'error' ? /erro no servidor/ : /em atualização; tente de novo/);
        // "Tentar de novo" recarrega o mesmo episódio
        const plays = c.audio.playCalls;
        c.player.retry();
        expect(c.player.getState().error).toBeNull();
        expect(c.audio.playCalls).toBe(plays + 1);
      }
    });

    it('404 + GET 404: apagado de verdade (remove o download e pula); GET rascunho: idem', async () => {
      for (const reply of [{ status: 404 }, { status: 200, state: 'draft' }]) {
        const gone = vi.fn();
        const c = setup({ fetchStatus: 404, episodeReply: reply, onEpisodeGone: gone });
        await fail(c);
        expect(gone).toHaveBeenCalledTimes(1);
        expect(c.player.getState().episode?.id).toBe('b');
      }
    });

    it('404 + GET com erro de rede/500/timeout: mantém tudo e mostra erro', async () => {
      for (const reply of ['offline', { status: 500 }] as const) {
        const gone = vi.fn();
        const c = setup({ fetchStatus: 404, episodeReply: reply, onEpisodeGone: gone });
        await fail(c);
        expect(gone).not.toHaveBeenCalled();
        expect(c.player.getState().episode?.id).toBe('a');
        expect(c.player.getState().error).toBeTruthy();
      }
    });

    it('404 + GET 401: tratamento de sessão, sem remover nada', async () => {
      const gone = vi.fn();
      const c = setup({ fetchStatus: 404, episodeReply: { status: 401 }, onEpisodeGone: gone });
      await fail(c);
      expect(c.unauthorized).toHaveBeenCalledTimes(1);
      expect(gone).not.toHaveBeenCalled();
    });

    it('todos apagados de verdade: o laço termina (fila vazia, mensagem final, sem repetir)', async () => {
      const gone = vi.fn();
      const c = setup({ fetchStatus: 404, episodeReply: { status: 404 }, onEpisodeGone: gone });
      const queue = q(['a', 'b', 'c']);
      c.player.play(queue);
      await loaded(c);
      for (let i = 0; i < 3; i++) {
        c.audio.error = { code: 4 };
        c.audio.emit('error');
        await tick();
        await tick();
      }
      expect(gone).toHaveBeenCalledTimes(3);
      expect(queue.items()).toEqual([]);
      expect(c.player.getState().error).toMatch(/não está mais disponível/);
    });

    it('409 episode_busy na sonda: erro de atualização, sem GET, sem remover', async () => {
      const gone = vi.fn();
      const c = setup({ fetchStatus: 409, onEpisodeGone: gone });
      await fail(c);
      expect(gone).not.toHaveBeenCalled();
      expect(c.fetchFn).toHaveBeenCalledTimes(1);
      expect(c.player.getState().episode?.id).toBe('a');
      expect(c.player.getState().error).toMatch(/em atualização/);
    });
  });

  it('401 do áudio: aciona o tratamento de sessão expirada', async () => {
    const c = setup({ fetchStatus: 401 });
    c.player.play(q(['a']));
    c.audio.error = { code: 4 };
    c.audio.emit('error');
    await tick();
    expect(c.unauthorized).toHaveBeenCalledTimes(1);
  });

  it('sem rede: mostra erro, não pula, e retry recarrega o mesmo episódio', async () => {
    const c = setup({ fetchStatus: 'offline' });
    const queue = q(['a', 'b']);
    c.player.play(queue);
    await loaded(c);
    c.audio.error = { code: 2 };
    c.audio.emit('error');
    await tick();
    expect(c.player.getState().error).toBeTruthy();
    expect(c.audio.src).toBe('/a/a');
    expect(queue.items()).toHaveLength(2);
    const plays = c.audio.playCalls;
    c.player.retry();
    expect(c.player.getState().error).toBeNull();
    expect(c.audio.playCalls).toBe(plays + 1);
    expect(c.audio.src).toBe('/a/a');
  });

  it('abort causado pela troca de src não vira erro', async () => {
    const c = setup();
    c.player.play(q(['a']));
    c.audio.error = { code: 1 };
    c.audio.emit('error');
    await tick();
    expect(c.fetchFn).not.toHaveBeenCalled();
    expect(c.player.getState().error).toBeNull();
  });

  it('play() rejeitado com NotAllowedError: needsGesture, sem rejeição não tratada', async () => {
    const c = setup();
    c.audio.playError = Object.assign(new Error('blocked'), { name: 'NotAllowedError' });
    c.player.play(q(['a']));
    await tick();
    expect(c.player.getState().needsGesture).toBe(true);
    expect(c.player.getState().paused).toBe(true);
    // o toque do usuário libera
    c.audio.playError = null;
    c.player.toggle();
    expect(c.player.getState().needsGesture).toBe(false);
    expect(c.audio.paused).toBe(false);
  });

  it('play() rejeitado com AbortError é ignorado', async () => {
    const c = setup();
    c.audio.playError = Object.assign(new Error('interrupted'), { name: 'AbortError' });
    c.player.play(q(['a']));
    await tick();
    expect(c.player.getState().needsGesture).toBe(false);
    expect(c.player.getState().error).toBeNull();
  });
});

describe('Player: velocidade e repetição persistidas', () => {
  it('guarda a velocidade e a reaplica ao próximo episódio (src novo reseta o elemento)', async () => {
    const c = setup();
    c.player.play(q(['a', 'b']));
    c.player.setRate(1.5);
    expect(c.audio.playbackRate).toBe(1.5);
    expect(c.audio.defaultPlaybackRate).toBe(1.5);
    // a mudança vale para o tema do episódio (t); a velocidade global não muda
    expect(JSON.parse(c.storage.map.get('appodcast.player.rates')!)).toEqual({ t: 1.5 });
    expect(c.storage.map.get('appodcast.player.rate')).toBeUndefined();
    await loaded(c);
    c.audio.finish();
    expect(c.audio.src).toBe('/a/b');
    expect(c.audio.playbackRate).toBe(1.5);
  });

  it('lê velocidade e repetição guardadas ao criar o player', () => {
    const storage = memoryStorage({ 'appodcast.player.rate': '1.75', 'appodcast.player.repeat': 'topic' });
    const c = setup({ storage });
    expect(c.player.getState().rate).toBe(1.75);
    expect(c.player.getState().repeat).toBe('topic');
    const queue = q(['a']);
    c.player.play(queue);
    expect(queue.repeat).toBe('topic');
    expect(c.audio.playbackRate).toBe(1.75);
  });

  it('valores guardados inválidos são ignorados; storage que lança não quebra', () => {
    const bad = memoryStorage({ 'appodcast.player.rate': '9', 'appodcast.player.repeat': 'xx' });
    const c = setup({ storage: bad });
    expect(c.player.getState().rate).toBe(1);
    expect(c.player.getState().repeat).toBe('off');
    const throwing = {
      getItem: () => {
        throw new Error('no');
      },
      setItem: () => {
        throw new Error('no');
      },
    };
    const player = new Player({ audio: new FakeAudio(), sync: new FakeSync(), storage: throwing, urlFor: (e) => e.id });
    expect(() => player.setRate(1.25)).not.toThrow();
    expect(() => player.setRepeat('episode')).not.toThrow();
  });

  it('cycleRepeat: off, episode, topic, off', () => {
    const c = setup();
    c.player.cycleRepeat();
    expect(c.player.getState().repeat).toBe('episode');
    c.player.cycleRepeat();
    expect(c.player.getState().repeat).toBe('topic');
    c.player.cycleRepeat();
    expect(c.player.getState().repeat).toBe('off');
  });

  it('replaceQueueItems troca a lista sem reiniciar a reprodução', async () => {
    const c = setup();
    c.player.play(q(['a']));
    await loaded(c);
    const plays = c.audio.playCalls;
    c.player.replaceQueueItems(['a', 'b', 'c'].map(ep));
    expect(c.audio.playCalls).toBe(plays);
    expect(c.audio.src).toBe('/a/a');
    expect(c.player.getState().hasNext).toBe(true);
  });
});

describe('Player: timer de soneca', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('ao fim do prazo pausa e libera o progresso', async () => {
    const c = setup();
    c.player.play(q(['a']));
    c.audio.duration = 600;
    c.audio.emit('loadedmetadata');
    await vi.advanceTimersByTimeAsync(0);
    c.player.startSleep(15);
    expect(c.player.getState().sleep.active).toBe(true);
    expect(c.player.sleepRemainingMs()).toBeGreaterThan(14 * 60_000);
    const before = c.sync.flushes;
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(c.audio.paused).toBe(true);
    expect(c.sync.flushes).toBeGreaterThan(before);
    expect(c.player.getState().sleep.active).toBe(false);
  });

  it('cancelSleep impede a pausa', async () => {
    const c = setup();
    c.player.play(q(['a']));
    c.player.startSleep(15);
    c.player.cancelSleep();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(c.audio.paused).toBe(false);
  });

  it('"fim do episódio": pausa no ended em vez de avançar, deixa o próximo pronto e limpa a marca', async () => {
    const c = setup();
    c.player.play(q(['a', 'b']));
    c.audio.duration = 600;
    c.audio.emit('loadedmetadata');
    await vi.advanceTimersByTimeAsync(0);
    c.player.startSleepAtEndOfEpisode();
    expect(c.player.getState().sleep).toEqual({ active: true, endOfEpisode: true });
    const plays = c.audio.playCalls;
    c.audio.finish();
    expect(c.sync.completed).toEqual(['a']);
    expect(c.audio.playCalls).toBe(plays);
    expect(c.audio.paused).toBe(true);
    expect(c.player.getState().sleep.active).toBe(false);
    expect(c.player.getState().episode?.id).toBe('b'); // próximo carregado, parado
    expect(c.audio.src).toBe('/a/b');
  });

  it('stop() cancela o timer, pausa e limpa o episódio', () => {
    const c = setup();
    c.player.play(q(['a']));
    c.player.startSleep(15);
    const before = c.sync.flushes;
    c.player.stop();
    expect(c.audio.paused).toBe(true);
    expect(c.sync.flushes).toBeGreaterThan(before);
    expect(c.player.getState().episode).toBeNull();
    expect(c.player.getState().sleep.active).toBe(false);
  });
});

describe('Player: carregar pausado (reabrir no último episódio)', () => {
  it('loadPaused carrega o episódio SEM tocar e fica pausado', () => {
    const c = setup();
    c.player.loadPaused(q(['a', 'b'], 'b'));
    expect(c.audio.src).toBe('/a/b');
    expect(c.audio.playCalls).toBe(0);
    expect(c.audio.paused).toBe(true);
    const s = c.player.getState();
    expect(s.episode?.id).toBe('b');
    expect(s.paused).toBe(true);
    expect(s.buffering).toBe(false);
    expect(s.needsGesture).toBe(false);
    expect(c.player.queueItems.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('usa a semântica de resume: posiciona na posição salva ao chegar o loadedmetadata', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 120);
    c.player.loadPaused(q(['a']));
    await loaded(c);
    expect(c.audio.currentTime).toBe(120);
    expect(c.audio.playCalls).toBe(0);
    expect(c.player.position).toBe(120);
  });

  it('aguarda o resume (pull inicial) antes de posicionar', async () => {
    const c = setup();
    let release!: (n: number) => void;
    c.sync.resume = () => new Promise<number>((r) => (release = r));
    c.player.loadPaused(q(['a']));
    await loaded(c);
    expect(c.audio.currentTime).toBe(0);
    release(300);
    await tick();
    expect(c.audio.currentTime).toBe(300);
  });

  it('o timeupdate causado pelo posicionamento NÃO grava progresso (nada de record sem o usuário tocar)', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 120);
    c.player.loadPaused(q(['a']));
    c.audio.emit('timeupdate'); // antes da retomada
    await loaded(c);
    c.audio.emit('timeupdate'); // o navegador avisa do seek de restauração
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([]);
  });

  it('restaurado em 0 (sem progresso) também não grava', async () => {
    const c = setup();
    c.player.loadPaused(q(['a']));
    await loaded(c);
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([]);
  });

  it('depois que o usuário toca (toggle), volta a gravar a posição', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 120);
    c.player.loadPaused(q(['a']));
    await loaded(c);
    c.player.toggle();
    expect(c.audio.playCalls).toBe(1);
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([['a', 120]]);
  });

  it('busca feita pelo usuário com o áudio pausado volta a gravar', async () => {
    const c = setup();
    c.player.loadPaused(q(['a']));
    await loaded(c);
    c.player.seekTo(50);
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([['a', 50]]);
  });

  it('um pull de outro aparelho move o áudio restaurado (pausado) e continua sem gravar', async () => {
    const c = setup();
    c.sync.resumeAt.set('a', 100);
    c.player.loadPaused(q(['a']));
    await loaded(c);
    c.sync.pulled([{ episodeId: 'a', positionSeconds: 400 }]);
    expect(c.audio.currentTime).toBe(400);
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([]);
  });

  it('um play(queue) depois de loadPaused grava normalmente', async () => {
    const c = setup();
    c.player.loadPaused(q(['a']));
    await loaded(c);
    c.player.play(q(['b']));
    await loaded(c);
    c.audio.emit('timeupdate');
    expect(c.sync.records).toEqual([['b', 0]]);
  });
});

describe('Player: velocidade por tema', () => {
  const RATES = 'appodcast.player.rates';
  const epT = (id: string, topicId: string | null): EpisodeDTO =>
    ({ id, title: `Ep ${id}`, topicId, order: 0, audioVersion: 'v1', durationSeconds: 600 }) as unknown as EpisodeDTO;
  const qt = (items: EpisodeDTO[], repeat: 'off' | 'episode' | 'topic' = 'off') => new PlayQueue(items, items[0]!.id, repeat);

  it('ao carregar usa a velocidade do tema se existir, senão a global', () => {
    const storage = memoryStorage({ 'appodcast.player.rate': '1.25', [RATES]: JSON.stringify({ A: 1.75 }) });
    const c = setup({ storage });
    c.player.play(qt([epT('a', 'A')]));
    expect(c.audio.playbackRate).toBe(1.75);
    expect(c.audio.defaultPlaybackRate).toBe(1.75);
    expect(c.player.getState().rate).toBe(1.75);
    expect(c.player.getState().rateScope).toBe('topic');
    c.player.play(qt([epT('b', 'B')]));
    expect(c.audio.playbackRate).toBe(1.25);
    expect(c.player.getState().rate).toBe(1.25);
    expect(c.player.getState().rateScope).toBe('global');
  });

  it('episódio sem tema usa a velocidade de "Sem tema" (none)', () => {
    const c = setup({ storage: memoryStorage({ [RATES]: JSON.stringify({ none: 0.75 }) }) });
    c.player.play(qt([epT('a', null)]));
    expect(c.audio.playbackRate).toBe(0.75);
    expect(c.player.getState().rateScope).toBe('topic');
  });

  it('mudar a velocidade grava para o tema do episódio atual e NÃO mexe na global nem em outros temas', () => {
    const c = setup({ storage: memoryStorage({ 'appodcast.player.rate': '1.25', [RATES]: JSON.stringify({ B: 2 }) }) });
    c.player.play(qt([epT('a', 'A')]));
    c.player.setRate(1.5);
    expect(c.player.getState().rate).toBe(1.5);
    expect(c.player.getState().rateScope).toBe('topic');
    expect(JSON.parse(c.storage.map.get(RATES)!)).toEqual({ A: 1.5, B: 2 });
    expect(c.storage.map.get('appodcast.player.rate')).toBe('1.25');
  });

  it('cycleRate também vale só para o tema', () => {
    const c = setup();
    c.player.play(qt([epT('a', 'A')]));
    c.player.cycleRate(); // 1 -> 1,25
    expect(JSON.parse(c.storage.map.get(RATES)!)).toEqual({ A: 1.25 });
  });

  it('auto-avanço para outro tema aplica a velocidade desse tema (e reaplica após o src novo)', async () => {
    const storage = memoryStorage({ [RATES]: JSON.stringify({ A: 1.5, B: 0.75 }) });
    const c = setup({ storage });
    c.player.play(qt([epT('a', 'A'), epT('b', 'B'), epT('c', 'C')]));
    expect(c.audio.playbackRate).toBe(1.5);
    await loaded(c);
    c.audio.finish();
    expect(c.audio.src).toBe('/a/b');
    expect(c.audio.playbackRate).toBe(0.75);
    expect(c.player.getState().rate).toBe(0.75);
    await loaded(c);
    c.audio.finish();
    expect(c.audio.src).toBe('/a/c');
    expect(c.audio.playbackRate).toBe(1); // C não tem velocidade própria: volta à global
    expect(c.player.getState().rateScope).toBe('global');
  });

  it('próximo/anterior manual também troca de velocidade ao mudar de tema', () => {
    const c = setup({ storage: memoryStorage({ [RATES]: JSON.stringify({ B: 2 }) }) });
    c.player.play(qt([epT('a', 'A'), epT('b', 'B')]));
    expect(c.audio.playbackRate).toBe(1);
    c.player.next();
    expect(c.audio.playbackRate).toBe(2);
    c.player.prev();
    expect(c.audio.playbackRate).toBe(1);
  });

  it('"Usar em todos os temas": grava a global e limpa a entrada do tema atual', () => {
    const c = setup({ storage: memoryStorage({ [RATES]: JSON.stringify({ A: 1.5, B: 2 }) }) });
    c.player.play(qt([epT('a', 'A')]));
    c.player.setRateForAll(1.25);
    expect(c.player.getState().rate).toBe(1.25);
    expect(c.player.getState().rateScope).toBe('global');
    expect(c.storage.map.get('appodcast.player.rate')).toBe('1.25');
    expect(JSON.parse(c.storage.map.get(RATES)!)).toEqual({ B: 2 });
    expect(c.audio.playbackRate).toBe(1.25);
    expect(c.audio.defaultPlaybackRate).toBe(1.25);
  });

  it('"Voltar ao padrão deste tema": limpa a entrada e volta à velocidade global', () => {
    const c = setup({ storage: memoryStorage({ 'appodcast.player.rate': '1.25', [RATES]: JSON.stringify({ A: 1.75 }) }) });
    c.player.play(qt([epT('a', 'A')]));
    c.player.clearTopicRate();
    expect(c.player.getState().rate).toBe(1.25);
    expect(c.player.getState().rateScope).toBe('global');
    expect(c.audio.playbackRate).toBe(1.25);
    expect(JSON.parse(c.storage.map.get(RATES)!)).toEqual({});
  });

  it('sem episódio carregado, mudar a velocidade muda a global', () => {
    const c = setup();
    c.player.setRate(1.5);
    expect(c.storage.map.get('appodcast.player.rate')).toBe('1.5');
    expect(c.player.getState().rateScope).toBe('global');
    c.player.play(qt([epT('a', 'A')]));
    expect(c.audio.playbackRate).toBe(1.5);
  });

  it('valores inválidos são ignorados (setRate e entradas guardadas)', () => {
    const c = setup({ storage: memoryStorage({ [RATES]: JSON.stringify({ A: 3, B: 'x' }) }) });
    c.player.play(qt([epT('a', 'A')]));
    expect(c.player.getState().rate).toBe(1);
    expect(c.player.getState().rateScope).toBe('global');
    for (const bad of [3, 0, -1, Number.NaN, 1.3]) {
      c.player.setRate(bad);
      c.player.setRateForAll(bad);
    }
    expect(c.player.getState().rate).toBe(1);
    expect(c.audio.playbackRate).toBe(1);
    expect(c.storage.map.get('appodcast.player.rate')).toBeUndefined();
  });

  it('storage que lança: a velocidade do tema vale na sessão (memória) e nada quebra', () => {
    const throwing = {
      getItem: () => {
        throw new Error('no');
      },
      setItem: () => {
        throw new Error('no');
      },
    };
    const audio = new FakeAudio();
    const player = new Player({ audio, sync: new FakeSync(), storage: throwing, urlFor: (e) => e.id });
    player.play(qt([epT('a', 'A'), epT('b', 'B')]));
    expect(() => player.setRate(1.5)).not.toThrow();
    expect(player.getState().rate).toBe(1.5);
    player.next();
    expect(player.getState().rate).toBe(1);
    player.prev();
    expect(player.getState().rate).toBe(1.5);
    expect(() => player.setRateForAll(1.25)).not.toThrow();
    expect(() => player.clearTopicRate()).not.toThrow();
  });
});
