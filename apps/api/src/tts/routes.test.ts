import { Writable } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { TTS_MAX_CHARS } from '@appodcast/shared';
import { createTestApp, insertEpisode } from '../test/helpers.js';
import { episodes, ttsJobs } from '../db/schema.js';
import { startFakeTts, type FakeTts } from './fake-tts.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

let t: T;
let fake: FakeTts;
let cookie: string;
let logs = '';

beforeAll(async () => {
  fake = await startFakeTts();
  const sink = new Writable({
    write(chunk, _enc, cb) {
      logs += chunk.toString();
      cb();
    },
  });
  t = await createTestApp({ ttsUrl: fake.url, logLevel: 'info' }, { logStream: sink });
});
afterAll(async () => {
  await t.app.close();
  await fake.close();
});
beforeEach(async () => {
  await t.reset();
  cookie = await t.login();
  logs = '';
});
afterEach(() => {
  fake.mode = 'ok';
});

const post = (payload: unknown, headers: Record<string, string> = { cookie }) =>
  t.app.inject({ method: 'POST', url: '/api/tts', headers, payload: payload as object });
const counts = async () => ({
  episodes: (await t.app.db.select().from(episodes)).length,
  jobs: (await t.app.db.select().from(ttsJobs)).length,
});

describe('GET /api/tts/status', () => {
  it('exige login', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/tts/status' })).statusCode).toBe(401);
  });

  it('disponível: vozes (id e nome) e limite', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/tts/status', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      available: true,
      voices: [
        { id: 'pt_BR-faber-medium', name: 'Faber' },
        { id: 'pt_BR-cadu-medium', name: 'Cadu' },
      ],
      limits: { maxChars: 60000 },
    });
  });

  it('serviço fora do ar ou desligado: 200 com available:false e como habilitar (nunca erro)', async () => {
    const off = await createTestApp({ ttsUrl: 'http://127.0.0.1:1' });
    const c = await off.login();
    const res = await off.app.inject({ method: 'GET', url: '/api/tts/status', headers: { cookie: c } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ available: false, limits: { maxChars: TTS_MAX_CHARS } });
    expect(res.json().hint).toContain('docker compose --profile tts up -d --build');
    expect(res.json().voices).toBeUndefined();
    await off.app.close();

    const disabled = await createTestApp({ ttsUrl: undefined });
    const c2 = await disabled.login();
    const res2 = await disabled.app.inject({ method: 'GET', url: '/api/tts/status', headers: { cookie: c2 } });
    expect(res2.statusCode).toBe(200);
    expect(res2.json().available).toBe(false);
    await disabled.app.close();
  });
});

describe('POST /api/tts', () => {
  it('exige login e JSON', async () => {
    expect((await post({ title: 'a', text: 'b' }, {})).statusCode).toBe(401);
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/tts',
      headers: { cookie, 'content-type': 'text/plain' },
      payload: 'title=a&text=b',
    });
    expect(res.statusCode).toBe(415);
    const arr = await t.app.inject({ method: 'POST', url: '/api/tts', headers: { cookie }, payload: [] as never });
    expect([415, 422]).toContain(arr.statusCode);
    expect(await counts()).toEqual({ episodes: 0, jobs: 0 });
  });

  it('cria episódio `processing` com as notas = texto original (Markdown) e o job', async () => {
    const text = '# Título\n\nUm parágrafo **forte** com [link](https://x.y).\n\n- item um\n- item dois';
    const res = await post({ title: '  Estudo de TTS ', text: `${text}\r\n` });
    expect(res.statusCode).toBe(201);
    const dto = res.json();
    expect(dto).toMatchObject({
      title: '  Estudo de TTS ',
      state: 'processing',
      notes: text,
      topicId: null,
      ttsProgress: { done: 0, total: 1 },
      durationSeconds: null,
    });
    const [job] = await t.app.db.select().from(ttsJobs);
    expect(job).toMatchObject({
      episodeId: dto.id,
      voice: 'pt_BR-faber-medium',
      text,
      status: 'queued',
      totalChunks: 1,
      doneChunks: 0,
    });
    // aparece na listagem do painel com o progresso
    const list = await t.app.inject({
      method: 'GET',
      url: '/api/episodes?includeDrafts=true',
      headers: { cookie },
    });
    expect(list.json().items[0]).toMatchObject({ id: dto.id, ttsProgress: { done: 0, total: 1 } });
  });

  it('tema opcional (vai para o fim da lista) e voz escolhida', async () => {
    const topic = (
      await t.app.inject({ method: 'POST', url: '/api/topics', headers: { cookie }, payload: { name: 'Tema' } })
    ).json();
    await insertEpisode(t.app.db, { topicId: topic.id, order: 3 });
    const res = await post({ title: 'a', text: 'Olá mundo.', topicId: topic.id, voice: 'pt_BR-cadu-medium' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ topicId: topic.id, order: 4 });
    expect((await t.app.db.select().from(ttsJobs))[0]?.voice).toBe('pt_BR-cadu-medium');
  });

  it('total de blocos reflete o tamanho do texto', async () => {
    const text = Array.from({ length: 30 }, (_, i) => `Frase número ${i} com um pouco de texto aqui.`).join(' ');
    const res = await post({ title: 'a', text });
    expect(res.json().ttsProgress.total).toBe(2);
  });

  it('validação: 422 para título/texto/tema/voz inválidos, sem criar nada', async () => {
    const cases: [unknown, string?][] = [
      [{ text: 'a' }],
      [{ title: 'a' }],
      [{ title: '', text: 'a' }],
      [{ title: 'a'.repeat(201), text: 'a' }],
      [{ title: 'a\u0000', text: 'a' }],
      [{ title: 'a', text: '   ' }],
      [{ title: 'a', text: 'a\u0000b' }],
      [{ title: 'a', text: 'a'.repeat(TTS_MAX_CHARS + 1) }],
      [{ title: 'a', text: 'a', extra: 1 }],
      [{ title: 'a', text: 'a', topicId: 'nao-uuid' }],
      [{ title: 'a', text: 'a', topicId: '3f1f4b52-8f2d-4d79-9d49-6c0d9a7f2a11' }, 'topicId'],
      [{ title: 'a', text: 'a', voice: 'voz-inexistente' }, 'voice'],
      [{ title: 'a', text: '```\ncodigo\n```' }, 'text'],
    ];
    for (const [payload, field] of cases) {
      const res = await post(payload);
      expect(res.statusCode, JSON.stringify(payload).slice(0, 80)).toBe(422);
      expect(res.json().error).toBe('validation_error');
      if (field) expect(res.json().details.fieldErrors[field]).toBeTruthy();
    }
    expect(await counts()).toEqual({ episodes: 0, jobs: 0 });
  });

  it('aceita o texto no limite exato (60 000 caracteres)', async () => {
    const base = 'Esta é uma frase de exemplo para o teste. ';
    const text = base.repeat(Math.ceil(TTS_MAX_CHARS / base.length)).slice(0, TTS_MAX_CHARS);
    const res = await post({ title: 'grande', text });
    expect(res.statusCode).toBe(201);
    expect(res.json().ttsProgress.total).toBeGreaterThanOrEqual(60);
  });

  it('serviço fora do ar: 503 tts_indisponivel com como habilitar e NADA é criado', async () => {
    const off = await createTestApp({ ttsUrl: 'http://127.0.0.1:1' });
    const c = await off.login();
    const res = await off.app.inject({
      method: 'POST',
      url: '/api/tts',
      headers: { cookie: c },
      payload: { title: 'a', text: 'Olá.' },
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error).toBe('tts_indisponivel');
    expect(res.json().message).toContain('docker compose --profile tts up -d --build');
    expect((await off.app.db.select().from(episodes)).length).toBe(0);
    expect((await off.app.db.select().from(ttsJobs)).length).toBe(0);
    await off.app.close();
  });

  it('título e texto nunca aparecem no log', async () => {
    const res = await post({ title: 'TITULO-SECRETO-XYZ', text: 'TEXTO-SECRETO-ABC é longo.' });
    expect(res.statusCode).toBe(201);
    await post({ title: 'TITULO-SECRETO-XYZ', text: '' });
    expect(logs).not.toContain('SECRETO');
    expect(logs).toContain('tts: episódio criado'); // ids e contagens sim
  });
});

describe('retry de episódios de texto para áudio', () => {
  it('episódio sem job em erro continua indo direto para a conversão', async () => {
    const ep = await insertEpisode(t.app.db, { state: 'error', errorMessage: 'x' });
    const res = await t.app.inject({ method: 'POST', url: `/api/episodes/${ep.id}/retry`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(res.json().state).toBe('processing');
    expect(res.json().ttsProgress).toBeUndefined();
  });

  it('erro depois da síntese (job concluído, conversão falhou) não reabre o job', async () => {
    const created = (await post({ title: 'a', text: 'Olá.' })).json();
    await t.app.db.update(ttsJobs).set({ status: 'done', text: '' }).where(eq(ttsJobs.episodeId, created.id));
    await t.app.db.update(episodes).set({ state: 'error', errorMessage: 'ffmpeg' }).where(eq(episodes.id, created.id));
    const res = await t.app.inject({ method: 'POST', url: `/api/episodes/${created.id}/retry`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect((await t.app.db.select().from(ttsJobs))[0]?.status).toBe('done');
  });

  it('episódio que não está em erro: 409', async () => {
    const created = (await post({ title: 'a', text: 'Olá.' })).json();
    const res = await t.app.inject({ method: 'POST', url: `/api/episodes/${created.id}/retry`, headers: { cookie } });
    expect(res.statusCode).toBe(409);
  });
});
