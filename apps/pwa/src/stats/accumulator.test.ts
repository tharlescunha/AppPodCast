import { describe, expect, it } from 'vitest';
import { ListenAccumulator, MAX_EVENT_SECONDS } from './accumulator';

function setup(day = '2026-11-29') {
  const clock = { ms: 1000, day };
  const acc = new ListenAccumulator({ now: () => clock.ms, today: () => clock.day });
  /** avança o relógio de parede em `wallS` e entrega um timeupdate */
  const tick = (wallS: number, t: number, rate = 1, topic: string | null = null) => {
    clock.ms += wallS * 1000;
    return acc.tick(t, rate, topic);
  };
  return { acc, clock, tick };
}
const total = (acc: ListenAccumulator) => acc.take().reduce((a, e) => a + e.seconds, 0);

describe('ListenAccumulator', () => {
  it('toque normal: soma os deltas de timeupdate (a 1ª leitura só dá a referência)', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    expect(tick(0, 10)).toBe(0);
    for (let i = 1; i <= 20; i++) tick(0.25, 10 + i * 0.25); // 5 s de áudio
    expect(total(acc)).toBe(5);
  });

  it('só conta enquanto toca: pausado e fim não somam; retomar recomeça a referência', () => {
    const { acc, tick } = setup();
    expect(tick(1, 5)).toBe(0); // ainda não está tocando
    acc.setPlaying(true);
    tick(0, 5);
    tick(1, 6);
    tick(1, 7);
    acc.setPlaying(false);
    expect(tick(1, 8)).toBe(0);
    expect(tick(30, 40)).toBe(0);
    acc.setPlaying(true);
    expect(tick(1, 40)).toBe(0); // referência nova depois de retomar
    tick(1, 41);
    expect(total(acc)).toBe(3);
  });

  it('seek para frente e para trás é ignorado (por reset e pela regra do relógio)', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    tick(0, 100);
    tick(1, 101);
    // salto de +300 s sem reset: o relógio andou 1 s, descartado
    expect(tick(1, 401)).toBe(0);
    tick(1, 402);
    // volta no tempo
    expect(tick(1, 50)).toBe(0);
    tick(1, 51);
    // seek avisado: reset
    acc.reset();
    expect(tick(1, 900)).toBe(0);
    tick(1, 901);
    expect(total(acc)).toBe(4); // 101, 402, 51, 901 (1 s cada)
  });

  it('velocidade 1,5x conta tempo de ÁUDIO: 10 s de relógio = 15 s', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    tick(0, 0, 1.5);
    for (let i = 1; i <= 40; i++) tick(0.25, i * 0.375, 1.5);
    expect(total(acc)).toBe(15);
  });

  it('velocidade 2x aceita o delta de 2 s por segundo e 1x não aceita o mesmo delta', () => {
    const a = setup();
    a.acc.setPlaying(true);
    a.tick(0, 0, 2);
    expect(a.tick(1, 2, 2)).toBe(2);
    const b = setup();
    b.acc.setPlaying(true);
    b.tick(0, 0, 1);
    expect(b.tick(1, 2, 1)).toBe(0); // 2 s de áudio em 1 s de relógio a 1x: salto
  });

  it('buffering: relógio andou, áudio quase não; soma só o que avançou', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    tick(0, 10);
    tick(1, 11);
    // travou 8 s de relógio e voltou avançando 0,5 s
    expect(tick(8, 11.5)).toBe(0.5);
    tick(1, 12.5);
    expect(total(acc)).toBe(2); // 1 + 0,5 + 1 = 2,5: 2 inteiros, 0,5 fica de resto
    expect(acc.pendingSeconds).toBe(0);
  });

  it('aba em segundo plano: eventos espaçados (ex.: 1 por segundo, ou 1 a cada 4 s) ainda contam', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    tick(0, 0);
    for (let i = 1; i <= 10; i++) tick(1, i);
    expect(total(acc)).toBe(10);
    // com a tela bloqueada o navegador pode espaçar os eventos em 4 s; o teto por evento (5 s) vale
    tick(4, 14);
    tick(4, 18);
    expect(total(acc)).toBe(8);
  });

  it('teto por evento: um delta legítimo grande é limitado a 5 s', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    tick(0, 0);
    // 20 s de relógio e 20 s de áudio num evento só (app congelado e retomado)
    expect(tick(20, 20)).toBe(MAX_EVENT_SECONDS);
  });

  it('teto acompanha a velocidade: 8 s de áudio em 4 s de relógio a 2x contam 8; salto de 20 s segue descartado', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    tick(0, 0, 2);
    expect(tick(4, 8, 2)).toBe(8);
    expect(tick(4, 28, 2)).toBe(0);
    expect(tick(20, 60, 2)).toBe(10); // 32 s de áudio em 20 s a 2x: teto 5 x 2
    expect(acc.take()[0]!.seconds).toBe(18);
  });

  it('relógio estranho: parado, para trás ou sem avançar nunca credita', () => {
    const { acc, clock } = setup();
    acc.setPlaying(true);
    acc.tick(0, 1, null);
    expect(acc.tick(1, 1, null)).toBe(0); // relógio não andou
    clock.ms -= 5000; // monotônico nunca faz isso, mas se acontecer não credita
    expect(acc.tick(2, 1, null)).toBe(0);
    clock.ms += 1000;
    expect(acc.tick(3, 1, null)).toBe(1);
    expect(acc.tick(NaN, 1, null)).toBe(0);
    expect(acc.tick(Infinity, 1, null)).toBe(0);
    expect(acc.tick(4, NaN, null)).toBe(0); // taxa inválida vale 1, mas o relógio não andou
  });

  it('virada do dia: cada evento vai para o dia local em que aconteceu', () => {
    const { acc, tick, clock } = setup('2026-11-29');
    acc.setPlaying(true);
    tick(0, 0);
    for (let i = 1; i <= 10; i++) tick(1, i);
    clock.day = '2026-11-30'; // meia-noite no aparelho
    for (let i = 11; i <= 14; i++) tick(1, i);
    const out = acc.take();
    expect(out).toEqual([
      { day: '2026-11-29', topicId: null, seconds: 10 },
      { day: '2026-11-30', topicId: null, seconds: 4 },
    ]);
  });

  it('troca de episódio/tema: agrega por tema, e o reset do episódio novo não soma o salto', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    tick(0, 0, 1, 'a');
    tick(1, 1, 1, 'a');
    tick(1, 2, 1, 'a');
    acc.reset(); // loadedmetadata do episódio novo
    tick(1, 300, 1, 'b'); // referência
    tick(1, 301, 1, 'b');
    expect(acc.take()).toEqual([
      { day: '2026-11-29', topicId: 'a', seconds: 2 },
      { day: '2026-11-29', topicId: 'b', seconds: 1 },
    ]);
  });

  it('take mantém a fração; restore devolve o que não foi entregue', () => {
    const { acc, tick } = setup();
    acc.setPlaying(true);
    tick(0, 0);
    tick(0.5, 0.5);
    tick(0.5, 1.2); // 1,2 s no total
    expect(acc.pendingSeconds).toBe(1);
    const first = acc.take();
    expect(first).toEqual([{ day: '2026-11-29', topicId: null, seconds: 1 }]);
    expect(acc.take()).toEqual([]);
    tick(0.5, 1.7); // 0,2 + 0,5 = 0,7
    tick(0.5, 2.2); // 1,2
    expect(acc.take()).toEqual([{ day: '2026-11-29', topicId: null, seconds: 1 }]);
    acc.restore(first);
    expect(total(acc)).toBe(1);
  });

  it('nunca lança, mesmo com today() quebrando', () => {
    const acc = new ListenAccumulator({
      now: () => 0,
      today: () => {
        throw new Error('boom');
      },
    });
    acc.setPlaying(true);
    expect(() => {
      acc.tick(0, 1, null);
      acc.tick(1, 1, null);
    }).not.toThrow();
  });
});
