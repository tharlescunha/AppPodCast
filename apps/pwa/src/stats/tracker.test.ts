import type { ListeningEntry } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import { attachListenTracker, safeAttachListenTracker } from './tracker';

class FakeAudio extends EventTarget {
  currentTime = 0;
  playbackRate = 1;
  emit(name: string) {
    this.dispatchEvent(new Event(name));
  }
}

function setup(topic: string | null = null) {
  const audio = new FakeAudio();
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const clock = { ms: 0 };
  const enqueued: ListeningEntry[][] = [];
  const drain = vi.fn(async (_o?: { keepalive?: boolean }) => undefined);
  const outbox = {
    enqueue: vi.fn(async (e: ListeningEntry[]) => {
      enqueued.push(e);
      return ['id'];
    }),
    drain,
  };
  const off = attachListenTracker(audio, {
    outbox,
    getTopicId: () => topic,
    now: () => clock.ms,
    today: () => '2026-11-29',
    env: { window: win, document: doc },
  });
  /** toca `s` segundos de áudio em passos de 0,5 s */
  const play = (s: number) => {
    for (let i = 0; i < s * 2; i++) {
      clock.ms += 500;
      audio.currentTime += 0.5;
      audio.emit('timeupdate');
    }
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  return { audio, win, doc, outbox, enqueued, drain, off, play, settle, clock };
}

describe('attachListenTracker', () => {
  it('envia a cada 30 s de áudio acumulado', async () => {
    const t = setup('tema-1');
    t.audio.emit('play');
    t.audio.emit('timeupdate'); // referência
    t.play(29);
    await t.settle();
    expect(t.outbox.enqueue).not.toHaveBeenCalled();
    t.play(2);
    await t.settle();
    expect(t.enqueued).toHaveLength(1);
    expect(t.enqueued[0]).toEqual([{ day: '2026-11-29', topicId: 'tema-1', seconds: 30 }]);
    expect(t.drain).toHaveBeenCalled();
  });

  it('pause e ended enviam o que há, e param de contar', async () => {
    const t = setup();
    t.audio.emit('play');
    t.audio.emit('timeupdate');
    t.play(10);
    t.audio.emit('pause');
    await t.settle();
    expect(t.enqueued[0]).toEqual([{ day: '2026-11-29', topicId: null, seconds: 10 }]);
    t.play(10); // pausado: nada
    t.audio.emit('ended');
    await t.settle();
    expect(t.enqueued).toHaveLength(1);
  });

  it('com a tela bloqueada (visibility hidden) a escuta continua contando e o flush acontece', async () => {
    const t = setup();
    t.audio.emit('play');
    t.audio.emit('timeupdate');
    t.play(5);
    t.doc.visibilityState = 'hidden';
    t.doc.dispatchEvent(new Event('visibilitychange'));
    await t.settle();
    expect(t.enqueued[0]![0]!.seconds).toBe(5);
    t.play(7); // segue tocando em segundo plano
    t.audio.emit('pause');
    await t.settle();
    expect(t.enqueued[1]![0]!.seconds).toBe(7);
  });

  it('pagehide envia com keepalive; online só tenta drenar', async () => {
    const t = setup();
    t.audio.emit('play');
    t.audio.emit('timeupdate');
    t.play(3);
    t.win.dispatchEvent(new Event('pagehide'));
    await t.settle();
    expect(t.drain).toHaveBeenLastCalledWith({ keepalive: true });
    t.drain.mockClear();
    t.win.dispatchEvent(new Event('online'));
    await t.settle();
    expect(t.drain).toHaveBeenCalledTimes(1);
    expect(t.outbox.enqueue).toHaveBeenCalledTimes(1);
  });

  it('seek (seeking/seeked) não soma o salto', async () => {
    const t = setup();
    t.audio.emit('play');
    t.audio.emit('timeupdate');
    t.play(2);
    t.audio.emit('seeking');
    t.audio.currentTime = 1000;
    t.audio.emit('seeked');
    t.audio.emit('timeupdate');
    t.play(2);
    t.audio.emit('pause');
    await t.settle();
    expect(t.enqueued[0]![0]!.seconds).toBe(4);
  });

  it('se a fila falha, as entradas voltam ao acumulador e saem no próximo envio', async () => {
    const t = setup();
    t.outbox.enqueue.mockRejectedValueOnce(new Error('sem espaço'));
    t.audio.emit('play');
    t.audio.emit('timeupdate');
    t.play(4);
    t.audio.emit('pause');
    await t.settle();
    t.audio.emit('play');
    t.audio.emit('timeupdate');
    t.play(1);
    t.audio.emit('pause');
    await t.settle();
    expect(t.enqueued.at(-1)![0]!.seconds).toBe(5);
  });

  it('erro de dentro do player nunca vaza; detach remove os ouvintes', async () => {
    const t = setup();
    t.outbox.enqueue.mockImplementation(() => {
      throw new Error('boom');
    });
    t.audio.emit('play');
    t.audio.emit('timeupdate');
    t.play(2);
    expect(() => t.audio.emit('pause')).not.toThrow();
    t.off();
    t.outbox.enqueue.mockClear();
    t.audio.emit('play');
    t.audio.emit('pause');
    t.win.dispatchEvent(new Event('pagehide'));
    await t.settle();
    expect(t.outbox.enqueue).not.toHaveBeenCalled();
  });
});

describe('safeAttachListenTracker', () => {
  it('fábrica que lança não propaga (o player continua a ser montado)', () => {
    const audio = new FakeAudio();
    const outbox = { enqueue: vi.fn(), drain: vi.fn() };
    let off: (() => void) | undefined;
    expect(() => {
      off = safeAttachListenTracker(audio, { outbox, getTopicId: () => null }, () => {
        throw new Error('boom');
      });
    }).not.toThrow();
    expect(() => off!()).not.toThrow();
  });
});
