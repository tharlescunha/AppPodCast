import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { access, rm } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { createTestApp, insertEpisode } from '../test/helpers.js';
import { episodes, progress, topics } from '../db/schema.js';
import { listenStatus } from './listen-status.js';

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

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

describe('listenStatus', () => {
  it('heard / inprogress / unheard', () => {
    expect(listenStatus(null, 100)).toBe('unheard');
    expect(listenStatus({ positionSeconds: 0, completed: false }, 100)).toBe('unheard');
    expect(listenStatus({ positionSeconds: 5, completed: false }, 100)).toBe('inprogress');
    expect(listenStatus({ positionSeconds: 5, completed: true }, 100)).toBe('heard');
  });
});

describe('episódios', () => {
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
    await rm(join(t.app.config.mediaDir, 'audio'), { recursive: true, force: true });
    cookie = await t.login();
  });

  const db = () => t.app.db;
  const ep = (o: Partial<typeof episodes.$inferInsert> = {}) => insertEpisode(db(), o);
  const get = (url: string) => t.app.inject({ method: 'GET', url, headers: { cookie } });
  const patch = (id: string, payload: unknown) =>
    t.app.inject({ method: 'PATCH', url: `/api/episodes/${id}`, headers: { cookie }, payload: payload as object });
  const list = async (qs = '') => {
    const res = await get(`/api/episodes${qs}`);
    expect(res.statusCode).toBe(200);
    return (res.json() as { items: { id: string; title: string; listenStatus: string }[] }).items;
  };
  const mkTopic = async (name = 'Tema') => {
    const [row] = await db().insert(topics).values({ name }).returning();
    return row!;
  };

  it('exige login em todas as rotas de episódio', async () => {
    const id = '00000000-0000-4000-8000-000000000001';
    const calls: [string, string][] = [
      ['GET', '/api/episodes'],
      ['GET', `/api/episodes/${id}`],
      ['PATCH', `/api/episodes/${id}`],
      ['DELETE', `/api/episodes/${id}`],
      ['PUT', `/api/episodes/${id}/cover`],
      ['GET', `/api/episodes/${id}/cover`],
      ['POST', `/api/topics/${id}/reorder`],
      ['GET', '/api/stats'],
    ];
    for (const [method, url] of calls) {
      const res = await t.app.inject({ method: method as 'GET', url });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
      expect(res.json()).toEqual({ error: 'unauthorized' });
    }
  });

  it('rascunho não aparece sem includeDrafts', async () => {
    await ep({ title: 'Publicado', state: 'published' });
    await ep({ title: 'Rascunho', state: 'draft' });
    await ep({ title: 'Processando', state: 'processing' });
    expect((await list()).map((e) => e.title)).toEqual(['Publicado']);
    const all = (await list('?includeDrafts=true')).map((e) => e.title).sort();
    expect(all).toEqual(['Processando', 'Publicado', 'Rascunho']);
  });

  it('status filtra pelo progresso (LEFT JOIN)', async () => {
    const a = await ep({ title: 'sem progresso' });
    const b = await ep({ title: 'começado' });
    const c = await ep({ title: 'ouvido' });
    const d = await ep({ title: 'zerado' });
    await db().insert(progress).values([
      { episodeId: b.id, positionSeconds: 30 },
      { episodeId: c.id, positionSeconds: 100, completed: true },
      { episodeId: d.id, positionSeconds: 0 },
    ]);
    const titles = async (s: string) => (await list(`?status=${s}`)).map((e) => e.title).sort();
    expect(await titles('unheard')).toEqual(['sem progresso', 'zerado']);
    expect(await titles('inprogress')).toEqual(['começado']);
    expect(await titles('heard')).toEqual(['ouvido']);
    expect(a.id).toBeTruthy();
    const items = await list();
    expect(items.find((e) => e.title === 'ouvido')?.listenStatus).toBe('heard');
    expect(items.find((e) => e.title === 'começado')?.listenStatus).toBe('inprogress');
    expect((await get('/api/episodes?status=xyz')).statusCode).toBe(422);
  });

  it('título com 201 caracteres → 422; 200 com emoji → ok e inalterado', async () => {
    const e = await ep();
    expect((await patch(e.id, { title: 'a'.repeat(201) })).statusCode).toBe(422);
    expect((await patch(e.id, { title: '🎧'.repeat(201) })).statusCode).toBe(422);
    const title = '🎙️' + 'é'.repeat(198);
    expect([...title].length).toBeLessThanOrEqual(200);
    const res = await patch(e.id, { title });
    expect(res.statusCode).toBe(200);
    expect(res.json().title).toBe(title);
    const emojis = '🎧'.repeat(200);
    expect((await patch(e.id, { title: emojis })).statusCode).toBe(200);
    expect((await get(`/api/episodes/${e.id}`)).json().title).toBe(emojis);
  });

  it('q=cafe acha "Café" (sem acento/caixa) e trata curingas como literais', async () => {
    await ep({ title: 'Café da manhã' });
    await ep({ title: 'Outro', description: 'falamos de CAFÉ aqui' });
    await ep({ title: 'Chá' });
    await ep({ title: '100% real' });
    expect((await list('?q=cafe')).map((e) => e.title).sort()).toEqual(['Café da manhã', 'Outro']);
    expect((await list('?q=CAFÉ')).length).toBe(2);
    expect((await list('?q=%25')).map((e) => e.title)).toEqual(['100% real']);
    expect(await list('?q=_')).toEqual([]);
    expect(await list('?q=%5C')).toEqual([]);
  });

  describe('busca no roteiro (notes)', () => {
    type Item = { id: string; title: string; matchSnippet?: string };
    const items = async (qs: string) => (await list(qs)) as unknown as Item[];
    const filler = 'palavra de enchimento '.repeat(30);

    it('q acha texto só nas notas, sem acento e sem caixa, e devolve matchSnippet', async () => {
      await ep({ title: 'Aula 1', notes: `# Química\n\n${filler}\n\nA **fotossíntese** ocorre nos cloroplastos.\n\n${filler}` });
      await ep({ title: 'Aula 2', notes: 'nada a ver' });
      const r = await items('?q=FOTOSSINTESE');
      expect(r.map((e) => e.title)).toEqual(['Aula 1']);
      expect(r[0]!.matchSnippet).toContain('fotossíntese');
      expect(r[0]!.matchSnippet).not.toContain('**');
      expect(r[0]!.matchSnippet!.length).toBeLessThanOrEqual(142);
      expect(r[0]!.matchSnippet!.startsWith('…')).toBe(true);
    });

    it('matchSnippet some quando o título ou a descrição também casam, e sem q', async () => {
      await ep({ title: 'Café forte', notes: 'o café do roteiro' });
      await ep({ title: 'Outro', description: 'sobre CAFÉ', notes: 'café também aqui' });
      await ep({ title: 'Só notas', notes: 'tomar café' });
      const r = await items('?q=cafe');
      const by = Object.fromEntries(r.map((e) => [e.title, e]));
      expect(Object.keys(by).sort()).toEqual(['Café forte', 'Outro', 'Só notas']);
      expect('matchSnippet' in by['Café forte']!).toBe(false);
      expect('matchSnippet' in by['Outro']!).toBe(false);
      expect(by['Só notas']!.matchSnippet).toBe('tomar café');
      for (const e of await items('')) expect('matchSnippet' in e).toBe(false);
      for (const e of await items('?q=%20%20')) expect('matchSnippet' in e).toBe(false);
    });

    it('detalhe do episódio nunca traz matchSnippet', async () => {
      const e = await ep({ title: 'X', notes: 'tomar café' });
      expect('matchSnippet' in (await get(`/api/episodes/${e.id}`)).json()).toBe(false);
    });

    it('curingas do LIKE são literais também nas notas', async () => {
      await ep({ title: 'A', notes: 'desconto de 50% hoje' });
      await ep({ title: 'B', notes: 'snake_case aqui' });
      await ep({ title: 'C', notes: String.raw`caminho a\b` });
      expect((await items('?q=50%25')).map((e) => e.title)).toEqual(['A']);
      expect((await items('?q=%25')).map((e) => e.title)).toEqual(['A']);
      expect((await items('?q=e_c')).map((e) => e.title)).toEqual(['B']);
      expect((await items('?q=_')).map((e) => e.title)).toEqual(['B']);
      expect((await items('?q=%5C')).map((e) => e.title)).toEqual(['C']);
      expect((await items('?q=a%5Cb')).map((e) => e.title)).toEqual(['C']);
    });

    it('termo dentro de sintaxe Markdown (link/código) ainda acha, sem marcadores no trecho', async () => {
      await ep({ title: 'L', notes: 'veja [o guia](https://exemplo.com/xyzzy) agora' });
      await ep({ title: 'K', notes: 'rode `git rebase` hoje' });
      const l = (await items('?q=xyzzy'))[0]!;
      expect(l.title).toBe('L');
      expect(l.matchSnippet).toContain('xyzzy');
      expect(l.matchSnippet).not.toMatch(/[[\]]/);
      expect((await items('?q=REBASE'))[0]!.matchSnippet).toBe('rode git rebase hoje');
    });

    it('HTML nas notas vai como texto no trecho (o cliente escapa)', async () => {
      await ep({ title: 'H', notes: '<img src=x onerror=alert(1)> alvo' });
      expect((await items('?q=alvo'))[0]!.matchSnippet).toBe('<img src=x onerror=alert(1)> alvo');
    });

    it('rascunhos continuam fora e o filtro de tema/status se combina com q', async () => {
      const topic = await mkTopic();
      await ep({ title: 'Pub', notes: 'segredo', topicId: topic.id });
      await ep({ title: 'Rascunho', notes: 'segredo', state: 'draft' });
      await ep({ title: 'Fora do tema', notes: 'segredo' });
      expect((await items('?q=segredo')).map((e) => e.title).sort()).toEqual(['Fora do tema', 'Pub']);
      expect((await items(`?q=segredo&topicId=${topic.id}`)).map((e) => e.title)).toEqual(['Pub']);
      expect((await items('?q=segredo&includeDrafts=true')).length).toBe(3);
    });

    it('notas grandes (100 KB) e q de 200 caracteres funcionam', async () => {
      await ep({ title: 'Grande', notes: `${'texto comum. '.repeat(7000)}raridade final` });
      const r = await items('?q=RARIDADE');
      expect(r[0]!.matchSnippet).toContain('raridade final');
      expect((await items(`?q=${'z'.repeat(200)}`)).length).toBe(0);
    });
  });

  it('reordenar muda a ordem de GET ?topicId=', async () => {
    const topic = await mkTopic();
    const a = await ep({ title: 'A', topicId: topic.id, order: 0 });
    const b = await ep({ title: 'B', topicId: topic.id, order: 1 });
    const c = await ep({ title: 'C', topicId: topic.id, order: 2 });
    expect((await list(`?topicId=${topic.id}`)).map((e) => e.title)).toEqual(['A', 'B', 'C']);
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/topics/${topic.id}/reorder`,
      headers: { cookie },
      payload: { episodeIds: [c.id, a.id, b.id] },
    });
    expect(res.statusCode).toBe(200);
    expect((await list(`?topicId=${topic.id}`)).map((e) => e.title)).toEqual(['C', 'A', 'B']);
    // episódio de outro tema → 422; tema inexistente → 404
    const other = await ep({ title: 'X' });
    const bad = await t.app.inject({
      method: 'POST',
      url: `/api/topics/${topic.id}/reorder`,
      headers: { cookie },
      payload: { episodeIds: [other.id] },
    });
    expect(bad.statusCode).toBe(422);
    const missing = await t.app.inject({
      method: 'POST',
      url: '/api/topics/00000000-0000-4000-8000-000000000009/reorder',
      headers: { cookie },
      payload: { episodeIds: [] },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('reordenar com lista parcial mantém order único e sem lacunas', async () => {
    const topic = await mkTopic();
    const a = await ep({ title: 'A', topicId: topic.id, order: 0 });
    const b = await ep({ title: 'B', topicId: topic.id, order: 1 });
    const c = await ep({ title: 'C', topicId: topic.id, order: 2 });
    const reorder = (episodeIds: string[]) =>
      t.app.inject({
        method: 'POST',
        url: `/api/topics/${topic.id}/reorder`,
        headers: { cookie },
        payload: { episodeIds },
      });
    const state = async () =>
      (await db().select().from(episodes).where(eq(episodes.topicId, topic.id)))
        .sort((x, y) => x.order - y.order)
        .map((e) => `${e.title}:${e.order}`);
    expect((await reorder([c.id])).statusCode).toBe(200);
    expect(await state()).toEqual(['C:0', 'A:1', 'B:2']);
    expect((await reorder([b.id, a.id, c.id])).statusCode).toBe(200);
    expect(await state()).toEqual(['B:0', 'A:1', 'C:2']);
    // id de outro tema → 422 e nada muda
    const other = await mkTopic('Outro');
    const x = await ep({ title: 'X', topicId: other.id, order: 7 });
    expect((await reorder([a.id, x.id])).statusCode).toBe(422);
    expect(await state()).toEqual(['B:0', 'A:1', 'C:2']);
    expect((await db().select().from(episodes).where(eq(episodes.id, x.id)))[0]!.order).toBe(7);
  });

  it('NUL no título → 422 e linha inalterada', async () => {
    const e = await ep({ title: 'Original' });
    for (const field of ['title', 'description', 'notes']) {
      const res = await patch(e.id, { [field]: 'a\u0000b' });
      expect(res.statusCode).toBe(422);
      expect(res.json().error).toBe('validation_error');
    }
    const [row] = await db().select().from(episodes).where(eq(episodes.id, e.id));
    expect(row!.title).toBe('Original');
  });

  it('topicId=none lista episódios sem tema', async () => {
    const topic = await mkTopic();
    await ep({ title: 'Com tema', topicId: topic.id });
    await ep({ title: 'Sem tema' });
    expect((await list('?topicId=none')).map((e) => e.title)).toEqual(['Sem tema']);
    expect((await get('/api/episodes?topicId=abc')).statusCode).toBe(422);
  });

  it('sem filtro de tema ordena por createdAt decrescente', async () => {
    await ep({ title: 'velho', createdAt: new Date('2026-01-01') });
    await ep({ title: 'novo', createdAt: new Date('2026-06-01') });
    expect((await list()).map((e) => e.title)).toEqual(['novo', 'velho']);
  });

  it('DELETE remove linha, áudio, capas e progresso (cascata)', async () => {
    const mediaDir = t.app.config.mediaDir;
    const e = await insertEpisode(db(), { title: 'Apagar' }, { mediaDir, withAudio: true });
    await db().insert(progress).values({ episodeId: e.id, positionSeconds: 10 });
    const m = multipart('c.png', 'image/png', await png());
    const up = await t.app.inject({
      method: 'PUT',
      url: `/api/episodes/${e.id}/cover`,
      headers: { cookie, ...m.headers },
      payload: m.payload,
    });
    expect(up.statusCode).toBe(200);
    const audio = join(mediaDir, e.audioPath!);
    const cover = join(mediaDir, 'covers', 'episode', `${e.id}-512.webp`);
    expect(await exists(audio)).toBe(true);
    expect(await exists(cover)).toBe(true);

    const res = await t.app.inject({ method: 'DELETE', url: `/api/episodes/${e.id}`, headers: { cookie } });
    expect(res.statusCode).toBe(204);
    expect(await exists(audio)).toBe(false);
    expect(await exists(cover)).toBe(false);
    expect(await db().select().from(episodes).where(eq(episodes.id, e.id))).toHaveLength(0);
    expect(await db().select().from(progress).where(eq(progress.episodeId, e.id))).toHaveLength(0);
    expect((await get(`/api/episodes/${e.id}`)).statusCode).toBe(404);
    expect(
      (await t.app.inject({ method: 'DELETE', url: `/api/episodes/${e.id}`, headers: { cookie } })).statusCode,
    ).toBe(404);
  });

  it('PATCH state: processing → 409; draft ↔ published ok; valor inválido → 422', async () => {
    const processing = await ep({ state: 'processing' });
    expect((await patch(processing.id, { state: 'published' })).statusCode).toBe(409);
    const errored = await ep({ state: 'error' });
    expect((await patch(errored.id, { state: 'draft' })).statusCode).toBe(409);
    const draft = await ep({ state: 'draft' });
    const pub = await patch(draft.id, { state: 'published' });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().state).toBe('published');
    expect((await patch(draft.id, { state: 'draft' })).json().state).toBe('draft');
    expect((await patch(draft.id, { state: 'processing' })).statusCode).toBe(422);
    // sem state, episódio em processamento ainda pode ter o título editado
    expect((await patch(processing.id, { title: 'Novo' })).statusCode).toBe(200);
  });

  it('PATCH topicId: tema inexistente → 422; troca vai para o fim do tema', async () => {
    const topic = await mkTopic();
    await ep({ topicId: topic.id, order: 4 });
    const e = await ep();
    expect(
      (await patch(e.id, { topicId: '00000000-0000-4000-8000-000000000009' })).statusCode,
    ).toBe(422);
    const res = await patch(e.id, { topicId: topic.id });
    expect(res.json().topicId).toBe(topic.id);
    expect(res.json().order).toBe(5);
  });

  it('stats: heardPercent com 1 de 4 ouvidos = 25 e conta só publicados', async () => {
    const a = await ep({ durationSeconds: 100, sizeBytes: 1000 });
    await ep({ durationSeconds: 50, sizeBytes: 500 });
    await ep({ durationSeconds: 25, sizeBytes: 250 });
    await ep({ durationSeconds: 25, sizeBytes: 250 });
    await ep({ state: 'draft', durationSeconds: 999, sizeBytes: 9999 });
    await db().insert(progress).values({ episodeId: a.id, positionSeconds: 100, completed: true });
    const res = await get('/api/stats');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ episodes: 4, totalSeconds: 200, totalBytes: 2000, heardPercent: 25 });
  });

  it('stats sem episódios → zeros', async () => {
    expect((await get('/api/stats')).json()).toEqual({
      episodes: 0,
      totalSeconds: 0,
      totalBytes: 0,
      heardPercent: 0,
    });
  });

  it('capa do episódio: PUT/GET e fallback para a capa do tema', async () => {
    const topic = await mkTopic();
    const m0 = multipart('t.png', 'image/png', await png());
    await t.app.inject({
      method: 'PUT',
      url: `/api/topics/${topic.id}/cover`,
      headers: { cookie, ...m0.headers },
      payload: m0.payload,
    });
    const e = await ep({ topicId: topic.id });
    const fallback = await get(`/api/episodes/${e.id}/cover?size=256`);
    expect(fallback.statusCode).toBe(200);
    expect(fallback.headers['content-type']).toBe('image/webp');

    const noTopic = await ep();
    expect((await get(`/api/episodes/${noTopic.id}/cover`)).statusCode).toBe(404);

    const m = multipart('e.png', 'image/png', await png());
    const up = await t.app.inject({
      method: 'PUT',
      url: `/api/episodes/${e.id}/cover`,
      headers: { cookie, ...m.headers },
      payload: m.payload,
    });
    expect(up.statusCode).toBe(200);
    expect(up.json().coverUrl).toMatch(new RegExp(`^/api/episodes/${e.id}/cover\\?size=512&v=\\d+$`));
    expect((await get(`/api/episodes/${e.id}/cover`)).statusCode).toBe(200);

    const bad = multipart('x.png', 'image/png', Buffer.from('nao e imagem'));
    const res = await t.app.inject({
      method: 'PUT',
      url: `/api/episodes/${e.id}/cover`,
      headers: { cookie, ...bad.headers },
      payload: bad.payload,
    });
    expect(res.statusCode).toBe(422);
  });

  it('capa herdada do tema: coverUrl do episódio aponta para a rota do episódio com versão do tema (lista, um e home)', async () => {
    const topic = await mkTopic();
    const e = await ep({ topicId: topic.id, state: 'published' });
    const noTopic = await ep({ state: 'published' });
    const own = await ep({ topicId: topic.id, state: 'published' });
    const m0 = multipart('t.png', 'image/png', await png());
    const putTopic = () =>
      t.app.inject({
        method: 'PUT',
        url: `/api/topics/${topic.id}/cover`,
        headers: { cookie, ...m0.headers },
        payload: m0.payload,
      });
    expect((await get(`/api/episodes/${e.id}`)).json().coverUrl).toBeNull(); // tema ainda sem capa
    await putTopic();

    const one = (await get(`/api/episodes/${e.id}`)).json().coverUrl as string;
    expect(one).toMatch(new RegExp(`^/api/episodes/${e.id}/cover\\?size=512&v=t\\d+$`));
    const items = (await get('/api/episodes')).json().items as { id: string; coverUrl: string | null }[];
    expect(items.find((i) => i.id === e.id)!.coverUrl).toBe(one);
    expect(items.find((i) => i.id === noTopic.id)!.coverUrl).toBeNull();
    expect((await get(one)).statusCode).toBe(200); // a rota do episódio serve a capa do tema

    // trocar a capa do tema muda o v (invalida caches)
    await new Promise((r) => setTimeout(r, 5));
    await putTopic();
    const after = (await get(`/api/episodes/${e.id}`)).json().coverUrl as string;
    expect(after).not.toBe(one);

    // capa própria vence a do tema
    const m = multipart('e.png', 'image/png', await png());
    await t.app.inject({
      method: 'PUT',
      url: `/api/episodes/${own.id}/cover`,
      headers: { cookie, ...m.headers },
      payload: m.payload,
    });
    expect((await get(`/api/episodes/${own.id}`)).json().coverUrl).toMatch(/v=\d+$/);
  });

  describe('favoritos (Ouvir depois)', () => {
    const fav = async (id: string, value: boolean) => patch(id, { favorite: value });
    const row = async (id: string) =>
      (await db().select().from(episodes).where(eq(episodes.id, id)))[0]!;

    it('PATCH só com favorite é aceito em qualquer estado e não mexe em mais nada', async () => {
      for (const state of ['uploading', 'processing', 'draft', 'published', 'error'] as const) {
        const e = await ep({ state, title: `T-${state}` });
        const before = await row(e.id);
        const res = await fav(e.id, true);
        expect(res.statusCode, state).toBe(200);
        expect(res.json().favorite).toBe(true);
        expect(res.json().title).toBe(`T-${state}`);
        const after = await row(e.id);
        expect(after.favorite).toBe(true);
        expect(after.favoritedAt).toBeInstanceOf(Date);
        expect(after.state).toBe(state);
        expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
      }
    });

    it('favoritar de novo mantém o favorited_at original; desfavoritar limpa e é idempotente', async () => {
      const e = await ep();
      expect((await fav(e.id, true)).statusCode).toBe(200);
      const first = (await row(e.id)).favoritedAt!;
      await new Promise((r) => setTimeout(r, 15));
      expect((await fav(e.id, true)).statusCode).toBe(200);
      expect((await row(e.id)).favoritedAt!.getTime()).toBe(first.getTime());
      const off = await fav(e.id, false);
      expect(off.json().favorite).toBe(false);
      expect((await row(e.id)).favoritedAt).toBeNull();
      expect((await fav(e.id, false)).json().favorite).toBe(false);
      expect((await row(e.id)).favoritedAt).toBeNull();
      await fav(e.id, true);
      expect((await row(e.id)).favoritedAt!.getTime()).toBeGreaterThan(first.getTime());
    });

    it('chaves extras ou tipo errado → 422; id inexistente → 404; sem login → 401', async () => {
      const e = await ep();
      expect((await patch(e.id, { favorite: true, bogus: 1 })).statusCode).toBe(422);
      expect((await patch(e.id, { favorite: 'sim' })).statusCode).toBe(422);
      expect((await patch(e.id, { favorite: null })).statusCode).toBe(422);
      expect((await row(e.id)).favorite).toBe(false);
      expect((await fav('00000000-0000-4000-8000-000000000001', true)).statusCode).toBe(404);
      const anon = await t.app.inject({
        method: 'PATCH',
        url: `/api/episodes/${e.id}`,
        payload: { favorite: true },
      });
      expect(anon.statusCode).toBe(401);
    });

    it('favorite junto com outros campos aplica tudo (estado ainda guardado por 409)', async () => {
      const e = await ep({ state: 'draft' });
      const res = await patch(e.id, { favorite: true, title: 'Novo' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ favorite: true, title: 'Novo' });
      const p = await ep({ state: 'processing' });
      expect((await patch(p.id, { favorite: true, state: 'published' })).statusCode).toBe(409);
      expect((await row(p.id)).favorite).toBe(false);
    });

    it('DTO traz favorite na lista, no detalhe e no padrão false', async () => {
      const a = await ep({ title: 'A' });
      const b = await ep({ title: 'B' });
      await fav(a.id, true);
      const items = (await list()) as unknown as { id: string; favorite: boolean }[];
      expect(items.find((i) => i.id === a.id)?.favorite).toBe(true);
      expect(items.find((i) => i.id === b.id)?.favorite).toBe(false);
      expect((await get(`/api/episodes/${a.id}`)).json().favorite).toBe(true);
      expect((await get(`/api/episodes/${b.id}`)).json().favorite).toBe(false);
    });

    it('GET ?favorite=true filtra e combina com q, topicId e status; só publicados', async () => {
      const [topic] = await db().insert(topics).values({ name: 'Tema' }).returning();
      const a = await ep({ title: 'Café forte', topicId: topic!.id });
      const b = await ep({ title: 'Café fraco' });
      const c = await ep({ title: 'Chá', topicId: topic!.id });
      const d = await ep({ title: 'Rascunho favorito', state: 'draft' });
      for (const x of [a, b, c, d]) await fav(x.id, true);
      await db().insert(progress).values({ episodeId: a.id, positionSeconds: 10 });
      const titles = async (qs: string) => (await list(qs)).map((e) => e.title).sort();
      expect(await titles('?favorite=true')).toEqual(['Café forte', 'Café fraco', 'Chá']);
      expect(await titles('?favorite=true&q=cafe')).toEqual(['Café forte', 'Café fraco']);
      expect(await titles(`?favorite=true&topicId=${topic!.id}`)).toEqual(['Café forte', 'Chá']);
      expect(await titles('?favorite=true&status=inprogress')).toEqual(['Café forte']);
      expect(await titles('?favorite=true&includeDrafts=true')).toContain('Rascunho favorito');
      await fav(b.id, false);
      expect(await titles('?favorite=true')).toEqual(['Café forte', 'Chá']);
      expect((await get('/api/episodes?favorite=talvez')).statusCode).toBe(422);
    });

    it('a lista favorita sai do mais recente favoritado para o mais antigo', async () => {
      const a = await ep({ title: 'A' });
      const b = await ep({ title: 'B' });
      const c = await ep({ title: 'C' });
      for (const x of [b, c, a]) {
        await fav(x.id, true);
        await new Promise((r) => setTimeout(r, 10));
      }
      expect((await list('?favorite=true')).map((e) => e.title)).toEqual(['A', 'C', 'B']);
    });

    it('home.favorites: só publicados, no máximo 10, mais recentes primeiro; demais campos intactos', async () => {
      const home = async () =>
        (await get('/api/home')).json() as {
          favorites: { id: string; title: string; favorite: boolean }[];
          newest: { id: string; favorite: boolean }[];
          noTopicCount: number;
        };
      expect((await home()).favorites).toEqual([]);
      const rows: Awaited<ReturnType<typeof ep>>[] = [];
      for (let i = 0; i < 12; i++) rows.push(await ep({ title: `E${i}` }));
      const hidden = await ep({ title: 'Rascunho', state: 'draft' });
      await fav(hidden.id, true);
      for (const r of rows) {
        await fav(r.id, true);
        await new Promise((x) => setTimeout(x, 5));
      }
      const h = await home();
      expect(h.favorites).toHaveLength(10);
      expect(h.favorites.map((f) => f.title)).toEqual(rows.slice(2).reverse().map((r) => r.title));
      expect(h.favorites.every((f) => f.favorite)).toBe(true);
      expect(h.favorites.some((f) => f.title === 'Rascunho')).toBe(false);
      expect(h.newest.every((n) => typeof n.favorite === 'boolean')).toBe(true);
      expect(h.noTopicCount).toBe(12);
    });

    it('DELETE de um favorito o remove de tudo', async () => {
      const e = await ep();
      await fav(e.id, true);
      const del = await t.app.inject({ method: 'DELETE', url: `/api/episodes/${e.id}`, headers: { cookie } });
      expect(del.statusCode).toBe(204);
      expect((await list('?favorite=true')).length).toBe(0);
    });
  });

  it('GET /api/episodes/:id: 404 para id inexistente ou inválido', async () => {
    expect((await get('/api/episodes/00000000-0000-4000-8000-000000000009')).statusCode).toBe(404);
    expect((await get('/api/episodes/abc')).statusCode).toBe(404);
  });
});
