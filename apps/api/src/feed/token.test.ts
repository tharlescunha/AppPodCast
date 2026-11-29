import { describe, expect, it } from 'vitest';
import { generateFeedToken, redactFeedUrl, tokensEqual } from './token.js';

describe('generateFeedToken', () => {
  it('32 bytes em base64url (43 caracteres) e diferente a cada chamada', () => {
    const a = generateFeedToken();
    const b = generateFeedToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(a).not.toBe(b);
  });
});

describe('tokensEqual', () => {
  const t = generateFeedToken();
  it('iguais casam', () => {
    expect(tokensEqual(t, t)).toBe(true);
    expect(tokensEqual(t, `${t}`)).toBe(true);
  });
  it('mesmo tamanho, conteúdo diferente: não casa', () => {
    const other = (t[0] === 'A' ? 'B' : 'A') + t.slice(1);
    expect(other).toHaveLength(t.length);
    expect(tokensEqual(t, other)).toBe(false);
  });
  it('tamanhos diferentes não lançam e não casam (prefixo, sufixo, longo)', () => {
    expect(tokensEqual(t, t.slice(0, 10))).toBe(false);
    expect(tokensEqual(t.slice(0, 10), t)).toBe(false);
    expect(tokensEqual(t, `${t}x`)).toBe(false);
    expect(tokensEqual(t, 'a'.repeat(100_000))).toBe(false);
  });
  it('vazio, nulo e indefinido nunca casam (nem entre si)', () => {
    expect(tokensEqual('', '')).toBe(false);
    expect(tokensEqual(t, '')).toBe(false);
    expect(tokensEqual('', t)).toBe(false);
    expect(tokensEqual(t, null)).toBe(false);
    expect(tokensEqual(undefined, t)).toBe(false);
    expect(tokensEqual(null, undefined)).toBe(false);
  });
});

describe('redactFeedUrl', () => {
  const T = 'AbC123_-tokenSECRETtokenSECRETtokenSECRET00';
  it('esconde o token em todas as rotas do feed e preserva o resto', () => {
    expect(redactFeedUrl(`/feed/${T}/feed.xml`)).toBe('/feed/***/feed.xml');
    expect(redactFeedUrl(`/feed/${T}/tema/abc.xml`)).toBe('/feed/***/tema/abc.xml');
    expect(redactFeedUrl(`/feed/${T}/audio/xyz.mp3`)).toBe('/feed/***/audio/xyz.mp3');
    expect(redactFeedUrl(`/feed/${T}/capa/episode/1?v=2`)).toBe('/feed/***/capa/episode/1?v=2');
    expect(redactFeedUrl(`/feed/${T}`)).toBe('/feed/***');
    expect(redactFeedUrl('/feed/')).toBe('/feed/');
    expect(redactFeedUrl('/feed/SEGREDO-CURTO')).toBe('/feed/***');
  });
  it('percent-encoding, barras duplas, URL absoluta e caixa não escapam', () => {
    expect(redactFeedUrl(`/%66eed/${T}/feed.xml`)).not.toContain(T);
    expect(redactFeedUrl(`/fee%64/${T}/feed.xml`)).not.toContain(T);
    expect(redactFeedUrl(`//feed/${T}/feed.xml`)).not.toContain(T);
    expect(redactFeedUrl(`http://host:80/feed/${T}/feed.xml`)).toBe('/feed/***/feed.xml');
    expect(redactFeedUrl(`/FEED/${T}/feed.xml`)).not.toContain(T);
    expect(redactFeedUrl(`/feed/${T.slice(0, 20)}%E0%A4%A/x`)).not.toContain('tokenSECRET');
  });
  it('URLs fora do feed passam intactas', () => {
    for (const u of ['/api/feed/settings', '/api/health', '/feedback/x', '/', '/admin/ajustes?x=1']) {
      expect(redactFeedUrl(u)).toBe(u);
    }
  });
});
