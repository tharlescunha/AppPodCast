import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { access, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { eq, sql } from 'drizzle-orm';
import { createTestApp } from '../test/helpers.js';
import { episodes, topics } from '../db/schema.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

function multipart(filename: string, contentType: string, data: Buffer) {
  const boundary = '----appodcasttest';
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    payload: Buffer.concat([head, data, tail]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

const png = () =>
  sharp({ create: { width: 300, height: 200, channels: 3, background: '#c33' } })
    .png()
    .toBuffer();

async function exists(p: string) {
  return access(p).then(
    () => true,
    () => false,
  );
}

describe('temas e capas', () => {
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
    await rm(join(t.app.config.mediaDir, 'covers'), { recursive: true, force: true });
    cookie = await t.login();
  });

  const create = (name: string, description?: string) =>
    t.app.inject({
      method: 'POST',
      url: '/api/topics',
      headers: { cookie },
      payload: { name, description },
    });
  const upload = (id: string, filename: string, type: string, data: Buffer) => {
    const m = multipart(filename, type, data);
    return t.app.inject({
      method: 'PUT',
      url: `/api/topics/${id}/cover`,
      headers: { cookie, ...m.headers },
      payload: m.payload,
    });
  };

  it('criar tema devolve TopicDTO com coverUrl null', async () => {
    const res = await create('História', 'Séries');
    expect(res.statusCode).toBe(201);
    const dto = res.json();
    expect(dto).toMatchObject({
      name: 'História',
      description: 'Séries',
      coverUrl: null,
      episodeCount: 0,
    });
    expect(typeof dto.id).toBe('string');
    expect(typeof dto.createdAt).toBe('string');
  });

  it('NUL em name/description -> 422 validation_error e linha inalterada', async () => {
    const bad = 'a\u0000b';
    for (const payload of [{ name: bad }, { name: 'ok', description: bad }]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/topics', headers: { cookie }, payload });
      expect(res.statusCode).toBe(422);
      expect(res.json().error).toBe('validation_error');
    }
    expect(await t.app.db.select().from(topics)).toHaveLength(0);
    const id = (await create('Original', 'Desc')).json().id as string;
    for (const payload of [{ name: bad }, { description: bad }]) {
      const res = await t.app.inject({ method: 'PATCH', url: `/api/topics/${id}`, headers: { cookie }, payload });
      expect(res.statusCode).toBe(422);
      expect(res.json().error).toBe('validation_error');
    }
    const [row] = await t.app.db.select().from(topics).where(eq(topics.id, id));
    expect(row).toMatchObject({ name: 'Original', description: 'Desc' });
  });

  it('nome vazio -> 422 validation_error', async () => {
    const res = await create('');
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe('validation_error');
    expect(res.json().details).toBeDefined();
  });

  it('PATCH altera e valida', async () => {
    const { id } = (await create('A')).json();
    const ok = await t.app.inject({
      method: 'PATCH',
      url: `/api/topics/${id}`,
      headers: { cookie },
      payload: { name: 'B' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().name).toBe('B');
    const bad = await t.app.inject({
      method: 'PATCH',
      url: `/api/topics/${id}`,
      headers: { cookie },
      payload: { name: '' },
    });
    expect(bad.statusCode).toBe(422);
    const missing = await t.app.inject({
      method: 'PATCH',
      url: '/api/topics/00000000-0000-4000-8000-000000000000',
      headers: { cookie },
      payload: { name: 'x' },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('tema com emoji no nome é gravado e lido igual', async () => {
    const name = '🎙️ Café ☕ 日本語';
    await create(name);
    const list = await t.app.inject({ method: 'GET', url: '/api/topics', headers: { cookie } });
    expect(list.json()[0].name).toBe(name);
  });

  it('episodeCount: só publicados, exceto com includeDrafts=true', async () => {
    const { id } = (await create('T')).json();
    await t.app.db.insert(episodes).values([
      { topicId: id, title: 'a', state: 'published' },
      { topicId: id, title: 'b', state: 'draft' },
      { topicId: id, title: 'c', state: 'error' },
    ]);
    const a = await t.app.inject({ method: 'GET', url: '/api/topics', headers: { cookie } });
    expect(a.json()[0].episodeCount).toBe(1);
    const b = await t.app.inject({
      method: 'GET',
      url: '/api/topics?includeDrafts=true',
      headers: { cookie },
    });
    expect(b.json()[0].episodeCount).toBe(3);
  });

  it('enviar PNG gera os 3 arquivos, coverUrl e GET devolve webp', async () => {
    const { id } = (await create('T')).json();
    const res = await upload(id, 'capa.png', 'image/png', await png());
    expect(res.statusCode).toBe(200);
    expect(res.json().coverUrl).toMatch(new RegExp(`^/api/topics/${id}/cover\\?size=512`));
    for (const s of [256, 512, 1024]) {
      const f = join(t.app.config.mediaDir, 'covers', 'topic', `${id}-${s}.webp`);
      expect(await exists(f)).toBe(true);
      expect((await sharp(await readFile(f)).metadata()).format).toBe('webp');
    }
    const get = await t.app.inject({
      method: 'GET',
      url: `/api/topics/${id}/cover?size=256`,
      headers: { cookie },
    });
    expect(get.statusCode).toBe(200);
    expect(get.headers['content-type']).toBe('image/webp');
    expect(get.headers['cache-control']).toBe('private, max-age=86400');
    expect((await sharp(get.rawPayload).metadata()).width).toBe(256);
    const bad = await t.app.inject({
      method: 'GET',
      url: `/api/topics/${id}/cover?size=100`,
      headers: { cookie },
    });
    expect(bad.statusCode).toBe(422);
  });

  it('GET capa sem capa -> 404', async () => {
    const { id } = (await create('T')).json();
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/topics/${id}/cover`,
      headers: { cookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it('.txt como capa -> 422 e nada gravado', async () => {
    const { id } = (await create('T')).json();
    const res = await upload(id, 'nota.txt', 'text/plain', Buffer.from('não sou imagem'));
    expect(res.statusCode).toBe(422);
    expect(res.json().message).toMatch(/imagem/i);
    expect(await exists(join(t.app.config.mediaDir, 'covers'))).toBe(false);
    const list = await t.app.inject({ method: 'GET', url: '/api/topics', headers: { cookie } });
    expect(list.json()[0].coverUrl).toBeNull();
  });

  it('apagar tema mantém episódios com topicId nulo e remove capas', async () => {
    const { id } = (await create('T')).json();
    await upload(id, 'capa.png', 'image/png', await png());
    const [ep] = await t.app.db
      .insert(episodes)
      .values({ topicId: id, title: 'ep', state: 'published' })
      .returning();
    const del = await t.app.inject({
      method: 'DELETE',
      url: `/api/topics/${id}`,
      headers: { cookie },
    });
    expect(del.statusCode).toBe(204);
    const [after] = await t.app.db.select().from(episodes).where(eq(episodes.id, ep!.id));
    expect(after).toBeDefined();
    expect(after!.topicId).toBeNull();
    expect(await readdir(join(t.app.config.mediaDir, 'covers', 'topic'))).toEqual([]);
    const again = await t.app.inject({
      method: 'DELETE',
      url: `/api/topics/${id}`,
      headers: { cookie },
    });
    expect(again.statusCode).toBe(404);
  });

  it('sem autenticação -> 401 em todas as rotas de tema', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    const calls: Array<[string, string]> = [
      ['GET', '/api/topics'],
      ['POST', '/api/topics'],
      ['PATCH', `/api/topics/${id}`],
      ['DELETE', `/api/topics/${id}`],
      ['PUT', `/api/topics/${id}/cover`],
      ['GET', `/api/topics/${id}/cover`],
      ['POST', '/api/topics/reorder'],
    ];
    for (const [method, url] of calls) {
      const res = await t.app.inject({ method: method as 'GET', url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
  });
});

describe('ordem dos temas', () => {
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

  async function mk(name: string): Promise<string> {
    const res = await t.app.inject({ method: 'POST', url: '/api/topics', headers: { cookie }, payload: { name } });
    return res.json().id as string;
  }
  async function names(): Promise<string[]> {
    const res = await t.app.inject({ method: 'GET', url: '/api/topics', headers: { cookie } });
    return (res.json() as Array<{ name: string }>).map((x) => x.name);
  }
  const reorder = (topicIds: unknown) =>
    t.app.inject({ method: 'POST', url: '/api/topics/reorder', headers: { cookie }, payload: { topicIds } });

  it('novos temas entram no fim (mesmo fora da ordem alfabetica)', async () => {
    await mk('Zebra');
    await mk('Alfa');
    await mk('Mango');
    expect(await names()).toEqual(['Zebra', 'Alfa', 'Mango']);
  });

  it('empate de ordem desempata por nome', async () => {
    await mk('B');
    await mk('A');
    await t.app.db.update(topics).set({ order: 0 });
    expect(await names()).toEqual(['A', 'B']);
  });

  it('reorder completo', async () => {
    const a = await mk('A');
    const b = await mk('B');
    const c = await mk('C');
    const res = await reorder([c, a, b]);
    expect(res.statusCode).toBe(200);
    expect(await names()).toEqual(['C', 'A', 'B']);
  });

  it('reorder parcial renumera o resto depois, mantendo a ordem relativa', async () => {
    const a = await mk('A');
    await mk('B');
    const c = await mk('C');
    await mk('D');
    const res = await reorder([c, a]);
    expect(res.statusCode).toBe(200);
    expect(await names()).toEqual(['C', 'A', 'B', 'D']);
    const rows = await t.app.db.select().from(topics);
    expect(rows.map((r) => r.order).sort((x, y) => x - y)).toEqual([0, 1, 2, 3]);
  });

  it('id inexistente -> 422 e nada muda', async () => {
    const a = await mk('A');
    await mk('B');
    const res = await reorder(['00000000-0000-4000-8000-000000000000', a]);
    expect(res.statusCode).toBe(422);
    expect(await names()).toEqual(['A', 'B']);
  });

  it('ids repetidos ou malformados -> 422', async () => {
    const a = await mk('A');
    expect((await reorder([a, a])).statusCode).toBe(422);
    expect((await reorder(['nao-e-uuid'])).statusCode).toBe(422);
    expect((await reorder('x')).statusCode).toBe(422);
  });

  it('falha no meio da renumeracao desfaz tudo (transacao)', async () => {
    const a = await mk('A');
    const b = await mk('B');
    const c = await mk('C');
    await t.app.db.update(topics).set({ order: 0 });
    await t.app.db.update(topics).set({ order: 7 }).where(eq(topics.id, c));
    await t.app.db.update(topics).set({ order: 1 }).where(eq(topics.id, a));
    // índice único temporário força erro na 2a atualizacao
    await t.app.db.execute(sql`create unique index topics_order_tmp on topics ("order") where "order" <> 0`);
    try {
      const res = await reorder([c, b, a]);
      expect(res.statusCode).toBeGreaterThanOrEqual(500);
    } finally {
      await t.app.db.execute(sql`drop index if exists topics_order_tmp`);
    }
    const rows = await t.app.db.select().from(topics);
    const byId = new Map(rows.map((r) => [r.id, r.order]));
    // c chegou a ser movido para 0 antes do erro; tudo volta ao estado original
    expect([byId.get(a), byId.get(b), byId.get(c)]).toEqual([1, 0, 7]);
  });
});
