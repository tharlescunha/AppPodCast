import { parseMarkdown, type Block, type Inline } from '@appodcast/shared';

/**
 * Markdown (subconjunto do app) -> texto falado: sem marcadores, com cada título e cada item de
 * lista como uma frase própria (termina em pontuação, o que gera a pausa), sem blocos de código,
 * com URLs trocadas pela palavra "link" e poucas abreviações expandidas. Blocos separados por
 * uma linha em branco; espaços colapsados dentro de cada bloco.
 */

const URL_RE = /\bhttps?:\/\/[^\s<>"')\]]+/gi;
const MAILTO_RE = /\bmailto:[^\s<>"')\]]+/gi;
// tag HTML que apareceu como texto (o parser não interpreta HTML); limite evita varredura longa
const TAG_RE = /<\/?[a-zA-Z][a-zA-Z0-9-]{0,30}(?:\s[^<>\n]{0,200})?\/?>/g;

function inlineText(nodes: Inline[]): string {
  let s = '';
  for (const n of nodes) {
    if (n.t === 'text' || n.t === 'code') s += n.v;
    else if (n.t === 'br') s += ' ';
    else if (n.t === 'link') {
      const label = inlineText(n.c);
      // o texto do link é só a própria URL: fala "link"
      s += /^(https?:\/\/|mailto:)/i.test(label.trim()) ? 'link' : label;
    } else s += inlineText(n.c);
  }
  return s;
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const endsWithPunctuation = (s: string) => /[.!?…;:,]["')\]»”’*]*$/.test(s);
const asSentence = (s: string) => (s === '' || endsWithPunctuation(s) ? s : `${s}.`);

function walk(blocks: Block[], out: string[]): void {
  for (const b of blocks) {
    switch (b.t) {
      case 'p':
        out.push(collapse(inlineText(b.c)));
        break;
      case 'h':
        out.push(asSentence(collapse(inlineText(b.c))));
        break;
      case 'ul':
      case 'ol':
        for (const item of b.items) {
          const before = out.length;
          walk(item, out);
          // cada bloco do item termina a frase (a pausa entre itens)
          for (let k = before; k < out.length; k++) out[k] = asSentence(out[k]!);
        }
        break;
      case 'quote':
        walk(b.c, out);
        break;
      case 'pre':
      case 'hr':
        break;
    }
  }
}

/** Abreviações e símbolos mais comuns; mantida pequena de propósito. */
const L = String.raw`(?<![\p{L}\p{N}])`;
const ABBREVS: [RegExp, string][] = [
  [new RegExp(`${L}Dra\\.`, 'gu'), 'Doutora'],
  [new RegExp(`${L}Dr\\.`, 'gu'), 'Doutor'],
  [new RegExp(`${L}Sra\\.`, 'gu'), 'Senhora'],
  [new RegExp(`${L}Sr\\.`, 'gu'), 'Senhor'],
  [new RegExp(`${L}Profa\\.`, 'gu'), 'Professora'],
  [new RegExp(`${L}Prof\\.`, 'gu'), 'Professor'],
  [new RegExp(`${L}etc\\.`, 'giu'), 'etcétera.'],
  [new RegExp(`${L}n\\.?º`, 'giu'), 'número'],
  [/(\d)\s?%/g, '$1 por cento'],
  [/\s&\s/g, ' e '],
];

export function expandAbbreviations(text: string): string {
  let s = text;
  for (const [re, to] of ABBREVS) s = s.replace(re, to);
  return s;
}

export function toSpokenText(markdown: string): string {
  const parts: string[] = [];
  walk(parseMarkdown(markdown), parts);
  const blocks = parts
    .map((p) => {
      let s = p.replace(TAG_RE, ' ').replace(URL_RE, 'link').replace(MAILTO_RE, 'link');
      s = expandAbbreviations(collapse(s));
      return collapse(s);
    })
    .filter((p) => p !== '');
  return blocks.join('\n\n');
}
