import { describe, expect, it } from 'vitest';
import { defaultCover } from './cover';

describe('defaultCover', () => {
  it('usa as iniciais das duas primeiras palavras, sem acento problemático', () => {
    expect(defaultCover('Física Quântica').initials).toBe('FQ');
    expect(defaultCover('história da arte moderna').initials).toBe('HD');
  });
  it('uma palavra: até 2 letras', () => {
    expect(defaultCover('Ciência').initials).toBe('CI');
    expect(defaultCover('X').initials).toBe('X');
  });
  it('nome vazio vira nota musical', () => {
    expect(defaultCover('').initials).toBe('♪');
    expect(defaultCover('   ').initials).toBe('♪');
  });
  it('é determinístico e varia com o nome', () => {
    expect(defaultCover('Física Quântica')).toEqual(defaultCover('Física Quântica'));
    expect(defaultCover('Alfa').background).not.toBe(defaultCover('Zeta Omega').background);
    expect(defaultCover('Alfa').background).toContain('linear-gradient');
  });
  it('não quebra com emoji', () => {
    expect(defaultCover('🎧 Podcast').initials.length).toBeGreaterThan(0);
  });
});
