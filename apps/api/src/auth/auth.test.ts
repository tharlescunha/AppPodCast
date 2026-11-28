import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '../test/helpers.js';
import { sessions, users } from '../db/schema.js';
import { hashPassword, verifyPassword } from './password.js';
import { seedAdmin } from './seed.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const creds = { username: 'admin', password: 'senha-de-teste' };

function post(app: FastifyInstance, body: unknown, headers: Record<string, string> = {}) {
  return app.inject({ method: 'POST', url: '/api/auth/login', payload: body as object, headers });
}

describe('password', () => {
  it('gera hash argon2id e verifica', async () => {
    const h = await hashPassword('abc');
    expect(h.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(h, 'abc')).toBe(true);
    expect(await verifyPassword(h, 'abd')).toBe(false);
    expect(await verifyPassword('lixo', 'abc')).toBe(false);
  });
});

describe('auth', () => {
  let t: T;
  beforeAll(async () => {
    t = await createTestApp();
    t.app.get('/api/protegida', { preHandler: t.app.requireAuth }, async () => ({ ok: true }));
  });
  afterAll(async () => {
    await t.app.close();
  });
  beforeEach(async () => {
    await t.reset();
    await seedAdmin(t.app.db, t.app.config);
  });

  it('login correto → 200 com cookie HttpOnly e hash no banco', async () => {
    const res = await post(t.app, creds);
    expect(res.statusCode).toBe(200);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/^session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Max-Age=7776000/i);
    expect(cookie).not.toMatch(/Secure/i);
    const token = /^session=([^;]+)/.exec(cookie)![1]!;
    const rows = await t.app.db.select().from(sessions);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).not.toBe(token);
    expect(rows[0]!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 89 * 86400_000);
  });

  it('senha errada → 401; corpo inválido → 400', async () => {
    const res = await post(t.app, { username: 'admin', password: 'errada' });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: 'invalid_credentials' });
    expect((await post(t.app, { username: 'admin' })).statusCode).toBe(400);
  });

  it('/me sem cookie → 401, com cookie → 200', async () => {
    const sem = await t.app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(sem.statusCode).toBe(401);
    expect(sem.json()).toEqual({ error: 'unauthorized' });
    const cookie = await t.login();
    const com = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(com.statusCode).toBe(200);
    expect(com.json()).toEqual({ username: 'admin' });
  });

  it('requireAuth protege rotas de outros módulos', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/protegida' })).statusCode).toBe(401);
    const cookie = await t.login();
    const res = await t.app.inject({ method: 'GET', url: '/api/protegida', headers: { cookie } });
    expect(res.statusCode).toBe(200);
  });

  it('Secure só com x-forwarded-proto: https', async () => {
    const res = await post(t.app, creds, { 'x-forwarded-proto': 'https' });
    expect(String(res.headers['set-cookie'])).toMatch(/Secure/i);
  });

  it('logout invalida o cookie antigo', async () => {
    const cookie = await t.login();
    const out = await t.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(out.statusCode).toBe(200);
    expect(String(out.headers['set-cookie'])).toMatch(/Max-Age=0/i);
    const me = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('sessão expirada → 401', async () => {
    const cookie = await t.login();
    await t.app.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
    const me = await t.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.statusCode).toBe(401);
  });

  describe('renovação deslizante da sessão', () => {
    const DAY = 86_400_000;
    const me = (cookie: string) => t.app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });

    it('com menos de 30 dias restantes: estende para ~90 dias e reenvia o cookie com o novo Max-Age', async () => {
      const cookie = await t.login();
      await t.app.db.update(sessions).set({ expiresAt: new Date(Date.now() + 10 * DAY) });
      const res = await me(cookie);
      expect(res.statusCode).toBe(200);
      const set = String(res.headers['set-cookie']);
      expect(set).toMatch(/^session=/);
      expect(set).toMatch(/Max-Age=7776000/);
      expect(set).toMatch(/HttpOnly/i);
      expect(set).toMatch(/SameSite=Lax/i);
      const [row] = await t.app.db.select().from(sessions);
      expect(row!.expiresAt.getTime()).toBeGreaterThan(Date.now() + 89 * DAY);
    });

    it('com bastante prazo restante: não mexe na linha nem reenvia o cookie', async () => {
      const cookie = await t.login();
      const before = (await t.app.db.select().from(sessions))[0]!.expiresAt.getTime();
      const res = await me(cookie);
      expect(res.statusCode).toBe(200);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect((await t.app.db.select().from(sessions))[0]!.expiresAt.getTime()).toBe(before);
    });

    it('depois de renovar, a requisição seguinte não grava de novo', async () => {
      const cookie = await t.login();
      await t.app.db.update(sessions).set({ expiresAt: new Date(Date.now() + 5 * DAY) });
      await me(cookie);
      const once = (await t.app.db.select().from(sessions))[0]!.expiresAt.getTime();
      const res = await me(cookie);
      expect(res.headers['set-cookie']).toBeUndefined();
      expect((await t.app.db.select().from(sessions))[0]!.expiresAt.getTime()).toBe(once);
    });

    it('sessão já expirada continua rejeitada (não é ressuscitada)', async () => {
      const cookie = await t.login();
      await t.app.db.update(sessions).set({ expiresAt: new Date(Date.now() - 1000) });
      const res = await me(cookie);
      expect(res.statusCode).toBe(401);
      const [row] = await t.app.db.select().from(sessions);
      expect(row!.expiresAt.getTime()).toBeLessThan(Date.now());
    });
  });

  it('logins bem-sucedidos nunca consomem o limite', async () => {
    for (let i = 0; i < 10; i++) await t.login();
    expect((await post(t.app, creds)).statusCode).toBe(200);
  });

  it('seedAdmin duas vezes deixa 1 usuário e não altera a senha', async () => {
    await seedAdmin(t.app.db, t.app.config);
    await seedAdmin(t.app.db, { ...t.app.config, adminPassword: 'outra' });
    const rows = await t.app.db.select().from(users).where(eq(users.username, 'admin'));
    expect(rows).toHaveLength(1);
    expect(await verifyPassword(rows[0]!.passwordHash, creds.password)).toBe(true);
  });
});

describe('rate limit do login', () => {
  let t: T;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('6ª tentativa errada em 1 minuto → 429', async () => {
    await t.reset();
    await seedAdmin(t.app.db, t.app.config);
    const bad = { username: 'admin', password: 'errada' };
    for (let i = 0; i < 5; i++) expect((await post(t.app, bad)).statusCode).toBe(401);
    const sexta = await post(t.app, bad);
    expect(sexta.statusCode).toBe(429);
    expect(sexta.json()).toEqual({ error: 'too_many_attempts' });
    // mesmo com a senha certa, segue bloqueado enquanto a janela não passa
    expect((await post(t.app, creds)).statusCode).toBe(429);
  });
});

describe('rate limit: proxy, concorrência e enumeração', () => {
  const bad = { username: 'admin', password: 'errada' };

  it('com trustProxy usa x-forwarded-for; IP B não é afetado', async () => {
    const t = await createTestApp({ trustProxy: true });
    try {
      await t.reset();
      await seedAdmin(t.app.db, t.app.config);
      const a = { 'x-forwarded-for': '203.0.113.1' };
      const b = { 'x-forwarded-for': '203.0.113.2' };
      for (let i = 0; i < 5; i++) expect((await post(t.app, bad, a)).statusCode).toBe(401);
      expect((await post(t.app, bad, a)).statusCode).toBe(429);
      expect((await post(t.app, bad, b)).statusCode).toBe(401);
    } finally {
      await t.app.close();
    }
  });

  it('sem trustProxy o x-forwarded-for é ignorado', async () => {
    const t = await createTestApp({ trustProxy: false });
    try {
      await t.reset();
      await seedAdmin(t.app.db, t.app.config);
      for (let i = 0; i < 5; i++) {
        const r = await post(t.app, bad, { 'x-forwarded-for': `203.0.113.${i + 10}` });
        expect(r.statusCode).toBe(401);
      }
      expect((await post(t.app, bad, { 'x-forwarded-for': '203.0.113.99' })).statusCode).toBe(429);
    } finally {
      await t.app.close();
    }
  });

  it('20 tentativas erradas concorrentes: 5×401 e 15×429', async () => {
    const t = await createTestApp();
    try {
      await t.reset();
      await seedAdmin(t.app.db, t.app.config);
      const res = await Promise.all(Array.from({ length: 20 }, () => post(t.app, bad)));
      const codes = res.map((r) => r.statusCode);
      expect(codes.filter((c) => c === 401)).toHaveLength(5);
      expect(codes.filter((c) => c === 429)).toHaveLength(15);
    } finally {
      await t.app.close();
    }
  });

  it('usuário inexistente e senha errada dão a mesma resposta', async () => {
    const t = await createTestApp();
    try {
      await t.reset();
      await seedAdmin(t.app.db, t.app.config);
      const x = await post(t.app, { username: 'fantasma', password: 'errada' });
      const y = await post(t.app, bad);
      expect(x.statusCode).toBe(401);
      expect(y.statusCode).toBe(401);
      expect(x.body).toBe(y.body);
    } finally {
      await t.app.close();
    }
  });
});
