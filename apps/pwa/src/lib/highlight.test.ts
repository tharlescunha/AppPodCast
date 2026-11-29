import { describe, expect, it } from 'vitest';
import { splitHighlight } from './highlight';

describe('splitHighlight', () => {
  it('marca todas as ocorrências, sem acento e sem caixa, mantendo o texto original', () => {
    expect(splitHighlight('…o Café e o CAFE forte', 'cafe')).toEqual([
      { text: '…o ', hit: false },
      { text: 'Café', hit: true },
      { text: ' e o ', hit: false },
      { text: 'CAFE', hit: true },
      { text: ' forte', hit: false },
    ]);
  });
  it('sem ocorrência ou termo vazio: um trecho só', () => {
    expect(splitHighlight('abc', 'zzz')).toEqual([{ text: 'abc', hit: false }]);
    expect(splitHighlight('abc', '  ')).toEqual([{ text: 'abc', hit: false }]);
    expect(splitHighlight('', 'a')).toEqual([]);
  });
  it('HTML no texto permanece como texto (o React escapa)', () => {
    expect(splitHighlight('<b>x</b> alvo', 'alvo')).toEqual([
      { text: '<b>x</b> ', hit: false },
      { text: 'alvo', hit: true },
    ]);
  });
  it('termo com curingas é literal', () => {
    expect(splitHighlight('100% real', '%')).toEqual([
      { text: '100', hit: false },
      { text: '%', hit: true },
      { text: ' real', hit: false },
    ]);
  });
});
