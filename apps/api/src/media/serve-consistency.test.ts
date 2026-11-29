import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTestApp, insertEpisode } from '../test/helpers.js';

// gancho executado logo ANTES do open() do arquivo servido (simula uma troca por rename
// entre a leitura do banco e a abertura do arquivo)
const hook = vi.hoisted(() => ({ before: null as null | (() => Promise<void>) }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const m = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...m,
    open: async (...args: Parameters<typeof m.open>) => {
      const fn = hook.before;
      if (fn && String(args[0]).endsWith('.mp3')) {
        hook.before = null;
        await fn();
      }
      return m.open(...args);
    },
  };
});

type T = Awaited<ReturnType<typeof createTestApp>>;
const OLD = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 251));
const NEW = Buffer.from(Array.from({ length: 2500 }, (_, i) => (i * 7) % 253));

let t: T;
let cookie: string;

beforeAll(async () => {
  t = await createTestApp();
});
afterAll(async () => {
  await t.app.close();
});
beforeEach(async () => {
  hook.before = null;
  await t.reset();
  cookie = await t.login();
});

describe('serveFile: um único descritor', () => {
  it('arquivo trocado entre a leitura do banco e o open: Content-Length bate com os bytes entregues', async () => {
    const ep = await insertEpisode(
      t.app.db,
      { mime: 'audio/mpeg', sizeBytes: OLD.length, audioVersion: 'abc123def456' },
      { mediaDir: t.app.config.mediaDir, withAudio: true },
    );
    const live = join(t.app.config.mediaDir, ep.audioPath!);
    await writeFile(live, OLD);
    const staged = `${live}.staged`;
    await writeFile(staged, NEW);
    hook.before = () => rename(staged, live);
    const res = await t.app.inject({ method: 'GET', url: `/api/episodes/${ep.id}/audio`, headers: { cookie } });
    expect(res.statusCode).toBe(200);
    expect(Number(res.headers['content-length'])).toBe(res.rawPayload.length);
    expect(res.rawPayload.length).toBe(NEW.length);
    expect(res.rawPayload).toEqual(NEW);
  });

  it('Range sobre o arquivo trocado: Content-Range e bytes saem do mesmo arquivo', async () => {
    const ep = await insertEpisode(
      t.app.db,
      { mime: 'audio/mpeg', sizeBytes: OLD.length, audioVersion: 'abc123def456' },
      { mediaDir: t.app.config.mediaDir, withAudio: true },
    );
    const live = join(t.app.config.mediaDir, ep.audioPath!);
    await writeFile(live, OLD);
    await writeFile(`${live}.staged`, NEW);
    hook.before = () => rename(`${live}.staged`, live);
    const res = await t.app.inject({
      method: 'GET',
      url: `/api/episodes/${ep.id}/audio`,
      headers: { cookie, range: 'bytes=2000-2099' },
    });
    expect(res.statusCode).toBe(206);
    expect(res.headers['content-range']).toBe(`bytes 2000-2099/${NEW.length}`);
    expect(res.rawPayload).toEqual(NEW.subarray(2000, 2100));
  });
});
