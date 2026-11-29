import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { EpisodeDTO, ProgressDTO, TopicDTO } from '@appodcast/shared';
import { createTestApp, insertEpisode } from '../test/helpers.js';
import { progress, topics } from '../db/schema.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

describe('progresso e home', () => {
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

  const put = (id: string, payload: unknown) =>
    t.app.inject({
      method: 'PUT',
      url: `/api/progress/${id}`,
      headers: { cookie },
      payload: payload as object,
    });
  const post = (url: string) => t.app.inject({ method: 'POST', url, headers: { cookie } });
  const get = (url: string) => t.app.inject({ method: 'GET', url, headers: { cookie } });

  it('exige autenticação', async () => {
    const ep = await insertEpisode(t.app.db, { durationSeconds: 100 });
    const r = await t.app.inject({
      method: 'PUT',
      url: `/api/progress/${ep.id}`,
      payload: { positionSeconds: 1, clientUpdatedAt: 1 },
    });
    expect(r.statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/progress' })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/home' })).statusCode).toBe(401);
  });

  it('PUT: valida id, corpo e existência do episódio', async () => {
    expect((await put('nao-uuid', { positionSeconds: 1, clientUpdatedAt: 1 })).statusCode).toBe(404);
    const ep = await insertEpisode(t.app.db, { durationSeconds: 100 });
    const bad = await put(ep.id, { positionSeconds: -1, clientUpdatedAt: 1 });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error).toBe('validation_error');
    expect((await put(randomUUID(), { positionSeconds: 1, clientUpdatedAt: 1 })).statusCode).toBe(404);
    expect((await post(`/api/progress/${randomUUID()}/reset`)).statusCode).toBe(404);
    expect((await post(`/api/progress/${randomUUID()}/complete`)).statusCode).toBe(404);
  });

  it('PUT grava e devolve ProgressDTO; escrita mais antiga é ignorada', async () => {
    const ep = await insertEpisode(t.app.db, { durationSeconds: 100 });
    const now = Date.now();
    const a = await put(ep.id, { positionSeconds: 30, clientUpdatedAt: now - 1000 });
    expect(a.statusCode).toBe(200);
    const dto = a.json<ProgressDTO>();
    expect(dto).toMatchObject({ episodeId: ep.id, positionSeconds: 30, completed: false, playCount: 0 });
    expect(dto.clientUpdatedAt).toBe(now - 1000);
    const stale = await put(ep.id, { positionSeconds: 5, clientUpdatedAt: now - 5000 });
    expect(stale.statusCode).toBe(200);
    expect(stale.json<ProgressDTO>().positionSeconds).toBe(30);
  });

  it('clientUpdatedAt 10 dias no futuro vira agora e escrita seguinte posterior é aceita', async () => {
    const ep = await insertEpisode(t.app.db, { durationSeconds: 100 });
    const before = Date.now();
    const a = await put(ep.id, { positionSeconds: 10, clientUpdatedAt: before + 10 * 86_400_000 });
    const stored = a.json<ProgressDTO>().clientUpdatedAt;
    expect(stored).toBeGreaterThanOrEqual(before);
    expect(stored).toBeLessThanOrEqual(Date.now());
    await new Promise((r) => setTimeout(r, 5));
    const b = await put(ep.id, { positionSeconds: 20, clientUpdatedAt: Date.now() });
    expect(b.json<ProgressDTO>().positionSeconds).toBe(20);
  });

  it('96% conclui (playCount 1); nova escrita com 10 s mantém concluído e playCount', async () => {
    const ep = await insertEpisode(t.app.db, { durationSeconds: 100 });
    const now = Date.now();
    const a = await put(ep.id, { positionSeconds: 96, clientUpdatedAt: now - 100 });
    expect(a.json<ProgressDTO>()).toMatchObject({ completed: true, playCount: 1 });
    const b = await put(ep.id, { positionSeconds: 10, clientUpdatedAt: now - 50 });
    expect(b.json<ProgressDTO>()).toMatchObject({ completed: true, playCount: 1, positionSeconds: 10 });
    const dto = (await get(`/api/episodes/${ep.id}`)).json<EpisodeDTO>();
    expect(dto.listenStatus).toBe('heard');
  });

  it('reset depois de concluído vira unheard e vale mesmo com escrita antiga enviada depois', async () => {
    const ep = await insertEpisode(t.app.db, { durationSeconds: 100 });
    const old = Date.now() - 60_000;
    await put(ep.id, { positionSeconds: 97, clientUpdatedAt: old });
    const r = await post(`/api/progress/${ep.id}/reset`);
    expect(r.statusCode).toBe(200);
    expect(r.json<ProgressDTO>()).toMatchObject({ positionSeconds: 0, completed: false, playCount: 1 });
    const late = await put(ep.id, { positionSeconds: 80, clientUpdatedAt: old + 1000 });
    expect(late.json<ProgressDTO>()).toMatchObject({ positionSeconds: 0, completed: false });
    expect((await get(`/api/episodes/${ep.id}`)).json<EpisodeDTO>().listenStatus).toBe('unheard');
  });

  it('complete marca concluído na duração e só conta uma vez', async () => {
    const ep = await insertEpisode(t.app.db, { durationSeconds: 100 });
    const a = await post(`/api/progress/${ep.id}/complete`);
    expect(a.json<ProgressDTO>()).toMatchObject({ positionSeconds: 100, completed: true, playCount: 1 });
    const b = await post(`/api/progress/${ep.id}/complete`);
    expect(b.json<ProgressDTO>()).toMatchObject({ completed: true, playCount: 1 });
  });

  it('GET /api/progress lista todas as linhas', async () => {
    const e1 = await insertEpisode(t.app.db, { durationSeconds: 100 });
    const e2 = await insertEpisode(t.app.db, { durationSeconds: 100 });
    await put(e1.id, { positionSeconds: 5, clientUpdatedAt: Date.now() - 10 });
    await put(e2.id, { positionSeconds: 6, clientUpdatedAt: Date.now() - 10 });
    const r = await get('/api/progress');
    expect(r.statusCode).toBe(200);
    expect(
      r
        .json<ProgressDTO[]>()
        .map((p) => p.episodeId)
        .sort(),
    ).toEqual([e1.id, e2.id].sort());
  });

  it('dois PUT simultâneos: vence o clientUpdatedAt mais novo, em qualquer ordem de chegada', async () => {
    for (let i = 0; i < 8; i++) {
      const ep = await insertEpisode(t.app.db, { durationSeconds: 1000 });
      const base = Date.now() - 10_000;
      const older = { positionSeconds: 100, clientUpdatedAt: base };
      const newer = { positionSeconds: 200, clientUpdatedAt: base + 500 };
      const calls =
        i % 2 === 0 ? [put(ep.id, newer), put(ep.id, older)] : [put(ep.id, older), put(ep.id, newer)];
      const res = await Promise.all(calls);
      for (const r of res) expect(r.statusCode).toBe(200);
      const [row] = await t.app.db.select().from(progress).where(eq(progress.episodeId, ep.id));
      expect(row?.positionSeconds).toBe(200);
      expect(row?.clientUpdatedAt).toBe(base + 500);
    }
  });

  describe('home', () => {
    it('continueListening: só publicados em andamento (lastPlayedAt desc); newest: só publicados não ouvidos', async () => {
      const [topic] = await t.app.db.insert(topics).values({ name: 'Tema' }).returning();
      const a = await insertEpisode(t.app.db, { title: 'A', durationSeconds: 100, topicId: topic!.id });
      const b = await insertEpisode(t.app.db, { title: 'B', durationSeconds: 100 });
      const heard = await insertEpisode(t.app.db, { title: 'Ouvido', durationSeconds: 100 });
      const fresh = await insertEpisode(t.app.db, { title: 'Novo', durationSeconds: 100 });
      const draft = await insertEpisode(t.app.db, { title: 'Rascunho', state: 'draft', durationSeconds: 100 });
      const proc = await insertEpisode(t.app.db, { title: 'Processando', state: 'processing' });
      const now = Date.now();
      await put(a.id, { positionSeconds: 10, clientUpdatedAt: now - 300 });
      await put(b.id, { positionSeconds: 20, clientUpdatedAt: now - 200 });
      await put(heard.id, { positionSeconds: 99, clientUpdatedAt: now - 100 });
      // rascunho com progresso não pode aparecer em lugar nenhum
      await t.app.db
        .insert(progress)
        .values({ episodeId: draft.id, positionSeconds: 5, clientUpdatedAt: now });
      // força a ordem de lastPlayedAt: A mais recente que B
      await t.app.db
        .update(progress)
        .set({ lastPlayedAt: new Date(now + 5000) })
        .where(eq(progress.episodeId, a.id));
      await t.app.db
        .update(progress)
        .set({ lastPlayedAt: new Date(now) })
        .where(eq(progress.episodeId, b.id));

      const r = await get('/api/home');
      expect(r.statusCode).toBe(200);
      const body = r.json<{ continueListening: EpisodeDTO[]; newest: EpisodeDTO[]; topics: TopicDTO[] }>();
      expect(body.continueListening.map((e) => e.title)).toEqual(['A', 'B']);
      expect(body.newest.map((e) => e.id)).toEqual([fresh.id]);
      const all = [...body.continueListening, ...body.newest].map((e) => e.id);
      for (const x of [draft.id, proc.id, heard.id]) expect(all).not.toContain(x);
      expect(body.topics).toHaveLength(1);
      expect(body.topics[0]).toMatchObject({ id: topic!.id, episodeCount: 1 });
    });

    it('noTopicCount conta só publicados sem tema', async () => {
      const [topic] = await t.app.db.insert(topics).values({ name: 'T' }).returning();
      expect((await get('/api/home')).json<{ noTopicCount: number }>().noTopicCount).toBe(0);
      await insertEpisode(t.app.db, { title: 'com tema', topicId: topic!.id });
      await insertEpisode(t.app.db, { title: 'rascunho solto', state: 'draft' });
      expect((await get('/api/home')).json<{ noTopicCount: number }>().noTopicCount).toBe(0);
      await insertEpisode(t.app.db, { title: 'solto 1' });
      await insertEpisode(t.app.db, { title: 'solto 2' });
      expect((await get('/api/home')).json<{ noTopicCount: number }>().noTopicCount).toBe(2);
    });

    it('limita a 10 itens por lista', async () => {
      for (let i = 0; i < 12; i++) await insertEpisode(t.app.db, { title: `E${i}`, durationSeconds: 100 });
      const body = (await get('/api/home')).json<{ newest: EpisodeDTO[] }>();
      expect(body.newest).toHaveLength(10);
    });
  });
});
