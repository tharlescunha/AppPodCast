import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { loadConfig } from './config.js';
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
      await expect(t.login()).rejects.toThrow(/Task 3/);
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
