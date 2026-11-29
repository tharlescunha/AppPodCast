import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestApp, insertEpisode } from './test/helpers.js';
import { episodes } from './db/schema.js';

type T = Awaited<ReturnType<typeof createTestApp>>;
let t: T;
let cookie: string;
let epId: string;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.app.close();
});
beforeEach(async () => {
  await t.reset();
  cookie = await t.login();
  epId = (await insertEpisode(t.app.db, { title: 'Alvo', state: 'draft' })).id;
});

const send = (method: string, url: string, site: string | undefined, extra: Record<string, unknown> = {}) =>
  t.app.inject({
    method: method as 'POST',
    url,
    headers: { cookie, ...(site === undefined ? {} : { 'sec-fetch-site': site }) },
    ...extra,
  });

const MUTATIONS: Array<[string, () => string, Record<string, unknown>?]> = [
  ['POST', () => '/api/auth/logout'],
  ['POST', () => `/api/progress/${epId}/reset`],
  ['POST', () => `/api/episodes/${epId}/retry`],
  ['POST', () => `/api/uploads/${epId}/complete`],
  ['PUT', () => `/api/progress/${epId}`, { payload: { positionSeconds: 1, clientUpdatedAt: 1 } }],
  ['PATCH', () => `/api/episodes/${epId}`, { payload: { title: 'Hackeado' } }],
  ['DELETE', () => `/api/episodes/${epId}`],
];

describe('guard Sec-Fetch-Site nas mutações de /api/', () => {
  for (const site of ['cross-site', 'same-site', 'same-origin-typo', 'SAME-ORIGIN', '', 'same-origin, cross-site']) {
    it(`"${site}" → 403 { error: 'forbidden' } sem efeitos, em todo método de mutação`, async () => {
      for (const [method, url, extra] of MUTATIONS) {
        const res = await send(method, url(), site, extra);
        expect(res.statusCode, `${method} ${url()}`).toBe(403);
        expect(res.json()).toEqual({ error: 'forbidden' });
      }
      // nada aconteceu: sessão viva, episódio intacto
      const me = await t.app.inject({ method: 'GET', url: '/api/episodes', headers: { cookie } });
      expect(me.statusCode).toBe(200);
      const [row] = await t.app.db.select().from(episodes).where(eq(episodes.id, epId));
      expect(row?.title).toBe('Alvo');
    });
  }

  it('roda antes da autenticação e antes do parser do corpo', async () => {
    const semCookie = await t.app.inject({
      method: 'POST',
      url: '/api/topics',
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(semCookie.statusCode).toBe(403);
    const corpoRuim = await t.app.inject({
      method: 'POST',
      url: '/api/topics',
      headers: { cookie, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' },
      payload: '{malformado',
    });
    expect(corpoRuim.statusCode).toBe(403);
    // rota inexistente sob /api/ também é recusada (nada vaza sobre ela)
    expect((await send('POST', '/api/nao-existe', 'cross-site')).statusCode).toBe(403);
  });

  it('same-origin e none passam (bodyless inclusive)', async () => {
    for (const site of ['same-origin', 'none']) {
      const res = await send('POST', `/api/progress/${epId}/reset`, site);
      expect(res.statusCode, site).not.toBe(403);
      expect([200, 204], site).toContain(res.statusCode);
    }
    const patch = await send('PATCH', `/api/episodes/${epId}`, 'same-origin', { payload: { title: 'Novo' } });
    expect(patch.statusCode).toBe(200);
    const fav = await send('PATCH', `/api/episodes/${epId}`, 'same-origin', { payload: { favorite: true } });
    expect(fav.statusCode).toBe(200);
    expect(fav.json().favorite).toBe(true);
    const favCross = await send('PATCH', `/api/episodes/${epId}`, 'cross-site', { payload: { favorite: false } });
    expect(favCross.statusCode).toBe(403);
    const out = await send('POST', '/api/auth/logout', 'same-origin');
    expect(out.statusCode).not.toBe(403);
  });

  it('sem o cabeçalho (curl, scripts, testes) passa como antes', async () => {
    const res = await send('PATCH', `/api/episodes/${epId}`, undefined, { payload: { title: 'Pelo curl' } });
    expect(res.statusCode).toBe(200);
    expect(res.json().title).toBe('Pelo curl');
  });

  it('GET com cross-site continua passando (leitura não é bloqueada)', async () => {
    const res = await send('GET', '/api/episodes', 'cross-site');
    expect(res.statusCode).toBe(200);
    const health = await send('GET', '/api/health', 'cross-site');
    expect(health.statusCode).toBe(200);
  });

  it('não depende do caminho: variações de /api (escape, barras, ponto, caixa) nunca chegam a um handler com cross-site', async () => {
    for (const url of ['/%61pi/auth/logout', '//api/auth/logout', '/api/./auth/logout', '/API/auth/logout', '/api/%2e/auth/logout', '/nao-api/x']) {
      const res = await send('POST', url, 'cross-site');
      expect([403, 404], url).toContain(res.statusCode);
      expect(res.statusCode, url).not.toBe(200);
      expect(res.statusCode, url).not.toBe(204);
    }
    // o escape decodificado chega ao handler real; cross-site é barrado (403), same-origin/none/ausente passam
    expect((await send('POST', '/%61pi/auth/logout', 'cross-site')).statusCode).toBe(403);
    for (const site of ['same-origin', 'none', undefined]) {
      const c = await t.login();
      const res = await t.app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { cookie: c, ...(site ? { 'sec-fetch-site': site } : {}) },
      });
      expect(res.statusCode, String(site)).not.toBe(403);
    }
    // POST fora de /api com cross-site: 403 (o guard roda antes do roteador; sem o cabeçalho seria 404)
    expect((await send('POST', '/qualquer', 'cross-site')).statusCode).toBe(403);
    expect((await send('POST', '/qualquer', undefined)).statusCode).toBe(404);
  });

  it('fora de /api/ (feed) o guard não interfere: o feed mantém o próprio 404 uniforme', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/feed/abc/feed.xml', headers: { 'sec-fetch-site': 'cross-site' } });
    expect(res.statusCode).toBe(404);
  });
});
