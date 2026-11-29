import { describe, expect, it } from 'vitest';
import {
  buildChart,
  dayLabel,
  formatListened,
  streakText,
  topTopics,
  weekComparisonText,
  weekSummary,
} from './stats';

const series = (vals: number[], start = '2026-11-01') =>
  vals.map((seconds, i) => {
    const d = new Date(Date.UTC(2026, 10, 1 + i));
    return { day: d.toISOString().slice(0, 10), seconds };
  });

describe('formatListened', () => {
  it.each([
    [0, '0 s'],
    [42, '42 s'],
    [59.6, '1 min'],
    [60, '1 min'],
    [45 * 60, '45 min'],
    [3600, '1 h'],
    [2 * 3600 + 15 * 60, '2 h 15 min'],
    [2 * 3600 + 20, '2 h'],
    [26 * 3600 + 5 * 60, '26 h 5 min'],
    [-5, '0 s'],
    [NaN, '0 s'],
  ])('%s s vira %s', (s, out) => expect(formatListened(s)).toBe(out));
});

describe('comparação com a semana passada', () => {
  it('soma 7 e 7 dias', () => {
    const days = series([...Array(7).fill(60), ...Array(7).fill(120)]);
    expect(weekSummary(days)).toEqual({ prevWeek: 420, thisWeek: 840 });
  });
  it('texto positivo, negativo, igual e sem base', () => {
    expect(weekComparisonText({ thisWeek: 3600 * 3, prevWeek: 3600 + 40 * 60 })).toBe('+1 h 20 min em relação à semana passada');
    expect(weekComparisonText({ thisWeek: 3600, prevWeek: 3600 * 2 })).toBe('−1 h em relação à semana passada');
    expect(weekComparisonText({ thisWeek: 3600, prevWeek: 3630 })).toBe('Igual à semana passada.');
    expect(weekComparisonText({ thisWeek: 3600, prevWeek: 0 })).toBe('Semana passada sem escuta registrada.');
    expect(weekComparisonText({ thisWeek: 0, prevWeek: 0 })).toBe('');
  });
  it('série curta não quebra', () => {
    expect(weekSummary(series([10, 20]))).toEqual({ thisWeek: 30, prevWeek: 0 });
  });
});

describe('streakText', () => {
  it('singular e plural', () => {
    expect(streakText(0)).toBe('Sequência: 0 dias');
    expect(streakText(1)).toBe('Sequência: 1 dia');
    expect(streakText(5)).toBe('Sequência: 5 dias');
  });
});

describe('buildChart', () => {
  it('7 dias: proporções, texto e total', () => {
    const c = buildChart(series([0, 0, 600, 1200, 0, 60, 3600, 100]), 7);
    expect(c.bars).toHaveLength(7); // pega os últimos 7
    expect(c.maxSeconds).toBe(3600);
    expect(c.bars.at(-1)!.ratio).toBe(0.04);
    expect(c.bars[5]!.ratio).toBe(1);
    expect(c.bars.find((b) => b.seconds === 0)!.ratio).toBe(0);
    expect(c.bars[5]!.text).toMatch(/^.+: 1 h$/);
    expect(c.summary).toContain('últimos 7 dias');
    expect(c.summary).toContain('1 h 33 min');
  });
  it('dia com pouca escuta ainda aparece (altura mínima)', () => {
    const c = buildChart(series([1, 100000]), 7);
    expect(c.bars[0]!.ratio).toBe(0.04);
  });
  it('tudo zero: nenhuma barra com altura', () => {
    const c = buildChart(series(Array(30).fill(0)), 30);
    expect(c.bars).toHaveLength(30);
    expect(c.bars.every((b) => b.ratio === 0)).toBe(true);
    expect(c.maxSeconds).toBe(0);
  });
  it('30 dias: eixo só em alguns dias e o último sempre rotulado', () => {
    const c = buildChart(series(Array(30).fill(10)), 30);
    const labelled = c.bars.filter((b) => b.axis !== '');
    expect(labelled.length).toBeGreaterThanOrEqual(6);
    expect(labelled.length).toBeLessThanOrEqual(8);
    expect(c.bars.at(-1)!.axis).not.toBe('');
  });
});

describe('topTopics', () => {
  const t = (name: string, seconds: number, topicId: string | null = name) => ({ topicId, name, seconds });
  it('ordena, limita a 5, ignora zerados e normaliza pela maior', () => {
    const out = topTopics([t('a', 10), t('b', 100), t('c', 50), t('d', 0), t('e', 5), t('f', 4), t('g', 3)]);
    expect(out.map((x) => x.name)).toEqual(['b', 'c', 'a', 'e', 'f']);
    expect(out[0]!.ratio).toBe(1);
    expect(out[1]!.ratio).toBe(0.5);
  });
  it('sem tema usa chave estável', () => {
    expect(topTopics([t('Sem tema', 60, null)])[0]!.key).toBe('none');
    expect(topTopics([])).toEqual([]);
  });
});

describe('dayLabel', () => {
  it('traz dia e mês em pt-BR', () => {
    expect(dayLabel('2026-11-29')).toContain('29/11');
  });
});
