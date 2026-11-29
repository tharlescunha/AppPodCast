import { describe, expect, it } from 'vitest';
import { toSpokenText } from './plain.js';

describe('toSpokenText (Markdown -> texto falado)', () => {
  it('parágrafos viram blocos separados por linha em branco', () => {
    expect(toSpokenText('Primeiro.\n\nSegundo.')).toBe('Primeiro.\n\nSegundo.');
  });

  it('títulos viram frases com ponto final (pausa)', () => {
    expect(toSpokenText('# Introdução\n\nTexto aqui.')).toBe('Introdução.\n\nTexto aqui.');
    expect(toSpokenText('## Pergunta?\n\nSim.')).toBe('Pergunta?\n\nSim.');
    expect(toSpokenText('### Com ponto.\n\nx')).toBe('Com ponto.\n\nx');
  });

  it('itens de lista viram frases separadas', () => {
    expect(toSpokenText('- um\n- dois\n- três')).toBe('um.\n\ndois.\n\ntrês.');
    expect(toSpokenText('1. alfa\n2. beta;')).toBe('alfa.\n\nbeta;');
    expect(toSpokenText('- pai\n  - filho')).toBe('pai.\n\nfilho.');
  });

  it('remove marcadores de ênfase; código inline mantém o texto', () => {
    expect(toSpokenText('Isto é **forte**, *itálico*, _outro_ e `código`.')).toBe(
      'Isto é forte, itálico, outro e código.',
    );
  });

  it('descarta blocos de código e réguas', () => {
    expect(toSpokenText('Antes.\n\n```js\nconst a = 1;\n```\n\n---\n\nDepois.')).toBe('Antes.\n\nDepois.');
  });

  it('links: fala só o texto; URLs soltas viram "link"', () => {
    expect(toSpokenText('Veja [a documentação](https://exemplo.com/doc) agora.')).toBe('Veja a documentação agora.');
    expect(toSpokenText('Acesse https://exemplo.com/a?b=1 para mais.')).toBe('Acesse link para mais.');
    expect(toSpokenText('Veja [https://exemplo.com](https://exemplo.com).')).toBe('Veja link.');
    expect(toSpokenText('Texto http://x.y/z fim')).toBe('Texto link fim');
  });

  it('citações são lidas como parágrafos', () => {
    expect(toSpokenText('> Citação importante.\n\nFim.')).toBe('Citação importante.\n\nFim.');
  });

  it('remove tags HTML que aparecem como texto', () => {
    expect(toSpokenText('Olá <b>mundo</b> <br/> fim')).toBe('Olá mundo fim');
    expect(toSpokenText('a < b e c > d')).toBe('a < b e c > d');
    const big = '<' + 'a'.repeat(50000);
    expect(toSpokenText(big)).toBe(big);
  });

  it('expande poucas abreviações do português', () => {
    expect(toSpokenText('O Dr. Silva e a Dra. Maria falaram com o Sr. João e a Sra. Ana.')).toBe(
      'O Doutor Silva e a Doutora Maria falaram com o Senhor João e a Senhora Ana.',
    );
    expect(toSpokenText('Prof. Paulo e Profa. Lia.')).toBe('Professor Paulo e Professora Lia.');
    expect(toSpokenText('Frutas, etc. Fim')).toBe('Frutas, etcétera. Fim');
    expect(toSpokenText('Item nº 5 e n.º 6 custam 10% e 20 %')).toBe(
      'Item número 5 e número 6 custam 10 por cento e 20 por cento',
    );
  });

  it('não expande dentro de outras palavras', () => {
    expect(toSpokenText('Mandr. teste e Pedr. nada')).toBe('Mandr. teste e Pedr. nada');
    expect(toSpokenText('ladr. dr')).toBe('ladr. dr');
  });

  it('colapsa espaços, tabs e quebras; preserva emoji e acentos', () => {
    expect(toSpokenText('  muito    espaço \t aqui\nlinha 🎧  ')).toBe('muito espaço aqui linha 🎧');
  });

  it('só marcação ou vazio dá string vazia', () => {
    expect(toSpokenText('')).toBe('');
    expect(toSpokenText('---')).toBe('');
    expect(toSpokenText('```\ncode\n```')).toBe('');
    expect(toSpokenText('   \n\n  ')).toBe('');
  });

  it('texto grande não demora', () => {
    const t0 = Date.now();
    toSpokenText('# T\n\n- item **a** [l](http://x.y)\n\n'.repeat(1500));
    // orçamento folgado (máquina carregada): tempo quadrático levaria minutos
    expect(Date.now() - t0).toBeLessThan(15000);
  });
});
