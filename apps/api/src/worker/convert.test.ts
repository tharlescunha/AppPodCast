import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { access, copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { FFMPEG_BIN, createTestApp, insertEpisode } from '../test/helpers.js';
import { episodes } from '../db/schema.js';
import { startConvertWorker } from './convert.js';

type T = Awaited<ReturnType<typeof createTestApp>>;

const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );

let t: T;
let cookie: string;
let fixtureDir: string;
let wavFile: string;

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), 'appodcast-convert-'));
  wavFile = join(fixtureDir, 'tone.wav');
  await promisify(execFile)(FFMPEG_BIN, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-ac', '1', wavFile,
  ]);
  t = await createTestApp();
});
afterAll(async () => {
  await t.app.close();
  await rm(fixtureDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await t.reset();
  cookie = await t.login();
});

const mediaDir = () => t.app.config.mediaDir;
// intervalMs 0: sem laço automático, só runOnce controlado pelo teste
const makeWorker = () => startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
const filesOf = async (id: string) =>
  (await readdir(join(mediaDir(), 'audio'))).filter((f) => f.startsWith(id)).sort();
const getEp = async (id: string) =>
  (await t.app.db.select().from(episodes).where(eq(episodes.id, id)))[0];

async function processing(source: string | Buffer = wavFile, ext = 'wav') {
  const ep = await insertEpisode(t.app.db, { state: 'processing', mime: 'audio/wav' });
  const rel = `audio/${ep.id}.${ext}`;
  await mkdir(join(mediaDir(), 'audio'), { recursive: true });
  if (typeof source === 'string') await copyFile(source, join(mediaDir(), rel));
  else await writeFile(join(mediaDir(), rel), source);
  await t.app.db.update(episodes).set({ audioPath: rel }).where(eq(episodes.id, ep.id));
  return { id: ep.id, rel };
}

describe('worker de conversão', () => {
  it('converte wav em m4a: draft, mime audio/mp4, original apagado', async () => {
    const { id, rel } = await processing();
    const worker = makeWorker();
    expect(await worker.runOnce()).toBe(1);
    const ep = (await getEp(id))!;
    expect(ep.state).toBe('draft');
    expect(ep.mime).toBe('audio/mp4');
    expect(ep.audioPath).toBe(`audio/${id}.m4a`);
    expect(ep.errorMessage).toBeNull();
    expect(ep.sizeBytes).toBeGreaterThan(0);
    expect(ep.durationSeconds).toBeGreaterThan(0.5);
    expect(ep.audioVersion).toMatch(/^[0-9a-f]{12}$/);
    expect(await exists(join(mediaDir(), rel))).toBe(false);
    expect(await exists(join(mediaDir(), ep.audioPath!))).toBe(true);
    expect(await filesOf(id)).toEqual([`${id}.m4a`]);
    await worker.stop();
  });

  it('troca de áudio: restore_state restaura publicado/rascunho e é limpo; sem ele vira rascunho', async () => {
    const worker = makeWorker();
    for (const [restore, expected] of [['published', 'published'], ['draft', 'draft'], [null, 'draft']] as const) {
      const { id } = await processing();
      await t.app.db.update(episodes).set({ restoreState: restore }).where(eq(episodes.id, id));
      expect(await worker.runOnce()).toBe(1);
      const ep = (await getEp(id))!;
      expect(ep.state).toBe(expected);
      expect(ep.restoreState).toBeNull();
    }
    await worker.stop();
  });

  it('wav corrompido: estado error, mensagem preenchida, original mantido', async () => {
    const { id, rel } = await processing(Buffer.from('isto nao e um wav'));
    const worker = makeWorker();
    expect(await worker.runOnce()).toBe(1);
    const ep = (await getEp(id))!;
    expect(ep.state).toBe('error');
    expect(ep.errorMessage).toBeTruthy();
    expect(ep.errorMessage!.length).toBeLessThanOrEqual(500);
    expect(ep.audioPath).toBe(rel);
    expect(await exists(join(mediaDir(), rel))).toBe(true);
    expect(await filesOf(id)).toEqual([`${id}.wav`]);
    await worker.stop();
  });

  it('ffmpeg inexistente: episódio vira error sem derrubar o worker', async () => {
    const { id, rel } = await processing();
    const worker = startConvertWorker(
      t.app.db,
      { ...t.app.config, ffmpegPath: join(fixtureDir, 'nao-existe') },
      { intervalMs: 0 },
    );
    expect(await worker.runOnce()).toBe(1);
    const ep = (await getEp(id))!;
    expect(ep.state).toBe('error');
    expect(ep.errorMessage).toContain('ffmpeg');
    expect(await exists(join(mediaDir(), rel))).toBe(true);
    await worker.stop();
  });

  it('processa um por vez e devolve 0 com a fila vazia', async () => {
    const a = await processing();
    const b = await processing();
    const worker = makeWorker();
    expect(await worker.runOnce()).toBe(1);
    const states = [(await getEp(a.id))!.state, (await getEp(b.id))!.state].sort();
    expect(states).toEqual(['draft', 'processing']);
    expect(await worker.runOnce()).toBe(1);
    expect((await getEp(a.id))!.state).toBe('draft');
    expect((await getEp(b.id))!.state).toBe('draft');
    expect(await worker.runOnce()).toBe(0);
    await worker.stop();
  });

  it('chamadas concorrentes de runOnce não processam o mesmo episódio duas vezes', async () => {
    await processing();
    const worker = makeWorker();
    const results = await Promise.all([worker.runOnce(), worker.runOnce()]);
    expect(results.sort()).toEqual([0, 1]);
    await worker.stop();
  });

  it('retoma episódio processing e sobrescreve saída temporária deixada antes', async () => {
    const { id } = await processing();
    await writeFile(join(mediaDir(), 'audio', `${id}.converting.m4a`), 'lixo');
    const worker = makeWorker();
    await worker.runOnce();
    expect((await getEp(id))!.state).toBe('draft');
    expect(await filesOf(id)).toEqual([`${id}.m4a`]);
    await worker.stop();
  });

  it('episódio apagado durante a conversão: sem saídas órfãs e sem erro', async () => {
    const { id } = await processing();
    const worker = makeWorker();
    const run = worker.runOnce();
    // espera o ffmpeg começar a escrever a saída temporária e então apaga o episódio
    const tmp = join(mediaDir(), 'audio', `${id}.converting.m4a`);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !(await exists(tmp))) {
      await new Promise((r) => setTimeout(r, 2));
    }
    await t.app.db.delete(episodes).where(eq(episodes.id, id));
    await run;
    expect(await getEp(id)).toBeUndefined();
    expect((await filesOf(id)).filter((f) => f.endsWith('.m4a'))).toEqual([]);
    await worker.stop();
  });

  it('laço automático converte sozinho e stop() encerra', async () => {
    const { id } = await processing();
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 50 });
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline && (await getEp(id))!.state === 'processing') {
      await new Promise((r) => setTimeout(r, 50));
    }
    expect((await getEp(id))!.state).toBe('draft');
    await worker.stop();
  });
});

describe('POST /api/episodes/:id/retry', () => {
  const retry = (id: string, withAuth = true) =>
    t.app.inject({
      method: 'POST',
      url: `/api/episodes/${id}/retry`,
      headers: withAuth ? { cookie } : {},
    });

  it('exige autenticação', async () => {
    const ep = await insertEpisode(t.app.db, { state: 'error' });
    expect((await retry(ep.id, false)).statusCode).toBe(401);
  });

  it('error volta para processing e limpa errorMessage', async () => {
    const ep = await insertEpisode(t.app.db, { state: 'error', errorMessage: 'falhou' });
    const res = await retry(ep.id);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: ep.id, state: 'processing', errorMessage: null });
    expect((await getEp(ep.id))!.state).toBe('processing');
  });

  it('published -> 409', async () => {
    const ep = await insertEpisode(t.app.db, { state: 'published' });
    const res = await retry(ep.id);
    expect(res.statusCode).toBe(409);
    expect((await getEp(ep.id))!.state).toBe('published');
  });

  it('desconhecido e não-uuid -> 404', async () => {
    expect((await retry('3f2b8c1e-0000-4000-8000-000000000000')).statusCode).toBe(404);
    expect((await retry('abc')).statusCode).toBe(404);
  });
});
