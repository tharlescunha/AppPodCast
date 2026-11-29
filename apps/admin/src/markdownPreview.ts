import { parseMarkdown, safeHref, type Block, type Inline } from '@appodcast/shared/markdown';
import { createElement as h, type ReactNode } from 'react';

/**
 * Prévia do Markdown (descrição e roteiro) com o MESMO analisador seguro do app (packages/shared)
 * e o mesmo mapeamento para elementos React de apps/pwa/src/lib/markdown.ts. Duplicado aqui de
 * propósito (como cover.ts/format.ts): os apps não importam um do outro. Nunca há innerHTML:
 * só estas tags — p, h1-h6, ul, ol, li, blockquote, pre, code, hr, strong, em, br, a, span.
 */
const LINK_REL = 'noopener noreferrer nofollow';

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
        const href = safeHref(n.href);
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

export function renderMarkdownPreview(src: string): ReactNode[] {
  return blocks(parseMarkdown(src));
}
