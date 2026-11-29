import { parseMarkdown, safeHref, type Block, type Inline } from '@appodcast/shared/markdown';
import { createElement as h, type ReactNode } from 'react';

/**
 * Markdown seguro -> elementos React. O texto do usuário só chega ao DOM como nó de texto
 * (escapado pelo React); nunca há innerHTML. Só estas tags e props existem na saída:
 * p, h1-h6, ul, ol(start), li, blockquote, pre, code, hr, strong, em, br e a(href, target, rel).
 * O analisador (com a lista do que é suportado) fica em @appodcast/shared/markdown.ts.
 * Observação: apps/admin/src/components/Markdown.tsx repete este mapeamento (sem importar entre apps).
 */
export const LINK_REL = 'noopener noreferrer nofollow';

function inline(nodes: Inline[]): ReactNode[] {
  return nodes.map((n, i): ReactNode => {
    switch (n.t) {
      case 'text':
        return n.v;
      case 'br':
        return h('br', { key: i });
      case 'code':
        return h('code', { key: i }, n.v);
      case 'strong':
        return h('strong', { key: i }, inline(n.c));
      case 'em':
        return h('em', { key: i }, inline(n.c));
      case 'link': {
        const href = safeHref(n.href); // defesa em profundidade: revalida na hora de renderizar
        return href
          ? h('a', { key: i, href, target: '_blank', rel: LINK_REL }, inline(n.c))
          : h('span', { key: i }, inline(n.c));
      }
    }
  });
}

function blocks(list: Block[]): ReactNode[] {
  return list.map((b, i): ReactNode => {
    switch (b.t) {
      case 'p':
        return h('p', { key: i }, inline(b.c));
      case 'h':
        return h(`h${b.level}`, { key: i }, inline(b.c));
      case 'hr':
        return h('hr', { key: i });
      case 'pre':
        return h('pre', { key: i }, h('code', null, b.v));
      case 'quote':
        return h('blockquote', { key: i }, blocks(b.c));
      case 'ul':
        return h('ul', { key: i }, b.items.map((it, j) => h('li', { key: j }, blocks(it))));
      case 'ol':
        return h(
          'ol',
          b.start !== 1 ? { key: i, start: b.start } : { key: i },
          b.items.map((it, j) => h('li', { key: j }, blocks(it))),
        );
    }
  });
}

export function renderMarkdown(src: string): ReactNode[] {
  return blocks(parseMarkdown(src));
}
