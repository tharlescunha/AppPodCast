import { describe, expect, it } from 'vitest';
import {
  buildMatchSnippet,
  findFolded,
  markdownToPlain,
  parseMarkdown,
  safeHref,
  type Block,
  type Inline,
} from './markdown.js';

const inl = (src: string): Inline[] => {
  const b = parseMarkdown(src)[0];
  if (!b || (b.t !== 'p' && b.t !== 'h')) throw new Error('esperava parágrafo');
  return b.c;
};
const text = (v: string): Inline => ({ t: 'text', v });

describe('blocos', () => {
  it('títulos 1-6, e 7 # vira parágrafo', () => {
    expect(parseMarkdown('# Um\n## Dois ##\n###### Seis\n####### Sete')).toEqual([
      { t: 'h', level: 1, c: [text('Um')] },
      { t: 'h', level: 2, c: [text('Dois')] },
      { t: 'h', level: 6, c: [text('Seis')] },
      { t: 'p', c: [text('####### Sete')] },
    ]);
  });

  it('# sem espaço não é título', () => {
    expect(parseMarkdown('#semespaco')).toEqual([{ t: 'p', c: [text('#semespaco')] }]);
  });

  it('parágrafos separados por linha em branco; quebra simples vira br', () => {
    expect(parseMarkdown('a\nb\n\nc')).toEqual([
      { t: 'p', c: [text('a'), { t: 'br' }, text('b')] },
      { t: 'p', c: [text('c')] },
    ]);
  });

  it('CRLF e CR isolado', () => {
    expect(parseMarkdown('a\r\n\r\nb\r\rc')).toHaveLength(3);
  });

  it('listas com marcadores, numeradas (início) e aninhadas', () => {
    const [ul, ol] = parseMarkdown('- a\n- b\n  - b1\n  - b2\n- c\n\n3. x\n4. y') as Block[];
    expect(ul).toMatchObject({ t: 'ul' });
    if (ul?.t !== 'ul') throw new Error();
    expect(ul.items).toHaveLength(3);
    expect(ul.items[1]?.[1]).toMatchObject({ t: 'ul' });
    expect((ul.items[1]?.[1] as { items: Block[][] }).items).toHaveLength(2);
    expect(ol).toMatchObject({ t: 'ol', start: 3 });
  });

  it('lista com * e continuação preguiçosa', () => {
    const [l] = parseMarkdown('* um\ncontinua\n* dois') as Block[];
    if (l?.t !== 'ul') throw new Error();
    expect(l.items).toHaveLength(2);
    expect(l.items[0]?.[0]).toEqual({ t: 'p', c: [text('um'), { t: 'br' }, text('continua')] });
  });

  it('citação (aninhada) e código cercado', () => {
    expect(parseMarkdown('> a\n> > b')).toEqual([
      { t: 'quote', c: [{ t: 'p', c: [text('a')] }, { t: 'quote', c: [{ t: 'p', c: [text('b')] }] }] },
    ]);
    expect(parseMarkdown('```js\nlet a = 1;\n  <b>x</b>\n```\ndepois')).toEqual([
      { t: 'pre', v: 'let a = 1;\n  <b>x</b>' },
      { t: 'p', c: [text('depois')] },
    ]);
  });

  it('cerca sem fechamento vai até o fim; ~~~ também vale', () => {
    expect(parseMarkdown('~~~\nx\ny')).toEqual([{ t: 'pre', v: 'x\ny' }]);
  });

  it('régua horizontal', () => {
    expect(parseMarkdown('a\n\n---\n\n***\n___')).toEqual([
      { t: 'p', c: [text('a')] },
      { t: 'hr' },
      { t: 'hr' },
      { t: 'hr' },
    ]);
  });

  it('texto vazio ou só espaço = nenhum bloco', () => {
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('  \n\n \t')).toEqual([]);
  });
});

describe('inline', () => {
  it('negrito, itálico, ambos e sublinhado-estilo _', () => {
    expect(inl('**a** *b* _c_ __d__')).toEqual([
      { t: 'strong', c: [text('a')] },
      text(' '),
      { t: 'em', c: [text('b')] },
      text(' '),
      { t: 'em', c: [text('c')] },
      text(' '),
      { t: 'strong', c: [text('d')] },
    ]);
    expect(inl('***x***')).toEqual([{ t: 'em', c: [{ t: 'strong', c: [text('x')] }] }]);
  });

  it('snake_case não vira ênfase em _ (intra-palavra)', () => {
    expect(inl('snake_case_name')).toEqual([text('snake_case_name')]);
  });

  it('delimitadores sem par ficam como texto', () => {
    expect(inl('a * b ** c')).toEqual([text('a * b ** c')]);
  });

  it('código inline sem interpretar o conteúdo', () => {
    expect(inl('use `<b>**x**</b>` aqui')).toEqual([
      text('use '),
      { t: 'code', v: '<b>**x**</b>' },
      text(' aqui'),
    ]);
    expect(inl('``a`b``')).toEqual([{ t: 'code', v: 'a`b' }]);
    expect(inl('`sem fim')).toEqual([text('`sem fim')]);
  });

  it('escapes com barra invertida', () => {
    expect(inl('\\*nao\\* \\[x\\](y)')).toEqual([text('*nao* [x](y)')]);
  });

  it('links http, https, mailto; texto do link pode ter ênfase', () => {
    expect(inl('[**a**](https://ex.com/p?q=1&r=2)')).toEqual([
      { t: 'link', href: 'https://ex.com/p?q=1&r=2', c: [{ t: 'strong', c: [text('a')] }] },
    ]);
    expect(inl('[m](mailto:a@b.co)')[0]).toMatchObject({ t: 'link', href: 'mailto:a@b.co' });
    expect(inl('[w](http://ex.com/a_(b))')[0]).toMatchObject({ href: 'http://ex.com/a_(b)' });
  });

  it('título do link é ignorado', () => {
    expect(inl('[a](https://ex.com "titulo")')[0]).toMatchObject({ t: 'link', href: 'https://ex.com' });
  });

  it('URL solta http(s) vira link, sem a pontuação final', () => {
    expect(inl('veja https://ex.com/a, ok')).toEqual([
      text('veja '),
      { t: 'link', href: 'https://ex.com/a', c: [text('https://ex.com/a')] },
      text(', ok'),
    ]);
  });

  it('imagem vira só o texto alternativo', () => {
    expect(inl('![gatinho](https://ex.com/g.png)')).toEqual([text('gatinho')]);
    expect(inl('![](javascript:alert(1)) x')).toEqual([text(' x')]);
  });

  it('HTML cru permanece texto literal', () => {
    expect(inl('<b>x</b> <script>alert(1)</script>')).toEqual([
      text('<b>x</b> <script>alert(1)</script>'),
    ]);
  });
});

describe('safeHref', () => {
  it.each([
    ['https://a.com', 'https://a.com'],
    ['HTTP://A.COM/x', 'HTTP://A.COM/x'],
    ['mailto:a@b.co', 'mailto:a@b.co'],
    ['h\tt\ntps://a.com', 'https://a.com'],
    ['  https://a.com', 'https://a.com'],
  ])('aceita %j', (raw, out) => expect(safeHref(raw)).toBe(out));

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' javascript:alert(1)',
    'java\tscript:alert(1)',
    'java\nscript:alert(1)',
    '\u0001javascript:alert(1)',
    'javascript&colon;alert(1)',
    'javascript&#58;alert(1)',
    'jav&#x61;script:alert(1)',
    '&#106;avascript:alert(1)',
    '%6Aavascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'vbscript:msgbox(1)',
    'file:///etc/passwd',
    '//evil.com',
    '/relativo',
    'relativo',
    '#ancora',
    'https://',
    'http:',
    'mailto:',
    '',
    'https://a.com/"onmouseover="x',
    'https://a.com/<x>',
  ])('rejeita %j', (raw) => expect(safeHref(raw)).toBeNull());
});

describe('markdownToPlain', () => {
  it('remove marcadores e junta tudo em espaços simples', () => {
    expect(
      markdownToPlain('# Título\n\n- **um**\n- [dois](https://x.com)\n\n> cita `cod`\n\n![alt](http://i)'),
    ).toBe('Título um dois cita cod alt');
  });
  it('código cercado entra como texto', () => {
    expect(markdownToPlain('```\na  b\n```')).toBe('a b');
  });
});

describe('findFolded', () => {
  it('sem acento/caixa, devolvendo posições do texto original', () => {
    expect(findFolded('Café com AÇÚCAR e cafe', 'cafe')).toEqual([
      [0, 4],
      [18, 22],
    ]);
    expect(findFolded('Açúcar', 'ACUCAR')).toEqual([[0, 6]]);
  });
  it('NFD no texto (e + combinante) casa e cobre o combinante', () => {
    expect(findFolded('café!', 'cafe')).toEqual([[0, 5]]);
  });
  it('termo vazio não casa', () => {
    expect(findFolded('abc', '')).toEqual([]);
    expect(findFolded('abc', '́')).toEqual([]);
  });
  it('não parte pares substitutos (emoji)', () => {
    expect(findFolded('a\u{1F600}b\u{1F600}', 'b')).toEqual([[3, 4]]);
  });
});

describe('buildMatchSnippet', () => {
  const lorem = 'palavra '.repeat(60);

  it('acha com acento/caixa e devolve texto simples com reticências', () => {
    const notes = `# Intro\n\n${lorem}\n\nA **Lição** sobre o açúcar refinado.\n\n${lorem}`;
    const s = buildMatchSnippet(notes, 'ACUCAR');
    expect(s).toContain('açúcar');
    expect(s?.startsWith('…')).toBe(true);
    expect(s?.endsWith('…')).toBe(true);
    expect(s).not.toMatch(/[*#]/);
    expect(s!.length).toBeLessThanOrEqual(142);
  });

  it('termo logo no início: sem reticências à esquerda', () => {
    const s = buildMatchSnippet(`Café forte ${lorem}`, 'cafe');
    expect(s?.startsWith('Café forte')).toBe(true);
    expect(s?.endsWith('…')).toBe(true);
  });

  it('termo no fim: sem reticências à direita', () => {
    const s = buildMatchSnippet(`${lorem} fim do café`, 'cafe');
    expect(s?.startsWith('…')).toBe(true);
    expect(s?.endsWith('fim do café')).toBe(true);
  });

  it('texto curto devolvido inteiro, sem reticências', () => {
    expect(buildMatchSnippet('Tudo sobre **jabuticaba**.', 'jabuticaba')).toBe('Tudo sobre jabuticaba.');
  });

  it('termo dentro de sintaxe Markdown (negrito, link, código, título)', () => {
    expect(buildMatchSnippet('**negrito importante** aqui', 'importante')).toBe('negrito importante aqui');
    expect(buildMatchSnippet('veja [o guia de química](https://x.com)', 'quimica')).toBe('veja o guia de química');
    expect(buildMatchSnippet('use `git rebase` sempre', 'REBASE')).toBe('use git rebase sempre');
    expect(buildMatchSnippet('## Fotossíntese\n\ntexto', 'fotossintese')).toBe('Fotossíntese texto');
  });

  it('termo só dentro da URL do link: usa o trecho cru, sem marcadores', () => {
    const s = buildMatchSnippet('[clique](https://exemplo.com/xyzzy)', 'xyzzy');
    expect(s).toContain('xyzzy');
    expect(s).not.toMatch(/[[\]]/);
  });

  it('não casa: null', () => {
    expect(buildMatchSnippet('nada aqui', 'zzz')).toBeNull();
    expect(buildMatchSnippet('abc', '   ')).toBeNull();
  });

  it('emoji nas bordas da janela nunca é cortado ao meio', () => {
    for (let pad = 0; pad < 8; pad++) {
      const notes = `${'\u{1F600}'.repeat(60 + pad)}alvo${'\u{1F3A7}'.repeat(120 + pad)}`;
      const s = buildMatchSnippet(notes, 'alvo')!;
      expect(s).toContain('alvo');
      expect(s).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
      expect(s).not.toMatch(/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
    }
  });

  it('termo maior que a janela ainda aparece', () => {
    const term = 'x'.repeat(200);
    const s = buildMatchSnippet(`a ${term} b`, term)!;
    expect(s).toContain('xxxxxxxxxx');
  });

  it('HTML nas notas vira texto literal (o React escapa depois)', () => {
    expect(buildMatchSnippet('<img src=x onerror=alert(1)> casa', 'casa')).toBe(
      '<img src=x onerror=alert(1)> casa',
    );
  });
});

describe('desempenho (linear em 200 KB)', () => {
  const N = 200_000;
  const cases: Record<string, string> = {
    colchetes: '['.repeat(N),
    colchetes_fecha: '[a]'.repeat(N / 3),
    link_abre: '[a]((('.repeat(N / 7),
    link_abre_longo: `[a](${'('.repeat(N)}`,
    crases_distintas: Array.from({ length: 700 }, (_, i) => '`'.repeat(i + 1) + ' ').join(''),
    crases_soltas: '` '.repeat(N / 2),
    estrelas: '*'.repeat(N),
    estrelas_a: '*a '.repeat(N / 3),
    fecha_a: 'a* '.repeat(N / 3),
    alterna: '*_'.repeat(N / 2),
    aninha: `${'*a '.repeat(N / 6)}${'a* '.repeat(N / 6)}`,
    mistura: '_*a*_ **b** __c__ '.repeat(N / 18),
    barras: '\\'.repeat(N),
    exclama: '!['.repeat(N / 2),
    menor: '<'.repeat(N),
    listas: Array.from({ length: 5000 }, (_, i) => `${'  '.repeat(i % 40)}- item`).join('\n'),
    listas_fundas: Array.from({ length: 5000 }, (_, i) => `${'  '.repeat(i)}- x`).join('\n'),
    citacoes: '>'.repeat(N),
    citacao_linhas: '> a\n'.repeat(N / 4),
    cercas: '```\n'.repeat(N / 4),
    titulos: '#'.repeat(N),
    http: 'http://'.repeat(N / 7),
    urls: 'https://a.b/c '.repeat(N / 14),
    espacos: ' '.repeat(N) + 'x',
    ordenadas: '1. '.repeat(N / 3),
  };
  for (const [name, src] of Object.entries(cases)) {
    it(name, () => {
      const s = src.slice(0, N);
      const t0 = performance.now();
      parseMarkdown(s);
      markdownToPlain(s);
      buildMatchSnippet(s, 'zz');
      // orçamento folgado (máquina carregada): tempo quadrático levaria minutos
      expect(performance.now() - t0).toBeLessThan(7500);
    });
  }

  it('profundidade da árvore é limitada (sem estouro de pilha na renderização)', () => {
    const depth = (n: Block | Inline): number => {
      const kids: (Block | Inline)[] =
        'items' in n ? n.items.flat() : 'c' in n && Array.isArray(n.c) ? (n.c as (Block | Inline)[]) : [];
      return 1 + Math.max(0, ...kids.map(depth));
    };
    for (const src of [
      '> '.repeat(5000) + 'x',
      Array.from({ length: 3000 }, (_, i) => `${'  '.repeat(i)}- x`).join('\n'),
      '*a '.repeat(5000) + 'a* '.repeat(5000),
      '['.repeat(3000) + 'x' + '](https://a.b)'.repeat(3000),
    ]) {
      const d = Math.max(0, ...parseMarkdown(src).map(depth));
      expect(d).toBeLessThan(40);
    }
  });
});
