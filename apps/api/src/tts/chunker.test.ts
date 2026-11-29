import { describe, expect, it } from 'vitest';
import { chunkText } from './chunker.js';

const strip = (s: string) => s.replace(/\s+/g, '');

function check(text: string, max: number) {
  const chunks = chunkText(text, { maxChars: max });
  for (const c of chunks) {
    expect(c.length).toBeGreaterThan(0);
    expect(c.length).toBeLessThanOrEqual(max);
    expect(c).toBe(c.trim());
    // nunca corta um par substituto ao meio
    expect(c).not.toMatch(/^[\udc00-\udfff]/);
    expect(c).not.toMatch(/[\ud800-\udbff]$/);
  }
  expect(strip(chunks.join(''))).toBe(strip(text));
  return chunks;
}

describe('chunkText', () => {
  it('texto vazio ou só espaços não gera blocos', () => {
    expect(chunkText('')).toEqual([]);
    expect(chunkText('   \n\n \t ')).toEqual([]);
  });

  it('texto curto vira um único bloco', () => {
    expect(chunkText('Olá, mundo.')).toEqual(['Olá, mundo.']);
  });

  it('agrupa frases até o limite e não passa dele', () => {
    const s = 'Primeira frase aqui. Segunda frase aqui. Terceira frase aqui.';
    const chunks = check(s, 45);
    expect(chunks).toEqual(['Primeira frase aqui. Segunda frase aqui.', 'Terceira frase aqui.']);
  });

  it('divide em . ! ? … ; : seguidos de espaço', () => {
    const s = 'Uma. Duas! Três? Quatro… Cinco; Seis: Sete.';
    const chunks = check(s, 8);
    expect(chunks).toEqual(['Uma.', 'Duas!', 'Três?', 'Quatro…', 'Cinco;', 'Seis:', 'Sete.']);
  });

  it('não divide em abreviações comuns (Sr., Dra., etc.)', () => {
    const s = 'Falei com o Sr. Silva e a Dra. Maria ontem. Depois fui embora.';
    const chunks = check(s, 40);
    expect(chunks.some((c) => /Sr\.$/.test(c) || /Dra\.$/.test(c) || /Prof\.$/.test(c))).toBe(false);
    const etc = check('Frutas, legumes, etc. e também grãos. Fim.', 30);
    expect(etc.some((c) => /etc\.$/.test(c))).toBe(false);
  });

  it('não divide números decimais nem ordinais soltos', () => {
    const chunks = check('O valor de pi é 3.14 aproximadamente. Em 2020. Depois mudou.', 36);
    expect(chunks.some((c) => /3\.$/.test(c) || /^14/.test(c))).toBe(false);
    expect(chunks.some((c) => /\b2020\.$/.test(c))).toBe(false);
  });

  it('não divide depois de inicial isolada (J. Silva)', () => {
    const chunks = check('Obra de J. Silva e de M. Costa. Outra frase.', 32);
    expect(chunks.some((c) => /\b[A-Z]\.$/.test(c))).toBe(false);
  });

  it('fecha aspas e parênteses junto da frase', () => {
    const chunks = check('Ele disse: "vamos embora." Ela ficou. (Fim.) Acabou.', 24);
    // aspa/parêntese de fechamento nunca fica sozinho no começo de um bloco
    expect(chunks.some((c) => /^["')\]”’»]+(\s|$)/.test(c))).toBe(false);
    expect(chunks.some((c) => c.includes('embora."'))).toBe(true);
  });

  it('parágrafos: junta enquanto cabe, preserva a ordem', () => {
    const chunks = check('Título.\n\nPrimeiro parágrafo curto.\n\nSegundo parágrafo curto.', 1000);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('\n\n');
    const split = check('A\n\nB\n\nC', 1);
    expect(split).toEqual(['A', 'B', 'C']);
  });

  it('frase longa sem pontuação é dividida por palavras', () => {
    const s = Array.from({ length: 300 }, (_, i) => `palavra${i}`).join(' ');
    const chunks = check(s, 100);
    expect(chunks.length).toBeGreaterThan(5);
    // nunca corta no meio de uma palavra
    const words = new Set(s.split(' '));
    for (const c of chunks) for (const w of c.split(' ')) expect(words.has(w)).toBe(true);
  });

  it('palavra gigante (4000 caracteres) é cortada em pedaços do tamanho do limite', () => {
    const w = 'x'.repeat(4000);
    const chunks = check(`antes ${w} depois`, 1000);
    expect(chunks.length).toBeGreaterThanOrEqual(5);
    expect(chunks.join('').replace(/\s+/g, '')).toBe(`antes${w}depois`);
  });

  it('emoji e pares substitutos nunca são cortados', () => {
    const e = '😀'.repeat(1001); // sem espaços: corte forçado
    const chunks = check(e, 100);
    for (const c of chunks) expect([...c].length * 2).toBe(c.length);
    check('Olá 🎧 mundo 👩‍💻 teste. '.repeat(80), 51);
    expect(check('😀'.repeat(7), 3)).toHaveLength(7); // limite ímpar: um emoji (2 unidades) por bloco
  });

  it('limite menor que um ponto de código é tratado como o mínimo viável (sem laço infinito)', () => {
    const chunks = chunkText('😀😀', { maxChars: 1 });
    expect(chunks.join('')).toBe('😀😀');
  });

  it('colapsa espaços e quebras dentro do parágrafo', () => {
    expect(chunkText('a   b\nc\t d')).toEqual(['a b c d']);
  });

  it('propriedades em textos pseudoaleatórios', () => {
    let seed = 12345;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 2 ** 32;
    };
    const alphabet = ['a', 'bb', 'ccc', 'palavra', 'é', 'Sr.', 'etc.', '3.14', '. ', '! ', '? ', '… ', '; ', ': ', ', ', ' ', '\n', '\n\n', '😀', '"', '(', ')', 'x'.repeat(30)];
    for (let n = 0; n < 150; n++) {
      let t = '';
      const len = Math.floor(rnd() * 400);
      for (let i = 0; i < len; i++) t += alphabet[Math.floor(rnd() * alphabet.length)] + (rnd() < 0.4 ? ' ' : '');
      const max = 5 + Math.floor(rnd() * 120);
      check(t, max);
    }
  });

  it('texto grande de 60 000 caracteres: blocos de ≤ 1000 e rápido', () => {
    const base = 'Esta é uma frase de exemplo para o teste de tamanho. Outra frase, com vírgula; e mais uma! ';
    const t = base.repeat(Math.ceil(60000 / base.length)).slice(0, 60000);
    const t0 = Date.now();
    const chunks = check(t, 1000);
    // orçamento folgado (máquina carregada): tempo quadrático levaria minutos
    expect(Date.now() - t0).toBeLessThan(7500);
    expect(chunks.length).toBeGreaterThanOrEqual(60);
    expect(chunks.length).toBeLessThanOrEqual(80);
  });
});
