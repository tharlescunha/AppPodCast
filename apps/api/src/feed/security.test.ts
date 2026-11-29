import { Writable } from 'node:stream';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { episodes, topics } from '../db/schema.js';
import { createTestApp, insertEpisode } from '../test/helpers.js';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { makeCoverPath, saveCover } from '../covers/images.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

async function enable(t: T, cookie: string): Promise<string> {
  const res = await t.app.inject({ method: 'PUT', url: '/api/feed/settings', headers: { cookie }, payload: { enabled: true } });
  return /\/feed\/([^/]+)\/feed\.xml$/.exec(res.json().urls.all)![1]!;
}

describe('limite de tentativas (só falhas)', () => {
  let t: T;
  let cookie: string;
  let token: string;
  const get = (url: string, ip = '10.0.0.1', headers: Record<string, string> = {}) =>
    t.app.inject({ method: 'GET', url, remoteAddress: ip, headers });

  beforeAll(async () => {
    t = await createTestApp({ feedRateLimitMax: 3, feedRateLimitWindowMs: 500 });
  });
  afterAll(async () => {
    await t.app.close();
  });
  beforeEach(async () => {
    await t.reset();
    cookie = await t.login();
    token = await enable(t, cookie);
    // zera o orçamento de IPs usados por testes anteriores
    await new Promise((r) => setTimeout(r, 520));
  });

  it('após N falhas o IP recebe 429 (com Retry-After), inclusive com o token certo', async () => {
    for (let i = 0; i < 3; i++) expect((await get('/feed/errado/feed.xml')).statusCode).toBe(404);
    const blocked = await get('/feed/errado/feed.xml');
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toEqual({ error: 'too_many_attempts' });
    expect(blocked.headers['retry-after']).toBe('1');
    expect(blocked.headers['cache-control']).toBe('private, no-store');
    // bloqueado é bloqueado: nem o token certo passa enquanto a janela não esvazia
    expect((await get(`/feed/${token}/feed.xml`)).statusCode).toBe(429);
  });

  it('sucessos nunca consomem orçamento', async () => {
    await insertEpisode(t.app.db, { title: 'x' }, { mediaDir: t.app.config.mediaDir, withAudio: true });
    for (let i = 0; i < 25; i++) expect((await get(`/feed/${token}/feed.xml`)).statusCode).toBe(200);
    // continua com as 3 falhas inteiras
    for (let i = 0; i < 3; i++) expect((await get('/feed/errado/feed.xml')).statusCode).toBe(404);
    expect((await get('/feed/errado/feed.xml')).statusCode).toBe(429);
  });

  it('falhas em qualquer rota pública contam para o mesmo orçamento', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect((await get(`/feed/x/audio/${id}`)).statusCode).toBe(404);
    expect((await get(`/feed/x/capa/topic/${id}`)).statusCode).toBe(404);
    expect((await get(`/feed/x/tema/${id}.xml`)).statusCode).toBe(404);
    expect((await get('/feed/x/feed.xml')).statusCode).toBe(429);
  });

  it('é por IP: outro IP não é afetado', async () => {
    for (let i = 0; i < 4; i++) await get('/feed/errado/feed.xml', '10.0.0.2');
    expect((await get('/feed/errado/feed.xml', '10.0.0.2')).statusCode).toBe(429);
    expect((await get(`/feed/${token}/feed.xml`, '10.0.0.3')).statusCode).toBe(200);
  });

  it('a janela esvazia e o IP volta a ser atendido', async () => {
    for (let i = 0; i < 3; i++) await get('/feed/errado/feed.xml', '10.0.0.4');
    expect((await get(`/feed/${token}/feed.xml`, '10.0.0.4')).statusCode).toBe(429);
    await new Promise((r) => setTimeout(r, 560));
    expect((await get(`/feed/${token}/feed.xml`, '10.0.0.4')).statusCode).toBe(200);
  });

  it('TRUST_PROXY=false: X-Forwarded-For é ignorado (não dá para fugir do limite trocando o cabeçalho)', async () => {
    for (let i = 0; i < 3; i++) await get('/feed/errado/feed.xml', '10.0.0.5', { 'x-forwarded-for': `1.1.1.${i}` });
    expect((await get('/feed/errado/feed.xml', '10.0.0.5', { 'x-forwarded-for': '9.9.9.9' })).statusCode).toBe(429);
  });

  it('o limite do feed não afeta o login nem as rotas do painel', async () => {
    for (let i = 0; i < 4; i++) await get('/feed/errado/feed.xml', '10.0.0.6');
    const res = await t.app.inject({ method: 'GET', url: '/api/feed/settings', remoteAddress: '10.0.0.6', headers: { cookie } });
    expect(res.statusCode).toBe(200);
  });
});

describe('limite de tentativas com TRUST_PROXY=true', () => {
  let t: T;
  beforeAll(async () => {
    t = await createTestApp({ feedRateLimitMax: 2, feedRateLimitWindowMs: 60_000, trustProxy: true });
  });
  afterAll(async () => {
    await t.app.close();
  });
  it('a chave é o IP de X-Forwarded-For (o gateway o sobrescreve)', async () => {
    await t.reset();
    const get = (xff: string) =>
      t.app.inject({ method: 'GET', url: '/feed/errado/feed.xml', remoteAddress: '172.18.0.9', headers: { 'x-forwarded-for': xff } });
    expect((await get('203.0.113.1')).statusCode).toBe(404);
    expect((await get('203.0.113.1')).statusCode).toBe(404);
    expect((await get('203.0.113.1')).statusCode).toBe(429);
    expect((await get('203.0.113.2')).statusCode).toBe(404); // outro cliente atrás do mesmo proxy
  });
});

describe('o token nunca aparece nos logs', () => {
  let t: T;
  let cookie: string;
  const chunks: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      chunks.push(chunk.toString());
      cb();
    },
  });
  const logs = () => chunks.join('');

  beforeAll(async () => {
    t = await createTestApp({ logLevel: 'trace', feedRateLimitMax: 2, feedRateLimitWindowMs: 60_000 }, { logStream: stream });
    // rota de teste que falha, para exercitar o log de erro sob /feed/<token>/
    t.app.get('/feed/:token/boom', async () => {
      throw new Error('falha simulada');
    });
  });
  afterAll(async () => {
    await t.app.close();
  });
  beforeEach(async () => {
    await t.reset();
    chunks.length = 0;
    cookie = await t.login();
  });

  it('200, 206, 304, 404, 429 e erro 500: nenhum log contém o token (certo ou errado)', async () => {
    const token = await enable(t, cookie);
    const e = await insertEpisode(t.app.db, { title: 'x', mime: 'audio/mpeg', audioVersion: 'v1' }, { mediaDir: t.app.config.mediaDir, withAudio: true });
    await writeFile(join(t.app.config.mediaDir, e.audioPath!), Buffer.alloc(100, 1));
    const [topic] = await t.app.db.insert(topics).values({ name: 'T' }).returning();
    const img = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123456' } }).png().toBuffer();
    await saveCover(t.app.config.mediaDir, 'topic', topic!.id, img);
    await t.app.db.update(topics).set({ coverPath: makeCoverPath('topic', topic!.id) }).where(eq(topics.id, topic!.id));
    await t.app.db.update(episodes).set({ topicId: topic!.id }).where(eq(episodes.id, e.id));

    const WRONG = 'TOKEN-ERRADO-SECRETO-123';
    const reqs = [
      `/feed/${token}/feed.xml`,
      `/feed/${token}/tema/${topic!.id}.xml`,
      `/feed/${token}/audio/${e.id}.mp3`,
      `/feed/${token}/capa/topic/${topic!.id}`,
      `/feed/${token}/capa/episode/${e.id}`,
      `/feed/${token}/nada`,
      `/feed/${token}/boom`,
      `/%66eed/${token}/feed.xml`,
    ];
    const statuses: number[] = [];
    for (const url of reqs) statuses.push((await t.app.inject({ method: 'GET', url })).statusCode);
    statuses.push((await t.app.inject({ method: 'GET', url: `/feed/${token}/audio/${e.id}`, headers: { range: 'bytes=0-9' } })).statusCode);
    statuses.push((await t.app.inject({ method: 'GET', url: `/feed/${token}/audio/${e.id}`, headers: { 'if-none-match': '"v1"' } })).statusCode);
    statuses.push((await t.app.inject({ method: 'HEAD', url: `/feed/${token}/feed.xml` })).statusCode);
    // por último, as falhas: o terceiro erro já é 429 (limite 2) e bloqueia o IP
    for (let i = 0; i < 3; i++) statuses.push((await t.app.inject({ method: 'GET', url: `/feed/${WRONG}/feed.xml` })).statusCode);
    expect(statuses.slice(0, 5)).toEqual([200, 200, 200, 200, 200]); // o episódio herda a capa do tema
    expect(statuses).toContain(500);
    expect(statuses).toContain(429);
    expect(statuses).toContain(206);
    expect(statuses).toContain(304);

    const all = logs();
    expect(all.length).toBeGreaterThan(0);
    expect(all).toContain('/feed/***/feed.xml'); // o log existe, só que redigido
    expect(all).toContain('falha simulada'); // o erro foi logado
    expect(all).not.toContain(token);
    expect(all).not.toContain(WRONG);
    expect(all).not.toContain(encodeURIComponent(token));
    // o token também não vaza pela resposta do painel que o cria (log do PUT)
    expect(all).not.toMatch(/[A-Za-z0-9_-]{43}.*feed\.xml/);
  });

  it('URLs que não são do feed continuam logadas por inteiro', async () => {
    await t.app.inject({ method: 'GET', url: '/api/health?x=1' });
    expect(logs()).toContain('/api/health?x=1');
  });
});
