import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSleepTimer } from './sleep-timer';

const MIN = 60_000;

describe('createSleepTimer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function make() {
    const onFire = vi.fn();
    const timer = createSleepTimer(setTimeout, onFire, { now: () => Date.now() });
    return { timer, onFire };
  }

  it('dispara depois de 30 minutos', () => {
    const { timer, onFire } = make();
    timer.start(30);
    vi.advanceTimersByTime(30 * MIN - 1);
    expect(onFire).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFire).toHaveBeenCalledTimes(1);
    expect(timer.remainingMs()).toBe(0);
  });

  it('cancel impede o disparo', () => {
    const { timer, onFire } = make();
    timer.start(30);
    vi.advanceTimersByTime(10 * MIN);
    timer.cancel();
    vi.advanceTimersByTime(60 * MIN);
    expect(onFire).not.toHaveBeenCalled();
    expect(timer.remainingMs()).toBe(0);
    expect(timer.isActive()).toBe(false);
  });

  it('remainingMs diminui com o relógio', () => {
    const { timer } = make();
    expect(timer.remainingMs()).toBe(0);
    timer.start(15);
    expect(timer.remainingMs()).toBe(15 * MIN);
    vi.advanceTimersByTime(5 * MIN);
    expect(timer.remainingMs()).toBe(10 * MIN);
  });

  it('start de novo substitui o timer anterior', () => {
    const { timer, onFire } = make();
    timer.start(15);
    vi.advanceTimersByTime(10 * MIN);
    timer.start(60);
    vi.advanceTimersByTime(20 * MIN);
    expect(onFire).not.toHaveBeenCalled();
    expect(timer.remainingMs()).toBe(40 * MIN);
    vi.advanceTimersByTime(40 * MIN);
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it('tick() dispara se o prazo já passou (timers estrangulados em segundo plano)', () => {
    let t = 0;
    const onFire = vi.fn();
    // setTimeout que nunca dispara: simula o timer suspenso pelo navegador
    const timer = createSleepTimer(() => 1 as unknown as ReturnType<typeof setTimeout>, onFire, {
      now: () => t,
      clearTimeoutFn: () => undefined,
    });
    timer.start(15);
    t = 14 * MIN;
    timer.tick();
    expect(onFire).not.toHaveBeenCalled();
    t = 15 * MIN + 5;
    timer.tick();
    expect(onFire).toHaveBeenCalledTimes(1);
    timer.tick();
    expect(onFire).toHaveBeenCalledTimes(1);
  });

  it('start com valor inválido é ignorado', () => {
    const { timer, onFire } = make();
    timer.start(0);
    timer.start(Number.NaN);
    timer.start(-5);
    vi.advanceTimersByTime(120 * MIN);
    expect(onFire).not.toHaveBeenCalled();
    expect(timer.isActive()).toBe(false);
  });

  describe('fim do episódio', () => {
    it('não dispara sozinho e fica marcado até ser consumido', () => {
      const { timer, onFire } = make();
      timer.startAtEndOfEpisode();
      vi.advanceTimersByTime(300 * MIN);
      expect(onFire).not.toHaveBeenCalled();
      expect(timer.isEndOfEpisode()).toBe(true);
      expect(timer.isActive()).toBe(true);
      expect(timer.remainingMs()).toBe(0);
      expect(timer.consumeEndOfEpisode()).toBe(true);
      expect(timer.isEndOfEpisode()).toBe(false);
      expect(timer.consumeEndOfEpisode()).toBe(false);
      expect(timer.isActive()).toBe(false);
    });

    it('cancel limpa a marca', () => {
      const { timer } = make();
      timer.startAtEndOfEpisode();
      timer.cancel();
      expect(timer.isEndOfEpisode()).toBe(false);
      expect(timer.consumeEndOfEpisode()).toBe(false);
    });

    it('os dois modos são exclusivos', () => {
      const { timer, onFire } = make();
      timer.start(15);
      timer.startAtEndOfEpisode();
      vi.advanceTimersByTime(20 * MIN);
      expect(onFire).not.toHaveBeenCalled();
      timer.start(15);
      expect(timer.isEndOfEpisode()).toBe(false);
    });

    it('quando o timer de minutos dispara, a marca de fim de episódio também some', () => {
      const { timer, onFire } = make();
      timer.start(15);
      vi.advanceTimersByTime(15 * MIN);
      expect(onFire).toHaveBeenCalledTimes(1);
      expect(timer.isEndOfEpisode()).toBe(false);
    });
  });
});
