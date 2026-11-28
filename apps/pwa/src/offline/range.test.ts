import { describe, expect, it } from 'vitest';
import { sliceRange } from './range';

const bytes = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => i % 251);
const buf = (n: number): ArrayBuffer => bytes(n).buffer as ArrayBuffer;
const CT = 'audio/mpeg';
const body = async (r: Response) => new Uint8Array(await r.arrayBuffer());

describe('sliceRange', () => {
  it('sem Range: 200 com o corpo inteiro, Content-Length e Accept-Ranges', async () => {
    const r = sliceRange(buf(1000), null, CT);
    expect(r.status).toBe(200);
    expect(r.headers.get('Content-Length')).toBe('1000');
    expect(r.headers.get('Accept-Ranges')).toBe('bytes');
    expect(r.headers.get('Content-Type')).toBe(CT);
    expect(r.headers.get('Content-Range')).toBeNull();
    expect(await body(r)).toEqual(bytes(1000));
  });

  it('bytes=0-99 de 1000 B: 206, 100 B, Content-Range 0-99/1000', async () => {
    const r = sliceRange(buf(1000), 'bytes=0-99', CT);
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Range')).toBe('bytes 0-99/1000');
    expect(r.headers.get('Content-Length')).toBe('100');
    expect(r.headers.get('Accept-Ranges')).toBe('bytes');
    expect(await body(r)).toEqual(bytes(1000).slice(0, 100));
  });

  it('bytes=900- : 100 B até o fim', async () => {
    const r = sliceRange(buf(1000), 'bytes=900-', CT);
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Range')).toBe('bytes 900-999/1000');
    expect(r.headers.get('Content-Length')).toBe('100');
    expect(await body(r)).toEqual(bytes(1000).slice(900));
  });

  it('sufixo bytes=-100: os últimos 100 B; sufixo maior que o arquivo vale o arquivo todo', async () => {
    const r = sliceRange(buf(1000), 'bytes=-100', CT);
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Range')).toBe('bytes 900-999/1000');
    expect(await body(r)).toEqual(bytes(1000).slice(900));
    const big = sliceRange(buf(1000), 'bytes=-5000', CT);
    expect(big.status).toBe(206);
    expect(big.headers.get('Content-Range')).toBe('bytes 0-999/1000');
  });

  it('bytes=2000- em 1000 B: 416 com Content-Range bytes */1000', async () => {
    const r = sliceRange(buf(1000), 'bytes=2000-', CT);
    expect(r.status).toBe(416);
    expect(r.headers.get('Content-Range')).toBe('bytes */1000');
  });

  it('416 também para bytes=-0, início > fim e início exatamente no tamanho', () => {
    for (const h of ['bytes=-0', 'bytes=500-100', 'bytes=1000-', 'bytes=1000-1000']) {
      const r = sliceRange(buf(1000), h, CT);
      expect(r.status, h).toBe(416);
      expect(r.headers.get('Content-Range'), h).toBe('bytes */1000');
    }
  });

  it('fim além do tamanho é limitado a size-1', async () => {
    const r = sliceRange(buf(1000), 'bytes=990-5000', CT);
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Range')).toBe('bytes 990-999/1000');
    expect(r.headers.get('Content-Length')).toBe('10');
    expect(await body(r)).toEqual(bytes(1000).slice(990));
  });

  it('múltiplo exato do tamanho do pedaço: último byte incluído, sem sobra', async () => {
    const r = sliceRange(buf(1000), 'bytes=500-999', CT);
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Length')).toBe('500');
    expect(await body(r)).toEqual(bytes(1000).slice(500));
    const first = sliceRange(buf(1000), 'bytes=0-499', CT);
    expect(first.headers.get('Content-Range')).toBe('bytes 0-499/1000');
  });

  it('arquivo de 1 byte', async () => {
    const one = bytes(1);
    expect(sliceRange(buf(1), null, CT).status).toBe(200);
    const r = sliceRange(buf(1), 'bytes=0-0', CT);
    expect(r.status).toBe(206);
    expect(r.headers.get('Content-Range')).toBe('bytes 0-0/1');
    expect(await body(r)).toEqual(one);
    expect(sliceRange(buf(1), 'bytes=1-', CT).status).toBe(416);
    expect(sliceRange(buf(1), 'bytes=-1', CT).headers.get('Content-Range')).toBe('bytes 0-0/1');
  });

  it('multi-range e valor sem unidade bytes: como o servidor (multi-range = 200 inteiro; resto malformado = 416)', async () => {
    const multi = sliceRange(buf(1000), 'bytes=0-1,5-6', CT);
    expect(multi.status).toBe(200);
    expect(multi.headers.get('Content-Length')).toBe('1000');
    for (const h of ['items=0-5', 'bytes=abc', 'bytes=-', 'bytes=']) {
      const r = sliceRange(buf(1000), h, CT);
      expect(r.status, h).toBe(416);
      expect(r.headers.get('Content-Range'), h).toBe('bytes */1000');
    }
  });

  it('arquivo vazio: sem Range é 200 com 0 B', async () => {
    const r = sliceRange(buf(0), null, CT);
    expect(r.status).toBe(200);
    expect(r.headers.get('Content-Length')).toBe('0');
    expect(sliceRange(buf(0), 'bytes=0-', CT).status).toBe(416);
  });

  it('Blob e ArrayBuffer dão exatamente os mesmos bytes e cabeçalhos', async () => {
    const ab = buf(1000);
    const blob = new Blob([ab]);
    for (const h of [null, 'bytes=0-99', 'bytes=900-', 'bytes=-37', 'bytes=990-9999', 'bytes=2000-', 'bytes=0-1,3-4']) {
      const a = sliceRange(ab, h, CT);
      const b = sliceRange(blob, h, CT);
      expect(b.status, String(h)).toBe(a.status);
      expect(b.headers.get('Content-Length'), String(h)).toBe(a.headers.get('Content-Length'));
      expect(b.headers.get('Content-Range'), String(h)).toBe(a.headers.get('Content-Range'));
      expect(await body(b), String(h)).toEqual(await body(a));
    }
  });
});
