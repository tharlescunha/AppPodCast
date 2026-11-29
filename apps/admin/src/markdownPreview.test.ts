import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { renderMarkdownPreview } from './markdownPreview';

const html = (src: string) => renderToStaticMarkup(createElement('div', null, ...renderMarkdownPreview(src)));

describe('prévia de Markdown do admin (mesmo subconjunto seguro do app)', () => {
  it('renderiza títulos, ênfase, listas e código', () => {
    expect(html('# T\n\n**a** *b*\n\n- x\n- y\n\n`c`')).toBe(
      '<div><h1>T</h1><p><strong>a</strong> <em>b</em></p><ul><li><p>x</p></li><li><p>y</p></li></ul><p><code>c</code></p></div>',
    );
  });

  it('links externos levam target e rel; esquemas perigosos viram texto', () => {
    const ok = html('[a](https://ex.com/x?y=1) [m](mailto:a@b.co)');
    expect(ok).toContain('href="https://ex.com/x?y=1" target="_blank" rel="noopener noreferrer nofollow"');
    expect(ok).toContain('href="mailto:a@b.co"');
    for (const bad of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'data:text/html,x', 'java\tscript:alert(1)', '&#106;avascript:alert(1)']) {
      const out = html(`[clique](${bad})`);
      expect(out).not.toContain('<a');
      expect(out).not.toContain('href');
      expect(out).toContain('clique');
    }
  });

  it('HTML cru e imagens não viram elementos', () => {
    const out = html('<script>alert(1)</script> <img src=x onerror=alert(1)> ![alt](https://ex.com/i.png)');
    expect(out).not.toMatch(/<(script|img)/);
    expect(out).toContain('&lt;script&gt;');
    expect(out).toContain('alt');
  });

  it('vazio não renderiza nada', () => {
    expect(renderMarkdownPreview('   ')).toEqual([]);
  });
});
