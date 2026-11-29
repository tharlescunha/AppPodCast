/**
 * Divide o texto falado em blocos para o serviço de voz (que aceita poucos milhares de caracteres
 * por requisição). Regras, nesta ordem: parágrafos, frases (. ! ? … ; : seguidos de espaço, sem
 * cortar abreviações, números nem iniciais) e, em último caso, palavras. Nunca corta uma palavra
 * (exceto uma palavra maior que o limite) nem um par substituto UTF-16; preserva a ordem e todo o
 * conteúdo, mudando apenas os espaços.
 */

export interface ChunkOptions {
  /** Tamanho máximo de um bloco em unidades UTF-16 (padrão 1000). */
  maxChars?: number;
}

/** Abreviações comuns do português: o ponto delas não termina a frase. */
const ABBREVIATIONS = new Set([
  'sr', 'sra', 'srta', 'dr', 'dra', 'prof', 'profa', 'etc', 'ex', 'exa', 'av', 'ltda', 'jr', 'vs',
  'cia', 'pág', 'pag', 'cap', 'fig', 'obs', 'tel', 'ed', 'st', 'sta', 'gen', 'cel',
]);

const TERMINATORS = new Set(['.', '!', '?', '…', ';', ':']);
const CLOSERS = new Set(['"', "'", ')', ']', '»', '”', '’', '*']);
const LOOKBACK = 24;

function isSpace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch);
}

/** O ponto em `dotIndex` pertence a abreviação, número ou inicial (não termina a frase)? */
function dotIsNotSentenceEnd(par: string, dotIndex: number): boolean {
  let k = dotIndex;
  while (k > 0 && dotIndex - k < LOOKBACK && !isSpace(par[k - 1])) k--;
  let token = par.slice(k, dotIndex);
  // aspas/parênteses antes da palavra não fazem parte dela
  token = token.replace(/^[^\p{L}\p{N}]+/u, '');
  if (token === '') return false;
  if (/^\d+$/.test(token)) return true;
  if (/^\p{Lu}$/u.test(token)) return true;
  return ABBREVIATIONS.has(token.toLowerCase());
}

/** Frases de um parágrafo (já com espaços colapsados). */
function sentences(par: string): string[] {
  const out: string[] = [];
  let start = 0;
  let i = 0;
  while (i < par.length) {
    if (!TERMINATORS.has(par[i]!)) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < par.length && TERMINATORS.has(par[j]!)) j++;
    const runEnd = j; // fim dos terminadores
    while (j < par.length && CLOSERS.has(par[j]!)) j++;
    if (j >= par.length) break;
    if (!isSpace(par[j])) {
      i = j;
      continue;
    }
    const single = runEnd === i + 1 && par[i] === '.';
    if (single && dotIsNotSentenceEnd(par, i)) {
      i = j;
      continue;
    }
    out.push(par.slice(start, j));
    while (j < par.length && isSpace(par[j])) j++;
    start = j;
    i = j;
  }
  if (start < par.length) out.push(par.slice(start));
  return out.map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Corta uma palavra enorme em pedaços de até `max` unidades, sem partir pares substitutos. */
function hardSplit(word: string, max: number): string[] {
  const pieces: string[] = [];
  let acc = '';
  for (const cp of word) {
    if (acc !== '' && acc.length + cp.length > max) {
      pieces.push(acc);
      acc = '';
    }
    acc += cp;
  }
  if (acc !== '') pieces.push(acc);
  return pieces;
}

/** Quebra uma frase maior que `max` por palavras (palavra maior que `max` é cortada à força). */
function splitByWords(sentence: string, max: number): string[] {
  const out: string[] = [];
  let cur = '';
  const flush = () => {
    if (cur !== '') out.push(cur);
    cur = '';
  };
  for (const word of sentence.split(' ')) {
    if (word === '') continue;
    if (word.length > max) {
      flush();
      out.push(...hardSplit(word, max));
      continue;
    }
    if (cur !== '' && cur.length + 1 + word.length > max) flush();
    cur = cur === '' ? word : `${cur} ${word}`;
  }
  flush();
  return out;
}

export function chunkText(text: string, opts: ChunkOptions = {}): string[] {
  const max = Math.max(1, Math.floor(opts.maxChars ?? 1000));
  const paragraphs = text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n\s*/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter((p) => p.length > 0);

  const chunks: string[] = [];
  let cur = '';
  for (const par of paragraphs) {
    let first = true;
    for (const sentence of sentences(par)) {
      const units = sentence.length > max ? splitByWords(sentence, max) : [sentence];
      for (const unit of units) {
        if (cur === '') {
          cur = unit;
        } else {
          const sep = first ? '\n\n' : ' ';
          if (cur.length + sep.length + unit.length > max) {
            chunks.push(cur);
            cur = unit;
          } else {
            cur += sep + unit;
          }
        }
        first = false;
      }
    }
  }
  if (cur !== '') chunks.push(cur);
  return chunks;
}
