import { safeHref } from '@appodcast/shared/markdown';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './markdown';

const ALLOWED_TAGS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'code', 'hr',
  'strong', 'em', 'br', 'a', 'span',
]);
const ALLOWED_PROPS = new Set(['children', 'href', 'target', 'rel', 'start']);

/** Percorre a árvore de elementos React e falha em qualquer coisa fora da lista. */
function audit(nodes: ReactNode, found: { hrefs: string[]; tags: Set<string> }): void {
  if (Array.isArray(nodes)) return nodes.forEach((n) => audit(n, found));
  if (nodes == null || typeof nodes === 'string' || typeof nodes === 'number') return;
  if (!isValidElement(nodes)) throw new Error(`nó inesperado: ${JSON.stringify(nodes)}`);
  const el = nodes as ReactElement<Record<string, unknown>>;
  if (typeof el.type !== 'string' || !ALLOWED_TAGS.has(el.type)) throw new Error(`tag proibida: ${String(el.type)}`);
  found.tags.add(el.type);
  for (const key of Object.keys(el.props)) {
    if (!ALLOWED_PROPS.has(key)) throw new Error(`prop proibida em <${el.type}>: ${key}`);
  }
  if (el.type === 'a') {
    const { href, target, rel } = el.props as { href: string; target: string; rel: string };
    expect(safeHref(href)).toBe(href);
    expect(href).toMatch(/^(https?:\/\/|mailto:)/i);
    expect(target).toBe('_blank');
    expect(rel).toBe('noopener noreferrer nofollow');
    found.hrefs.push(href);
  } else if ('href' in el.props || 'target' in el.props || 'rel' in el.props) {
    throw new Error(`href/target/rel fora de <a>: <${el.type}>`);
  }
  audit(el.props.children as ReactNode, found);
}

function render(src: string) {
  const nodes = renderMarkdown(src);
  const found = { hrefs: [] as string[], tags: new Set<string>() };
  audit(nodes, found);
  const html = renderToStaticMarkup(createElement('div', null, ...nodes));
  // sem nenhuma tag fora da lista e sem atributo de evento/estilo/classe/src no HTML final
  for (const m of html.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g)) {
    expect(ALLOWED_TAGS.has(m[1]!.toLowerCase()) || m[1] === 'div').toBe(true);
  }
  expect(html).not.toMatch(/<[^>]*\s(on\w+|style|class|src|srcdoc|formaction|xlink:href)\s*=/i);
  return { html, found };
}

const JS_SCHEME_VARIANTS = [
  'javascript:alert(1)',
  'JAVASCRIPT:alert(1)',
  'JaVaScRiPt:alert(1)',
  ' javascript:alert(1)',
  '\tjavascript:alert(1)',
  'java\tscript:alert(1)',
  'java\nscript:alert(1)',
  'java\rscript:alert(1)',
  '\u0001javascript:alert(1)',
  ' javascript:alert(1)',
  'javascript&colon;alert(1)',
  'javascript&#58;alert(1)',
  'javascript&#x3a;alert(1)',
  'javascript&#0000058alert(1)',
  '&#106;&#97;&#118;&#97;&#115;&#99;&#114;&#105;&#112;&#116;&#58;alert(1)',
  '&#x6A;avascript:alert(1)',
  'jav&#x09;ascript:alert(1)',
  '%6Aavascript:alert(1)',
  'javascript%3Aalert(1)',
  'data:text/html,<script>alert(1)</script>',
  'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
  'DATA:text/html,x',
  'vbscript:msgbox(1)',
  'livescript:alert(1)',
  'file:///etc/passwd',
  'ftp://x.com/a',
  '//evil.example/x',
  '\\\\evil.example\\x',
  '/rel/ativo',
  '#frag',
  'about:blank',
];

describe('XSS: links em Markdown nunca viram href perigoso', () => {
  for (const url of JS_SCHEME_VARIANTS) {
    it(`[x](${JSON.stringify(url)})`, () => {
      for (const src of [`[clique](${url})`, `[clique](<${url}>)`, `[**c**](${url} "t")`, `<${url}>`, `![img](${url})`]) {
        const { html, found } = render(src);
        expect(found.hrefs).toEqual([]);
        expect(html).not.toContain('href=');
        expect(html).not.toMatch(/<a[\s>]/);
      }
    });
  }

  it('links de referência não são suportados: viram texto, sem <a>', () => {
    const { html, found } = render('[clique][r]\n\n[r]: javascript:alert(1)');
    expect(found.hrefs).toEqual([]);
    expect(html).toContain('[r]: javascript:alert(1)');
    // definição com http(s): continua texto (a URL solta vira um link comum, nada além disso)
    expect(render('[c][r2]\n\n[r2]: https://ok.example').html).toContain('[r2]: <a href="https://ok.example"');
  });

  it('autolink <...> com esquema perigoso ou não: fica texto literal escapado', () => {
    for (const s of ['<javascript:alert(1)>', '<mailto:a@b.co>', '<a href="javascript:alert(1)">x</a>', '<blob:https://x/1>']) {
      const { html, found } = render(s);
      expect(found.hrefs.filter((h) => !h.startsWith('https://x/1'))).toEqual([]);
      expect(html).toContain('&lt;');
    }
    expect(render('<https://ok.example>').found.hrefs).toEqual(['https://ok.example']);
  });

  it('URL solta perigosa nunca linka; http(s) normal linka', () => {
    expect(render('veja javascript:alert(1) e data:text/html,x').found.hrefs).toEqual([]);
    expect(render('veja https://ok.example/a?b=1#c.').found.hrefs).toEqual(['https://ok.example/a?b=1#c']);
  });

  it('links legítimos: https, http, mailto, com rel/target corretos', () => {
    const { html, found } = render('[a](https://ex.com/a?x=1&y=2) [b](http://ex.com) [c](mailto:a@b.co) [d](HTTPS://EX.COM)');
    expect(found.hrefs).toEqual(['https://ex.com/a?x=1&y=2', 'http://ex.com', 'mailto:a@b.co', 'HTTPS://EX.COM']);
    expect(html.match(/target="_blank"/g)).toHaveLength(4);
    expect(html.match(/rel="noopener noreferrer nofollow"/g)).toHaveLength(4);
    expect(html).toContain('href="https://ex.com/a?x=1&amp;y=2"');
  });

  it('aspas/ângulos na URL não escapam do atributo', () => {
    for (const s of [
      '[x](https://a.com/"onmouseover="alert(1))',
      '[x](https://a.com/\'onmouseover=\'alert(1))',
      '[x](<https://a.com/"autofocus onfocus=alert(1) x=">)',
      '[x](https://a.com/<img src=x onerror=alert(1)>)',
    ]) {
      const { html } = render(s); // render() já falha se houver atributo fora da lista
      expect(html).not.toMatch(/<[^>]*\son\w+=/);
    }
  });

  it('esquema com caracteres de controle escondidos é recusado ou limpo para http(s)', () => {
    expect(render('[x](h\tt\ntps://ok.example/a)').found.hrefs).toEqual([]);
    expect(render('[x](ja\u0000vascript:alert(1))').found.hrefs).toEqual([]);
  });
});

const HTML_PAYLOADS = [
  '<script>alert(1)</script>',
  '<SCRIPT SRC=//evil.example/x.js></SCRIPT>',
  '<scr<script>ipt>alert(1)</scr</script>ipt>',
  '<img src=x onerror=alert(1)>',
  '<IMG SRC=javascript:alert(1)>',
  '<img src="x" onerror="alert(1)"//',
  '<svg onload=alert(1)>',
  '<svg><script>alert(1)</script></svg>',
  '<svg><animate onbegin=alert(1) attributeName=x dur=1s>',
  '<body onload=alert(1)>',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<iframe srcdoc="<script>alert(1)</script>">',
  '<object data="javascript:alert(1)">',
  '<embed src="data:text/html,<script>alert(1)</script>">',
  '<a href="javascript:alert(1)">x</a>',
  '<a href=javascript:alert(1)>x</a>',
  '<a onmouseover="alert(1)">x</a>',
  '<div style="background:url(javascript:alert(1))">x</div>',
  '<style>@import "javascript:alert(1)";</style>',
  '<link rel=stylesheet href=//evil.example/x.css>',
  '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
  '<base href="javascript:alert(1)//">',
  '<form action="javascript:alert(1)"><input type=submit>',
  '<button formaction="javascript:alert(1)">x</button>',
  '<input autofocus onfocus=alert(1)>',
  '<details open ontoggle=alert(1)>',
  '<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
  '<marquee onstart=alert(1)>',
  '<video><source onerror=alert(1)>',
  '<audio src=x onerror=alert(1)>',
  '<!-- --><script>alert(1)</script>',
  '<![CDATA[<script>alert(1)</script>]]>',
  '<?php echo 1 ?>',
  '&lt;script&gt;alert(1)&lt;/script&gt;',
  '&#60;script&#62;alert(1)&#60;/script&#62;',
  '<script>alert(1)</script>',
  '＜script＞alert(1)＜/script＞',
  '<<script>script>alert(1)<</script>/script>',
  '{{constructor.constructor("alert(1)")()}}',
  '${alert(1)}',
  '</div><script>alert(1)</script>',
];

describe('XSS: HTML cru vira texto literal', () => {
  for (const p of HTML_PAYLOADS) {
    it(JSON.stringify(p).slice(0, 60), () => {
      const forms = [
        p,
        `# ${p}`,
        `**${p}**`,
        `*${p}*`,
        `- ${p}`,
        `> ${p}`,
        `1. ${p}`,
        `[${p}](https://ok.example)`,
        `[x](https://ok.example "${p}")`,
        `![${p}](https://ok.example/i.png)`,
        `texto ${p} texto`,
        `\`${p}\``,
        `\`\`\`\n${p}\n\`\`\``,
        `~~~html\n${p}\n~~~`,
        `\`\`\`${p}\n${p}\n\`\`\``,
        `| ${p} |\n|---|\n| ${p} |`,
        `${p}\n===`,
        `[r]: ${p}\n\n[x][r]`,
      ];
      for (const src of forms) {
        const { html } = render(src);
        // nenhuma tag perigosa chega ao HTML final; só texto escapado
        expect(html).not.toMatch(/<(script|img|svg|iframe|object|embed|style|link|meta|base|form|input|button|details|math|marquee|video|audio|body|source|animate)[\s/>]/i);
        expect(html).not.toContain('<!--');
      }
    });
  }

  it('o literal aparece escapado (texto), não como marcação', () => {
    const { html } = render('<script>alert(1)</script>');
    expect(html).toBe('<div><p>&lt;script&gt;alert(1)&lt;/script&gt;</p></div>');
  });

  it('HTML dentro de código inline e cercado fica literal em <code>/<pre>', () => {
    expect(render('`<img src=x onerror=alert(1)>`').html).toBe(
      '<div><p><code>&lt;img src=x onerror=alert(1)&gt;</code></p></div>',
    );
    expect(render('```\n<script>x</script>\n```').html).toBe(
      '<div><pre><code>&lt;script&gt;x&lt;/script&gt;</code></pre></div>',
    );
  });

  it('imagens ficam desligadas: só o texto alternativo', () => {
    const { html } = render('![alt <b>x</b>](https://ok.example/a.png "t") e ![](https://ok.example/b.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('alt &lt;b&gt;x&lt;/b&gt;');
  });

  it('texto do link com HTML: escapado dentro do <a>', () => {
    const { html } = render('[<img src=x onerror=alert(1)>](https://ok.example)');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img');
  });

  it('truques de ênfase aninhada não geram tags novas nem atributos', () => {
    for (const s of [
      '*<img src=x onerror=alert(1)>*',
      '**_*<svg onload=alert(1)>*_**',
      '*a **b *c **d *e** f* g** h*',
      '_*_*_*_*',
      '***a**b*c**',
      '**a*b**c*',
      '[*a**](https://ok.example)*',
      '[a*](https://ok.example)*b*[c](https://ok.example)',
      '`a*`*b`*',
    ]) render(s);
  });

  it('sem estilo, classe, id ou data-* vindos do texto', () => {
    const { html } = render('# t {.cls #id style="x"}\n\n<p class="a" style="b">x</p>\n\n{: .cls}');
    expect(html).not.toMatch(/<[^>]*\s(class|style|id|data-\w+)=/);
  });

  it('listas aninhadas, citações e títulos usam só as tags da lista', () => {
    const { found } = render('# a\n\n- x\n  - y\n    1. z\n\n> q\n> > r\n\n---\n\n```\nc\n```');
    expect([...found.tags].sort()).toEqual(
      ['blockquote', 'code', 'h1', 'hr', 'li', 'ol', 'p', 'pre', 'ul'].sort(),
    );
  });
});

describe('fuzz: combinações de fragmentos sempre passam na auditoria', () => {
  const parts = [
    '*', '**', '_', '__', '`', '```', '~~~', '[', ']', '(', ')', '![', '](', '<', '>', '&#58;', '\\', '\n', '\n\n',
    '- ', '1. ', '> ', '# ', '---', ' ', '\t', 'javascript:', 'https://a.b/', 'mailto:x@y', '<script>', '"', "'",
    'texto', 'é', '\u{1F600}', '\u0000', '‮', '|', '=', '{', '}',
  ];
  function rng(seed: number) {
    let s = seed;
    return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  }
  it('3000 entradas aleatórias', () => {
    const r = rng(20261128);
    for (let i = 0; i < 3000; i++) {
      let s = '';
      const n = 1 + Math.floor(r() * 40);
      for (let k = 0; k < n; k++) s += parts[Math.floor(r() * parts.length)];
      render(s);
    }
  });
});

describe('entradas patológicas: tempo linear e sem estouro de pilha', () => {
  const N = 200_000;
  const big: Record<string, string> = {
    estrelas: '*'.repeat(N),
    ninho_de_ênfase: '*a '.repeat(N / 6) + 'a* '.repeat(N / 6),
    colchetes: '['.repeat(N / 2) + ']'.repeat(N / 2),
    links: '[a](https://a.b) '.repeat(N / 17),
    links_abertos: '[a](('.repeat(N / 6),
    crases: '`a'.repeat(N / 2),
    citações: '> '.repeat(N / 2),
    listas: Array.from({ length: 4000 }, (_, i) => `${'  '.repeat(i % 60)}- item *x*`).join('\n'),
    html: '<a href="x" onclick="y">'.repeat(N / 24),
    http: 'http://'.repeat(N / 7),
    barras: '\\'.repeat(N),
    ângulos: '<'.repeat(N),
  };
  for (const [name, src] of Object.entries(big)) {
    it(name, () => {
      const t0 = performance.now();
      const { html } = render(src.slice(0, N));
      // orçamento folgado (máquina carregada): tempo quadrático levaria minutos
      expect(performance.now() - t0).toBeLessThan(20000);
      expect(html.length).toBeGreaterThan(0);
    });
  }
});

describe('renderização básica', () => {
  it('título, negrito, itálico, lista numerada com início e quebra de linha', () => {
    const { html } = render('## Olá\n\nlinha **forte** e *leve*\nsegunda\n\n3. três\n4. quatro');
    expect(html).toBe(
      '<div><h2>Olá</h2><p>linha <strong>forte</strong> e <em>leve</em><br/>segunda</p>' +
        '<ol start="3"><li><p>três</p></li><li><p>quatro</p></li></ol></div>',
    );
  });
  it('texto vazio renderiza nada', () => {
    expect(renderMarkdown('')).toEqual([]);
  });
});
