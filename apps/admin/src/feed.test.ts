import { describe, expect, it, vi } from 'vitest';
import { baseUrlHint, buildFeedRows, copyText, FEED_WARNING } from './feed';

describe('buildFeedRows', () => {
  it('desligado (sem URLs): nenhuma linha', () => {
    expect(buildFeedRows({})).toEqual([]);
  });
  it('geral primeiro, depois um por tema na ordem recebida', () => {
    const rows = buildFeedRows({
      urls: {
        all: 'https://x.test/feed/T/feed.xml',
        topics: [
          { id: 'a', name: 'Curso A', url: 'https://x.test/feed/T/tema/a.xml' },
          { id: 'b', name: 'Curso B', url: 'https://x.test/feed/T/tema/b.xml' },
        ],
      },
    });
    expect(rows.map((r) => [r.key, r.label, r.url])).toEqual([
      ['all', 'Todos os episódios publicados', 'https://x.test/feed/T/feed.xml'],
      ['a', 'Curso A', 'https://x.test/feed/T/tema/a.xml'],
      ['b', 'Curso B', 'https://x.test/feed/T/tema/b.xml'],
    ]);
  });
  it('sem temas: só o geral', () => {
    expect(buildFeedRows({ urls: { all: 'u', topics: [] } })).toHaveLength(1);
  });
});

describe('baseUrlHint', () => {
  it('configurada: tom ok e mostra a base', () => {
    const h = baseUrlHint({ baseUrl: 'https://podcast.seudominio.com', baseUrlConfigured: true });
    expect(h.tone).toBe('ok');
    expect(h.text).toContain('https://podcast.seudominio.com');
  });
  it('deduzida: aviso com PUBLIC_BASE_URL', () => {
    const h = baseUrlHint({ baseUrl: 'https://podcast.exemplo.com', baseUrlConfigured: false });
    expect(h.tone).toBe('warn');
    expect(h.text).toContain('PUBLIC_BASE_URL');
    expect(h.text).not.toContain('endereço local');
  });
  it('deduzida e local: avisa que não funciona fora da rede', () => {
    for (const base of ['http://localhost:8080', 'http://127.0.0.1', 'http://app.localhost']) {
      expect(baseUrlHint({ baseUrl: base, baseUrlConfigured: false }).text).toContain('endereço local');
    }
  });
});

describe('copyText', () => {
  it('usa a área de transferência moderna', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const execCopy = vi.fn();
    expect(await copyText('abc', { writeText, execCopy })).toBe('ok');
    expect(writeText).toHaveBeenCalledWith('abc');
    expect(execCopy).not.toHaveBeenCalled();
  });
  it('cai para execCommand quando a API não existe (HTTP na LAN)', async () => {
    const execCopy = vi.fn().mockReturnValue(true);
    expect(await copyText('abc', { execCopy })).toBe('ok');
    expect(execCopy).toHaveBeenCalledWith('abc');
  });
  it('cai para execCommand quando writeText é recusado', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    const execCopy = vi.fn().mockReturnValue(true);
    expect(await copyText('abc', { writeText, execCopy })).toBe('ok');
  });
  it('falha quando nada funciona (a tela pede cópia manual), sem lançar', async () => {
    expect(await copyText('abc', {})).toBe('failed');
    expect(await copyText('abc', { execCopy: () => false })).toBe('failed');
    expect(
      await copyText('abc', {
        writeText: () => Promise.reject(new Error('x')),
        execCopy: () => {
          throw new Error('y');
        },
      }),
    ).toBe('failed');
  });
});

describe('texto de aviso', () => {
  it('diz com clareza que o endereço dá acesso e para não compartilhar', () => {
    expect(FEED_WARNING).toContain('Quem tiver este endereço pode ouvir os episódios publicados');
    expect(FEED_WARNING).toContain('não compartilhe');
  });
});
