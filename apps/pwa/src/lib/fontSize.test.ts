import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FONT_SIZE,
  FONT_SIZES,
  FONT_SIZE_KEY,
  clampFontSize,
  readFontSize,
  stepFontSize,
  writeFontSize,
} from './fontSize';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
const broken = {
  getItem: (): string | null => {
    throw new Error('SecurityError');
  },
  setItem: (): void => {
    throw new Error('QuotaExceededError');
  },
};

describe('tamanho do roteiro', () => {
  it('passos A−/A+ param nas pontas', () => {
    expect(stepFontSize(16, 1)).toBe(18);
    expect(stepFontSize(16, -1)).toBe(14);
    expect(stepFontSize(FONT_SIZES[0], -1)).toBe(FONT_SIZES[0]);
    expect(stepFontSize(FONT_SIZES.at(-1)!, 1)).toBe(FONT_SIZES.at(-1));
  });
  it('valor fora da lista vai para o mais próximo; lixo vira o padrão', () => {
    expect(clampFontSize(19)).toBe(18);
    expect(clampFontSize(99)).toBe(26);
    expect(clampFontSize(NaN)).toBe(DEFAULT_FONT_SIZE);
    expect(clampFontSize('20')).toBe(DEFAULT_FONT_SIZE);
  });
  it('grava e lê; storage ausente ou quebrado não lança', () => {
    const s = memory();
    expect(readFontSize(s)).toBe(DEFAULT_FONT_SIZE);
    writeFontSize(22, s);
    expect(s.m.get(FONT_SIZE_KEY)).toBe('22');
    expect(readFontSize(s)).toBe(22);
    s.m.set(FONT_SIZE_KEY, 'abc');
    expect(readFontSize(s)).toBe(DEFAULT_FONT_SIZE);
    expect(readFontSize(broken)).toBe(DEFAULT_FONT_SIZE);
    expect(() => writeFontSize(20, broken)).not.toThrow();
    expect(() => writeFontSize(20, undefined)).not.toThrow();
  });
});
