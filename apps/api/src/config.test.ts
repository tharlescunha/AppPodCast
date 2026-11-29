import { describe, expect, it } from 'vitest';
import { loadConfig, resolveDatabaseUrl } from './config.js';

const base = {
  SESSION_SECRET: 'segredo-com-pelo-menos-16',
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: 'senha',
};

describe('TRUST_PROXY', () => {
  const cfg = (v: string) => loadConfig({ ...base, DATABASE_URL: 'postgres://x', TRUST_PROXY: v });
  it('aceita true, false, vazio e inteiros positivos (inclusive 10)', () => {
    expect(cfg('true').trustProxy).toBe(true);
    expect(cfg('false').trustProxy).toBe(false);
    expect(cfg('').trustProxy).toBe(false);
    expect(cfg('1').trustProxy).toBe(1);
    expect(cfg('10').trustProxy).toBe(10);
    expect(cfg('25').trustProxy).toBe(25);
  });
  it('recusa 0, negativos e lixo', () => {
    for (const v of ['0', '-1', '1.5', 'abc', '01']) expect(() => cfg(v)).toThrow(/TRUST_PROXY/);
  });
});

describe('URL do banco', () => {
  const PASSWORD = 'a/b+c=d@e:f%g#h?i j';

  it('monta a URL das partes POSTGRES_* e a senha com caracteres especiais volta igual', () => {
    const cfg = loadConfig({ ...base, POSTGRES_PASSWORD: PASSWORD });
    const u = new URL(cfg.databaseUrl);
    expect(u.protocol).toBe('postgres:');
    expect(u.hostname).toBe('postgres');
    expect(u.port).toBe('5432');
    expect(u.pathname).toBe('/podcast');
    expect(u.username).toBe('podcast');
    expect(decodeURIComponent(u.password)).toBe(PASSWORD);
  });

  it('usa host/porta/usuário/banco informados', () => {
    const cfg = loadConfig({
      ...base,
      POSTGRES_PASSWORD: 'x',
      POSTGRES_HOST: 'db.interno',
      POSTGRES_PORT: '6543',
      POSTGRES_USER: 'meu usuario',
      POSTGRES_DB: 'meu/banco',
    });
    const u = new URL(cfg.databaseUrl);
    expect(u.hostname).toBe('db.interno');
    expect(u.port).toBe('6543');
    expect(decodeURIComponent(u.username)).toBe('meu usuario');
    expect(decodeURIComponent(u.pathname.slice(1))).toBe('meu/banco');
  });

  it('senha em hex (openssl rand -hex 24) passa sem alteração', () => {
    const hex = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56';
    expect(loadConfig({ ...base, POSTGRES_PASSWORD: hex }).databaseUrl).toBe(
      `postgres://podcast:${hex}@postgres:5432/podcast`,
    );
  });

  it('DATABASE_URL pronta e válida continua valendo (dev/teste) e tem prioridade', () => {
    const url = 'postgres://podcast:podcast@127.0.0.1:55433/podcast';
    expect(loadConfig({ ...base, DATABASE_URL: url, POSTGRES_PASSWORD: 'outra' }).databaseUrl).toBe(url);
  });

  it('DATABASE_URL inválida (senha crua com "/") falha com mensagem em pt-BR sobre caracteres especiais', () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: 'postgres://podcast:ab/cd@postgres:5432/podcast' })).toThrow(
      /DATABASE_URL: não é uma URL válida.*caracteres especiais.*POSTGRES_PASSWORD/s,
    );
  });

  it('DATABASE_URL com % cru (escape inválido) também é recusada', () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: 'postgres://podcast:100%@h:5432/d' })).toThrow(
      /DATABASE_URL: não é uma URL válida/,
    );
  });

  it('DATABASE_URL de outro esquema é recusada', () => {
    expect(() => loadConfig({ ...base, DATABASE_URL: 'http://x' })).toThrow(/postgres/);
  });

  it('sem DATABASE_URL e sem POSTGRES_PASSWORD: erro citando os dois', () => {
    expect(() => loadConfig({ ...base })).toThrow(/DATABASE_URL.*POSTGRES_PASSWORD/s);
    expect(() => resolveDatabaseUrl({ POSTGRES_USER: 'p', POSTGRES_HOST: 'h', POSTGRES_PORT: 1, POSTGRES_DB: 'd' })).toThrow();
  });
});

describe('PUBLIC_BASE_URL', () => {
  const cfg = (v: string | undefined, extra: Record<string, string> = {}) =>
    loadConfig({ ...base, DATABASE_URL: 'postgres://x', ...(v === undefined ? {} : { PUBLIC_BASE_URL: v }), ...extra });

  it('ausente ou vazio: undefined (deduz de Host/X-Forwarded-Proto)', () => {
    expect(cfg(undefined).publicBaseUrl).toBeUndefined();
    expect(cfg('').publicBaseUrl).toBeUndefined();
    expect(cfg('   ').publicBaseUrl).toBeUndefined();
  });
  it('normaliza: sem barra final, minúsculas, porta padrão removida', () => {
    expect(cfg('https://podcast.seudominio.com').publicBaseUrl).toBe('https://podcast.seudominio.com');
    expect(cfg('https://podcast.seudominio.com/').publicBaseUrl).toBe('https://podcast.seudominio.com');
    expect(cfg(' HTTP://Localhost:8080/ ').publicBaseUrl).toBe('http://localhost:8080');
    expect(cfg('https://x.com:443').publicBaseUrl).toBe('https://x.com');
  });
  it('recusa esquema errado, caminho, query, fragmento, credenciais e lixo', () => {
    for (const v of [
      'ftp://x.com',
      'podcast.seudominio.com',
      'https://x.com/podcast',
      'https://x.com/podcast/',
      'https://x.com?a=1',
      'https://x.com/?',
      'https://x.com#a',
      'https://user:pw@x.com',
      'https://',
      'javascript:alert(1)',
    ]) {
      expect(() => cfg(v), v).toThrow(/PUBLIC_BASE_URL/);
    }
  });
  it('limites do feed: padrões e override', () => {
    expect(cfg(undefined).feedRateLimitMax).toBe(30);
    expect(cfg(undefined).feedRateLimitWindowMs).toBe(600_000);
    const c = cfg(undefined, { FEED_RATE_LIMIT_MAX: '5', FEED_RATE_LIMIT_WINDOW_MS: '1000' });
    expect([c.feedRateLimitMax, c.feedRateLimitWindowMs]).toEqual([5, 1000]);
    expect(() => cfg(undefined, { FEED_RATE_LIMIT_MAX: '0' })).toThrow(/FEED_RATE_LIMIT_MAX/);
  });

  it('variável vazia (docker-compose repassa ${VAR:-}) vale o padrão, não 0', () => {
    for (const v of ['', '  ']) {
      const c = cfg(undefined, { FEED_RATE_LIMIT_MAX: v, FEED_RATE_LIMIT_WINDOW_MS: v });
      expect([c.feedRateLimitMax, c.feedRateLimitWindowMs]).toEqual([30, 600_000]);
    }
  });
});

describe('TTS_URL / TTS_TIMEOUT_MS', () => {
  const cfg = (env: Record<string, string>) => loadConfig({ ...base, DATABASE_URL: 'postgres://x', ...env });
  it('vazio ou ausente desliga o recurso; timeout padrão de 120 s', () => {
    expect(cfg({}).ttsUrl).toBeUndefined();
    expect(cfg({ TTS_URL: '' }).ttsUrl).toBeUndefined();
    expect(cfg({ TTS_URL: '  ' }).ttsUrl).toBeUndefined();
    expect(cfg({}).ttsTimeoutMs).toBe(120000);
  });
  it('normaliza a origem (sem barra final) e lê o timeout', () => {
    expect(cfg({ TTS_URL: 'http://tts:5002/' }).ttsUrl).toBe('http://tts:5002');
    expect(cfg({ TTS_URL: ' http://127.0.0.1:5002 ', TTS_TIMEOUT_MS: '5000' })).toMatchObject({
      ttsUrl: 'http://127.0.0.1:5002',
      ttsTimeoutMs: 5000,
    });
  });
  it('recusa URL inválida, esquema errado, caminho, credenciais e timeout inválido', () => {
    for (const v of ['tts:5002', 'ftp://tts', 'http://tts:5002/x', 'http://u:p@tts:5002', 'http://tts?x=1']) {
      expect(() => cfg({ TTS_URL: v }), v).toThrow(/TTS_URL/);
    }
    for (const v of ['0', '-5', 'abc', '999']) expect(() => cfg({ TTS_TIMEOUT_MS: v }), v).toThrow(/TTS_TIMEOUT_MS/);
  });
});
