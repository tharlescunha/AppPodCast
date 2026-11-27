import { describe, expect, it } from 'vitest';
import { applyProgress, type ProgressRow } from './rules.js';

const NOW = 1_800_000_000_000;
const stored = (o: Partial<ProgressRow> = {}): ProgressRow => ({
  positionSeconds: 50,
  completed: false,
  playCount: 0,
  clientUpdatedAt: NOW - 1000,
  ...o,
});

describe('applyProgress', () => {
  it('primeira escrita (stored nulo) grava posição e horário', () => {
    expect(applyProgress(null, { positionSeconds: 12, clientUpdatedAt: NOW - 5 }, 100, NOW)).toEqual({
      positionSeconds: 12,
      completed: false,
      playCount: 0,
      clientUpdatedAt: NOW - 5,
    });
  });

  it('escrita mais antiga ou igual é ignorada (devolve o mesmo objeto)', () => {
    const s = stored();
    expect(applyProgress(s, { positionSeconds: 1, clientUpdatedAt: s.clientUpdatedAt - 1 }, 100, NOW)).toBe(s);
    expect(applyProgress(s, { positionSeconds: 1, clientUpdatedAt: s.clientUpdatedAt }, 100, NOW)).toBe(s);
  });

  it('clientUpdatedAt no futuro é limitado a agora, e escrita posterior a esse agora é aceita', () => {
    const future = NOW + 10 * 86_400_000;
    const a = applyProgress(null, { positionSeconds: 10, clientUpdatedAt: future }, 100, NOW);
    expect(a.clientUpdatedAt).toBe(NOW);
    // horário real posterior ao "agora" gravado
    const b = applyProgress(a, { positionSeconds: 20, clientUpdatedAt: NOW + 1 }, 100, NOW + 1);
    expect(b.positionSeconds).toBe(20);
    expect(b.clientUpdatedAt).toBe(NOW + 1);
    // mas outra escrita "futura" no mesmo instante é ignorada
    expect(applyProgress(a, { positionSeconds: 30, clientUpdatedAt: future }, 100, NOW)).toBe(a);
  });

  it('duração nula: nunca conclui por proporção e posição fica como veio', () => {
    const r = applyProgress(null, { positionSeconds: 99999, clientUpdatedAt: NOW }, null, NOW);
    expect(r.completed).toBe(false);
    expect(r.playCount).toBe(0);
    expect(r.positionSeconds).toBe(99999);
  });

  it('posição negativa vira 0 (mesmo sem duração)', () => {
    const r = applyProgress(null, { positionSeconds: -5, clientUpdatedAt: NOW }, null, NOW);
    expect(r.positionSeconds).toBe(0);
  });

  it('posição acima da duração é limitada e conclui', () => {
    const r = applyProgress(null, { positionSeconds: 500, clientUpdatedAt: NOW }, 100, NOW);
    expect(r).toMatchObject({ positionSeconds: 100, completed: true, playCount: 1 });
  });

  it('95% exato conclui; abaixo disso não', () => {
    expect(applyProgress(null, { positionSeconds: 95, clientUpdatedAt: NOW }, 100, NOW).completed).toBe(true);
    expect(applyProgress(null, { positionSeconds: 94.9, clientUpdatedAt: NOW }, 100, NOW).completed).toBe(false);
  });

  it('completed é persistente e playCount só incrementa na transição', () => {
    const done = applyProgress(stored(), { positionSeconds: 96, clientUpdatedAt: NOW }, 100, NOW);
    expect(done).toMatchObject({ completed: true, playCount: 1 });
    const back = applyProgress(done, { positionSeconds: 10, clientUpdatedAt: NOW + 1 }, 100, NOW + 1);
    expect(back).toMatchObject({ completed: true, playCount: 1, positionSeconds: 10 });
    const again = applyProgress(back, { positionSeconds: 99, clientUpdatedAt: NOW + 2 }, 100, NOW + 2);
    expect(again).toMatchObject({ completed: true, playCount: 1 });
  });
});
