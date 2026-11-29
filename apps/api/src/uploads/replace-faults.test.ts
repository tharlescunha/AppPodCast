import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { FFMPEG_BIN, createTestApp } from '../test/helpers.js';
import { episodes, uploads } from '../db/schema.js';
import { startConvertWorker } from '../worker/convert.js';

// "processo morto": a partir da entrada em swapInAudio, a N-ésima operação de arquivo (e todas as
// seguintes) falha, como se o processo tivesse sido encerrado naquele ponto
const fx = vi.hoisted(() => ({ armed: false, dead: false, ops: 0, dieAt: -1 }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const m = await importOriginal<typeof import('node:fs/promises')>();
  const wrap =
    <K extends 'rename' | 'link' | 'copyFile' | 'rm' | 'mkdir'>(name: K) =>
    async (...args: Parameters<(typeof m)[K]>) => {
      if (fx.armed) {
        if (fx.dead || fx.ops === fx.dieAt) {
          fx.dead = true;
          throw new Error('processo morto');
        }
        fx.ops++;
      }
      return (m[name] as (...a: unknown[]) => Promise<unknown>)(...args);
    };
  return { ...m, rename: wrap('rename'), link: wrap('link'), copyFile: wrap('copyFile'), rm: wrap('rm'), mkdir: wrap('mkdir') };
});
vi.mock('./replace.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./replace.js')>();
  return {
    ...m,
    swapInAudio: async (...args: Parameters<typeof m.swapInAudio>) => {
      fx.armed = true;
      fx.ops = 0;
      return m.swapInAudio(...args);
    },
  };
});
const { repairInterruptedReplacements } = await import('./replace.js');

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

async function tone(file: string, seconds: number, freq: number) {
  await promisify(execFile)(FFMPEG_BIN, ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${freq}:duration=${seconds}`, '-ac', '1', file]);
  return readFile(file);
}

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), 'appodcast-faults-'));
  mp3a = await tone(join(fixtureDir, 'a.mp3'), 3, 440);
  mp3b = await tone(join(fixtureDir, 'b.mp3'), 5, 880);
  m4a = await tone(join(fixtureDir, 'c.m4a'), 2, 660);
  wav = await tone(join(fixtureDir, 'd.wav'), 1, 550);
  t = await createTestApp({ uploadPartSize: PART });
});
afterAll(async () => {
  await t.app.close();
  await rm(fixtureDir, { recursive: true, force: true });
});
beforeEach(async () => {
  disarm();
  await t.reset();
  cookie = await t.login();
  await rm(join(t.app.config.mediaDir, 'audio'), { recursive: true, force: true });
  await rm(join(t.app.config.mediaDir, 'tmp'), { recursive: true, force: true });
});
afterEach(() => {
  disarm();
  vi.restoreAllMocks();
});

function disarm() {
  fx.armed = false;
  fx.dead = false;
  fx.ops = 0;
  fx.dieAt = -1;
}
const mediaDir = () => t.app.config.mediaDir;
const audioDir = () => join(mediaDir(), 'audio');
const headers = () => ({ cookie });
const filesOf = async (id: string) => (await readdir(audioDir()).catch(() => [] as string[])).filter((f) => f.startsWith(id)).sort();
const getEp = async (id: string) => (await t.app.db.select().from(episodes).where(eq(episodes.id, id)))[0]!;

async function startAndSend(filename: string, data: Buffer) {
  const res = await t.app.inject({ method: 'POST', url: '/api/uploads', headers: headers(), payload: { filename, size: data.length } });
  const { uploadId, partSize, partCount } = res.json() as { uploadId: string; partSize: number; partCount: number };
  for (let n = 0; n < partCount; n++) {
    await t.app.inject({
      method: 'PUT',
      url: `/api/uploads/${uploadId}/parts/${n}`,
      headers: { ...headers(), 'content-type': 'application/octet-stream' },
      payload: data.subarray(n * partSize, (n + 1) * partSize),
    });
  }
  return uploadId;
}
const complete = (uploadId: string, payload: object = {}) =>
  t.app.inject({ method: 'POST', url: `/api/uploads/${uploadId}/complete`, headers: headers(), payload });

async function makeEpisode(file: [string, Buffer] = ['original.mp3', mp3a]) {
  const up = await startAndSend(file[0], file[1]);
  const res = await complete(up, { title: 'Original' });
  const id = res.json().id as string;
  await t.app.db.update(episodes).set({ state: 'published' }).where(eq(episodes.id, id));
  return id;
}

/** Invariante: o arquivo do `audioPath` existe e tem o sha1 do `audioVersion`; sem sobras `.old`. */
async function expectConsistent(id: string) {
  const ep = await getEp(id);
  const bytes = await readFile(join(mediaDir(), ep.audioPath!));
  expect(sha1(bytes).slice(0, 12)).toBe(ep.audioVersion);
  expect((await filesOf(id)).filter((f) => f.endsWith('.old'))).toEqual([]);
  return ep;
}

/** Faz `db.transaction` se comportar como `mode` em relação ao COMMIT. */
function breakCommit(mode: 'throw-before-commit' | 'throw-after-commit') {
  const db = t.app.db;
  const orig = db.transaction.bind(db);
  vi.spyOn(db, 'transaction').mockImplementation((async (cb: never, cfg: never) => {
    if (mode === 'throw-before-commit') {
      return orig(async (tx) => {
        await (cb as (tx: unknown) => Promise<unknown>)(tx);
        throw new Error('falha antes do commit');
      }, cfg);
    }
    await orig(cb, cfg);
    throw new Error('falha depois do commit');
  }) as never);
}

const cases = [
  ['mesma extensão', 'novo.mp3', () => mp3b, 'mp3'],
  ['extensão diferente', 'novo.m4a', () => m4a, 'm4a'],
] as const;

describe('COMMIT ambíguo', () => {
  for (const [label, name, data] of cases) {
    it(`erro DEPOIS do commit (${label}): sucesso, arquivo novo mantido, backup removido`, async () => {
      const id = await makeEpisode();
      const up = await startAndSend(name, data());
      breakCommit('throw-after-commit');
      const res = await complete(up, { replaceEpisodeId: id });
      expect(res.statusCode).toBe(200);
      const ep = await expectConsistent(id);
      expect(ep.audioVersion).toBe(sha1(data()).slice(0, 12));
      expect(await filesOf(id)).toEqual([`${id}.${name.split('.')[1]}`]);
      expect(await t.app.db.select().from(uploads).where(eq(uploads.uploadId, up))).toHaveLength(0);
    });

    it(`erro ANTES do commit (${label}): 500, arquivos e banco como antes`, async () => {
      const id = await makeEpisode();
      const before = await getEp(id);
      const up = await startAndSend(name, data());
      breakCommit('throw-before-commit');
      const res = await complete(up, { replaceEpisodeId: id });
      expect(res.statusCode).toBe(500);
      expect(await getEp(id)).toEqual(before);
      await expectConsistent(id);
      expect(await filesOf(id)).toEqual([`${id}.mp3`]);
      expect(await t.app.db.select().from(uploads).where(eq(uploads.uploadId, up))).toHaveLength(1);
    });

    it(`commit aplicado e leitura de conferência falha (${label}): 500, nada apagado, reparo da partida resolve`, async () => {
      const id = await makeEpisode();
      const up = await startAndSend(name, data());
      const db = t.app.db;
      const orig = db.transaction.bind(db);
      vi.spyOn(db, 'transaction').mockImplementation((async (cb: never, cfg: never) => {
        await orig(cb, cfg); // commit aplicado...
        vi.spyOn(db, 'select').mockImplementation(() => {
          throw new Error('banco indisponível'); // ...e o banco some para a conferência
        });
        throw new Error('conexão caiu ao confirmar');
      }) as never);
      const res = await complete(up, { replaceEpisodeId: id });
      vi.restoreAllMocks();
      expect(res.statusCode).toBe(500);
      // banco já no valor novo; o arquivo novo e o backup do antigo continuam no disco
      expect((await getEp(id)).audioVersion).toBe(sha1(data()).slice(0, 12));
      const names = await filesOf(id);
      expect(names.some((f) => f.endsWith('.old'))).toBe(true);
      expect(await exists(join(mediaDir(), (await getEp(id)).audioPath!))).toBe(true);
      await repairInterruptedReplacements(t.app.db, mediaDir());
      await expectConsistent(id);
    });
  }
});

describe('queda do processo em cada passo', () => {
  for (const [label, name, data, ext] of cases) {
    for (const dieAt of [0, 1, 2, 3, 4]) {
      it(`${label}: morre antes da operação de arquivo ${dieAt}`, async () => {
        const id = await makeEpisode();
        const before = await getEp(id);
        const up = await startAndSend(name, data());
        fx.dieAt = dieAt;
        const res = await complete(up, { replaceEpisodeId: id });
        const crashed = fx.dead;
        disarm();
        // a requisição pode ter dado certo (a morte veio depois de tudo) ou falhado; o disco e o banco
        // têm de fechar a conta depois do reparo da partida
        expect([200, 500]).toContain(res.statusCode);
        await repairInterruptedReplacements(t.app.db, mediaDir());
        const ep = await expectConsistent(id);
        if (res.statusCode === 500 || !crashed) {
          expect(ep.audioVersion === before.audioVersion || ep.audioVersion === sha1(data()).slice(0, 12)).toBe(true);
        }
        // nunca fica sem arquivo no caminho do banco e nunca sobra `.old`
        expect(await exists(join(mediaDir(), ep.audioPath!))).toBe(true);
        void ext;
      });
    }

    it(`${label}: morre logo depois do commit (antes de apagar o backup)`, async () => {
      const id = await makeEpisode();
      const up = await startAndSend(name, data());
      const db = t.app.db;
      const orig = db.transaction.bind(db);
      vi.spyOn(db, 'transaction').mockImplementation((async (cb: never, cfg: never) => {
        const r = await orig(cb, cfg);
        fx.dead = true; // o processo "morre" aqui: finalize e o resto falham
        return r;
      }) as never);
      await complete(up, { replaceEpisodeId: id });
      expect(fx.dead).toBe(true);
      disarm();
      vi.restoreAllMocks();
      expect((await getEp(id)).audioVersion).toBe(sha1(data()).slice(0, 12));
      expect((await filesOf(id)).some((f) => f.endsWith('.old'))).toBe(true);
      await repairInterruptedReplacements(t.app.db, mediaDir());
      await expectConsistent(id);
    });
  }
});

describe('paralelismo real', () => {
  it('duas trocas do mesmo episódio ao mesmo tempo (mp3<->m4a): serializam e fecham consistentes', async () => {
    const id = await makeEpisode();
    for (let round = 0; round < 6; round++) {
      const [u1, u2] = await Promise.all([startAndSend('um.m4a', m4a), startAndSend('dois.mp3', mp3b)]);
      const rs = await Promise.all([
        complete(u1, { replaceEpisodeId: id }),
        complete(u2, { replaceEpisodeId: id }),
      ]);
      for (const r of rs) expect([200, 409]).toContain(r.statusCode);
      expect(rs.some((r) => r.statusCode === 200)).toBe(true);
      const ep = await expectConsistent(id);
      expect(await filesOf(id)).toHaveLength(1);
      expect(ep.state).toBe('published');
    }
  }, 60_000);

  it('m4a -> wav + worker de conversão em paralelo, 20 vezes: nunca falta <id>.m4a', async () => {
    const id = await makeEpisode(['base.m4a', m4a]);
    const worker = startConvertWorker(t.app.db, t.app.config, { intervalMs: 0 });
    for (let i = 0; i < 20; i++) {
      const up = await startAndSend('novo.wav', wav);
      const cp = complete(up, { replaceEpisodeId: id });
      const wp = (async () => {
        for (let k = 0; k < 400; k++) {
          if ((await worker.runOnce()) === 1) return;
          await new Promise((r) => setTimeout(r, 5));
        }
      })();
      const [res] = await Promise.all([cp, wp]);
      expect(res.statusCode).toBe(200);
      const ep = await expectConsistent(id);
      expect(ep).toMatchObject({ state: 'published', restoreState: null, audioPath: `audio/${id}.m4a` });
      expect(await filesOf(id)).toEqual([`${id}.m4a`]);
    }
    await worker.stop();
  }, 120_000);
});
