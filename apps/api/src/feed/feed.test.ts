import { randomUUID } from 'node:crypto';
import { rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { XMLParser } from 'fast-xml-parser';
import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { feedCoverFile, makeCoverPath, saveCover } from '../covers/images.js';
import { episodes, feedSettings, topics } from '../db/schema.js';
import { createTestApp, insertEpisode } from '../test/helpers.js';
import { assertWellFormed } from '../test/xml.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

// app.inject usa Host localhost:80 por padrão
const BASE = 'http://localhost:80';
const SIZE = 1000;
const DATA = Buffer.from(Array.from({ length: SIZE }, (_, i) => i % 251));
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', parseTagValue: false });

let t: T;
let cookie: string;

const db = () => t.app.db;
const inject = (url: string, headers: Record<string, string> = {}, method: 'GET' | 'HEAD' = 'GET') =>
  t.app.inject({ method, url, headers });
const admin = (method: 'GET' | 'PUT' | 'POST', url: string, payload?: unknown) =>
  t.app.inject({ method, url, headers: { cookie }, payload: (payload ?? (method === 'GET' ? undefined : {})) as object | undefined });

async function enable(): Promise<string> {
  const res = await admin('PUT', '/api/feed/settings', { enabled: true });
  expect(res.statusCode).toBe(200);
  return /\/feed\/([^/]+)\/feed\.xml$/.exec(res.json().urls.all)![1]!;
}

async function makeEpisode(o: Partial<typeof episodes.$inferInsert> = {}) {
  const e = await insertEpisode(
    db(),
    { mime: 'audio/mpeg', sizeBytes: SIZE, audioVersion: 'abc123def456', ...o },
    { mediaDir: t.app.config.mediaDir, withAudio: true },
  );
  await writeFile(join(t.app.config.mediaDir, e.audioPath!), DATA);
  return e;
}

async function makeTopic(name = 'Curso', order = 0) {
  const [row] = await db().insert(topics).values({ name, order }).returning();
  return row!;
}

async function giveCover(kind: 'topic' | 'episode', id: string, color: string) {
  const img = await sharp({ create: { width: 40, height: 40, channels: 3, background: color } }).png().toBuffer();
  await saveCover(t.app.config.mediaDir, kind, id, img);
  const coverPath = makeCoverPath(kind, id);
  if (kind === 'topic') await db().update(topics).set({ coverPath }).where(eq(topics.id, id));
  else await db().update(episodes).set({ coverPath }).where(eq(episodes.id, id));
}

const feedXml = (token: string) => inject(`/feed/${token}/feed.xml`);
const items = (xml: string): Record<string, any>[] => {
  const it = parser.parse(xml).rss.channel.item;
  return it === undefined ? [] : Array.isArray(it) ? it : [it];
};

/** Resposta sem o cabeçalho Date, para comparar respostas inteiras. */
const snap = (r: Awaited<ReturnType<T['app']['inject']>>) => {
  const { date: _d, ...headers } = r.headers;
  return { status: r.statusCode, body: r.rawPayload.toString('hex'), headers };
};

beforeAll(async () => {
  // limite alto: os vários 404 de token errado destes testes não podem esgotar o orçamento do IP
  t = await createTestApp({ feedRateLimitMax: 100_000 });
});
afterAll(async () => {
  await t.app.close();
});
beforeEach(async () => {
  await t.reset();
  cookie = await t.login();
});

describe('feed desligado por padrão', () => {
  it('as quatro rotas (e HEAD) respondem 404 sem nunca ter ligado', async () => {
    const e = await makeEpisode();
    const topic = await makeTopic();
    const tok = 'a'.repeat(43);
    for (const url of [
      `/feed/${tok}/feed.xml`,
      `/feed/${tok}/tema/${topic.id}.xml`,
      `/feed/${tok}/audio/${e.id}`,
      `/feed/${tok}/capa/topic/${topic.id}`,
      `/feed/${tok}/capa/episode/${e.id}`,
    ]) {
      expect((await inject(url)).statusCode).toBe(404);
      expect((await inject(url, {}, 'HEAD')).statusCode).toBe(404);
    }
  });

  it('GET /api/feed/settings: desligado, sem URLs (e sem token)', async () => {
    const res = await admin('GET', '/api/feed/settings');
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.enabled).toBe(false);
    expect(body.urls).toBeUndefined();
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('endpoints do painel exigem o cookie (401)', async () => {
    expect((await inject('/api/feed/settings')).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'PUT', url: '/api/feed/settings', payload: { enabled: true } })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: '/api/feed/regenerate' })).statusCode).toBe(401);
    // e a tentativa sem cookie não ligou nada
    expect((await admin('GET', '/api/feed/settings')).json().enabled).toBe(false);
  });

  it('PUT valida o corpo (422)', async () => {
    for (const payload of [{}, { enabled: 'sim' }, { enabled: true, extra: 1 }]) {
      expect((await admin('PUT', '/api/feed/settings', payload)).statusCode).toBe(422);
    }
  });
});

describe('404 uniforme', () => {
  it('desligado, sem linha, token errado, token curto/longo e rota inexistente: respostas idênticas', async () => {
    const e = await makeEpisode();
    const real = await enable();
    const wrongs = ['b'.repeat(43), 'curto', 'x'.repeat(300), real.slice(0, 42), `${real}x`, real.toUpperCase()];
    const wrongSnaps: ReturnType<typeof snap>[] = [];
    for (const w of wrongs) wrongSnaps.push(snap(await inject(`/feed/${w}/feed.xml`)));
    // desligado com o token CERTO
    await admin('PUT', '/api/feed/settings', { enabled: false });
    const disabled = snap(await inject(`/feed/${real}/feed.xml`));
    // sem linha nenhuma
    await db().delete(feedSettings);
    const noRow = snap(await inject(`/feed/${real}/feed.xml`));
    for (const s of [...wrongSnaps, disabled, noRow]) {
      expect(s.status).toBe(404);
      expect(s).toEqual(wrongSnaps[0]);
    }
    // outras rotas com token errado têm o mesmo corpo e cabeçalhos
    for (const url of [`/feed/zzz/tema/${randomUUID()}.xml`, `/feed/zzz/audio/${e.id}`, `/feed/zzz/capa/topic/${e.id}`]) {
      expect(snap(await inject(url))).toEqual(wrongSnaps[0]);
    }
  });

  it('cabeçalhos do 404: no-store, noindex, no-referrer, sem eco da URL no corpo', async () => {
    const res = await inject('/feed/SEGREDO-TESTE/feed.xml');
    expect(res.statusCode).toBe(404);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.body).not.toContain('SEGREDO-TESTE');
    expect(res.json()).toEqual({ error: 'not_found' });
  });

  it('caminhos desconhecidos e métodos não-GET sob /feed usam o mesmo 404 (sem eco da URL)', async () => {
    const real = await enable();
    const ref = snap(await inject('/feed/zzz/feed.xml'));
    for (const url of ['/feed', '/feed/', `/feed/${real}`, `/feed/${real}/nada`, `/feed/${real}/feed.xml/extra`, '/feed/a/b/c/d/e']) {
      expect(snap(await inject(url))).toEqual(ref);
    }
    for (const method of ['POST', 'PUT', 'DELETE', 'PATCH'] as const) {
      const r = await t.app.inject({ method, url: `/feed/${real}/feed.xml` });
      expect(snap(r)).toEqual(ref);
    }
  });
});

describe('feed geral', () => {
  it('200 com token certo: cabeçalhos e XML bem formado', async () => {
    const token = await enable();
    await makeEpisode({ title: 'Um' });
    const res = await feedXml(token);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/rss+xml; charset=utf-8');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    assertWellFormed(res.body);
    const ch = parser.parse(res.body).rss.channel;
    expect(ch.title).toBe('AppPodCast');
    expect(ch['itunes:type']).toBe('episodic');
    expect(ch['itunes:image']['@_href']).toBe(`${BASE}/feed/${token}/capa/default?size=1400&v=1`);
    expect(items(res.body)).toHaveLength(1);
  });

  it('só episódios publicados; despublicar tira do feed na hora', async () => {
    const token = await enable();
    const pub = await makeEpisode({ title: 'Publicado', state: 'published' });
    for (const state of ['draft', 'processing', 'uploading', 'error'] as const) {
      await makeEpisode({ title: `Estado ${state}`, state });
    }
    let list = items((await feedXml(token)).body);
    expect(list.map((i) => i.title)).toEqual(['Publicado']);
    await db().update(episodes).set({ state: 'draft' }).where(eq(episodes.id, pub.id));
    expect(items((await feedXml(token)).body)).toHaveLength(0);
    // o áudio e a capa do despublicado também somem na hora
    expect((await inject(`/feed/${token}/audio/${pub.id}`)).statusCode).toBe(404);
    await db().update(episodes).set({ state: 'published' }).where(eq(episodes.id, pub.id));
    list = items((await feedXml(token)).body);
    expect(list).toHaveLength(1);
  });

  it('ordem: mais novos primeiro; guid = id; sem itunes:episode', async () => {
    const token = await enable();
    const a = await makeEpisode({ title: 'A', createdAt: new Date('2026-01-01T00:00:00Z') });
    const b = await makeEpisode({ title: 'B', createdAt: new Date('2026-02-01T00:00:00Z') });
    const list = items((await feedXml(token)).body);
    expect(list.map((i) => i.title)).toEqual(['B', 'A']);
    expect(list.map((i) => i.guid['#text'])).toEqual([b.id, a.id]);
    expect(list[0]!['itunes:episode']).toBeUndefined();
    expect(list[0]!.pubDate).toBe('Sun, 01 Feb 2026 00:00:00 GMT');
  });

  it('enclosure: length = bytes em disco, type = mime real, URL com extensão; áudio trocado não muda o guid', async () => {
    const token = await enable();
    const e = await makeEpisode({ mime: 'audio/mp4', audioPath: undefined, durationSeconds: 125.6 });
    // regrava como .m4a com tamanho diferente do sizeBytes do banco
    const rel = `audio/${e.id}.m4a`;
    await writeFile(join(t.app.config.mediaDir, rel), Buffer.alloc(777, 1));
    await db().update(episodes).set({ audioPath: rel, sizeBytes: 5 }).where(eq(episodes.id, e.id));
    const it = items((await feedXml(token)).body)[0]!;
    expect(it.enclosure['@_length']).toBe('777');
    expect(it.enclosure['@_type']).toBe('audio/mp4');
    expect(it.enclosure['@_url']).toBe(`${BASE}/feed/${token}/audio/${e.id}.m4a`);
    expect(it['itunes:duration']).toBe('126');
    expect(it.guid['#text']).toBe(e.id);
    await db().update(episodes).set({ audioVersion: 'nova-versao' }).where(eq(episodes.id, e.id));
    expect(items((await feedXml(token)).body)[0]!.guid['#text']).toBe(e.id);
  });

  it('episódio sem arquivo em disco fica fora do feed', async () => {
    const token = await enable();
    const ok = await makeEpisode({ title: 'ok' });
    const gone = await makeEpisode({ title: 'sumiu' });
    await rm(join(t.app.config.mediaDir, gone.audioPath!));
    await insertEpisode(db(), { title: 'sem áudio', state: 'published' });
    expect(items((await feedXml(token)).body).map((i) => i.guid['#text'])).toEqual([ok.id]);
  });

  it('títulos hostis (emoji, &, <, aspas, controles) e descrição Markdown: XML válido e texto simples', async () => {
    const token = await enable();
    await makeEpisode({
      title: 'Tom & Jerry <b>forte</b> "q" \u0001🎧',
      description: '# Resumo\n\nTexto **negrito** & <tag> com [link](https://a.test).',
    });
    await makeEpisode({ title: 'L'.repeat(150), description: 'x'.repeat(5000) });
    const res = await feedXml(token);
    assertWellFormed(res.body);
    const list = items(res.body);
    const hostile = list.find((i) => String(i.title).startsWith('Tom'))!;
    expect(hostile.title).toBe('Tom & Jerry <b>forte</b> "q" 🎧');
    expect(hostile.description).toContain('Texto negrito');
    expect(hostile.description).not.toMatch(/\*\*|\]\(/);
    expect(res.body).not.toContain('<b>forte');
  });

  it('HEAD responde cabeçalhos sem corpo', async () => {
    const token = await enable();
    const res = await inject(`/feed/${token}/feed.xml`, {}, 'HEAD');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/rss+xml; charset=utf-8');
    expect(res.body).toBe('');
  });
});

describe('feed por tema', () => {
  it('só o tema; serial; itunes:episode pela ordem do tema; itens do último para o primeiro', async () => {
    const token = await enable();
    const a = await makeTopic('Curso A', 0);
    const b = await makeTopic('Curso B', 1);
    const e1 = await makeEpisode({ title: 'A1', topicId: a.id, order: 0 });
    const e2 = await makeEpisode({ title: 'A2', topicId: a.id, order: 1 });
    const e3 = await makeEpisode({ title: 'A3', topicId: a.id, order: 2 });
    await makeEpisode({ title: 'A rascunho', topicId: a.id, order: 3, state: 'draft' });
    await makeEpisode({ title: 'B1', topicId: b.id });
    await makeEpisode({ title: 'sem tema' });
    const res = await inject(`/feed/${token}/tema/${a.id}.xml`);
    expect(res.statusCode).toBe(200);
    assertWellFormed(res.body);
    const ch = parser.parse(res.body).rss.channel;
    expect(ch.title).toBe('Curso A');
    expect(ch['itunes:type']).toBe('serial');
    const list = items(res.body);
    expect(list.map((i) => i.guid['#text'])).toEqual([e3.id, e2.id, e1.id]);
    expect(list.map((i) => i['itunes:episode'])).toEqual(['3', '2', '1']);
    // reordenar no painel muda a numeração
    await admin('POST', `/api/topics/${a.id}/reorder`, { episodeIds: [e3.id, e1.id, e2.id] });
    const again = items((await inject(`/feed/${token}/tema/${a.id}.xml`)).body);
    expect(again.map((i) => [i.guid['#text'], i['itunes:episode']])).toEqual([
      [e2.id, '3'],
      [e1.id, '2'],
      [e3.id, '1'],
    ]);
  });

  it('tema inexistente, id inválido, "none" e sem .xml: 404', async () => {
    const token = await enable();
    const topic = await makeTopic();
    for (const file of [`${randomUUID()}.xml`, 'none.xml', 'none', 'abc.xml', `${topic.id}`, `${topic.id}.json`, `${topic.id}.xml.xml`]) {
      const res = await inject(`/feed/${token}/tema/${file}`);
      expect(res.statusCode).toBe(404);
    }
    expect((await inject(`/feed/${token}/tema/${topic.id}.xml`)).statusCode).toBe(200);
  });

  it('imagem do canal: capa do tema (com versão) ou ícone do app', async () => {
    const token = await enable();
    const plain = await makeTopic('Sem capa');
    const withCover = await makeTopic('Com capa', 1);
    await giveCover('topic', withCover.id, '#336699');
    const a = parser.parse((await inject(`/feed/${token}/tema/${plain.id}.xml`)).body).rss.channel;
    expect(a['itunes:image']['@_href']).toBe(`${BASE}/feed/${token}/capa/default?size=1400&v=1`);
    const b = parser.parse((await inject(`/feed/${token}/tema/${withCover.id}.xml`)).body).rss.channel;
    expect(b['itunes:image']['@_href']).toMatch(
      new RegExp(`^${BASE}/feed/${token}/capa/topic/${withCover.id}\\?size=1400&v=\\d+$`),
    );
  });
});

describe('capas', () => {
  it('tema: webp 512 com ETag/304; sem capa 404', async () => {
    const token = await enable();
    const withCover = await makeTopic('Com', 0);
    const without = await makeTopic('Sem', 1);
    await giveCover('topic', withCover.id, '#aa2233');
    const res = await inject(`/feed/${token}/capa/topic/${withCover.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/webp');
    expect(res.headers['cache-control']).toBe('private, max-age=0, must-revalidate');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect((await sharp(res.rawPayload).metadata()).width).toBe(512);
    const etag = res.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    expect((await inject(`/feed/${token}/capa/topic/${withCover.id}`, { 'if-none-match': etag })).statusCode).toBe(304);
    expect((await inject(`/feed/${token}/capa/topic/${without.id}`)).statusCode).toBe(404);
  });

  it('episódio: a própria capa; senão a do tema; senão 404; despublicado 404', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#00ff00');
    const own = await makeEpisode({ topicId: topic.id });
    await giveCover('episode', own.id, '#ff0000');
    const inherits = await makeEpisode({ topicId: topic.id });
    const bare = await makeEpisode();
    const draft = await makeEpisode({ topicId: topic.id, state: 'draft' });

    const pixel = async (id: string) => {
      const res = await inject(`/feed/${token}/capa/episode/${id}`);
      expect(res.statusCode).toBe(200);
      const { data } = await sharp(res.rawPayload).raw().toBuffer({ resolveWithObject: true });
      return [data[0], data[1], data[2]];
    };
    const ownPx = (await pixel(own.id))!;
    const inheritedPx = (await pixel(inherits.id))!;
    expect(ownPx[0]!).toBeGreaterThan(200); // vermelho
    expect(inheritedPx[1]!).toBeGreaterThan(200); // verde (do tema)
    expect((await inject(`/feed/${token}/capa/episode/${bare.id}`)).statusCode).toBe(404);
    expect((await inject(`/feed/${token}/capa/episode/${draft.id}`)).statusCode).toBe(404);
    expect((await inject(`/feed/${token}/capa/episode/${randomUUID()}`)).statusCode).toBe(404);
    expect((await inject(`/feed/${token}/capa/outro/${own.id}`)).statusCode).toBe(404);
    expect((await inject(`/feed/${token}/capa/episode/nao-uuid`)).statusCode).toBe(404);
  });

  it('o XML aponta a capa do episódio (própria ou herdada) e omite quando não há', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#00ff00');
    const own = await makeEpisode({ title: 'own', topicId: topic.id });
    await giveCover('episode', own.id, '#ff0000');
    const inherits = await makeEpisode({ title: 'inherits', topicId: topic.id });
    await makeEpisode({ title: 'bare' });
    const by = Object.fromEntries(items((await feedXml(token)).body).map((i) => [i.title, i]));
    expect(by.own['itunes:image']['@_href']).toContain(`/capa/episode/${own.id}?size=1400&v=`);
    expect(by.inherits['itunes:image']['@_href']).toMatch(new RegExp(`/capa/episode/${inherits.id}\\?size=1400&v=t\\d+$`));
    expect(by.bare['itunes:image']).toBeUndefined();
    // e a URL do XML realmente baixa a imagem
    const href = new URL(by.inherits['itunes:image']['@_href']);
    expect((await inject(href.pathname + href.search)).statusCode).toBe(200);
  });
});

describe('áudio do feed = áudio com cookie', () => {
  it('200 completo, Accept-Ranges, ETag, extensão opcional na URL', async () => {
    const token = await enable();
    const e = await makeEpisode();
    for (const url of [`/feed/${token}/audio/${e.id}`, `/feed/${token}/audio/${e.id}.mp3`]) {
      const res = await inject(url);
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.equals(DATA)).toBe(true);
      expect(res.headers['accept-ranges']).toBe('bytes');
      expect(res.headers.etag).toBe('"abc123def456"');
      expect(res.headers['content-type']).toBe('audio/mpeg');
      expect(res.headers['cache-control']).toBe('private, max-age=0, must-revalidate');
      expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
    }
  });

  it('206 / 416 / 304 / HEAD / If-Range / multi-range: idêntico à rota com cookie', async () => {
    const token = await enable();
    const e = await makeEpisode();
    const cases: [string, Record<string, string>, 'GET' | 'HEAD'][] = [
      ['plain', {}, 'GET'],
      ['head', {}, 'HEAD'],
      ['range 0-99', { range: 'bytes=0-99' }, 'GET'],
      ['range 10-', { range: 'bytes=10-' }, 'GET'],
      ['range -10', { range: 'bytes=-10' }, 'GET'],
      ['range além do fim', { range: 'bytes=900-5000' }, 'GET'],
      ['416', { range: `bytes=${SIZE}-` }, 'GET'],
      ['416 malformado', { range: 'bytes=abc' }, 'GET'],
      ['multi-range', { range: 'bytes=0-1,5-6' }, 'GET'],
      ['304', { 'if-none-match': '"abc123def456"' }, 'GET'],
      ['304 fraco', { 'if-none-match': 'W/"abc123def456"' }, 'GET'],
      ['304 *', { 'if-none-match': '*' }, 'GET'],
      ['etag outro', { 'if-none-match': '"outro"' }, 'GET'],
      ['if-range ok', { range: 'bytes=0-9', 'if-range': '"abc123def456"' }, 'GET'],
      ['if-range velho', { range: 'bytes=0-9', 'if-range': '"velho"' }, 'GET'],
      ['if-range fraco', { range: 'bytes=0-9', 'if-range': 'W/"abc123def456"' }, 'GET'],
      ['if-range sem range', { 'if-range': '"velho"' }, 'GET'],
      ['head range', { range: 'bytes=5-14' }, 'HEAD'],
    ];
    for (const [name, headers, method] of cases) {
      const viaFeed = snap(await inject(`/feed/${token}/audio/${e.id}`, headers, method));
      const viaCookie = snap(await inject(`/api/episodes/${e.id}/audio`, { cookie, ...headers }, method));
      // as únicas diferenças permitidas são os cabeçalhos do próprio feed
      const { 'x-robots-tag': _x, 'referrer-policy': _r, ...feedHeaders } = viaFeed.headers;
      expect({ name, ...viaFeed, headers: feedHeaders }).toEqual({ name, ...viaCookie });
    }
    const r206 = await inject(`/feed/${token}/audio/${e.id}`, { range: 'bytes=0-99' });
    expect(r206.statusCode).toBe(206);
    expect(r206.headers['content-range']).toBe(`bytes 0-99/${SIZE}`);
    expect(r206.rawPayload.equals(DATA.subarray(0, 100))).toBe(true);
    expect((await inject(`/feed/${token}/audio/${e.id}`, { range: `bytes=${SIZE}-` })).statusCode).toBe(416);
  });

  it('só publicados; id inválido/inexistente e arquivo sumido: 404', async () => {
    const token = await enable();
    const draft = await makeEpisode({ state: 'draft' });
    const gone = await makeEpisode();
    await rm(join(t.app.config.mediaDir, gone.audioPath!));
    for (const file of [draft.id, gone.id, randomUUID(), 'x', `${gone.id}.../../x`, '..%2F..%2Fetc']) {
      expect((await inject(`/feed/${token}/audio/${file}`)).statusCode).toBe(404);
    }
    // o rascunho continua tocável pela rota COM cookie (comportamento antigo intacto)
    expect((await inject(`/api/episodes/${draft.id}/audio`, { cookie })).statusCode).toBe(200);
  });
});

describe('configurar, regenerar, desligar', () => {
  it('ligar cria o token uma vez; ligar de novo mantém; URLs incluem os temas', async () => {
    const topic = await makeTopic('Curso X');
    const first = await admin('PUT', '/api/feed/settings', { enabled: true });
    const body = first.json();
    expect(body.enabled).toBe(true);
    const token = /\/feed\/([^/]+)\/feed\.xml$/.exec(body.urls.all)![1]!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(body.urls.all).toBe(`${BASE}/feed/${token}/feed.xml`);
    expect(body.urls.topics).toEqual([{ id: topic.id, name: 'Curso X', url: `${BASE}/feed/${token}/tema/${topic.id}.xml` }]);
    const again = await admin('PUT', '/api/feed/settings', { enabled: true });
    expect(again.json().urls.all).toBe(body.urls.all);
    expect((await admin('GET', '/api/feed/settings')).json().urls.all).toBe(body.urls.all);
  });

  it('desligar: 404 imediato, a API não devolve mais o token; religar restaura o mesmo endereço', async () => {
    const token = await enable();
    expect((await feedXml(token)).statusCode).toBe(200);
    const off = await admin('PUT', '/api/feed/settings', { enabled: false });
    expect(off.json().enabled).toBe(false);
    expect(off.body).not.toContain(token);
    expect((await admin('GET', '/api/feed/settings')).body).not.toContain(token);
    expect((await feedXml(token)).statusCode).toBe(404);
    const on = await admin('PUT', '/api/feed/settings', { enabled: true });
    expect(on.json().urls.all).toContain(token);
    expect((await feedXml(token)).statusCode).toBe(200);
  });

  it('regenerar invalida o token antigo na hora e o novo funciona; enabled não muda', async () => {
    const e = await makeEpisode();
    const old = await enable();
    const res = await admin('POST', '/api/feed/regenerate');
    expect(res.statusCode).toBe(200);
    const fresh = /\/feed\/([^/]+)\/feed\.xml$/.exec(res.json().urls.all)![1]!;
    expect(fresh).not.toBe(old);
    expect(res.json().enabled).toBe(true);
    expect((await feedXml(old)).statusCode).toBe(404);
    expect((await inject(`/feed/${old}/audio/${e.id}`)).statusCode).toBe(404);
    expect((await feedXml(fresh)).statusCode).toBe(200);
    expect((await inject(`/feed/${fresh}/audio/${e.id}`)).statusCode).toBe(200);
  });

  it('regenerar com o feed desligado não liga nem expõe o token; ligar depois usa o novo', async () => {
    const old = await enable();
    await admin('PUT', '/api/feed/settings', { enabled: false });
    const res = await admin('POST', '/api/feed/regenerate');
    expect(res.json().enabled).toBe(false);
    expect(res.json().urls).toBeUndefined();
    expect((await feedXml(old)).statusCode).toBe(404);
    const [row] = await db().select().from(feedSettings);
    expect(res.body).not.toContain(row!.token!);
    const on = await admin('PUT', '/api/feed/settings', { enabled: true });
    expect(on.json().urls.all).toContain(row!.token!);
    expect(on.json().urls.all).not.toContain(old);
  });

  it('regenerar antes de ligar pela primeira vez cria a linha desligada', async () => {
    const res = await admin('POST', '/api/feed/regenerate');
    expect(res.json().enabled).toBe(false);
    const [row] = await db().select().from(feedSettings);
    expect(row!.enabled).toBe(false);
    expect(row!.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('a tabela aceita só uma linha (id = 1)', async () => {
    await enable();
    await expect(db().insert(feedSettings).values({ id: 2 })).rejects.toThrow();
  });
});

describe('URL base', () => {
  it('sem PUBLIC_BASE_URL: X-Forwarded-Proto + Host (no painel e no XML)', async () => {
    const res = await t.app.inject({
      method: 'PUT',
      url: '/api/feed/settings',
      headers: { cookie, host: 'podcast.exemplo.com', 'x-forwarded-proto': 'https' },
      payload: { enabled: true },
    });
    const body = res.json();
    expect(body.baseUrl).toBe('https://podcast.exemplo.com');
    expect(body.baseUrlConfigured).toBe(false);
    const token = /\/feed\/([^/]+)\//.exec(body.urls.all)![1]!;
    expect(body.urls.all.startsWith('https://podcast.exemplo.com/feed/')).toBe(true);
    await makeEpisode();
    const xml = (await inject(`/feed/${token}/feed.xml`, { host: 'podcast.exemplo.com:8443', 'x-forwarded-proto': 'https' })).body;
    expect(items(xml)[0]!.enclosure['@_url'].startsWith('https://podcast.exemplo.com:8443/feed/')).toBe(true);
    assertWellFormed(xml);
  });

  it('Host hostil não é refletido (cai para localhost) e o XML continua válido', async () => {
    const token = await enable();
    await makeEpisode();
    for (const host of ['evil.com"><x/>', 'a b', 'x.com/../y', '<script>']) {
      const res = await inject(`/feed/${token}/feed.xml`, { host });
      assertWellFormed(res.body);
      expect(res.body).not.toContain('<x/>');
      expect(res.body).not.toContain('<script>');
      expect(items(res.body)[0]!.enclosure['@_url'].startsWith('http://localhost/feed/')).toBe(true);
    }
  });
});

describe('PUBLIC_BASE_URL configurada', () => {
  let t2: T;
  beforeAll(async () => {
    t2 = await createTestApp({ publicBaseUrl: 'https://podcast.seudominio.com' });
  });
  afterAll(async () => {
    await t2.app.close();
  });

  it('manda em tudo, ignorando Host/X-Forwarded-Proto', async () => {
    await t2.reset();
    const c = await t2.login();
    const res = await t2.app.inject({
      method: 'PUT',
      url: '/api/feed/settings',
      headers: { cookie: c, host: 'outro.com', 'x-forwarded-proto': 'http' },
      payload: { enabled: true },
    });
    const body = res.json();
    expect(body.baseUrl).toBe('https://podcast.seudominio.com');
    expect(body.baseUrlConfigured).toBe(true);
    expect(body.urls.all.startsWith('https://podcast.seudominio.com/feed/')).toBe(true);
    const xml = (await t2.app.inject({ method: 'GET', url: new URL(body.urls.all).pathname, headers: { host: 'outro.com' } })).body;
    expect(xml).toContain('<link>https://podcast.seudominio.com</link>');
    expect(xml).toContain('https://podcast.seudominio.com/feed/');
    expect(xml).toContain('/capa/default?size=1400&amp;v=1');
    expect(xml).not.toContain('outro.com');
  });
});

describe('capa 1400 (Apple Podcasts)', () => {
  const jpegMeta = async (buf: Buffer) => {
    const m = await sharp(buf).metadata();
    return [m.format, m.width, m.height];
  };
  const q = (token: string, path: string, extra = '') => inject(`/feed/${token}/capa/${path}?size=1400${extra}`);
  const versionIn = async (token: string, topicId: string) =>
    /size=1400&amp;v=(\d+)/.exec((await inject(`/feed/${token}/tema/${topicId}.xml`)).body)![1];

  it('tema: jpeg 1400x1400, Content-Length, Cache-Control revalidável, ETag forte, 304 e HEAD', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#aa2233');
    const res = await q(token, `topic/${topic.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toBe('private, max-age=0, must-revalidate');
    expect(res.headers['x-robots-tag']).toBe('noindex, nofollow');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length);
    expect(res.rawPayload.length).toBeLessThan(1024 * 1024);
    expect(await jpegMeta(res.rawPayload)).toEqual(['jpeg', 1400, 1400]);
    const etag = res.headers.etag as string;
    expect(etag).toMatch(/^"[0-9a-f]+"$/);
    expect((await q(token, `topic/${topic.id}`, '&v=1')).headers.etag).toBe(etag);
    expect((await inject(`/feed/${token}/capa/topic/${topic.id}?size=1400`, { 'if-none-match': etag })).statusCode).toBe(304);
    const head = await inject(`/feed/${token}/capa/topic/${topic.id}?size=1400`, {}, 'HEAD');
    expect(head.statusCode).toBe(200);
    expect(head.headers['content-type']).toBe('image/jpeg');
    expect(Number(head.headers['content-length'])).toBe(res.rawPayload.length);
    // o ETag do 1400 difere do webp 512 da mesma capa
    expect((await inject(`/feed/${token}/capa/topic/${topic.id}`)).headers.etag).not.toBe(etag);
  });

  it('capa antiga (só webp): gera no primeiro pedido e reaproveita o arquivo (mtime igual)', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#123456');
    const file = feedCoverFile(t.app.config.mediaDir, 'topic', topic.id);
    await rm(file);
    const a = await q(token, `topic/${topic.id}`);
    expect(a.statusCode).toBe(200);
    const m1 = (await stat(file)).mtimeMs;
    await new Promise((r) => setTimeout(r, 15));
    const b = await q(token, `topic/${topic.id}`);
    expect(b.statusCode).toBe(200);
    expect((await stat(file)).mtimeMs).toBe(m1);
    expect(b.rawPayload.equals(a.rawPayload)).toBe(true);
  });

  it('episódio herda a capa do tema; a própria prevalece; sem capa 404; rascunho 404', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#00ff00');
    const own = await makeEpisode({ topicId: topic.id });
    await giveCover('episode', own.id, '#ff0000');
    const inherits = await makeEpisode({ topicId: topic.id });
    const bare = await makeEpisode();
    const draft = await makeEpisode({ topicId: topic.id, state: 'draft' });
    const px = async (id: string) => {
      const res = await q(token, `episode/${id}`);
      expect(res.statusCode).toBe(200);
      expect(await jpegMeta(res.rawPayload)).toEqual(['jpeg', 1400, 1400]);
      const { data } = await sharp(res.rawPayload).raw().toBuffer({ resolveWithObject: true });
      return [data[0]!, data[1]!, data[2]!];
    };
    expect((await px(own.id))[0]!).toBeGreaterThan(200);
    expect((await px(inherits.id))[1]!).toBeGreaterThan(200);
    expect((await q(token, `episode/${bare.id}`)).statusCode).toBe(404);
    expect((await q(token, `episode/${draft.id}`)).statusCode).toBe(404);
    expect((await q(token, `episode/${randomUUID()}`)).statusCode).toBe(404);
    expect((await q(token, `outro/${own.id}`)).statusCode).toBe(404);
  });

  it('trocar a capa regenera o 1400 e muda o v= e o ETag', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#ff0000');
    const v1 = await versionIn(token, topic.id);
    const r1 = await q(token, `topic/${topic.id}`);
    await new Promise((r) => setTimeout(r, 5));
    await giveCover('topic', topic.id, '#0000ff');
    const v2 = await versionIn(token, topic.id);
    const r2 = await q(token, `topic/${topic.id}`);
    expect(v2).not.toBe(v1);
    expect(r2.headers.etag).not.toBe(r1.headers.etag);
    const { data } = await sharp(r2.rawPayload).raw().toBuffer({ resolveWithObject: true });
    expect(data[2]!).toBeGreaterThan(200); // azul
  });

  it('size inválido ou repetido: 404 uniforme; 256/512/1024 continuam webp; ausente = 512', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#ff0000');
    const base = `/feed/${token}/capa/topic/${topic.id}`;
    const bad = await inject(`${base}?size=999`);
    expect(bad.statusCode).toBe(404);
    expect(bad.json()).toEqual({ error: 'not_found' });
    for (const s of ['size=abc', 'size=', 'size=1400&size=512', 'size=14000', 'size=-1400', 'size=1400.0', 'size=0x578']) {
      expect((await inject(`${base}?${s}`)).statusCode).toBe(404);
    }
    for (const size of [256, 512, 1024]) {
      const res = await inject(`${base}?size=${size}&v=1`);
      expect(res.headers['content-type']).toBe('image/webp');
      expect((await sharp(res.rawPayload).metadata()).width).toBe(size);
    }
    const noSize = await inject(base);
    expect((await sharp(noSize.rawPayload).metadata()).width).toBe(512);
    expect(noSize.headers.etag).toBe((await inject(`${base}?size=512`)).headers.etag);
  });

  it('token errado, feed desligado: 404 uniforme', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#ff0000');
    const wrongToken = 'x'.repeat(token.length);
    const wrong = await q(wrongToken, `topic/${topic.id}`);
    expect(wrong.statusCode).toBe(404);
    expect(snap(wrong)).toEqual(snap(await q(token, `topic/${randomUUID()}`)));
    expect((await inject(`/feed/${wrongToken}/capa/default?size=1400`)).statusCode).toBe(404);
    await admin('PUT', '/api/feed/settings', { enabled: false });
    expect((await q(token, `topic/${topic.id}`)).statusCode).toBe(404);
    expect((await q(token, 'default')).statusCode).toBe(404);
  });

  it('capa padrão (sem capa nenhuma): jpeg 1400x1400 atrás do token, ETag/304/HEAD; só size=1400', async () => {
    const token = await enable();
    const res = await inject(`/feed/${token}/capa/default?size=1400&v=1`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toBe('private, max-age=0, must-revalidate');
    expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length);
    expect(res.rawPayload.length).toBeLessThan(1024 * 1024);
    expect(await jpegMeta(res.rawPayload)).toEqual(['jpeg', 1400, 1400]);
    const etag = res.headers.etag as string;
    expect((await inject(`/feed/${token}/capa/default?size=1400`, { 'if-none-match': etag })).statusCode).toBe(304);
    expect((await inject(`/feed/${token}/capa/default?size=1400`, {}, 'HEAD')).statusCode).toBe(200);
    for (const s of ['', '?size=512', '?size=999']) {
      expect((await inject(`/feed/${token}/capa/default${s}`)).statusCode).toBe(404);
    }
  });

  it('XML: itunes:image e <image> do canal e dos itens apontam o 1400 com & escapado; as URLs baixam', async () => {
    const token = await enable();
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#00ff00');
    const plainTopic = await makeTopic('Sem capa', 1);
    await makeEpisode({ title: 'a', topicId: topic.id });
    await makeEpisode({ title: 'b', topicId: plainTopic.id });
    const urls = [`/feed/${token}/feed.xml`, `/feed/${token}/tema/${topic.id}.xml`, `/feed/${token}/tema/${plainTopic.id}.xml`];
    for (const url of urls) {
      const res = await inject(url);
      assertWellFormed(res.body);
      expect(res.body).toContain('size=1400&amp;v=');
      expect(res.body).not.toMatch(/size=1400&(?!amp;)/);
      expect(res.body).not.toContain('icon-512.png');
      const ch = parser.parse(res.body).rss.channel;
      expect(ch.image.url).toBe(ch['itunes:image']['@_href']);
      const hrefs: string[] = [
        ch['itunes:image']['@_href'],
        ...items(res.body).flatMap((i) => (i['itunes:image'] ? [i['itunes:image']['@_href']] : [])),
      ];
      for (const h of hrefs) {
        expect(h).toMatch(/\/feed\/[^/]+\/capa\/(topic\/[0-9a-f-]+|episode\/[0-9a-f-]+|default)\?size=1400&v=t?\d+$/);
        const u = new URL(h);
        const img = await inject(u.pathname + u.search);
        expect(img.statusCode).toBe(200);
        expect(await jpegMeta(img.rawPayload)).toEqual(['jpeg', 1400, 1400]);
      }
    }
  });

  it('cookie: as rotas de capa do painel continuam só 256/512/1024 webp', async () => {
    const topic = await makeTopic();
    await giveCover('topic', topic.id, '#ff0000');
    const ok = await admin('GET', `/api/topics/${topic.id}/cover?size=1024`);
    expect(ok.headers['content-type']).toBe('image/webp');
    expect((await admin('GET', `/api/topics/${topic.id}/cover?size=1400`)).statusCode).toBe(422);
  });
});
