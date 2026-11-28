import { describe, expect, it } from 'vitest';
import { coverSize, defaultCover } from './cover';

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

describe('coverSize', () => {
  it('troca o size= da URL pela variante mais próxima (256/512/1024)', () => {
    const u = '/api/episodes/x/cover?size=512&v=webp';
    expect(coverSize(u, 56)).toBe('/api/episodes/x/cover?size=256&v=webp');
    expect(coverSize(u, 256)).toBe('/api/episodes/x/cover?size=256&v=webp');
    expect(coverSize(u, 257)).toBe('/api/episodes/x/cover?size=512&v=webp');
    expect(coverSize(u, 513)).toBe('/api/episodes/x/cover?size=1024&v=webp');
  });
  it('leva em conta a densidade de pixels', () => {
    expect(coverSize('/c?size=512', 100, 3)).toBe('/c?size=512');
  });
  it('URL sem size= ganha o parâmetro; null continua null', () => {
    expect(coverSize('/api/topics/t/cover', 64)).toBe('/api/topics/t/cover?size=256');
    expect(coverSize(null, 64)).toBeNull();
  });
});
