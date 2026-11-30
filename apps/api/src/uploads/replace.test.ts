import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { eq, sql } from 'drizzle-orm';
import { FFMPEG_BIN, createTestApp, insertEpisode } from '../test/helpers.js';
import { episodes, progress, topics, ttsJobs, uploads } from '../db/schema.js';
import { startConvertWorker } from '../worker/convert.js';

// pontos de falha injetáveis na troca de arquivos (desligados por padrão)
const fault = vi.hoisted(() => ({ swap: null as null | 'before' }));
vi.mock('./replace.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./replace.js')>();
  return {
    ...m,
    swapInAudio: async (...args: Parameters<typeof m.swapInAudio>) => {
      if (fault.swap === 'before') throw new Error('falha injetada antes da troca');
      return m.swapInAudio(...args);
    },
  };
});
const { repairInterruptedReplacements, swapInAudio } = await import('./replace.js');

type T = Awaited<ReturnType<typeof createTestApp>>;

const PART = 16 * 1024;
const sha1 = (b: Buffer) => createHash('sha1').update(b).digest('hex');
const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

let t: T;
let cookie: string;
let fixtureDir: string;
let mp3a: Buffer;
let mp3b: Buffer;
let m4a: Buffer;
let wav: Buffer;
let flac: Buffer;

async function tone(file: string, seconds: number, freq = 440) {
  await promisify(execFile)(FFMPEG_BIN, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`,
    '-ac', '1', file,
  ]);
  return readFile(file);
}

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), 'appodcast-replace-'));
  mp3a = await tone(join(fixtureDir, 'a.mp3'), 3);
  mp3b = await tone(join(fixtureDir, 'b.mp3'), 6, 880);
  m4a = await tone(join(fixtureDir, 'c.m4a'), 2, 660);
  wav = await tone(join(fixtureDir, 'd.wav'), 1, 550);
  flac = await tone(join(fixtureDir, 'e.flac'), 1, 770);
  t = await createTestApp({ uploadPartSize: PART });
  cookie = await t.login();
});
afterAll(async () => {
  await t.app.close();
  await rm(fixtureDir, { recursive: true, force: true });
});
beforeEach(async () => {
  fault.swap = null;
  await t.reset();
  cookie = await t.login();
  await rm(join(t.app.config.mediaDir, 'audio'), { recursive: true, force: true });
  await rm(join(t.app.config.mediaDir, 'tmp'), { recursive: true, force: true });
});

const mediaDir = () => t.app.config.mediaDir;
const headers = () => ({ cookie });
const audioDir = () => join(mediaDir(), 'audio');
const filesOf = async (id: string) =>
  (await readdir(audioDir()).catch(() => [] as string[])).filter((f) => f.startsWith(id)).sort();
const getEp = async (id: string) =>
  (await t.app.db.select().from(episodes).where(eq(episodes.id, id)))[0]!;

async function startAndSend(filename: string, data: Buffer) {
  const res = await t.app.inject({
    method: 'POST', url: '/api/uploads', headers: headers(), payload: { filename, size: data.length },
  });
  expect(res.statusCode).toBe(200);
  const { uploadId, partSize, partCount } = res.json() as { uploadId: string; partSize: number; partCount: number };
  for (let n = 0; n < partCount; n++) {
    const r = await t.app.inject({
      method: 'PUT',
      url: `/api/uploads/${uploadId}/parts/${n}`,
      headers: { ...headers(), 'content-type': 'application/octet-stream' },
      payload: data.subarray(n * partSize, (n + 1) * partSize),
    });
    expect(r.statusCode).toBe(200);
  }
  return uploadId;
}
const complete = (uploadId: string, payload: object = {}) =>
  t.app.inject({ method: 'POST', url: `/api/uploads/${uploadId}/complete`, headers: headers(), payload });

/** Episódio criado pelo upload normal (mp3 -> draft) e, opcionalmente, publicado. */
async function makeEpisode(opts: { publish?: boolean; file?: [string, Buffer] } = {}) {
  const [name, data] = opts.file ?? ['original.mp3', mp3a];
  const up = await startAndSend(name, data);
  const res = await complete(up, { title: 'Título original' });
  expect(res.statusCode).toBe(200);
  const id = res.json().id as string;
  const [topic] = await t.app.db.insert(topics).values({ name: 'Tema' }).returning();
  await t.app.db
    .update(episodes)
    .set({ description: 'Descrição', notes: 'Notas', topicId: topic!.id, order: 7, coverPath: `covers/episode/${id}`, state: opts.publish ? 'published' : 'draft' })
    .where(eq(episodes.id, id));
  return { id, topicId: topic!.id };
}
async function replace(id: string, filename: string, data: Buffer, body: object = {}) {
  const up = await startAndSend(filename, data);
  const res = await complete(up, { replaceEpisodeId: id, ...body });
  return { up, res };
}
const audioReq = (id: string, h: Record<string, string> = {}) =>
  t.app.inject({ method: 'GET', url: `/api/episodes/${id}/audio`, headers: { ...headers(), ...h } });

describe('troca de áudio: mesma extensão', () => {
  it('mp3 -> mp3 troca arquivo e metadados, preserva o resto e mantém o estado', async () => {
    const { id, topicId } = await makeEpisode({ publish: true });
    const before = await getEp(id);
    const { up, res } = await replace(id, 'novo.mp3', mp3b, { title: 'Ignorado' });
    expect(res.statusCode).toBe(200);
    const dto = res.json();
    expect(dto.id).toBe(id);
    expect(dto.title).toBe('Título original');
    expect(dto.state).toBe('published');
    const ep = await getEp(id);
    expect(ep.audioPath).toBe(`audio/${id}.mp3`);
    expect(ep.mime).toBe('audio/mpeg');
    expect(ep.sizeBytes).toBe(mp3b.length);
    expect(ep.sizeBytes).not.toBe(before.sizeBytes);
    expect(ep.durationSeconds).toBeGreaterThan(5);
    expect(ep.audioVersion).toBe(sha1(mp3b).slice(0, 12));
    expect(ep.audioVersion).not.toBe(before.audioVersion);
    expect(ep).toMatchObject({
      title: 'Título original', description: 'Descrição', notes: 'Notas', topicId, order: 7,
      coverPath: `covers/episode/${id}`, state: 'published', restoreState: null, errorMessage: null,
    });
    expect(ep.createdAt).toEqual(before.createdAt);
    expect(await readFile(join(audioDir(), `${id}.mp3`))).toEqual(mp3b);
    expect(await filesOf(id)).toEqual([`${id}.mp3`]); // sem .old nem temporários
    expect(await t.app.db.select().from(uploads).where(eq(uploads.uploadId, up))).toHaveLength(0);
    expect(await exists(join(mediaDir(), 'tmp', 'uploads', up))).toBe(false);
  });

  it('rascunho continua rascunho', async () => {
    const { id } = await makeEpisode();
    const { res } = await replace(id, 'novo.mp3', mp3b);
    expect(res.statusCode).toBe(200);
    expect(res.json().state).toBe('draft');
  });

  it('episódio em erro vira rascunho e limpa a mensagem', async () => {
    const ep = await insertEpisode(t.app.db, { state: 'error', errorMessage: 'falhou', mime: 'audio/mpeg' }, { mediaDir: mediaDir(), withAudio: true });
    const { res } = await replace(ep.id, 'novo.mp3', mp3b);
    expect(res.statusCode).toBe(200);
    const after = await getEp(ep.id);
    expect(after.state).toBe('draft');
    expect(after.errorMessage).toBeNull();
    expect(after.durationSeconds).toBeGreaterThan(5);
  });

  it('serve o arquivo novo na hora: ETag muda, ETag antigo recebe 200 e o Range bate', async () => {
    const { id } = await makeEpisode({ publish: true });
    const old = await audioReq(id);
    expect(old.statusCode).toBe(200);
    const oldEtag = old.headers.etag as string;
    expect(old.rawPayload).toEqual(mp3a);
    expect((await replace(id, 'novo.mp3', mp3b)).res.statusCode).toBe(200);
    const fresh = await audioReq(id, { 'if-none-match': oldEtag });
    expect(fresh.statusCode).toBe(200);
    expect(fresh.headers.etag).not.toBe(oldEtag);
    expect(fresh.rawPayload).toEqual(mp3b);
    const range = await audioReq(id, { range: 'bytes=10-99' });
    expect(range.statusCode).toBe(206);
    expect(range.rawPayload).toEqual(mp3b.subarray(10, 100));
    expect((await audioReq(id, { 'if-none-match': fresh.headers.etag as string })).statusCode).toBe(304);
  });

  it('o feed passa a anunciar o arquivo novo (tamanho e URL do áudio)', async () => {
    const { id } = await makeEpisode({ publish: true });
    const en = await t.app.inject({ method: 'PUT', url: '/api/feed/settings', headers: headers(), payload: { enabled: true } });
    const tok = /\/feed\/([^/]+)\/feed\.xml$/.exec(en.json().urls.all)![1]!;
    expect((await t.app.inject({ method: 'GET', url: `/feed/${tok}/feed.xml` })).body).toContain(`length="${mp3a.length}"`);
    expect((await replace(id, 'novo.mp3', mp3b)).res.statusCode).toBe(200);
    const xml = (await t.app.inject({ method: 'GET', url: `/feed/${tok}/feed.xml` })).body;
    expect(xml).toContain(`length="${mp3b.length}"`);
    const a = await t.app.inject({ method: 'GET', url: `/feed/${tok}/audio/${id}` });
    expect(a.rawPayload).toEqual(mp3b);
  });
});

describe('troca de áudio: extensão diferente', () => {
  it('mp3 -> m4a: novo arquivo, arquivo antigo removido, mime atualizado', async () => {
    const { id } = await makeEpisode({ publish: true });
    const { res } = await replace(id, 'novo.m4a', m4a);
    expect(res.statusCode).toBe(200);
    const ep = await getEp(id);
    expect(ep.audioPath).toBe(`audio/${id}.m4a`);
    expect(ep.mime).toBe('audio/mp4');
    expect(ep.state).toBe('published');
    expect(await filesOf(id)).toEqual([`${id}.m4a`]);
    expect(await readFile(join(audioDir(), `${id}.m4a`))).toEqual(m4a);
  });

  it('mp3 publicado -> wav: processing com restore_state; o worker restaura published', async () => {
    const { id } = await makeEpisode({ publish: true });
    const { res } = await replace(id, 'novo.wav', wav);
    expect(res.statusCode).toBe(200);
    expect(res.json().state).toBe('processing');
    let ep = await getEp(id);
    expect(ep).toMatchObject({ state: 'processing', restoreState: 'published', audioPath: `audio/${id}.wav`, mime: 'audio/wav' });
    expect(await filesOf(id)).toEqual([`${id}.wav`]);
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    expect(await worker.runOnce()).toBe(1);
    await worker.stop();
    ep = await getEp(id);
    expect(ep).toMatchObject({ state: 'published', restoreState: null, audioPath: `audio/${id}.m4a`, mime: 'audio/mp4', title: 'Título original' });
    expect(await filesOf(id)).toEqual([`${id}.m4a`]);
  });

  it('rascunho -> flac volta a rascunho; erro -> wav volta a rascunho', async () => {
    const a = await makeEpisode();
    expect((await replace(a.id, 'novo.flac', flac)).res.statusCode).toBe(200);
    expect((await getEp(a.id)).restoreState).toBe('draft');
    const e = await insertEpisode(t.app.db, { state: 'error', errorMessage: 'x', mime: 'audio/mpeg' }, { mediaDir: mediaDir(), withAudio: true });
    expect((await replace(e.id, 'novo.wav', wav)).res.statusCode).toBe(200);
    expect(await getEp(e.id)).toMatchObject({ state: 'processing', restoreState: 'draft', errorMessage: null });
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    await worker.runOnce();
    await worker.runOnce();
    await worker.stop();
    expect(await getEp(a.id)).toMatchObject({ state: 'draft', restoreState: null });
    expect(await getEp(e.id)).toMatchObject({ state: 'draft', restoreState: null });
  });

  it('m4a já convertido -> wav: a conversão não perde o arquivo novo', async () => {
    const { id } = await makeEpisode({ publish: true, file: ['x.m4a', m4a] });
    expect((await replace(id, 'novo.wav', wav)).res.statusCode).toBe(200);
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    await worker.runOnce();
    await worker.stop();
    const ep = await getEp(id);
    expect(ep).toMatchObject({ state: 'published', audioPath: `audio/${id}.m4a` });
    expect(await exists(join(audioDir(), `${id}.m4a`))).toBe(true);
    expect(ep.durationSeconds).toBeLessThan(1.6); // 1 s do wav, não 2 s do m4a antigo
  });

  it('publicado -> wav que falha -> erro -> trocar por mp3 continua publicado', async () => {
    const { id } = await makeEpisode({ publish: true });
    expect((await replace(id, 'novo.wav', wav)).res.statusCode).toBe(200);
    await writeFile(join(audioDir(), `${id}.wav`), Buffer.from('isto nao e um wav'));
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    await worker.runOnce();
    await worker.stop();
    expect(await getEp(id)).toMatchObject({ state: 'error', restoreState: 'published' });
    expect((await replace(id, 'outro.mp3', mp3b)).res.statusCode).toBe(200);
    expect(await getEp(id)).toMatchObject({ state: 'published', restoreState: null, errorMessage: null });
  });

  it('publicado -> wav que falha -> erro -> trocar por wav termina publicado após converter', async () => {
    const { id } = await makeEpisode({ publish: true });
    expect((await replace(id, 'novo.wav', wav)).res.statusCode).toBe(200);
    await writeFile(join(audioDir(), `${id}.wav`), Buffer.from('isto nao e um wav'));
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    await worker.runOnce();
    expect(await getEp(id)).toMatchObject({ state: 'error', restoreState: 'published' });
    expect((await replace(id, 'outro.wav', wav)).res.statusCode).toBe(200);
    expect(await getEp(id)).toMatchObject({ state: 'processing', restoreState: 'published' });
    await worker.runOnce();
    await worker.stop();
    expect(await getEp(id)).toMatchObject({ state: 'published', restoreState: null });
  });

  it('conversão que falha deixa erro; o retry ainda restaura o estado anterior', async () => {
    const { id } = await makeEpisode({ publish: true });
    // wav com cabeçalho válido o bastante para o ffprobe e corrompido para o ffmpeg não é
    // portátil: força a falha trocando o arquivo no disco depois da troca
    expect((await replace(id, 'novo.wav', wav)).res.statusCode).toBe(200);
    const good = await readFile(join(audioDir(), `${id}.wav`));
    await writeFile(join(audioDir(), `${id}.wav`), Buffer.from('isto nao e um wav'));
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    await worker.runOnce();
    expect(await getEp(id)).toMatchObject({ state: 'error', restoreState: 'published' });
    await writeFile(join(audioDir(), `${id}.wav`), good);
    const retry = await t.app.inject({ method: 'POST', url: `/api/episodes/${id}/retry`, headers: headers() });
    expect(retry.statusCode).toBe(200);
    await worker.runOnce();
    await worker.stop();
    expect(await getEp(id)).toMatchObject({ state: 'published', restoreState: null });
  });
});

describe('troca de áudio: validações', () => {
  it('episódio em conversão ou enviando -> 409 e a linha do upload é mantida', async () => {
    const { id } = await makeEpisode({ publish: true });
    for (const state of ['processing', 'uploading'] as const) {
      const versionBefore = (await getEp(id)).audioVersion;
      await t.app.db.update(episodes).set({ state }).where(eq(episodes.id, id));
      const up = await startAndSend('novo.mp3', mp3b);
      const res = await complete(up, { replaceEpisodeId: id });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toBe('episode_busy');
      expect(await t.app.db.select().from(uploads).where(eq(uploads.uploadId, up))).toHaveLength(1);
      expect((await getEp(id)).audioVersion).toBe(versionBefore);
      // quando o episódio fica livre, o mesmo upload conclui
      await t.app.db.update(episodes).set({ state: 'published' }).where(eq(episodes.id, id));
      expect((await complete(up, { replaceEpisodeId: id })).statusCode).toBe(200);
    }
  });

  it('episódio inexistente -> 404 e a linha do upload é mantida', async () => {
    const up = await startAndSend('novo.mp3', mp3b);
    const res = await complete(up, { replaceEpisodeId: randomUUID() });
    expect(res.statusCode).toBe(404);
    expect(res.json().error).toBe('episode_not_found');
    expect(await t.app.db.select().from(uploads).where(eq(uploads.uploadId, up))).toHaveLength(1);
    expect((await t.app.db.select().from(episodes))).toHaveLength(0);
  });

  it('replaceEpisodeId inválido ou resetProgress não booleano -> 422', async () => {
    const up = await startAndSend('novo.mp3', mp3b);
    expect((await complete(up, { replaceEpisodeId: 'x' })).statusCode).toBe(422);
    expect((await complete(up, { replaceEpisodeId: randomUUID(), resetProgress: 'sim' })).statusCode).toBe(422);
  });

  it('áudio inválido -> 422, upload descartado e o episódio e o arquivo ficam intactos', async () => {
    const { id } = await makeEpisode({ publish: true });
    const before = await getEp(id);
    const bytes = await readFile(join(audioDir(), `${id}.mp3`));
    const { up, res } = await replace(id, 'falso.mp3', Buffer.from('nao sou um mp3 de verdade'.repeat(50)));
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe('invalid_audio');
    expect(await getEp(id)).toEqual(before);
    expect(await readFile(join(audioDir(), `${id}.mp3`))).toEqual(bytes);
    expect(await filesOf(id)).toEqual([`${id}.mp3`]);
    expect(await t.app.db.select().from(uploads).where(eq(uploads.uploadId, up))).toHaveLength(0);
    // extensão que não confere com o conteúdo (wav enviado como .mp3)
    const r2 = await replace(id, 'enganoso.mp3', wav);
    expect(r2.res.statusCode).toBe(422);
    expect(await getEp(id)).toEqual(before);
  });

  it('segunda conclusão do mesmo upload -> 404, sem aplicar duas vezes', async () => {
    const { id } = await makeEpisode({ publish: true });
    const { up, res } = await replace(id, 'novo.mp3', mp3b);
    expect(res.statusCode).toBe(200);
    const v = (await getEp(id)).audioVersion;
    const again = await complete(up, { replaceEpisodeId: id });
    expect(again.statusCode).toBe(404);
    expect((await getEp(id)).audioVersion).toBe(v);
  });
});

describe('troca de áudio: progresso', () => {
  async function withProgress(id: string, position: number, completed = false) {
    await t.app.db.insert(progress).values({ episodeId: id, positionSeconds: position, completed, playCount: 2, clientUpdatedAt: 5 });
  }

  it('mantém o progresso por padrão (posição limitada à nova duração)', async () => {
    const { id } = await makeEpisode({ publish: true, file: ['longo.mp3', mp3b] });
    await withProgress(id, 5.5);
    expect((await replace(id, 'curto.mp3', mp3a)).res.statusCode).toBe(200);
    const [p] = await t.app.db.select().from(progress).where(eq(progress.episodeId, id));
    expect(p).toMatchObject({ playCount: 2, clientUpdatedAt: 5 });
    const ep = await getEp(id);
    expect(p!.positionSeconds).toBeLessThanOrEqual(ep.durationSeconds!);
    expect(p!.positionSeconds).toBeGreaterThan(2.5);
  });

  it('posição dentro da nova duração não muda', async () => {
    const { id } = await makeEpisode({ publish: true });
    await withProgress(id, 1.25);
    expect((await replace(id, 'novo.mp3', mp3b, { resetProgress: false })).res.statusCode).toBe(200);
    const [p] = await t.app.db.select().from(progress).where(eq(progress.episodeId, id));
    expect(p!.positionSeconds).toBeCloseTo(1.25);
  });

  it('resetProgress: true grava um reset (posição 0, não ouvido, carimbo mais novo) só neste episódio', async () => {
    const a = await makeEpisode({ publish: true });
    const b = await makeEpisode({ publish: true });
    await withProgress(a.id, 1, true);
    await withProgress(b.id, 1, true);
    const before = Date.now();
    expect((await replace(a.id, 'novo.mp3', mp3b, { resetProgress: true })).res.statusCode).toBe(200);
    const rows = (await t.app.inject({ method: 'GET', url: '/api/progress', headers: headers() })).json() as Array<{
      episodeId: string; positionSeconds: number; completed: boolean; clientUpdatedAt: number; playCount: number;
    }>;
    const pa = rows.find((r) => r.episodeId === a.id)!;
    expect(pa).toMatchObject({ positionSeconds: 0, completed: false, playCount: 2 });
    expect(pa.clientUpdatedAt).toBeGreaterThan(5);
    expect(pa.clientUpdatedAt).toBeGreaterThanOrEqual(before);
    expect(rows.find((r) => r.episodeId === b.id)).toMatchObject({ positionSeconds: 1, completed: true, clientUpdatedAt: 5 });
  });

  it('resetProgress: true nunca recua o carimbo do cliente (relógio do aparelho adiantado)', async () => {
    const { id } = await makeEpisode({ publish: true });
    const future = Date.now() + 3_600_000;
    await t.app.db.insert(progress).values({ episodeId: id, positionSeconds: 1, completed: false, playCount: 0, clientUpdatedAt: future });
    expect((await replace(id, 'novo.mp3', mp3b, { resetProgress: true })).res.statusCode).toBe(200);
    const [p] = await t.app.db.select().from(progress).where(eq(progress.episodeId, id));
    expect(p!.clientUpdatedAt).toBe(future);
    expect(p!.positionSeconds).toBe(0);
  });

  it('sem resetProgress um episódio ouvido continua ouvido', async () => {
    const { id } = await makeEpisode({ publish: true });
    await withProgress(id, 1, true);
    expect((await replace(id, 'novo.mp3', mp3b)).res.statusCode).toBe(200);
    const [p] = await t.app.db.select().from(progress).where(eq(progress.episodeId, id));
    expect(p).toMatchObject({ completed: true, clientUpdatedAt: 5 });
  });
});

describe('troca de áudio: texto para áudio', () => {
  async function ttsEpisode(state: 'error' | 'draft' | 'published', jobStatus: 'error' | 'done') {
    const ep = await insertEpisode(t.app.db, { state, errorMessage: state === 'error' ? 'voz falhou' : null, mime: 'audio/wav' }, { mediaDir: mediaDir(), withAudio: state !== 'error' });
    await t.app.db.insert(ttsJobs).values({ episodeId: ep.id, voice: 'v', text: jobStatus === 'done' ? '' : 'roteiro', status: jobStatus });
    return ep;
  }

  it('em erro (job de voz em erro): trocar por wav converte mesmo assim', async () => {
    const ep = await ttsEpisode('error', 'error');
    expect((await replace(ep.id, 'novo.wav', wav)).res.statusCode).toBe(200);
    expect(await t.app.db.select().from(ttsJobs).where(eq(ttsJobs.episodeId, ep.id))).toHaveLength(0);
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    expect(await worker.runOnce()).toBe(1);
    await worker.stop();
    expect(await getEp(ep.id)).toMatchObject({ state: 'draft', restoreState: null });
  });

  it('em erro: trocar por mp3 vira rascunho', async () => {
    const ep = await ttsEpisode('error', 'error');
    expect((await replace(ep.id, 'novo.mp3', mp3a)).res.statusCode).toBe(200);
    expect(await getEp(ep.id)).toMatchObject({ state: 'draft', errorMessage: null });
  });

  it('publicado com job concluído: troca como qualquer episódio', async () => {
    const ep = await ttsEpisode('published', 'done');
    expect((await replace(ep.id, 'novo.mp3', mp3a)).res.statusCode).toBe(200);
    expect(await getEp(ep.id)).toMatchObject({ state: 'published' });
    const r = await replace(ep.id, 'novo.wav', wav);
    expect(r.res.statusCode).toBe(200);
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    await worker.runOnce();
    await worker.stop();
    expect(await getEp(ep.id)).toMatchObject({ state: 'published', restoreState: null });
  });
});

describe('troca de áudio: concorrência', () => {
  it('DELETE do episódio durante a troca: nada fica para trás', async () => {
    const { id } = await makeEpisode({ publish: true });
    const up = await startAndSend('novo.mp3', mp3b);
    const [c, d] = await Promise.all([
      complete(up, { replaceEpisodeId: id }),
      t.app.inject({ method: 'DELETE', url: `/api/episodes/${id}`, headers: headers() }),
    ]);
    expect([200, 404, 409]).toContain(c.statusCode);
    expect([204, 404]).toContain(d.statusCode);
    expect(await t.app.db.select().from(episodes).where(eq(episodes.id, id))).toHaveLength(0);
    expect(await filesOf(id)).toEqual([]);
  });

  it('DELETE de episódio em conversão após a troca funciona como antes', async () => {
    const { id } = await makeEpisode({ publish: true });
    expect((await replace(id, 'novo.wav', wav)).res.statusCode).toBe(200);
    expect((await t.app.inject({ method: 'DELETE', url: `/api/episodes/${id}`, headers: headers() })).statusCode).toBe(204);
    expect(await filesOf(id)).toEqual([]);
  });

  it('duas conclusões simultâneas do mesmo upload: uma só aplica', async () => {
    const { id } = await makeEpisode({ publish: true });
    const up = await startAndSend('novo.mp3', mp3b);
    const rs = await Promise.all([complete(up, { replaceEpisodeId: id }), complete(up, { replaceEpisodeId: id })]);
    const codes = rs.map((r) => r.statusCode).sort();
    expect(codes[0]).toBe(200);
    expect([404, 409]).toContain(codes[1]);
    expect(await filesOf(id)).toEqual([`${id}.mp3`]);
  });

  it('dois uploads trocando o mesmo episódio: o segundo vê o estado atual', async () => {
    const { id } = await makeEpisode({ publish: true });
    const u1 = await startAndSend('um.wav', wav);
    const u2 = await startAndSend('dois.mp3', mp3b);
    expect((await complete(u1, { replaceEpisodeId: id })).statusCode).toBe(200);
    const r2 = await complete(u2, { replaceEpisodeId: id });
    expect(r2.statusCode).toBe(409); // agora em conversão
    expect(await t.app.db.select().from(uploads).where(eq(uploads.uploadId, u2))).toHaveLength(1);
  });
});

describe('troca de áudio: falhas e quedas', () => {
  async function snapshot(id: string) {
    return {
      row: await getEp(id),
      files: await filesOf(id),
      bytes: await readFile(join(audioDir(), `${id}.mp3`)).catch(() => null),
    };
  }

  /** Gatilho de teste: toda operação `event` na tabela falha, como uma queda do banco. */
  async function withBrokenTable<R>(table: 'episodes' | 'uploads', event: 'update' | 'delete', fn: () => Promise<R>) {
    await t.app.db.execute(
      sql.raw(`create or replace function t24_boom() returns trigger as $$ begin raise exception 'boom'; end; $$ language plpgsql`),
    );
    await t.app.db.execute(sql.raw(`create trigger t24_boom before ${event} on ${table} for each row execute function t24_boom()`));
    try {
      return await fn();
    } finally {
      await t.app.db.execute(sql.raw(`drop trigger if exists t24_boom on ${table}`));
      await t.app.db.execute(sql.raw('drop function if exists t24_boom()'));
    }
  }

  const cases = [
    ['mesma extensão', 'novo.mp3', () => mp3b],
    ['extensão diferente', 'novo.m4a', () => m4a],
  ] as const;
  const points = [
    ['antes da troca do arquivo (swap lança)', (fn: () => Promise<unknown>) => { fault.swap = 'before'; return fn(); }],
    ['no UPDATE do episódio, antes do rename', (fn: () => Promise<unknown>) => withBrokenTable('episodes', 'update', fn)],
    ['depois do rename, no último passo da transação', (fn: () => Promise<unknown>) => withBrokenTable('uploads', 'delete', fn)],
  ] as const;
  for (const [pointLabel, inject] of points) {
    for (const [label, name, getData] of cases) {
      it(`falha ${pointLabel} (${label}): banco e disco ficam como antes e dá para tentar de novo`, async () => {
        const { id } = await makeEpisode({ publish: true });
        const before = await snapshot(id);
        const data = getData();
        const up = await startAndSend(name, data);
        const res = (await inject(() => complete(up, { replaceEpisodeId: id }))) as Awaited<ReturnType<typeof complete>>;
        fault.swap = null;
        expect(res.statusCode).toBe(500);
        expect(await snapshot(id)).toEqual(before);
        expect(await t.app.db.select().from(uploads).where(eq(uploads.uploadId, up))).toHaveLength(1);
        const ok = await complete(up, { replaceEpisodeId: id });
        expect(ok.statusCode).toBe(200);
        expect((await getEp(id)).audioVersion).toBe(sha1(data).slice(0, 12));
      });
    }
  }

  it('queda entre o rename e o commit: o reparo na partida restaura o arquivo antigo', async () => {
    const { id } = await makeEpisode({ publish: true });
    const before = await snapshot(id);
    // simula o processo morrendo depois do rename e antes do commit
    await mkdir(join(mediaDir(), 'tmp'), { recursive: true });
    const staged = join(mediaDir(), 'tmp', 'staged.tmp');
    await writeFile(staged, mp3b);
    await swapInAudio(mediaDir(), staged, `audio/${id}.mp3`, `audio/${id}.mp3`);
    expect(await readFile(join(audioDir(), `${id}.mp3`))).toEqual(mp3b);
    const names = await filesOf(id);
    expect(names).toHaveLength(2);
    expect(names[0]).toBe(`${id}.mp3`);
    expect(names[1]).toMatch(new RegExp(`^${id}\.mp3\.[0-9a-f]{12}\.old$`));
    await repairInterruptedReplacements(t.app.db, mediaDir());
    expect(await snapshot(id)).toEqual(before);
  });

  it('queda depois do commit e antes de apagar o backup: o reparo só remove o .old', async () => {
    const { id } = await makeEpisode({ publish: true });
    await replace(id, 'novo.mp3', mp3b);
    await writeFile(join(audioDir(), `${id}.mp3.old`), mp3a);
    await repairInterruptedReplacements(t.app.db, mediaDir());
    expect(await filesOf(id)).toEqual([`${id}.mp3`]);
    expect(await readFile(join(audioDir(), `${id}.mp3`))).toEqual(mp3b);
  });

  it('backup órfão (episódio apagado) é removido; sem correspondência segura, é mantido', async () => {
    const ghost = randomUUID();
    await mkdir(audioDir(), { recursive: true });
    await writeFile(join(audioDir(), `${ghost}.mp3.old`), mp3a);
    const { id } = await makeEpisode({ publish: true });
    // nem o vivo nem o backup correspondem ao banco: nada é decidido às cegas
    await writeFile(join(audioDir(), `${id}.mp3.old`), Buffer.from('terceiro conteudo'));
    await writeFile(join(audioDir(), `${id}.mp3`), Buffer.from('quarto conteudo'));
    await repairInterruptedReplacements(t.app.db, mediaDir());
    expect(await exists(join(audioDir(), `${ghost}.mp3.old`))).toBe(false);
    expect(await exists(join(audioDir(), `${id}.mp3.old`))).toBe(true);
    expect(await readFile(join(audioDir(), `${id}.mp3`))).toEqual(Buffer.from('quarto conteudo'));
  });

  it('backup do caminho do banco com o arquivo vivo ausente é restaurado mesmo sem hash que bata', async () => {
    const { id } = await makeEpisode({ publish: true });
    await t.app.db.update(episodes).set({ audioVersion: '1' }).where(eq(episodes.id, id)); // sem hash de conteúdo
    await rename(join(audioDir(), `${id}.mp3`), join(audioDir(), `${id}.mp3.aabbccddeeff.old`));
    await repairInterruptedReplacements(t.app.db, mediaDir());
    expect(await readFile(join(audioDir(), `${id}.mp3`))).toEqual(mp3a);
    expect(await filesOf(id)).toEqual([`${id}.mp3`]);
  });

  it('leitor com o arquivo aberto durante a troca continua lendo o conteúdo antigo inteiro', async () => {
    if (process.platform === 'win32') return; // rename sobre arquivo aberto é Linux/Docker
    const { id } = await makeEpisode({ publish: true });
    const { createReadStream } = await import('node:fs');
    const stream = createReadStream(join(audioDir(), `${id}.mp3`), { highWaterMark: 1024 });
    const it = stream[Symbol.asyncIterator]();
    const first = (await it.next()).value as Buffer;
    expect((await replace(id, 'novo.mp3', mp3b)).res.statusCode).toBe(200);
    const parts = [first];
    for await (const c of { [Symbol.asyncIterator]: () => it }) parts.push(c as Buffer);
    expect(Buffer.concat(parts)).toEqual(mp3a);
  });
});

describe('rename sem sobras', () => {
  it('não deixa temporários em audio/ nem em tmp/uploads após uma troca', async () => {
    const { id } = await makeEpisode();
    await replace(id, 'novo.mp3', mp3b);
    expect(await readdir(audioDir())).toEqual([`${id}.mp3`]);
    expect(await readdir(join(mediaDir(), 'tmp', 'uploads'))).toEqual([]);
  });
});
