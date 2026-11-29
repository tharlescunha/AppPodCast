import { findFolded } from '@appodcast/shared/markdown';

export interface Part {
  text: string;
  hit: boolean;
}

/**
 * Divide `text` em trechos, marcando onde `term` aparece (sem acento/caixa). Devolve dados,
 * nunca HTML: quem renderiza coloca cada trecho num nó de texto (e `<mark>` nos que casam).
 */
export function splitHighlight(text: string, term: string): Part[] {
  const hits = findFolded(text, term.trim());
  if (hits.length === 0) return text ? [{ text, hit: false }] : [];
  const parts: Part[] = [];
  let at = 0;
  for (const [a, b] of hits) {
    if (a > at) parts.push({ text: text.slice(at, a), hit: false });
    parts.push({ text: text.slice(a, b), hit: true });
    at = b;
  }
  if (at < text.length) parts.push({ text: text.slice(at), hit: false });
  return parts;
}
