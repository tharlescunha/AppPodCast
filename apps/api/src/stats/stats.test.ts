import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import type { ListeningStatsDTO } from '@appodcast/shared';
import { createTestApp } from '../test/helpers.js';
import { listenBatches, listenStats, topics } from '../db/schema.js';
import { computeStreak, dayInAcceptedWindow, fillDays, isValidTimeZone, localDay } from './rules.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

describe('regras puras de estatísticas', () => {
  it('localDay respeita o fuso na virada do dia', () => {
    const at = new Date('2026-11-29T02:30:00Z');
    expect(localDay(at, 'UTC')).toBe('2026-11-29');
    expect(localDay(at, 'America/Sao_Paulo')).toBe('2026-11-28');
    expect(localDay(at, 'Pacific/Kiritimati')).toBe('2026-11-29');
    expect(localDay(new Date('2026-11-29T23:30:00Z'), 'Pacific/Kiritimati')).toBe('2026-11-30');
  });
  it('isValidTimeZone', () => {
    expect(isValidTimeZone('America/Sao_Paulo')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });
  it('dayInAcceptedWindow: +2 dias e -400 dias', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    expect(dayInAcceptedWindow('2026-12-01', now)).toBe(true);
    expect(dayInAcceptedWindow('2026-12-02', now)).toBe(false);
    expect(dayInAcceptedWindow('2025-10-25', now)).toBe(true); // 400 dias
    expect(dayInAcceptedWindow('2025-10-24', now)).toBe(false);
  });
  it('fillDays zera os dias sem escuta, em ordem ascendente', () => {
    const out = fillDays(new Map([['2026-11-28', 90]]), '2026-11-29', 3);
    expect(out).toEqual([
      { day: '2026-11-27', seconds: 0 },
      { day: '2026-11-28', seconds: 90 },
      { day: '2026-11-29', seconds: 0 },
    ]);
  });
  describe('computeStreak', () => {
    const m = (o: Record<string, number>) => new Map(Object.entries(o));
    it('hoje com mínimo conta hoje', () => {
      expect(computeStreak(m({ '2026-11-29': 60, '2026-11-28': 100, '2026-11-27': 61 }), '2026-11-29')).toBe(3);
    });
    it('hoje abaixo do mínimo: termina ontem', () => {
      expect(computeStreak(m({ '2026-11-29': 59, '2026-11-28': 100, '2026-11-27': 100 }), '2026-11-29')).toBe(2);
    });
    it('ontem também em branco: zero', () => {
      expect(computeStreak(m({ '2026-11-29': 10, '2026-11-27': 500 }), '2026-11-29')).toBe(0);
    });
    it('buraco quebra a sequência', () => {
      expect(computeStreak(m({ '2026-11-29': 60, '2026-11-28': 59, '2026-11-27': 600 }), '2026-11-29')).toBe(1);
    });
    it('vazio: zero', () => {
      expect(computeStreak(new Map(), '2026-11-29')).toBe(0);
    });
  });
});

describe('API de estatísticas de escuta', () => {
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
  afterEach(() => {
    vi.useRealTimers();
  });

  const today = () => localDay(new Date(), 'UTC');
  const post = (payload: unknown, headers: Record<string, string> = {}) =>
    t.app.inject({
      method: 'POST',
      url: '/api/stats/listening',
      headers: { cookie, ...headers },
      payload: payload as object,
    });
  const get = (qs = '') => t.app.inject({ method: 'GET', url: `/api/stats/listening${qs}`, headers: { cookie } });
  // today()/dayAgo() são datas UTC: o padrão do servidor (America/Sao_Paulo) discordaria entre 21h e 0h de Brasília
  const getUtc = (qs = '') => get(qs ? `${qs}&tz=UTC` : '?tz=UTC');
  const batch = (entries: unknown[], batchId = randomUUID()) => ({ batchId, entries });
  const dayAgo = (n: number) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  };
  const entry = (day: string, seconds: number, topicId: string | null = null) => ({ day, topicId, seconds });
  const makeTopic = async (name: string) => (await t.app.db.insert(topics).values({ name }).returning())[0]!;

  it('exige autenticação (401) em ambos os métodos', async () => {
    const p = await t.app.inject({
      method: 'POST',
      url: '/api/stats/listening',
      payload: batch([entry(today(), 5)]),
    });
    expect(p.statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/stats/listening' })).statusCode).toBe(401);
  });

  it('CSRF: Sec-Fetch-Site cross-site é 403; same-origin passa', async () => {
    const body = batch([entry(today(), 5)]);
    expect((await post(body, { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await post(body, { 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
  });

  it('só aceita JSON: 415 para form/texto e 422 para corpo que não é objeto', async () => {
    const form = await t.app.inject({
      method: 'POST',
      url: '/api/stats/listening',
      headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'batchId=x',
    });
    expect(form.statusCode).toBe(415);
    const txt = await t.app.inject({
      method: 'POST',
      url: '/api/stats/listening',
      headers: { cookie, 'content-type': 'text/plain' },
      payload: '{}',
    });
    expect(txt.statusCode).toBe(415);
    const arr = await t.app.inject({
      method: 'POST',
      url: '/api/stats/listening',
      headers: { cookie, 'content-type': 'application/json' },
      payload: '[]',
    });
    expect(arr.statusCode).toBe(422);
  });

  it('matriz de validação (422, nada gravado)', async () => {
    const ok = entry(today(), 30);
    const cases: unknown[] = [
      {},
      { batchId: 'x', entries: [ok] },
      batch([]),
      batch(Array.from({ length: 101 }, () => ok)),
      batch([{ ...ok, seconds: 0 }]),
      batch([{ ...ok, seconds: -5 }]),
      batch([{ ...ok, seconds: 2.5 }]),
      batch([{ ...ok, seconds: 86_401 }]),
      batch([{ ...ok, day: '2026-02-30' }]),
      batch([{ ...ok, day: 'ontem' }]),
      batch([{ ...ok, topicId: 'nao-uuid' }]),
      batch([entry(dayAgo(-3), 30)]), // 3 dias no futuro
      batch([entry(dayAgo(401), 30)]),
      batch([ok, entry(dayAgo(401), 30)]), // uma entrada ruim derruba o lote inteiro
    ];
    for (const c of cases) {
      const r = await post(c);
      expect(r.statusCode, JSON.stringify(c).slice(0, 80)).toBe(422);
      expect(r.json().error).toBe('validation_error');
    }
    expect(await t.app.db.select().from(listenStats)).toHaveLength(0);
    expect(await t.app.db.select().from(listenBatches)).toHaveLength(0);
  });

  it('limites aceitos: 100 entradas, 86 400 s, +2 dias e 400 dias', async () => {
    const entries = Array.from({ length: 100 }, (_v, i) => entry(dayAgo(i % 5), 86_400));
    expect((await post(batch(entries))).statusCode).toBe(200);
    expect((await post(batch([entry(dayAgo(-2), 10)]))).statusCode).toBe(200);
    expect((await post(batch([entry(dayAgo(400), 10)]))).statusCode).toBe(200);
  });

  it('soma por (dia, tema) com ON CONFLICT e agrega entradas repetidas no mesmo lote', async () => {
    const tp = await makeTopic('Física');
    const d = today();
    expect((await post(batch([entry(d, 100, tp.id), entry(d, 20, tp.id), entry(d, 7)]))).json()).toEqual({ ok: true });
    expect((await post(batch([entry(d, 50, tp.id), entry(d, 3)]))).json()).toEqual({ ok: true });
    const rows = await t.app.db.select().from(listenStats);
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.topicId === tp.id)?.seconds).toBe(170);
    expect(rows.find((r) => r.topicId === null)?.seconds).toBe(10);
  });

  it('lote repetido (mesmo batchId) não soma de novo', async () => {
    const body = batch([entry(today(), 100)]);
    expect((await post(body)).json()).toEqual({ ok: true });
    const again = await post(body);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual({ ok: true, duplicate: true });
    expect((await getUtc()).json<ListeningStatsDTO>().totalSeconds).toBe(100);
  });

  it('lotes simultâneos com o mesmo batchId somam uma vez só', async () => {
    const body = batch([entry(today(), 40)]);
    const rs = await Promise.all([post(body), post(body), post(body)]);
    expect(rs.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    expect(rs.filter((r) => r.json().duplicate).length).toBe(2);
    expect((await getUtc()).json<ListeningStatsDTO>().totalSeconds).toBe(40);
  });

  it('lotes com mais de 60 dias são esquecidos na próxima escrita', async () => {
    const old = randomUUID();
    await t.app.db.insert(listenBatches).values({ batchId: old, createdAt: new Date(Date.now() - 61 * 86_400_000) });
    const mid = randomUUID();
    await t.app.db.insert(listenBatches).values({ batchId: mid, createdAt: new Date(Date.now() - 15 * 86_400_000) });
    const fresh = randomUUID();
    await t.app.db.insert(listenBatches).values({ batchId: fresh });
    await post(batch([entry(today(), 5)]));
    const ids = (await t.app.db.select().from(listenBatches)).map((r) => r.batchId);
    expect(ids).not.toContain(old);
    expect(ids).toContain(fresh);
    expect(ids).toContain(mid); // 15 dias ainda é lembrado
  });

  it('tema desconhecido vira "sem tema"', async () => {
    await post(batch([entry(today(), 60, randomUUID())]));
    const rows = await t.app.db.select().from(listenStats);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.topicId).toBeNull();
  });

  it('tema apagado depois: o histórico sobrevive como "Sem tema"', async () => {
    const tp = await makeTopic('Química');
    await post(batch([entry(today(), 120, tp.id)]));
    await t.app.db.delete(topics).where(eq(topics.id, tp.id));
    const dto = (await getUtc()).json<ListeningStatsDTO>();
    expect(dto.totalSeconds).toBe(120);
    expect(dto.topics).toEqual([{ topicId: null, name: 'Sem tema', seconds: 120 }]);
    // e o dia/tema nulo continua somando na mesma linha
    await post(batch([entry(today(), 30)]));
    expect(await t.app.db.select().from(listenStats)).toHaveLength(1);
  });

  describe('apagar tema com estatísticas (DELETE /api/topics/:id)', () => {
    const del = (id: string) => t.app.inject({ method: 'DELETE', url: `/api/topics/${id}`, headers: { cookie } });
    const rowsOf = async () =>
      (await t.app.db.select().from(listenStats)).map((r) => `${r.day}|${r.topicId ?? 'null'}|${r.seconds}`).sort();

    it('mescla no balde "sem tema" quando já existe linha nula no mesmo dia', async () => {
      const a = await makeTopic('A');
      const d = today();
      const ep = await t.app.db.execute(sql`insert into episodes (title, state, topic_id) values ('E', 'published', ${a.id}) returning id`);
      await post(batch([entry(d, 100, a.id), entry(d, 7), entry(dayAgo(1), 50, a.id)]));
      const r = await del(a.id);
      expect(r.statusCode).toBe(204);
      expect(await t.app.db.select().from(topics).where(eq(topics.id, a.id))).toHaveLength(0);
      expect(await rowsOf()).toEqual([`${d}|null|107`, `${dayAgo(1)}|null|50`].sort());
      const [e] = await t.app.db.execute(sql`select topic_id from episodes where id = ${(ep as unknown as { id: string }[])[0]!.id}`);
      expect((e as { topic_id: string | null }).topic_id).toBeNull();
    });

    it('dois temas apagados em sequência no mesmo dia', async () => {
      const a = await makeTopic('A');
      const b = await makeTopic('B');
      const d = today();
      await post(batch([entry(d, 10, a.id), entry(d, 20, b.id), entry(d, 1)]));
      expect((await del(a.id)).statusCode).toBe(204);
      expect((await del(b.id)).statusCode).toBe(204);
      expect(await rowsOf()).toEqual([`${d}|null|31`]);
    });
  });

  it('GET: zera dias faltantes, ordena temas e calcula total', async () => {
    const a = await makeTopic('A');
    const b = await makeTopic('B');
    await post(batch([entry(dayAgo(1), 600, a.id), entry(dayAgo(3), 1200, b.id), entry(today(), 30)]));
    const dto = (await getUtc('?days=7')).json<ListeningStatsDTO>();
    expect(dto.days).toHaveLength(7);
    expect(dto.days.map((d) => d.day)).toEqual([...dto.days.map((d) => d.day)].sort());
    expect(dto.days.at(-1)).toEqual({ day: today(), seconds: 30 });
    expect(dto.days.filter((d) => d.seconds === 0)).toHaveLength(4);
    expect(dto.totalSeconds).toBe(1830);
    expect(dto.topics.map((x) => [x.name, x.seconds])).toEqual([
      ['B', 1200],
      ['A', 600],
      ['Sem tema', 30],
    ]);
  });

  it('GET: janela de days limita total e temas, mas a sequência olha além', async () => {
    const a = await makeTopic('A');
    const entries = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => entry(dayAgo(i), 120, a.id));
    await post(batch(entries));
    const dto = (await getUtc('?days=3')).json<ListeningStatsDTO>();
    expect(dto.days).toHaveLength(3);
    expect(dto.totalSeconds).toBe(360);
    expect(dto.topics).toEqual([{ topicId: a.id, name: 'A', seconds: 360 }]);
    expect(dto.streakDays).toBe(9);
  });

  it('GET: sem dados', async () => {
    const dto = (await getUtc()).json<ListeningStatsDTO>();
    expect(dto).toMatchObject({ topics: [], totalSeconds: 0, streakDays: 0 });
    expect(dto.days).toHaveLength(30);
  });

  it('GET: valida days e tz', async () => {
    for (const qs of ['?days=0', '?days=366', '?days=abc', '?days=1.5', '?tz=Mars/Olympus', '?tz=']) {
      expect((await get(qs)).statusCode, qs).toBe(422);
    }
    expect((await get('?days=365')).statusCode).toBe(200);
    expect((await get('?days=1&tz=UTC')).statusCode).toBe(200);
  });

  it('tz: "hoje" muda na virada do dia do aparelho', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-29T02:30:00Z') });
    await post(batch([entry('2026-11-28', 300), entry('2026-11-29', 30)]));
    // Sao Paulo ainda esta em 28/11 (23:30)
    const sp = (await get('?days=2&tz=America/Sao_Paulo')).json<ListeningStatsDTO>();
    expect(sp.days).toEqual([
      { day: '2026-11-27', seconds: 0 },
      { day: '2026-11-28', seconds: 300 },
    ]);
    expect(sp.streakDays).toBe(1);
    // UTC já virou: hoje (29/11) tem só 30 s, a sequência termina ontem
    const utc = (await get('?days=2&tz=UTC')).json<ListeningStatsDTO>();
    expect(utc.days).toEqual([
      { day: '2026-11-28', seconds: 300 },
      { day: '2026-11-29', seconds: 30 },
    ]);
    expect(utc.streakDays).toBe(1);
    // fuso à frente: hoje já é 29/11 as 16:30; o padrão sem tz usa Sao Paulo
    const def = (await get('?days=1')).json<ListeningStatsDTO>();
    expect(def.days).toEqual([{ day: '2026-11-28', seconds: 300 }]);
  });

  it('streak: hoje abaixo do mínimo mantém a de ontem; dia em branco zera', async () => {
    await post(batch([entry(dayAgo(1), 60), entry(dayAgo(2), 61), entry(today(), 59)]));
    expect((await get('?tz=UTC')).json<ListeningStatsDTO>().streakDays).toBe(2);
    await post(batch([entry(today(), 1)])); // hoje chega a 60
    expect((await get('?tz=UTC')).json<ListeningStatsDTO>().streakDays).toBe(3);
    await t.reset();
    cookie = await t.login();
    await post(batch([entry(dayAgo(2), 600), entry(today(), 600)]));
    expect((await get('?tz=UTC')).json<ListeningStatsDTO>().streakDays).toBe(1);
  });

  it('o banco recusa duas linhas para o mesmo (dia, tema), inclusive tema nulo', async () => {
    await t.app.db.insert(listenStats).values({ day: today(), topicId: null, seconds: 1 });
    await expect(t.app.db.insert(listenStats).values({ day: today(), topicId: null, seconds: 1 })).rejects.toThrow();
    await t.app.db.execute(sql`select 1`);
  });
});
