import { describe, expect, it } from 'vitest';
import { formatListenedHours, listeningCards, streakValue } from './listening';

const dto = (totalSeconds: number, streakDays: number) => ({ days: [], topics: [], totalSeconds, streakDays });

describe('cartões de escuta do painel', () => {
  it('formata horas e minutos', () => {
    expect(formatListenedHours(0)).toBe('0 h');
    expect(formatListenedHours(NaN)).toBe('0 h');
    expect(formatListenedHours(20)).toBe('1 min');
    expect(formatListenedHours(42 * 60)).toBe('42 min');
    expect(formatListenedHours(3600 * 3.5)).toBe('3,5 h');
  });
  it('sequência no singular e no plural', () => {
    expect(streakValue(0)).toBe('0 dias');
    expect(streakValue(1)).toBe('1 dia');
    expect(streakValue(12)).toBe('12 dias');
  });
  it('dois cartões com os rótulos pedidos; sem dados mostram travessão', () => {
    expect(listeningCards(dto(7200, 5))).toEqual([
      ['Horas ouvidas na semana', '2,0 h'],
      ['Sequência de dias', '5 dias'],
    ]);
    expect(listeningCards(null).map((c) => c[1])).toEqual(['—', '—']);
  });
});
