/**
 * Markdown seguro (subconjunto) para o roteiro e a descrição dos episódios.
 *
 * O texto vem de uma caixa de texto e é renderizado numa página exposta à internet, então este
 * módulo NUNCA produz HTML: devolve uma árvore (AST) simples que cada app transforma em elementos
 * React (texto vira nó de texto, escapado pelo React). Sem dependências, sem regex com
 * retrocesso sobre entrada do usuário e com custo linear (verificado em 200 KB nos testes).
 *
 * Subconjunto suportado:
 *   blocos:  títulos # a ######, parágrafos, listas (- * + e 1. 1)) aninhadas, citações >,
 *            código cercado (``` ou ~~~), régua (--- *** ___)
 *   inline:  **negrito**, *itálico*, _itálico_, `código`, [texto](url), URL solta http(s),
 *            escape com barra invertida, quebra de linha simples = quebra visível
 * NÃO suportado (aparece como texto): HTML cru, tabelas, imagens (só o texto alternativo),
 *   links por referência ([a][b] / [b]: url), código por indentação, entidades (&amp;).
 * Links: apenas http, https e mailto (ver safeHref); qualquer outro vira só o texto do link.
 */

export type Inline =
  | { t: 'text'; v: string }
  | { t: 'strong'; c: Inline[] }
  | { t: 'em'; c: Inline[] }
  | { t: 'code'; v: string }
  | { t: 'link'; href: string; c: Inline[] }
  | { t: 'br' };

export type Block =
  | { t: 'p'; c: Inline[] }
  | { t: 'h'; level: 1 | 2 | 3 | 4 | 5 | 6; c: Inline[] }
  | { t: 'ul'; items: Block[][] }
  | { t: 'ol'; start: number; items: Block[][] }
  | { t: 'quote'; c: Block[] }
  | { t: 'pre'; v: string }
  | { t: 'hr' };

/** Aninhamento máximo de citações/listas e de ênfase (evita árvores profundas demais). */
const MAX_BLOCK_DEPTH = 8;
const MAX_EM_HEIGHT = 8;
/** Quantos delimitadores abertos recentes a ênfase examina (mantém o custo linear). */
const EM_LOOKBACK = 50;
const ASCII_PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

// ---------------------------------------------------------------------------
// Links seguros

/**
 * Devolve a URL limpa se for http(s)/mailto absoluta; senão null. Como o navegador ignora
 * tabs/quebras de linha dentro da URL e espaços/controles no início, removemos isso antes de
 * testar e devolvemos a versão limpa (nunca o texto original). Nada é decodificado: entidades
 * (`javascript&#58;`) e `%6A…` não casam com o esquema e são recusadas.
 */
export function safeHref(raw: string): string | null {
  if (raw.length > 4000) return null;
  const clean = raw.replace(/[\u0000- \u007f-\u009f]/g, '');
  if (/^https?:\/\/[^/?#\\\s<>"'`]/i.test(clean) || /^mailto:[^\s<>"'`\\]/i.test(clean)) {
    return /["'<>`\\]/.test(clean) ? null : clean;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Blocos

const isBlank = (line: string) => /^\s*$/.test(line);

function indentOf(line: string): number {
  let n = 0;
  while (n < line.length && line.charCodeAt(n) === 32) n++;
  return n;
}

function isHr(line: string): boolean {
  if (indentOf(line) > 3) return false;
  const t = line.trim();
  const c = t[0];
  if (c !== '-' && c !== '*' && c !== '_') return false;
  let count = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === c) count++;
    else if (ch !== ' ' && ch !== '\t') return false;
  }
  return count >= 3;
}

function parseHeading(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const ind = indentOf(line);
  if (ind > 3) return null;
  let p = ind;
  while (p < line.length && line[p] === '#') p++;
  const level = p - ind;
  if (level < 1 || level > 6) return null;
  if (p < line.length && line[p] !== ' ' && line[p] !== '\t') return null;
  let text = line.slice(p).trim();
  // remove a cerca de # final ("## Título ##"), se separada por espaço
  let e = text.length;
  while (e > 0 && text[e - 1] === '#') e--;
  if (e < text.length && (e === 0 || text[e - 1] === ' ' || text[e - 1] === '\t')) text = text.slice(0, e).trim();
  return { level: level as 1 | 2 | 3 | 4 | 5 | 6, text };
}

function fenceOpen(line: string): { ch: string; len: number } | null {
  const ind = indentOf(line);
  if (ind > 3) return null;
  const ch = line[ind];
  if (ch !== '`' && ch !== '~') return null;
  let p = ind;
  while (line[p] === ch) p++;
  const len = p - ind;
  if (len < 3) return null;
  if (ch === '`' && line.indexOf('`', p) !== -1) return null;
  return { ch, len };
}

function fenceCloses(line: string, f: { ch: string; len: number }): boolean {
  const ind = indentOf(line);
  if (ind > 3) return false;
  let p = ind;
  while (line[p] === f.ch) p++;
  return p - ind >= f.len && isBlank(line.slice(p));
}

function quoteStrip(line: string): string | null {
  const ind = indentOf(line);
  if (ind > 3 || line[ind] !== '>') return null;
  const rest = line.slice(ind + 1);
  return rest[0] === ' ' ? rest.slice(1) : rest;
}

interface Marker {
  ordered: boolean;
  start: number;
  ch: string;
  contentIndent: number;
  content: string;
  empty: boolean;
}

function listMarker(line: string): Marker | null {
  const ind = indentOf(line);
  if (ind > 3 || ind >= line.length) return null;
  const c = line[ind]!;
  let p: number;
  let ordered = false;
  let start = 1;
  let ch = c;
  if (c === '-' || c === '*' || c === '+') {
    p = ind + 1;
  } else if (c >= '0' && c <= '9') {
    let q = ind;
    while (q < line.length && q - ind < 9 && line[q]! >= '0' && line[q]! <= '9') q++;
    const d = line[q];
    if (d !== '.' && d !== ')') return null;
    ordered = true;
    start = Number(line.slice(ind, q));
    ch = d;
    p = q + 1;
  } else {
    return null;
  }
  if (p < line.length && line[p] !== ' ') return null;
  let q = p;
  while (q < line.length && line[q] === ' ') q++;
  if (q >= line.length) return { ordered, start, ch, contentIndent: p + 1, content: '', empty: true };
  if (q - p > 4) return { ordered, start, ch, contentIndent: p + 1, content: line.slice(p + 1), empty: false };
  return { ordered, start, ch, contentIndent: q, content: line.slice(q), empty: false };
}

/** A linha inicia um bloco que interrompe um parágrafo? */
function startsBlock(line: string, depth: number): boolean {
  if (parseHeading(line) || fenceOpen(line) || isHr(line)) return true;
  if (depth >= MAX_BLOCK_DEPTH) return false;
  if (quoteStrip(line) !== null) return true;
  const m = listMarker(line);
  return !!m && !m.empty && (!m.ordered || m.start === 1);
}

function parseBlocks(lines: string[], depth: number): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }

    const fence = fenceOpen(line);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !fenceCloses(lines[i]!, fence)) body.push(lines[i++]!);
      i++; // consome a cerca de fechamento (ou o fim do texto)
      out.push({ t: 'pre', v: body.join('\n') });
      continue;
    }

    const h = parseHeading(line);
    if (h) {
      out.push({ t: 'h', level: h.level, c: parseInline(h.text, false) });
      i++;
      continue;
    }

    if (isHr(line)) {
      out.push({ t: 'hr' });
      i++;
      continue;
    }

    if (depth < MAX_BLOCK_DEPTH && quoteStrip(line) !== null) {
      const inner: string[] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const s = quoteStrip(l);
        if (s !== null) inner.push(s);
        else if (!isBlank(l) && inner.length > 0 && !isBlank(inner[inner.length - 1]!) && !startsBlock(l, depth))
          inner.push(l); // continuação preguiçosa
        else break;
        i++;
      }
      out.push({ t: 'quote', c: parseBlocks(inner, depth + 1) });
      continue;
    }

    const first = depth < MAX_BLOCK_DEPTH ? listMarker(line) : null;
    if (first) {
      const items: Block[][] = [];
      while (i < lines.length) {
        const cur = lines[i]!;
        const m = isHr(cur) ? null : listMarker(cur);
        if (!m || m.ordered !== first.ordered || m.ch !== first.ch) break;
        const item: string[] = [m.content];
        i++;
        while (i < lines.length) {
          const l = lines[i]!;
          if (isBlank(l)) {
            let j = i;
            while (j < lines.length && isBlank(lines[j]!)) j++;
            if (j < lines.length && indentOf(lines[j]!) >= m.contentIndent) {
              for (; i < j; i++) item.push('');
              continue;
            }
            i = j;
            break;
          }
          if (indentOf(l) >= m.contentIndent) {
            item.push(l.slice(m.contentIndent));
          } else if (!isBlank(item[item.length - 1]!) && !startsBlock(l, depth) && !listMarker(l)) {
            item.push(l.trimStart()); // continuação preguiçosa do parágrafo do item
          } else break;
          i++;
        }
        items.push(parseBlocks(item, depth + 1));
      }
      out.push(first.ordered ? { t: 'ol', start: first.start, items } : { t: 'ul', items });
      continue;
    }

    // parágrafo
    const para: string[] = [line.trim()];
    i++;
    while (i < lines.length && !isBlank(lines[i]!) && !startsBlock(lines[i]!, depth)) para.push(lines[i++]!.trim());
    out.push({ t: 'p', c: parseInline(para.join('\n'), false) });
  }
  return out;
}

/** Interpreta o texto e devolve a árvore de blocos (nunca lança). */
export function parseMarkdown(src: string): Block[] {
  const lines = src
    .replace(/\u0000/g, '�')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => (l.charCodeAt(0) === 9 || (l.charCodeAt(0) === 32 && l.includes('\t')) ? expandTabs(l) : l));
  return parseBlocks(lines, 0);
}

function expandTabs(line: string): string {
  let p = 0;
  while (p < line.length && (line[p] === ' ' || line[p] === '\t')) p++;
  return line.slice(0, p).replace(/\t/g, '    ') + line.slice(p);
}

// ---------------------------------------------------------------------------
// Inline

interface Delim {
  t: 'd';
  ch: string;
  n: number;
  open: boolean;
  close: boolean;
}
type Item = Inline | Delim;

const isWs = (c: string) => c === '' || /\s/.test(c);
const isPunct = (c: string) => c !== '' && /[\p{P}\p{S}]/u.test(c);

const SPECIAL = new Uint8Array(128);
for (const c of '\\\n`*_[!hH') SPECIAL[c.charCodeAt(0)] = 1;

/** `[` -> posição do `]` correspondente (-1 sem par), em uma única passada. */
function matchBrackets(s: string): Int32Array | null {
  if (s.indexOf('[') === -1) return null;
  const close = new Int32Array(s.length).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c === 92) i++;
    else if (c === 91) stack.push(i);
    else if (c === 93 && stack.length) close[stack.pop()!] = i;
  }
  return close;
}

/** Corridas de crases por tamanho, para achar o fechamento sem varrer o texto de novo. */
function indexTicks(s: string): Map<number, number[]> | null {
  if (s.indexOf('`') === -1) return null;
  const runs = new Map<number, number[]>();
  for (let i = 0; i < s.length; ) {
    if (s.charCodeAt(i) !== 96) {
      i++;
      continue;
    }
    let j = i;
    while (s.charCodeAt(j) === 96) j++;
    const list = runs.get(j - i);
    if (list) list.push(i);
    else runs.set(j - i, [i]);
    i = j;
  }
  return runs;
}

function inlineHeight(nodes: Inline[]): number {
  let h = 0;
  for (const n of nodes) if (n.t === 'strong' || n.t === 'em' || n.t === 'link') h = Math.max(h, 1 + inlineHeight(n.c));
  return h;
}

function finalize(items: Item[]): Inline[] {
  const out: Inline[] = [];
  for (const it of items) {
    const node: Inline = it.t === 'd' ? { t: 'text', v: it.ch.repeat(it.n) } : it;
    const last = out[out.length - 1];
    if (node.t === 'text') {
      if (node.v === '') continue;
      if (last && last.t === 'text') last.v += node.v;
      else out.push({ t: 'text', v: node.v });
    } else out.push(node);
  }
  return out;
}

/** Destino `(url "título")` a partir de `p` (logo após o parêntese). */
function parseDest(s: string, p: number, budget: { n: number }): { raw: string; end: number } | null {
  const n = s.length;
  while (p < n && (s[p] === ' ' || s[p] === '\n')) p++;
  let raw: string;
  if (s[p] === '<') {
    const start = p + 1;
    let q = start;
    while (q < n && q - start < 2000 && s[q] !== '>' && s[q] !== '<' && s[q] !== '\n') q++;
    budget.n -= q - start + 1;
    if (s[q] !== '>') return null;
    raw = s.slice(start, q);
    p = q + 1;
  } else {
    const start = p;
    let depth = 0;
    while (p < n && p - start < 2000) {
      const c = s[p]!;
      if (c <= ' ' || c === '\u007f') break;
      if (c === '\\' && ASCII_PUNCT.includes(s[p + 1] ?? '')) {
        p += 2;
        continue;
      }
      if (c === '(') {
        if (++depth > 32) return null;
      } else if (c === ')') {
        if (depth === 0) break;
        depth--;
      }
      p++;
    }
    budget.n -= p - start + 1;
    raw = s.slice(start, p);
  }
  if (budget.n < 0) return null;
  while (p < n && (s[p] === ' ' || s[p] === '\n')) p++;
  const q = s[p];
  if (q === '"' || q === "'" || q === '(') {
    const closeCh = q === '(' ? ')' : q;
    let e = p + 1;
    while (e < n && e - p < 500 && s[e] !== closeCh) e += s[e] === '\\' ? 2 : 1;
    budget.n -= e - p;
    if (s[e] !== closeCh) return null;
    p = e + 1;
    while (p < n && (s[p] === ' ' || s[p] === '\n')) p++;
  }
  if (s[p] !== ')' || budget.n < 0) return null;
  return { raw: raw.replace(/\\([!-/:-@[-`{-~])/g, '$1'), end: p + 1 };
}

function parseInline(s: string, noLinks: boolean): Inline[] {
  const n = s.length;
  const closeOf = matchBrackets(s);
  const ticks = indexTicks(s);
  const tickCursor = new Map<number, number>();
  const budget = { n: n * 8 + 2000 };
  const out: Item[] = [];
  const stack: number[] = []; // índices em `out` de delimitadores que podem abrir
  let buf = '';
  let noEm = false;
  const flush = () => {
    if (buf) {
      out.push({ t: 'text', v: buf });
      buf = '';
    }
  };

  let i = 0;
  while (i < n) {
    const c = s[i]!;
    const code = c.charCodeAt(0);
    if (code >= 128 || !SPECIAL[code]) {
      let j = i + 1;
      while (j < n) {
        const cj = s.charCodeAt(j);
        if (cj < 128 && SPECIAL[cj]) break;
        j++;
      }
      buf += s.slice(i, j);
      i = j;
      continue;
    }

    if (c === '\\') {
      const nx = s[i + 1];
      if (nx === '\n') {
        flush();
        out.push({ t: 'br' });
        i += 2;
      } else if (nx !== undefined && ASCII_PUNCT.includes(nx)) {
        buf += nx;
        i += 2;
      } else {
        buf += '\\';
        i++;
      }
      continue;
    }

    if (c === '\n') {
      flush();
      out.push({ t: 'br' });
      i++;
      continue;
    }

    if (c === '`') {
      let r = i;
      while (s.charCodeAt(r) === 96) r++;
      const len = r - i;
      const list = ticks?.get(len);
      let cur = tickCursor.get(len) ?? 0;
      while (list && cur < list.length && list[cur]! <= i) cur++;
      tickCursor.set(len, cur);
      const p = list?.[cur];
      if (p !== undefined) {
        let v = s.slice(r, p).replace(/\n/g, ' ');
        if (v.length > 2 && v[0] === ' ' && v[v.length - 1] === ' ' && v.trim() !== '') v = v.slice(1, -1);
        flush();
        out.push({ t: 'code', v });
        i = p + len;
      } else {
        buf += s.slice(i, r);
        i = r;
      }
      continue;
    }

    if (c === '*' || c === '_') {
      let r = i;
      while (s[r] === c) r++;
      const prev = i > 0 ? s[i - 1]! : '';
      const next = r < n ? s[r]! : '';
      const left = !isWs(next) && (!isPunct(next) || isWs(prev) || isPunct(prev));
      const right = !isWs(prev) && (!isPunct(prev) || isWs(next) || isPunct(next));
      const d: Delim = {
        t: 'd',
        ch: c,
        n: r - i,
        open: c === '*' ? left : left && (!right || isPunct(prev)),
        close: c === '*' ? right : right && (!left || isPunct(next)),
      };
      i = r;
      flush();
      if (noEm) {
        d.open = d.close = false;
      } else if (d.close) {
        while (d.n > 0) {
          let found = -1;
          for (let k = stack.length - 1; k >= Math.max(0, stack.length - EM_LOOKBACK); k--) {
            const o = out[stack[k]!] as Delim;
            if (o.ch !== d.ch || o.n <= 0) continue;
            if ((o.close || d.open) && (o.n + d.n) % 3 === 0 && !(o.n % 3 === 0 && d.n % 3 === 0)) continue;
            found = k;
            break;
          }
          if (found < 0) break;
          const oi = stack[found]!;
          const o = out[oi] as Delim;
          const use = o.n >= 2 && d.n >= 2 ? 2 : 1;
          const children = finalize(out.slice(oi + 1));
          if (inlineHeight(children) >= MAX_EM_HEIGHT) {
            noEm = true; // entrada patológica: o resto do parágrafo fica sem ênfase
            d.open = d.close = false;
            break;
          }
          o.n -= use;
          d.n -= use;
          out.length = o.n > 0 ? oi + 1 : oi;
          stack.length = o.n > 0 ? found + 1 : found;
          out.push({ t: use === 2 ? 'strong' : 'em', c: children });
        }
      }
      if (d.n > 0) {
        out.push(d);
        if (d.open && !noEm) stack.push(out.length - 1);
      }
      continue;
    }

    if (c === '[' || (c === '!' && s[i + 1] === '[')) {
      const image = c === '!';
      const b = image ? i + 1 : i;
      const close = closeOf ? closeOf[b]! : -1;
      if (close > 0 && s[close + 1] === '(' && !(noLinks && !image)) {
        const dest = parseDest(s, close + 2, budget);
        if (dest) {
          const label = s.slice(b + 1, close);
          flush();
          if (image) {
            if (label) out.push({ t: 'text', v: label });
          } else {
            const kids = parseInline(label, true);
            const href = safeHref(dest.raw);
            if (href) out.push({ t: 'link', href, c: kids });
            else out.push(...kids);
          }
          i = dest.end;
          continue;
        }
      }
      buf += s.slice(i, b + 1);
      i = b + 1;
      continue;
    }

    if ((c === 'h' || c === 'H') && !noLinks && budget.n > 0) {
      const head = s.slice(i, i + 8).toLowerCase();
      const plen = head.startsWith('https://') ? 8 : head.startsWith('http://') ? 7 : 0;
      const before = i > 0 ? s.charCodeAt(i - 1) : 32;
      const wordBefore = (before >= 48 && before <= 57) || (before >= 65 && before <= 90) || (before >= 97 && before <= 122);
      if (plen && !wordBefore) {
        let e = i + plen;
        let opens = 0;
        let closes = 0;
        while (e < n) {
          const ch = s.charCodeAt(e);
          if (ch <= 32 || ch === 60 || ch === 62 || ch === 34 || ch === 96) break;
          if (ch === 40) opens++;
          else if (ch === 41) closes++;
          e++;
        }
        budget.n -= e - i;
        while (e > i + plen) {
          const last = s[e - 1]!;
          if (/[.,;:!?'*_\]]/.test(last)) e--;
          else if (last === ')' && closes > opens) {
            closes--;
            e--;
          } else break;
        }
        const url = s.slice(i, e);
        const href = e > i + plen ? safeHref(url) : null;
        if (href) {
          flush();
          out.push({ t: 'link', href, c: [{ t: 'text', v: url }] });
          i = e;
          continue;
        }
      }
    }

    buf += c;
    i++;
  }
  flush();
  return finalize(out);
}

// ---------------------------------------------------------------------------
// Texto simples (trechos de busca)

function inlinePlain(nodes: Inline[]): string {
  let s = '';
  for (const n of nodes) {
    if (n.t === 'text' || n.t === 'code') s += n.v;
    else if (n.t === 'br') s += ' ';
    else s += inlinePlain(n.c);
  }
  return s;
}

function blocksPlain(blocks: Block[], parts: string[]): void {
  for (const b of blocks) {
    if (b.t === 'p' || b.t === 'h') parts.push(inlinePlain(b.c));
    else if (b.t === 'pre') parts.push(b.v);
    else if (b.t === 'quote') blocksPlain(b.c, parts);
    else if (b.t === 'ul' || b.t === 'ol') for (const it of b.items) blocksPlain(it, parts);
  }
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/** O texto sem marcadores Markdown, com espaços simples. */
export function markdownToPlain(src: string): string {
  const parts: string[] = [];
  blocksPlain(parseMarkdown(src), parts);
  return collapse(parts.join(' '));
}

// ---------------------------------------------------------------------------
// Busca sem acento/caixa e trecho do roteiro

interface Folded {
  s: string;
  start: number[];
  end: number[];
}

/** Minúsculas e sem acentos; guarda onde cada unidade do resultado começa/termina no original. */
function fold(text: string): Folded {
  let s = '';
  const start: number[] = [];
  const end: number[] = [];
  for (let i = 0; i < text.length; ) {
    const len = text.codePointAt(i)! > 0xffff ? 2 : 1;
    const f = text
      .slice(i, i + len)
      .normalize('NFD')
      .replace(/\p{M}+/gu, '')
      .toLowerCase();
    if (f === '') {
      if (end.length) end[end.length - 1] = i + len; // marca combinante: faz parte da letra anterior
    } else {
      for (let k = 0; k < f.length; k++) {
        s += f[k];
        start.push(i);
        end.push(i + len);
      }
    }
    i += len;
  }
  return { s, start, end };
}

/** Posições [início, fim) no texto original de cada ocorrência de `term` (sem acento/caixa). */
export function findFolded(text: string, term: string, max = 50): [number, number][] {
  const q = fold(term).s;
  if (!q) return [];
  const f = fold(text);
  const res: [number, number][] = [];
  for (let at = f.s.indexOf(q); at !== -1 && res.length < max; at = f.s.indexOf(q, at + q.length)) {
    res.push([f.start[at]!, f.end[at + q.length - 1]!]);
  }
  return res;
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

function windowAround(text: string, a: number, b: number, max: number): string {
  if (text.length <= max) return text;
  const room = Math.max(0, max - (b - a));
  let start = a - Math.min(a, Math.floor(room / 3));
  let end = Math.min(text.length, start + max);
  if (end === text.length) start = Math.max(0, end - max);
  if (start > 0 && isLow(text.charCodeAt(start))) start++;
  if (end < text.length && isHigh(text.charCodeAt(end - 1))) end--;
  if (start > 0) {
    const sp = text.indexOf(' ', start);
    if (sp !== -1 && sp - start <= 12 && sp < a) start = sp + 1;
  }
  if (end < text.length) {
    const sp = text.lastIndexOf(' ', end);
    if (sp !== -1 && end - sp <= 12 && sp >= b) end = sp;
  }
  return (start > 0 ? '…' : '') + text.slice(start, end).trim() + (end < text.length ? '…' : '');
}

/**
 * Trecho (~140 caracteres) das notas ao redor da primeira ocorrência de `term` (sem acento nem
 * caixa), em texto simples, com reticências nas pontas cortadas. null se não achar.
 */
export function buildMatchSnippet(notes: string, term: string, max = 140): string | null {
  if (!term.trim()) return null;
  const plain = markdownToPlain(notes);
  const hit = findFolded(plain, term, 1)[0];
  if (hit) return windowAround(plain, hit[0], hit[1], max);

  // o termo pode estar na sintaxe que o texto simples descarta (ex.: URL de um link)
  const raw = collapse(notes);
  const rawHit = findFolded(raw, term, 1)[0];
  if (!rawHit) return null;
  const cut = windowAround(raw, rawHit[0], rawHit[1], max + 80);
  const t = cut.replace(/[*_`#>[\]]/g, '');
  const h = findFolded(t, term, 1)[0];
  return h ? windowAround(t, h[0], h[1], max) : null;
}
