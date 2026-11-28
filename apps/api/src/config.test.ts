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
