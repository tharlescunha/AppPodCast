import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { access, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { FFPROBE_BIN, createTestApp } from '../test/helpers.js';
import { episodes, ttsJobs } from '../db/schema.js';
import { startConvertWorker } from '../worker/convert.js';
import { chunkText } from './chunker.js';
import { createTtsClient } from './client.js';
import { createTtsEpisode } from './jobs.js';
import { toSpokenText } from './plain.js';
import { startFakeTts, type FakeTts } from './fake-tts.js';
import { startTtsWorker } from './worker.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

let t: T;
let fake: FakeTts;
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
  fake = await startFakeTts();
});
afterEach(async () => {
  await fake.close();
  vi.restoreAllMocks();
});

const mediaDir = () => t.app.config.mediaDir;
const client = () => createTtsClient({ url: fake.url, timeoutMs: 3000, retryBackoffMs: 5 });
const makeWorker = (extra: Partial<Parameters<typeof startTtsWorker>[2]> = {}) =>
  startTtsWorker(t.app.db, t.app.config, { intervalMs: 0, client: client(), maxChunkChars: 60, ...extra });

// três frases de ~50 caracteres: com maxChunkChars 60 viram 3 blocos
const SENTENCES = [
  'Primeira frase do roteiro de teste com bastante texto.',
  'Segunda frase do roteiro de teste com bastante texto.',
  'Terceira frase do roteiro de teste com bastante texto.',
];
const SCRIPT = SENTENCES.join(' ');

async function newJob(text = SCRIPT, voice = 'pt_BR-faber-medium', topicId: string | null = null) {
  const totalChunks = chunkText(toSpokenText(text), { maxChars: 60 }).length;
  const id = await createTtsEpisode(t.app.db, { title: 'Meu episódio', text, voice, topicId, totalChunks });
  return id;
}
const getEp = async (id: string) => (await t.app.db.select().from(episodes).where(eq(episodes.id, id)))[0]!;
const getJob = async (id: string) =>
  (await t.app.db.select().from(ttsJobs).where(eq(ttsJobs.episodeId, id)))[0];
const tmpDirs = async () =>
  (await readdir(join(mediaDir(), 'tmp', 'tts')).catch(() => [] as string[])).sort();
async function duration(path: string) {
  const { stdout } = await promisify(execFile)(FFPROBE_BIN, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path,
  ]);
  return Number(stdout.trim());
}

describe('worker de texto para áudio', () => {
  it('sintetiza os blocos em ordem, junta com silêncio e entrega o WAV ao pipeline existente', async () => {
    const id = await newJob();
    const w = makeWorker();
    expect(await w.runOnce()).toBe(1);
    await w.stop();

    expect(fake.texts).toEqual(SENTENCES);
    expect(new Set(fake.voicesSeen)).toEqual(new Set(['pt_BR-faber-medium']));
    const ep = await getEp(id);
    expect(ep.state).toBe('processing'); // quem termina é o worker de conversão
    expect(ep.audioPath).toBe(`audio/${id}.wav`);
    expect(ep.mime).toBe('audio/wav');
    expect(ep.sizeBytes).toBeGreaterThan(44);
    expect(ep.notes).toBe(SCRIPT);
    const job = await getJob(id);
    expect(job).toMatchObject({ status: 'done', doneChunks: 3, totalChunks: 3, text: '' });
    // 3 blocos de 0,1 s + 2 silêncios de 0,35 s
    expect(await duration(join(mediaDir(), ep.audioPath!))).toBeGreaterThan(0.3 + 0.7 - 0.02);
    expect(await duration(join(mediaDir(), ep.audioPath!))).toBeLessThan(0.3 + 0.7 + 0.02);
    expect(await tmpDirs()).toEqual([]);
  });

  it('não há mais nada a fazer sem job na fila', async () => {
    const w = makeWorker();
    expect(await w.runOnce()).toBe(0);
    await w.stop();
  });

  it('o progresso sobe a cada bloco (visível na API do episódio)', async () => {
    const id = await newJob();
    fake.holdAt = 2;
    const w = makeWorker();
    const run = w.runOnce();
    await fake.waitForRequests(2);
    const res = await t.app.inject({ method: 'GET', url: `/api/episodes/${id}`, headers: { cookie } });
    expect(res.json()).toMatchObject({ state: 'processing', ttsProgress: { done: 1, total: 3 } });
    expect(await getJob(id)).toMatchObject({ status: 'running', doneChunks: 1 });
    fake.release();
    await run;
    await w.stop();
    const after = await t.app.inject({ method: 'GET', url: `/api/episodes/${id}`, headers: { cookie } });
    expect(after.json().ttsProgress).toBeUndefined(); // job concluído: sem progresso
  });

  it('falha do serviço: episódio em erro (pt-BR), job em erro, temporários limpos; retry reenfileira e conclui', async () => {
    const id = await newJob();
    fake.mode = 'fail';
    const w = makeWorker();
    expect(await w.runOnce()).toBe(1);
    const ep = await getEp(id);
    expect(ep.state).toBe('error');
    expect(ep.errorMessage).toMatch(/voz/i);
    expect(await getJob(id)).toMatchObject({ status: 'error' });
    expect(await tmpDirs()).toEqual([]);
    expect(await exists(join(mediaDir(), 'audio', `${id}.wav`))).toBe(false);

    const retry = await t.app.inject({ method: 'POST', url: `/api/episodes/${id}/retry`, headers: { cookie } });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ state: 'processing', ttsProgress: { done: 0, total: 3 } });
    expect(await getJob(id)).toMatchObject({ status: 'queued', doneChunks: 0, error: null });

    fake.mode = 'ok';
    fake.texts.length = 0;
    expect(await w.runOnce()).toBe(1);
    await w.stop();
    expect((await getJob(id))?.status).toBe('done');
    expect((await getEp(id)).audioPath).toBe(`audio/${id}.wav`);
  });

  it('serviço recusa o texto (4xx): erro claro e sem repetir', async () => {
    const id = await newJob();
    fake.mode = 'reject';
    const w = makeWorker();
    await w.runOnce();
    await w.stop();
    expect(fake.texts).toHaveLength(1);
    const ep = await getEp(id);
    expect(ep.state).toBe('error');
    expect(ep.errorMessage).toMatch(/recus/i);
  });

  it('serviço fora do ar: erro orienta a habilitar; sem URL configurada também', async () => {
    const id = await newJob();
    await fake.close();
    const w = makeWorker();
    await w.runOnce();
    await w.stop();
    expect((await getEp(id)).errorMessage).toMatch(/serviço de voz/i);
    fake = await startFakeTts(); // para o afterEach fechar

    const id2 = await newJob();
    const off = startTtsWorker(t.app.db, t.app.config, {
      intervalMs: 0,
      client: createTtsClient({ url: undefined, timeoutMs: 1000 }),
      maxChunkChars: 60,
    });
    await off.runOnce();
    await off.stop();
    const ep2 = await getEp(id2);
    expect(ep2.state).toBe('error');
    expect(ep2.errorMessage).toMatch(/habilitad/i);
  });

  it('texto sem nada para falar vira erro claro', async () => {
    const id = await newJob('```js\ncodigo();\n```');
    const w = makeWorker();
    await w.runOnce();
    await w.stop();
    const ep = await getEp(id);
    expect(ep.state).toBe('error');
    expect(ep.errorMessage).toMatch(/nada para ser falado/i);
    expect(fake.texts).toHaveLength(0);
  });

  it('recuperação após reinício: job `running` órfão (com sobras) é retomado do zero', async () => {
    const id = await newJob();
    const job = (await getJob(id))!;
    await t.app.db.update(ttsJobs).set({ status: 'running', doneChunks: 2 }).where(eq(ttsJobs.id, job.id));
    const stale = join(mediaDir(), 'tmp', 'tts', job.id);
    await mkdir(stale, { recursive: true });
    await writeFile(join(stale, '0.wav'), 'lixo de uma execução anterior');
    const w = makeWorker();
    expect(await w.runOnce()).toBe(1);
    await w.stop();
    expect(fake.texts).toEqual(SENTENCES); // recomeçou do primeiro bloco
    expect((await getJob(id))?.status).toBe('done');
    expect(await tmpDirs()).toEqual([]);
  });

  it('varredura na partida: apaga sobras de tmp/tts antes do primeiro claim e não toca em nada fora dele', async () => {
    const tts = join(mediaDir(), 'tmp', 'tts');
    await mkdir(join(tts, 'job-antigo-1'), { recursive: true });
    await writeFile(join(tts, 'job-antigo-1', '0.wav'), 'lixo');
    await mkdir(join(tts, 'job-antigo-2'), { recursive: true });
    await writeFile(join(tts, 'arquivo-solto.wav'), 'lixo');
    await mkdir(join(mediaDir(), 'tmp', 'uploads'), { recursive: true });
    await writeFile(join(mediaDir(), 'tmp', 'uploads', 'parte.bin'), 'nao apagar');
    await mkdir(join(mediaDir(), 'audio'), { recursive: true });
    await writeFile(join(mediaDir(), 'audio', 'x.m4a'), 'nao apagar');
    const w = makeWorker();
    expect(await w.runOnce()).toBe(0); // fila vazia: só a varredura rodou
    await w.stop();
    expect(await tmpDirs()).toEqual([]);
    expect(await exists(join(mediaDir(), 'tmp', 'uploads', 'parte.bin'))).toBe(true);
    expect(await exists(join(mediaDir(), 'audio', 'x.m4a'))).toBe(true);
  });

  it('varredura na partida não apaga o diretório de um job `running` (outra instância)', async () => {
    const id = await newJob();
    const job = (await getJob(id))!;
    await t.app.db.update(ttsJobs).set({ status: 'running' }).where(eq(ttsJobs.id, job.id));
    const keep = join(mediaDir(), 'tmp', 'tts', job.id);
    await mkdir(keep, { recursive: true });
    await writeFile(join(keep, '0.wav'), 'em uso');
    await mkdir(join(mediaDir(), 'tmp', 'tts', 'orfao'), { recursive: true });
    const w = makeWorker();
    await w.stop(); // stop aguarda a cadeia (varredura) sem processar jobs
    expect(await exists(join(keep, '0.wav'))).toBe(true);
    expect(await tmpDirs()).toEqual([job.id]);
  });

  it('apagar o episódio no meio do job: sem erro, sem sobras, sem WAV', async () => {
    const id = await newJob();
    fake.holdAt = 2;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = makeWorker();
    const run = w.runOnce();
    await fake.waitForRequests(2);
    const del = await t.app.inject({ method: 'DELETE', url: `/api/episodes/${id}`, headers: { cookie } });
    expect(del.statusCode).toBe(204);
    fake.release();
    await expect(run).resolves.toBe(1);
    await w.stop();
    expect(await getJob(id)).toBeUndefined();
    expect(await tmpDirs()).toEqual([]);
    expect(await exists(join(mediaDir(), 'audio', `${id}.wav`))).toBe(false);
    expect(fake.texts).toHaveLength(2); // não sintetizou o 3º bloco
    expect(errors).not.toHaveBeenCalled();
  });

  it('apagar o episódio durante o último bloco: o WAV entregue é removido', async () => {
    const id = await newJob(SENTENCES[0]!);
    fake.holdAt = 1;
    const w = makeWorker();
    const run = w.runOnce();
    await fake.waitForRequests(1);
    await t.app.inject({ method: 'DELETE', url: `/api/episodes/${id}`, headers: { cookie } });
    fake.release();
    await run;
    await w.stop();
    expect(await exists(join(mediaDir(), 'audio', `${id}.wav`))).toBe(false);
    expect(await tmpDirs()).toEqual([]);
  });

  it('stop() no meio do job cancela o pedido, limpa e deixa o job retomável', async () => {
    const id = await newJob();
    fake.holdAt = 2;
    const w = makeWorker();
    const run = w.runOnce();
    await fake.waitForRequests(2);
    await w.stop();
    await run;
    expect(await tmpDirs()).toEqual([]);
    expect(await getJob(id)).toMatchObject({ status: 'queued', doneChunks: 0 });
    expect((await getEp(id)).state).toBe('processing');

    fake.holdAt = null;
    fake.texts.length = 0;
    const w2 = makeWorker();
    await w2.runOnce();
    await w2.stop();
    expect((await getJob(id))?.status).toBe('done');
  });

  it('um job por vez, na ordem de criação', async () => {
    const a = await newJob(SENTENCES[0]!);
    const b = await newJob(SENTENCES[1]!);
    const w = makeWorker();
    await w.runOnce();
    expect((await getJob(a))?.status).toBe('done');
    expect((await getJob(b))?.status).toBe('queued');
    await w.runOnce();
    expect((await getJob(b))?.status).toBe('done');
    await w.stop();
  });

  it('nunca lança do laço: erro inesperado vira falha do episódio', async () => {
    const id = await newJob();
    const boom = {
      enabled: true,
      status: async () => ({ available: true }),
      synthesize: async () => {
        throw new Error('exploiu com o texto Primeira frase');
      },
    };
    const logs = [
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
      vi.spyOn(console, 'log').mockImplementation(() => {}),
    ];
    const w = startTtsWorker(t.app.db, t.app.config, { intervalMs: 0, client: boom, maxChunkChars: 60 });
    await expect(w.runOnce()).resolves.toBe(1);
    await w.stop();
    const ep = await getEp(id);
    expect(ep.state).toBe('error');
    expect(ep.errorMessage).not.toContain('Primeira frase');
    // o texto do roteiro e o título nunca vão para o log
    for (const spy of logs) {
      for (const call of spy.mock.calls) {
        const line = call.map((a) => (a instanceof Error ? `${a.name}${a.message}` : String(a))).join(' ');
        expect(line).not.toContain('Primeira frase');
        expect(line).not.toContain('Meu episódio');
      }
    }
  });

  it('o worker de conversão ignora episódios com job de voz pendente', async () => {
    const id = await newJob();
    const convert = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    expect(await convert.runOnce()).toBe(0);
    expect((await getEp(id)).state).toBe('processing');
    expect((await getEp(id)).errorMessage).toBeNull();
    await convert.stop();
  });

  it('integração: voz falsa + conversão real (ffmpeg) terminam em rascunho com m4a da duração esperada', async () => {
    const id = await newJob();
    const w = makeWorker();
    await w.runOnce();
    await w.stop();
    const convert = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    expect(await convert.runOnce()).toBe(1);
    await convert.stop();
    const ep = await getEp(id);
    expect(ep.state).toBe('draft');
    expect(ep.mime).toBe('audio/mp4');
    expect(ep.audioPath).toBe(`audio/${id}.m4a`);
    expect(ep.durationSeconds).toBeGreaterThan(0.9);
    expect(ep.durationSeconds).toBeLessThan(1.2);
    expect(await exists(join(mediaDir(), 'audio', `${id}.wav`))).toBe(false);
    expect(await duration(join(mediaDir(), ep.audioPath!))).toBeGreaterThan(0.9);
    // pode ser publicado e servido
    const pub = await t.app.inject({
      method: 'PATCH',
      url: `/api/episodes/${id}`,
      headers: { cookie },
      payload: { state: 'published' },
    });
    expect(pub.statusCode).toBe(200);
    expect(pub.json().ttsProgress).toBeUndefined();
  });
});
