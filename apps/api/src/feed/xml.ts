/**
 * Serializador XML mínimo e seguro: strings só entram como TEXTO (sempre escapado); nomes de
 * elemento/atributo são validados. Não existe caminho para injetar marcação.
 */

/** Remove o que o XML 1.0 não admite (controles, substitutos soltos, U+FFFE/FFFF) e controles C1. */
export function stripInvalidXml(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const ok =
      c === 0x9 ||
      c === 0xa ||
      c === 0xd ||
      (c >= 0x20 && c <= 0x7e) ||
      (c >= 0xa0 && c <= 0xd7ff) ||
      (c >= 0xe000 && c <= 0xfffd) ||
      (c >= 0x10000 && c <= 0x10ffff);
    if (ok) out += ch;
  }
  return out;
}

export function escapeXml(s: string): string {
  return stripInvalidXml(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Texto de uma linha (títulos): quebras e espaços repetidos viram um espaço. */
export function oneLine(s: string): string {
  return stripInvalidXml(s).replace(/\s+/g, ' ').trim();
}

/** Corta em `max` pontos de código (nunca no meio de um par substituto), com reticências. */
export function truncate(s: string, max: number): string {
  const chars = [...s];
  if (chars.length <= max) return s;
  return `${chars.slice(0, max - 1).join('').trimEnd()}…`;
}

export interface XmlElement {
  name: string;
  attrs: Record<string, string | number>;
  children: (XmlElement | string)[];
}

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_.-]*(:[A-Za-z_][A-Za-z0-9_.-]*)?$/;

/** Elemento; filhos string são TEXTO e serão escapados. */
export function el(
  name: string,
  attrs: Record<string, string | number> = {},
  ...children: (XmlElement | string)[]
): XmlElement {
  if (!NAME_RE.test(name)) throw new Error(`nome XML inválido: ${name}`);
  for (const k of Object.keys(attrs)) {
    if (!NAME_RE.test(k)) throw new Error(`atributo XML inválido: ${k}`);
  }
  return { name, attrs, children };
}

/** Elemento só de texto. */
export const textEl = (name: string, text: string, attrs: Record<string, string | number> = {}) =>
  el(name, attrs, text);

export function serialize(node: XmlElement): string {
  const attrs = Object.entries(node.attrs)
    .map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`)
    .join('');
  if (node.children.length === 0) return `<${node.name}${attrs}/>`;
  const inner = node.children.map((c) => (typeof c === 'string' ? escapeXml(c) : serialize(c))).join('');
  return `<${node.name}${attrs}>${inner}</${node.name}>`;
}

export const xmlDocument = (root: XmlElement): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n${serialize(root)}\n`;
