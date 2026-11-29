import { Writable } from 'node:stream';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FailureLimiter } from '../auth/rate-limit.js';
import { createTestApp } from '../test/helpers.js';
import { redactFeedUrl, scrubFeedText } from './token.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const snap = (r: Awaited<ReturnType<T['app']['inject']>>) => {
  const { date: _d, ...headers } = r.headers;
  return { status: r.statusCode, body: r.rawPayload.toString('hex'), headers };
};

describe('S1: nenhum caminho de log/resposta repete o token', () => {
  let t: T;
  let cookie: string;
  let token: string;
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  const logs = () => chunks.join('');

  beforeAll(async () => {
    t = await createTestApp({ logLevel: 'trace', feedRateLimitMax: 100_000 }, { logStream: stream });
    t.app.get('/feed/:token/boom', async () => {
      throw new Error('falha simulada');
    });
    t.app.get('/x/boom2', async () => {
      throw new Error(`falhou em /feed/${token}/feed.xml e //Feed/${token}`);
    });
    t.app.get('/x/boom3', async () => {
      throw Object.assign(new Error('externo'), {
        statusCode: 502,
        code: 'E_UP',
        detail: 'Key (token)=(linha-secreta) already exists.',
        cause: Object.assign(new Error(`causa em /feed/${token}/feed.xml`), { code: 'ECONNRESET' }),
      });
    });
  });
  afterAll(async () => {
    await t.app.close();
  });
  beforeEach(async () => {
    await t.reset();
    chunks.length = 0;
    cookie = await t.login();
    const res = await t.app.inject({ method: 'PUT', url: '/api/feed/settings', headers: { cookie }, payload: { enabled: true } });
    token = /\/feed\/([^/]+)\/feed\.xml$/.exec(res.json().urls.all)![1]!;
  });

  const variants = (tk: string) => [
    `//feed/${tk}/feed.xml`,
    `///feed/${tk}/feed.xml`,
    `/Feed/${tk}/feed.xml`,
    `/FEED/${tk}/audio/x`,
    `/feed/${tk}%2F..`,
    `/feed/${tk}%2f..%2f..`,
    `/feed/${tk}%zz`,
    `/%zz/feed/${tk}/feed.xml`,
    `/feed/${tk}/feed.xml/extra`,
    `/feed/${tk}/nada`,
    `/feed/${tk}`,
    `/feed/${tk}/capa/episode/${tk}`,
    `/x/feed/${tk}/feed.xml`,
  ];

  it('/api/%2e%2e/feed/<token>: o cliente HTTP (ou o nginx) normaliza; se chegar crua, também não vaza', async () => {
    for (const url of [`/api/%2e%2e/feed/${token}/feed.xml`, `/api/../feed/${token}/nada`, `/a/%2e%2e%2ffeed/${token}/x`, `/%66eed/${token}/feed.xml`]) {
      await t.app.inject({ method: 'GET', url });
    }
    expect(logs()).not.toContain(token);
  });

  it('GET fora do padrão: token fora dos logs (trace) e fora do corpo; 404/400 sem eco', async () => {
    for (const url of variants(token)) {
      const res = await t.app.inject({ method: 'GET', url });
      expect([400, 404], url).toContain(res.statusCode);
      expect(res.body, url).not.toContain(token);
      expect(res.body, url).not.toMatch(/Route|feed/i);
      expect(JSON.stringify(res.headers), url).not.toContain(token);
    }
    expect(logs().length).toBeGreaterThan(0);
    expect(logs()).not.toContain(token);
    expect(logs()).not.toContain(encodeURIComponent(token));
  });

  it('token ERRADO nas mesmas variantes também não vai para o log', async () => {
    const wrong = 'TOKEN-ERRADO-SEGREDO-0123456789-ABCDEFGHIJ';
    for (const url of variants(wrong)) await t.app.inject({ method: 'GET', url });
    expect(logs()).not.toContain(wrong);
  });

  it('métodos e corpos variados (json válido/malformado, text, multipart, vazio): 404 idêntico ao do token errado', async () => {
    const ref = snap(await t.app.inject({ method: 'GET', url: '/feed/zzz/feed.xml' }));
    expect(ref.status).toBe(404);
    const bodies: [string, string | undefined][] = [
      ['application/json', '{"a":1}'],
      ['application/json', '{malformado'],
      ['text/plain', 'oi'],
      ['multipart/form-data; boundary=x', '--x--'],
      ['application/x-www-form-urlencoded', 'a=1'],
      ['application/octet-stream', 'xx'],
      ['', undefined],
    ];
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const) {
      for (const base of [`/feed/${token}/feed.xml`, '/feed/zzz/feed.xml', `/feed/${token}/audio/x`, `/feed/${token}`]) {
        for (const [ct, body] of bodies) {
          const res = await t.app.inject({
            method,
            url: base,
            headers: ct ? { 'content-type': ct } : {},
            payload: body,
          });
          expect(snap(res), `${method} ${base} ${ct}`).toEqual(ref);
        }
      }
    }
    expect(logs()).not.toContain(token);
  });

  it('HEAD fora do padrão e com token certo não vaza', async () => {
    for (const url of variants(token)) await t.app.inject({ method: 'HEAD', url });
    expect(logs()).not.toContain(token);
  });

  it('erro 500 sob /feed: corpo genérico e log sem o token', async () => {
    const res = await t.app.inject({ method: 'GET', url: `/feed/${token}/boom` });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain(token);
    expect(logs()).toContain('falha simulada');
    expect(logs()).not.toContain(token);
  });

  it('erro com cause/statusCode/code: logados, com o token redigido e sem `detail`', async () => {
    await t.app.inject({ method: 'GET', url: '/x/boom3' });
    const entry = chunks.map((c) => JSON.parse(c) as Record<string, any>).find((l) => l.err?.cause);
    expect(entry?.err).toMatchObject({ code: 'E_UP', statusCode: 502, cause: { code: 'ECONNRESET' } });
    expect(logs()).not.toContain(token);
    expect(logs()).not.toContain('linha-secreta');
  });

  it('erro cuja mensagem contém a URL é redigido (msg e err)', async () => {
    await t.app.inject({ method: 'GET', url: '/x/boom2' });
    expect(logs()).toContain('falhou em');
    expect(logs()).not.toContain(token);
  });

  it('rotas normais continuam intactas: 404 de rota comum e erro do corpo do painel', async () => {
    const nf = await t.app.inject({ method: 'GET', url: '/api/nao-existe' });
    expect(nf.statusCode).toBe(404);
    expect(nf.json()).toEqual({ error: 'not_found' });
    const bad = await t.app.inject({ method: 'PUT', url: '/api/feed/settings', headers: { cookie, 'content-type': 'application/json' }, payload: '{x' });
    expect(bad.statusCode).toBe(400);
  });

  it('429 do limite não repete a URL', async () => {
    const t2 = await createTestApp({ logLevel: 'trace', feedRateLimitMax: 1 }, { logStream: stream });
    try {
      await t2.reset();
      chunks.length = 0;
      const tk = 'ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ';
      await t2.app.inject({ method: 'GET', url: `/feed/${tk}/feed.xml` });
      const res = await t2.app.inject({ method: 'GET', url: `/feed/${tk}/feed.xml` });
      expect(res.statusCode).toBe(429);
      expect(res.body).not.toContain(tk);
      expect(logs()).not.toContain(tk);
    } finally {
      await t2.app.close();
    }
  });
});

describe('redactFeedUrl / scrubFeedText (generoso)', () => {
  const T = 'AbC123_-tokenSECRETtokenSECRETtokenSECRET00';
  it('caixa, barras repetidas, ..%2e e codificados', () => {
    for (const u of [
      `//feed/${T}/feed.xml`,
      `/Feed/${T}/feed.xml`,
      `/FEED/${T}/audio/x`,
      `/feed/${T}%2F..`,
      `/api/%2e%2e/feed/${T}/feed.xml`,
      `/%66eed/${T}`,
      `/x/y/feed/${T}`,
      `/feed/curto/${T}?v=${T}`,
    ]) {
      expect(redactFeedUrl(u), u).not.toContain(T);
    }
  });
  it('preserva o resto e não toca rotas do painel', () => {
    expect(redactFeedUrl(`/feed/${T}/capa/episode/abc?v=12`)).toBe('/feed/***/capa/episode/abc?v=12');
    expect(redactFeedUrl('/api/feed/settings')).toBe('/api/feed/settings');
    expect(redactFeedUrl('/api/feed/regenerate')).toBe('/api/feed/regenerate');
  });
  it('scrubFeedText limpa mensagens de erro', () => {
    expect(scrubFeedText(`Route GET:/feed/${T}/feed.xml not found`)).not.toContain(T);
    expect(scrubFeedText(`Route GET://Feed/${T}/feed.xml not found`)).not.toContain(T);
    expect(scrubFeedText('erro comum sem nada')).toBe('erro comum sem nada');
  });
});

describe('S3: varredura do limitador', () => {
  it('expirados saem quando o mapa passa do limite; teto remove os mais antigos', () => {
    let now = 1_000_000;
    const lim = new FailureLimiter(5, 1000, () => now, 50);
    for (let i = 0; i < 40; i++) lim.recordFailure(`ip${i}`);
    expect(lim.size).toBe(40);
    now += 2000; // tudo expirou
    for (let i = 0; i < 20; i++) lim.recordFailure(`novo${i}`); // passa de 50 -> varre
    expect(lim.size).toBeLessThanOrEqual(20);
    // teto rígido: nada expira, mas o mapa nunca passa de 50
    for (let i = 0; i < 500; i++) lim.recordFailure(`ativo${i}`);
    expect(lim.size).toBeLessThanOrEqual(50);
    // o mais recente continua contabilizado; o mais antigo foi despejado
    expect(lim.isLimited('ativo499')).toBe(false);
    lim.recordFailure('ativo499');
    expect(lim.size).toBeLessThanOrEqual(50);
  });
  it('janela deslizante continua correta com relógio falso', () => {
    let now = 0;
    const lim = new FailureLimiter(2, 100, () => now);
    lim.recordFailure('a');
    lim.recordFailure('a');
    expect(lim.isLimited('a')).toBe(true);
    now = 101;
    expect(lim.isLimited('a')).toBe(false);
  });
});

describe('S5/S6: regenerate e settings exigem JSON', () => {
  let t: T;
  let cookie: string;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });
  beforeEach(async () => {
    await t.reset();
    cookie = await t.login();
  });
  const rows = async () => t.app.db.execute((await import('drizzle-orm')).sql`select token, enabled from feed_settings`);

  it('POST /regenerate: sem corpo, text/plain, form e multipart → 415 sem efeitos; {} JSON funciona', async () => {
    await t.app.inject({ method: 'PUT', url: '/api/feed/settings', headers: { cookie, 'content-type': 'application/json' }, payload: { enabled: true } });
    const before = JSON.stringify([...(await rows())]);
    const attempts: [string | undefined, string | undefined][] = [
      [undefined, undefined],
      ['text/plain', 'x'],
      ['text/plain', '{}'],
      ['application/x-www-form-urlencoded', 'a=1'],
      ['multipart/form-data; boundary=x', '--x--'],
    ];
    for (const [ct, body] of attempts) {
      const res = await t.app.inject({ method: 'POST', url: '/api/feed/regenerate', headers: { cookie, ...(ct ? { 'content-type': ct } : {}) }, payload: body });
      expect(res.statusCode, String(ct)).toBe(415);
    }
    // JSON mas não-objeto: 422
    for (const body of ['[]', '"x"', '1', 'null']) {
      const res = await t.app.inject({ method: 'POST', url: '/api/feed/regenerate', headers: { cookie, 'content-type': 'application/json' }, payload: body });
      expect([400, 422], body).toContain(res.statusCode);
    }
    expect(JSON.stringify([...(await rows())])).toBe(before);
    const ok = await t.app.inject({ method: 'POST', url: '/api/feed/regenerate', headers: { cookie, 'content-type': 'application/json' }, payload: {} });
    expect(ok.statusCode).toBe(200);
    expect(JSON.stringify([...(await rows())])).not.toBe(before);
  });

  it('401 continua vindo antes (sem cookie)', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/feed/regenerate', payload: {}, headers: { 'content-type': 'application/json' } });
    expect(res.statusCode).toBe(401);
  });

  it('PUT /settings com text/plain → 415 e nada muda', async () => {
    const res = await t.app.inject({ method: 'PUT', url: '/api/feed/settings', headers: { cookie, 'content-type': 'text/plain' }, payload: '{"enabled":true}' });
    expect(res.statusCode).toBe(415);
    expect((await t.app.inject({ method: 'GET', url: '/api/feed/settings', headers: { cookie } })).json().enabled).toBe(false);
  });
});
