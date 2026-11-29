import { describe, expect, it } from 'vitest';
import { formatBytes, formatClock, formatDuration, progressPercent, formatAgo } from './format';

describe('formatDuration (texto curto)', () => {
  it('limites: 0, 59 s, 60 s, 3600 s, 1h05', () => {
    expect(formatDuration(0)).toBe('0 s');
    expect(formatDuration(59)).toBe('59 s');
    expect(formatDuration(60)).toBe('1 min');
    expect(formatDuration(3599)).toBe('60 min');
    expect(formatDuration(3600)).toBe('1 h');
    expect(formatDuration(3900)).toBe('1 h 05 min');
    expect(formatDuration(7384)).toBe('2 h 03 min');
  });
  it('arredonda para o minuto mais próximo a partir de 1 min', () => {
    expect(formatDuration(89)).toBe('1 min');
    expect(formatDuration(90)).toBe('2 min');
  });
  it('desconhecida vira travessão', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(Number.NaN)).toBe('—');
    expect(formatDuration(-5)).toBe('—');
  });
});

describe('formatClock (mm:ss)', () => {
  it('limites', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(59)).toBe('0:59');
    expect(formatClock(60)).toBe('1:00');
    expect(formatClock(3600)).toBe('1:00:00');
    expect(formatClock(3900)).toBe('1:05:00');
    expect(formatClock(null)).toBe('—');
  });
});

describe('formatBytes', () => {
  it('limites de 1024', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1024)).toBe('1,0 KB');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5,0 MB');
  });
  it('valores inválidos', () => {
    expect(formatBytes(-1)).toBe('0 B');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });
});

describe('progressPercent', () => {
  it('proporção arredondada e limitada a 0..100', () => {
    expect(progressPercent(0, 100)).toBe(0);
    expect(progressPercent(50, 200)).toBe(25);
    expect(progressPercent(33, 100)).toBe(33);
    expect(progressPercent(100, 100)).toBe(100);
    expect(progressPercent(150, 100)).toBe(100);
    expect(progressPercent(-3, 100)).toBe(0);
  });
  it('sem duração conhecida: 0', () => {
    expect(progressPercent(30, null)).toBe(0);
    expect(progressPercent(30, 0)).toBe(0);
  });
});

describe('formatAgo', () => {
  const now = 1_700_000_000_000;
  it('texto relativo curto em pt-BR', () => {
    expect(formatAgo(now - 5_000, now)).toBe('agora há pouco');
    expect(formatAgo(now - 5 * 60_000, now)).toBe('há 5 min');
    expect(formatAgo(now - 3 * 3_600_000, now)).toBe('há 3 h');
    expect(formatAgo(now - 30 * 3_600_000, now)).toBe('há 1 dia');
    expect(formatAgo(now - 3 * 86_400_000, now)).toBe('há 3 dias');
  });
  it('relógio no futuro ou valor inválido', () => {
    expect(formatAgo(now + 60_000, now)).toBe('agora há pouco');
    expect(formatAgo(Number.NaN, now)).toBe('—');
  });
});
