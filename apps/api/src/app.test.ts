import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { loadConfig, PLACEHOLDER_PREFIX } from './config.js';
import { createTestApp } from './test/helpers.js';

describe('loadConfig', () => {
  it('falha citando DATABASE_URL quando faltam variáveis', () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL/);
  });

  it('aplica defaults e converte porta', () => {
    const cfg = loadConfig({
      DATABASE_URL: 'postgres://x',
      SESSION_SECRET: 'segredo-com-pelo-menos-16',
      ADMIN_USERNAME: 'admin',
      ADMIN_PASSWORD: 'senha',
    });
    expect(cfg.port).toBe(3000);
    expect(cfg.mediaDir).toBe('./media');
    expect(cfg.ffmpegPath).toBe('ffmpeg');
    expect(cfg.ffprobePath).toBe('ffprobe');
  });
});

describe('loadConfig em produção', () => {
  const forte = {
    DATABASE_URL: 'postgres://x',
    NODE_ENV: 'production',
    SESSION_SECRET: 'a'.repeat(32),
    ADMIN_USERNAME: 'admin',
    ADMIN_PASSWORD: 'senha-bem-forte-123',
  };

  it('aceita valores fortes', () => {
    expect(loadConfig(forte).sessionSecret).toHaveLength(32);
  });
  it('recusa SESSION_SECRET de exemplo', () => {
    expect(() => loadConfig({ ...forte, SESSION_SECRET: 'Troque-por-um-segredo-longo-e-aleatorio-0123456789' })).toThrow(
      /SESSION_SECRET/,
    );
  });
  it('recusa SESSION_SECRET com 31 caracteres', () => {
    expect(() => loadConfig({ ...forte, SESSION_SECRET: 'a'.repeat(31) })).toThrow(/SESSION_SECRET/);
  });
  it('recusa ADMIN_PASSWORD de exemplo', () => {
    expect(() => loadConfig({ ...forte, ADMIN_PASSWORD: 'troque-esta-senha-longa' })).toThrow(/ADMIN_PASSWORD/);
  });
  it('recusa ADMIN_PASSWORD curta', () => {
    expect(() => loadConfig({ ...forte, ADMIN_PASSWORD: 'curta123' })).toThrow(/ADMIN_PASSWORD/);
  });
  it('fora de produção aceita valores de exemplo', () => {
    const cfg = loadConfig({
      ...forte,
      NODE_ENV: 'development',
      SESSION_SECRET: 'troque-por-um-segredo',
      ADMIN_PASSWORD: 'troque',
    });
    expect(cfg.adminPassword).toBe('troque');
  });
  it('os valores do .env.example usam o prefixo recusado', () => {
    const txt = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    for (const k of ['SESSION_SECRET', 'ADMIN_PASSWORD']) {
      const v = new RegExp('^' + k + '=(.*)$', 'm').exec(txt)?.[1]?.trim() ?? '';
      expect(v.toLowerCase().startsWith(PLACEHOLDER_PREFIX)).toBe(true);
    }
  });
});

describe('GET /api/health', () => {
  let app: FastifyInstance;
  let close: () => Promise<void>;
  beforeAll(async () => {
    const t = await createTestApp();
    app = t.app;
    close = () => app.close();
  });
  afterAll(async () => {
    await close();
  });

  it('responde 200 { status: ok, db: true }', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', db: true });
  });
});

describe('test helpers', () => {
  it('reset() trunca as tabelas e unaccent está habilitada', async () => {
    const t = await createTestApp();
    try {
      await t.reset();
      const { sql } = await import('drizzle-orm');
      const r = await t.app.db.execute(sql`select unaccent('ação') as v`);
      expect((r as unknown as Array<{ v: string }>)[0]?.v).toBe('acao');
      expect(await t.login()).toMatch(/^session=.+/);
    } finally {
      await t.app.close();
    }
  });
});

describe('índices', () => {
  it('cria os índices de episodes e sessions', async () => {
    const t = await createTestApp();
    try {
      const { sql } = await import('drizzle-orm');
      const r = (await t.app.db.execute(
        sql`select indexname from pg_indexes where schemaname = 'public'`,
      )) as unknown as Array<{ indexname: string }>;
      const names = r.map((x) => x.indexname);
      expect(names).toEqual(
        expect.arrayContaining([
          'episodes_topic_order_idx',
          'episodes_created_at_idx',
          'sessions_expires_at_idx',
        ]),
      );
    } finally {
      await t.app.close();
    }
  });
});
