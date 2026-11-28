import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { FFMPEG_BIN, createTestApp } from '../test/helpers.js';
import { episodes, uploads } from '../db/schema.js';
import { cleanupAbandonedUploads } from './routes.js';
import { assemble, partPath } from './store.js';

// pontos de falha injetáveis (desligados por padrão)
const fault = vi.hoisted(() => ({ writeError: null as string | null, removeDirFails: false }));
vi.mock('node:fs', async (importOriginal) => {
  const m = await importOriginal<typeof import('node:fs')>();
  return {
    ...m,
    createWriteStream: (...args: Parameters<typeof m.createWriteStream>) => {
      const stream = m.createWriteStream(...args);
      if (fault.writeError) {
        const code = fault.writeError;
        // erro assíncrono enquanto o código aguarda o próximo chunk
        setImmediate(() => stream.destroy(Object.assign(new Error(code), { code })));
      }
      return stream;
    },
  };
});
vi.mock('./store.js', async (importOriginal) => {
  const m = await importOriginal<typeof import('./store.js')>();
  return {
    ...m,
    removeUploadDir: async (...args: Parameters<typeof m.removeUploadDir>) => {
      if (fault.removeDirFails) throw new Error('falha injetada');
      return m.removeUploadDir(...args);
    },
  };
});

type T = Awaited<ReturnType<typeof createTestApp>>;

const PART = 16 * 1024;
const sha1 = (b: Buffer) => createHash('sha1').update(b).digest('hex');
const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  );
const lsOrEmpty = (p: string) => readdir(p).catch(() => [] as string[]);

let t: T;
let cookie: string;
let fixtureDir: string;
let mp3: Buffer;
let wav: Buffer;

async function tone(file: string, seconds: number) {
  await promisify(execFile)(FFMPEG_BIN, [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
    '-ac', '1', file,
  ]);
  return readFile(file);
}

beforeAll(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), 'appodcast-fixtures-'));
  mp3 = await tone(join(fixtureDir, 'tone.mp3'), 3);
  wav = await tone(join(fixtureDir, 'tone.wav'), 1);
  t = await createTestApp({ uploadPartSize: PART });
  cookie = await t.login();
});
afterAll(async () => {
  await t.app.close();
  await rm(fixtureDir, { recursive: true, force: true });
});
beforeEach(async () => {
  await t.reset();
  cookie = await t.login();
  await rm(join(t.app.config.mediaDir, 'audio'), { recursive: true, force: true });
  await rm(join(t.app.config.mediaDir, 'tmp'), { recursive: true, force: true });
});

const mediaDir = () => t.app.config.mediaDir;
const headers = () => ({ cookie });

async function init(filename: string, size: number) {
  return t.app.inject({ method: 'POST', url: '/api/uploads', headers: headers(), payload: { filename, size } });
}
function sendPart(uploadId: string, n: number | string, data: Buffer) {
  return t.app.inject({
    method: 'PUT',
    url: `/api/uploads/${uploadId}/parts/${n}`,
    headers: { ...headers(), 'content-type': 'application/octet-stream' },
    payload: data,
  });
}
function complete(uploadId: string, payload: object = {}) {
  return t.app.inject({ method: 'POST', url: `/api/uploads/${uploadId}/complete`, headers: headers(), payload });
}
/** Inicia o upload e devolve o id; `order` define a sequência de envio das partes. */
async function startAndSend(filename: string, data: Buffer, order?: number[]) {
  const res = await init(filename, data.length);
  expect(res.statusCode).toBe(200);
  const { uploadId, partSize, partCount } = res.json();
  expect(partSize).toBe(PART);
  const seq = order ?? Array.from({ length: partCount }, (_, i) => i);
  for (const n of seq) {
    const r = await sendPart(uploadId, n, data.subarray(n * partSize, (n + 1) * partSize));
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ received: n });
  }
  return { uploadId: uploadId as string, partCount: partCount as number };
}

describe('POST /api/uploads', () => {
  it('exige login', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/uploads', payload: { filename: 'a.mp3', size: 10 } });
    expect(res.statusCode).toBe(401);
  });

  it('devolve partSize e partCount', async () => {
    const res = await init('a.mp3', PART * 2 + 1);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ partSize: PART, partCount: 3 });
    expect(res.json().uploadId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('extensão fora da lista -> 415', async () => {
    expect((await init('a.exe', 10)).statusCode).toBe(415);
    expect((await init('semextensao', 10)).statusCode).toBe(415);
  });

  it('size acima de 2 GiB -> 422', async () => {
    expect((await init('a.mp3', 2147483649)).statusCode).toBe(422);
  });

  it('arquivo de 0 bytes -> 422 e nada criado', async () => {
    expect((await init('vazio.mp3', 0)).statusCode).toBe(422);
    expect(await t.app.db.select().from(uploads)).toHaveLength(0);
    expect(await t.app.db.select().from(episodes)).toHaveLength(0);
  });
});

describe('PUT /api/uploads/:id/parts/:n', () => {
  it('rejeita parte com tamanho errado (maior, menor e última)', async () => {
    const { uploadId } = (await init('a.mp3', PART + 100)).json();
    expect((await sendPart(uploadId, 0, Buffer.alloc(PART + 1))).statusCode).toBe(422);
    expect((await sendPart(uploadId, 0, Buffer.alloc(PART - 1))).statusCode).toBe(422);
    expect((await sendPart(uploadId, 0, Buffer.alloc(0))).statusCode).toBe(422);
    expect((await sendPart(uploadId, 1, Buffer.alloc(PART))).statusCode).toBe(422);
    expect((await sendPart(uploadId, 1, Buffer.alloc(100))).statusCode).toBe(200);
    const got = await t.app.inject({ method: 'GET', url: `/api/uploads/${uploadId}`, headers: headers() });
    expect(got.json().receivedParts).toEqual([1]);
    // nenhuma sobra temporária
    expect((await lsOrEmpty(join(mediaDir(), 'tmp', 'uploads', uploadId))).sort()).toEqual(['1.part']);
  });

  it('valida o número da parte e o id', async () => {
    const { uploadId } = (await init('a.mp3', PART)).json();
    for (const n of ['1', '-1', 'x', '1.5', '99999999999999999999']) {
      expect((await sendPart(uploadId, n, Buffer.alloc(PART))).statusCode).toBe(422);
    }
    expect((await sendPart('nao-e-uuid', 0, Buffer.alloc(PART))).statusCode).toBe(404);
    expect((await sendPart(randomUUID(), 0, Buffer.alloc(PART))).statusCode).toBe(404);
  });

  it('exige login', async () => {
    const { uploadId } = (await init('a.mp3', PART)).json();
    const res = await t.app.inject({
      method: 'PUT',
      url: `/api/uploads/${uploadId}/parts/0`,
      headers: { 'content-type': 'application/octet-stream' },
      payload: Buffer.alloc(PART),
    });
    expect(res.statusCode).toBe(401);
  });
});

describe('fluxo completo', () => {
  it('mp3: sha1 do arquivo final igual ao original, estado draft, tema nulo', async () => {
    const { uploadId, partCount } = await startAndSend('Meu Episódio.mp3', mp3);
    expect(partCount).toBeGreaterThan(1);
    const res = await complete(uploadId);
    expect(res.statusCode).toBe(200);
    const dto = res.json();
    expect(dto).toMatchObject({
      title: 'Meu Episódio',
      state: 'draft',
      topicId: null,
      order: 0,
      mime: 'audio/mpeg',
      sizeBytes: mp3.length,
    });
    expect(dto.durationSeconds).toBeGreaterThan(2.5);
    expect(dto.audioVersion).toBe(sha1(mp3).slice(0, 12));
    const [row] = await t.app.db.select().from(episodes).where(eq(episodes.id, dto.id));
    expect(row!.audioPath).toBe(`audio/${dto.id}.mp3`);
    expect(sha1(await readFile(join(mediaDir(), row!.audioPath!)))).toBe(sha1(mp3));
    // upload consumido: sem linha e sem partes
    expect(await t.app.db.select().from(uploads)).toHaveLength(0);
    expect(await lsOrEmpty(join(mediaDir(), 'tmp', 'uploads'))).toEqual([]);
  });

  it('partes fora de ordem e a parte 0 duas vezes geram o mesmo sha1', async () => {
    const { partCount } = (await init('a.mp3', mp3.length)).json();
    expect(partCount).toBeGreaterThanOrEqual(2);
    // parte 1 antes da 0 e parte 0 duas vezes
    const seq = [1, 0, 0, ...Array.from({ length: partCount }, (_, i) => i).filter((i) => i > 1)];
    const { uploadId } = await startAndSend('a.mp3', mp3, seq);
    const res = await complete(uploadId);
    expect(res.statusCode).toBe(200);
    expect(res.json().audioVersion).toBe(sha1(mp3).slice(0, 12));
    const [row] = await t.app.db.select().from(episodes).where(eq(episodes.id, res.json().id));
    expect(sha1(await readFile(join(mediaDir(), row!.audioPath!)))).toBe(sha1(mp3));
  });

  it('reenviar uma parte com conteúdo diferente sobrescreve', async () => {
    const { uploadId } = (await init('a.mp3', PART + 5)).json();
    await sendPart(uploadId, 0, Buffer.alloc(PART, 1));
    await sendPart(uploadId, 0, Buffer.alloc(PART, 2));
    expect((await readFile(partPath(mediaDir(), uploadId, 0)))[0]).toBe(2);
  });

  it('wav -> estado processing', async () => {
    const { uploadId } = await startAndSend('tom.wav', wav);
    const res = await complete(uploadId);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ state: 'processing', mime: 'audio/wav', title: 'tom' });
    const [row] = await t.app.db.select().from(episodes).where(eq(episodes.id, res.json().id));
    expect(row!.audioPath).toBe(`audio/${res.json().id}.wav`);
  });

  it('título informado no complete prevalece', async () => {
    const { uploadId } = await startAndSend('a.mp3', mp3);
    const res = await complete(uploadId, { title: '  Título novo ' });
    expect(res.json().title).toBe('Título novo');
  });

  it('complete com parte faltando -> 409 e o upload continua', async () => {
    const { uploadId, partCount } = await startAndSend('a.mp3', mp3, [0]);
    const res = await complete(uploadId);
    expect(res.statusCode).toBe(409);
    expect(res.json().missingParts).toEqual(Array.from({ length: partCount - 1 }, (_, i) => i + 1));
    expect(await t.app.db.select().from(episodes)).toHaveLength(0);
    expect(await t.app.db.select().from(uploads)).toHaveLength(1);
  });

  it('upload retomado após queda conclui', async () => {
    const { uploadId, partCount } = (await init('retomar.mp3', mp3.length)).json();
    await sendPart(uploadId, 0, mp3.subarray(0, PART));
    // "queda": o cliente volta e pergunta o que já chegou
    const status = await t.app.inject({ method: 'GET', url: `/api/uploads/${uploadId}`, headers: headers() });
    expect(status.json()).toEqual({ receivedParts: [0], partCount });
    for (let n = 1; n < partCount; n++) {
      expect((await sendPart(uploadId, n, mp3.subarray(n * PART, (n + 1) * PART))).statusCode).toBe(200);
    }
    const after = await t.app.inject({ method: 'GET', url: `/api/uploads/${uploadId}`, headers: headers() });
    expect(after.json().receivedParts).toEqual(Array.from({ length: partCount }, (_, i) => i));
    const res = await complete(uploadId);
    expect(res.statusCode).toBe(200);
    expect(res.json().title).toBe('retomar');
  });

  it('DELETE apaga partes e linha', async () => {
    const { uploadId } = await startAndSend('a.mp3', mp3, [0]);
    const res = await t.app.inject({ method: 'DELETE', url: `/api/uploads/${uploadId}`, headers: headers() });
    expect(res.statusCode).toBe(204);
    expect(await exists(join(mediaDir(), 'tmp', 'uploads', uploadId))).toBe(false);
    expect(await t.app.db.select().from(uploads)).toHaveLength(0);
    const again = await t.app.inject({ method: 'GET', url: `/api/uploads/${uploadId}`, headers: headers() });
    expect(again.statusCode).toBe(404);
  });
});

describe('arquivos inválidos e nomes hostis', () => {
  async function expectNothingLeft(uploadId: string) {
    expect(await t.app.db.select().from(episodes)).toHaveLength(0);
    expect(await lsOrEmpty(join(mediaDir(), 'audio'))).toEqual([]);
    expect(await exists(join(mediaDir(), 'tmp', 'uploads', uploadId))).toBe(false);
    expect(await t.app.db.select().from(uploads)).toHaveLength(0);
  }

  it('texto renomeado .mp3 -> 422, sem episódio, sem arquivo e sem partes órfãs', async () => {
    const text = Buffer.from('isto não é áudio, é só texto. '.repeat(2000));
    const { uploadId } = await startAndSend('falso.mp3', text);
    const res = await complete(uploadId);
    expect(res.statusCode).toBe(422);
    expect(res.json().error).toBe('invalid_audio');
    await expectNothingLeft(uploadId);
  });

  it('bytes aleatórios curtos (1 byte) -> 422 e sem órfãos', async () => {
    const { uploadId } = await startAndSend('um.mp3', Buffer.from('x'));
    expect((await complete(uploadId)).statusCode).toBe(422);
    await expectNothingLeft(uploadId);
  });

  it('wav com extensão .mp3 -> 422 (conteúdo diverge da extensão)', async () => {
    const { uploadId } = await startAndSend('enganoso.mp3', wav);
    expect((await complete(uploadId)).statusCode).toBe(422);
    await expectNothingLeft(uploadId);
  });

  it('nome ../../etc/passwd.mp3 -> título seguro e arquivo em audio/<uuid>.mp3', async () => {
    const { uploadId } = await startAndSend('../../etc/passwd.mp3', mp3);
    const res = await complete(uploadId);
    expect(res.statusCode).toBe(200);
    const dto = res.json();
    expect(dto.title).toBe('passwd');
    const [row] = await t.app.db.select().from(episodes).where(eq(episodes.id, dto.id));
    expect(row!.audioPath).toMatch(/^audio\/[0-9a-f-]{36}\.mp3$/);
    expect(await lsOrEmpty(join(mediaDir(), 'audio'))).toEqual([`${dto.id}.mp3`]);
    expect(await exists(join(mediaDir(), '..', '..', 'etc', 'passwd.mp3'))).toBe(false);
  });

  it('nome com barra invertida gera título seguro', async () => {
    const a = await startAndSend('..\\..\\x\\sub.mp3', mp3);
    expect((await complete(a.uploadId)).json().title).toBe('sub');
    // nome que é só a extensão não tem extensão para o Node -> 415 no init
    expect((await init('.mp3', 10)).statusCode).toBe(415);
  });
});

describe('limpeza de uploads abandonados', () => {
  it('remove uploads sem atividade antes do corte e mantém os recentes', async () => {
    const old = await startAndSend('velho.mp3', mp3, [0]);
    const fresh = await startAndSend('novo.mp3', mp3, [0]);
    await t.app.db
      .update(uploads)
      .set({ lastActivityAt: new Date(Date.now() - 25 * 3600 * 1000) })
      .where(eq(uploads.uploadId, old.uploadId));
    const removed = await cleanupAbandonedUploads(t.app, new Date(Date.now() - 24 * 3600 * 1000));
    expect(removed).toEqual([old.uploadId]);
    expect(await exists(join(mediaDir(), 'tmp', 'uploads', old.uploadId))).toBe(false);
    expect(await exists(join(mediaDir(), 'tmp', 'uploads', fresh.uploadId))).toBe(true);
    const rows = await t.app.db.select().from(uploads);
    expect(rows.map((r) => r.uploadId)).toEqual([fresh.uploadId]);
  });

  it('corte injetado no futuro remove tudo; pastas órfãs antigas também', async () => {
    const a = await startAndSend('a.mp3', mp3, [0]);
    const orphan = join(mediaDir(), 'tmp', 'uploads', randomUUID());
    await mkdir(orphan, { recursive: true });
    await writeFile(join(orphan, '0.part'), 'x');
    const longAgo = new Date(Date.now() - 48 * 3600 * 1000);
    await utimes(orphan, longAgo, longAgo);
    const removed = await cleanupAbandonedUploads(t.app, new Date(Date.now() + 1000));
    expect(removed).toContain(a.uploadId);
    expect(removed).toContain(orphan.split(/[\\/]/).pop());
    expect(await lsOrEmpty(join(mediaDir(), 'tmp', 'uploads'))).toEqual([]);
    expect(await t.app.db.select().from(uploads)).toHaveLength(0);
  });
});

describe('store.assemble', () => {
  it('junta as partes em ordem em streaming e calcula sha1/tamanho', async () => {
    const id = randomUUID();
    await mkdir(join(mediaDir(), 'tmp', 'uploads', id), { recursive: true });
    const chunks = [Buffer.alloc(1000, 1), Buffer.alloc(1000, 2), Buffer.alloc(10, 3)];
    for (const [n, c] of chunks.entries()) await writeFile(partPath(mediaDir(), id, n), c);
    const dest = join(mediaDir(), 'saida.bin');
    const res = await assemble(mediaDir(), id, dest, 3);
    const all = Buffer.concat(chunks);
    expect(res).toEqual({ sha1: sha1(all), size: all.length });
    expect(sha1(await readFile(dest))).toBe(sha1(all));
  });

  it('parte ausente rejeita e não deixa destino parcial', async () => {
    const id = randomUUID();
    await mkdir(join(mediaDir(), 'tmp', 'uploads', id), { recursive: true });
    await writeFile(partPath(mediaDir(), id, 0), 'abc');
    const dest = join(mediaDir(), 'parcial.bin');
    await expect(assemble(mediaDir(), id, dest, 2)).rejects.toThrow();
    expect(await exists(dest)).toBe(false);
  });
});

describe('falhas de I/O não derrubam o processo', () => {
  const crashes: unknown[] = [];
  const onCrash = (e: unknown) => crashes.push(e);
  beforeEach(() => {
    crashes.length = 0;
    fault.writeError = null;
    fault.removeDirFails = false;
    process.on('uncaughtException', onCrash);
    process.on('unhandledRejection', onCrash);
  });
  afterEach(() => {
    fault.writeError = null;
    fault.removeDirFails = false;
    process.off('uncaughtException', onCrash);
    process.off('unhandledRejection', onCrash);
  });

  function slowBody(total: number) {
    const body = new Readable({ read() {} });
    body.push(Buffer.alloc(100));
    setTimeout(() => {
      body.push(Buffer.alloc(total - 100));
      body.push(null);
    }, 100);
    return body;
  }
  const putStream = (uploadId: string, payload: Readable) =>
    t.app.inject({
      method: 'PUT',
      url: `/api/uploads/${uploadId}/parts/0`,
      headers: { ...headers(), 'content-type': 'application/octet-stream' },
      payload,
    });

  it('ENOSPC durante a gravação da parte: responde 500, sem .tmp e sem crash', async () => {
    const { uploadId } = (await init('a.mp3', PART)).json();
    fault.writeError = 'ENOSPC';
    const res = await putStream(uploadId, slowBody(PART));
    expect(res.statusCode).toBe(500);
    await new Promise((r) => setTimeout(r, 300));
    expect(crashes).toEqual([]);
    expect(await lsOrEmpty(join(mediaDir(), 'tmp', 'uploads', uploadId))).toEqual([]);
    // depois da falha o upload segue utilizável
    fault.writeError = null;
    expect((await sendPart(uploadId, 0, Buffer.alloc(PART))).statusCode).toBe(200);
  });

  it('ENOENT (pasta do upload removida): responde 410, sem .tmp e sem crash', async () => {
    const { uploadId } = (await init('a.mp3', PART)).json();
    fault.writeError = 'ENOENT';
    const res = await putStream(uploadId, slowBody(PART));
    expect(res.statusCode).toBe(410);
    await new Promise((r) => setTimeout(r, 300));
    expect(crashes).toEqual([]);
    expect((await lsOrEmpty(join(mediaDir(), 'tmp', 'uploads', uploadId))).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('assemble com erro de escrita rejeita, remove o destino e não derruba o processo', async () => {
    const id = randomUUID();
    await mkdir(join(mediaDir(), 'tmp', 'uploads', id), { recursive: true });
    for (let n = 0; n < 3; n++) await writeFile(partPath(mediaDir(), id, n), Buffer.alloc(200_000, n));
    const dest = join(mediaDir(), 'tmp', 'uploads', id, 'assembled.tmp');
    fault.writeError = 'ENOSPC';
    await expect(assemble(mediaDir(), id, dest, 3)).rejects.toMatchObject({ code: 'ENOSPC' });
    await new Promise((r) => setTimeout(r, 300));
    expect(crashes).toEqual([]);
    expect(await exists(dest)).toBe(false);
  });

  it('complete com falha de escrita: 500, sem episódio e sem assembled.tmp', async () => {
    const { uploadId } = await startAndSend('a.mp3', mp3);
    fault.writeError = 'ENOSPC';
    const res = await complete(uploadId);
    expect(res.statusCode).toBe(500);
    await new Promise((r) => setTimeout(r, 300));
    expect(crashes).toEqual([]);
    expect(await t.app.db.select().from(episodes)).toHaveLength(0);
    expect(await lsOrEmpty(join(mediaDir(), 'tmp', 'uploads', uploadId))).not.toContain('assembled.tmp');
    fault.writeError = null;
    expect((await complete(uploadId)).statusCode).toBe(200);
  });
});

describe('complete idempotente', () => {
  afterEach(() => {
    fault.removeDirFails = false;
  });

  it('falha na limpeza pós-insert: 200 com o DTO e o retry não duplica o episódio', async () => {
    const { uploadId } = await startAndSend('a.mp3', mp3);
    fault.removeDirFails = true;
    const first = await complete(uploadId);
    expect(first.statusCode).toBe(200);
    expect(first.json().title).toBe('a');
    const second = await complete(uploadId);
    expect([404, 409]).toContain(second.statusCode);
    fault.removeDirFails = false;
    expect(await t.app.db.select().from(episodes)).toHaveLength(1);
    expect(await lsOrEmpty(join(mediaDir(), 'audio'))).toEqual([`${first.json().id}.mp3`]);
    expect(await t.app.db.select().from(uploads)).toHaveLength(0);
  });
});
