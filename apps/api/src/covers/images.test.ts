import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { coverDir, deleteCovers, ensureFeedCover, feedCoverFile, saveCover } from './images.js';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'appodcast-cover-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const png = (width: number, height: number, background: string | object = '#336699') =>
  sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();

const tmpLeft = async (kind: 'topic' | 'episode') =>
  (await readdir(coverDir(dir, kind))).filter((f) => f.endsWith('.tmp'));

describe('capa jpeg 1400 do feed', () => {
  it('saveCover grava <id>-1400.jpg: 1400x1400, jpeg baseline, mesmo para origem pequena (amplia)', async () => {
    const id = randomUUID();
    await saveCover(dir, 'topic', id, await png(40, 40));
    const file = feedCoverFile(dir, 'topic', id);
    const meta = await sharp(file).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['jpeg', 1400, 1400]);
    expect(meta.isProgressive).toBe(false);
    expect((await stat(file)).size).toBeLessThan(1024 * 1024);
    expect(await tmpLeft('topic')).toEqual([]);
  });

  it('origem grande e retangular: recorte quadrado central', async () => {
    const id = randomUUID();
    // 2000x1000: esquerda vermelha, centro verde (1000 px), direita azul
    const block = (width: number, background: string) =>
      sharp({ create: { width, height: 1000, channels: 3, background } }).png().toBuffer();
    const wide = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: '#000000' } })
      .composite([
        { input: await block(500, '#ff0000'), left: 0, top: 0 },
        { input: await block(1000, '#00ff00'), left: 500, top: 0 },
        { input: await block(500, '#0000ff'), left: 1500, top: 0 },
      ])
      .png()
      .toBuffer();
    await saveCover(dir, 'episode', id, wide);
    const { data, info } = await sharp(feedCoverFile(dir, 'episode', id)).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1400, 1400]);
    const px = (x: number, y: number) => [0, 1, 2].map((c) => data[(y * info.width + x) * info.channels + c]!);
    for (const [x, y] of [[5, 5], [1394, 5], [5, 1394], [700, 700]] as const) {
      const [r, g, b] = px(x, y);
      expect(g!).toBeGreaterThan(200);
      expect(r!).toBeLessThan(60);
      expect(b!).toBeLessThan(60);
    }
  });

  it('transparência vira branco', async () => {
    const id = randomUUID();
    await saveCover(dir, 'topic', id, await png(64, 64, { r: 0, g: 0, b: 0, alpha: 0 }));
    const { data, info } = await sharp(feedCoverFile(dir, 'topic', id)).raw().toBuffer({ resolveWithObject: true });
    expect(info.channels).toBe(3);
    for (const c of [0, 1, 2]) expect(data[c]!).toBeGreaterThan(250);
  });

  it('imagem inválida não grava nada', async () => {
    const id = randomUUID();
    await expect(saveCover(dir, 'topic', id, Buffer.from('nao sou imagem'))).rejects.toThrow();
    await expect(stat(feedCoverFile(dir, 'topic', id))).rejects.toThrow();
  });

  it('deleteCovers remove também o -1400.jpg', async () => {
    const id = randomUUID();
    await saveCover(dir, 'topic', id, await png(40, 40));
    await deleteCovers(dir, 'topic', id);
    expect((await readdir(coverDir(dir, 'topic'))).filter((f) => f.startsWith(id))).toEqual([]);
  });

  it('capa antiga (só webp): ensureFeedCover gera do 1024 uma vez e reaproveita; sem capa, false', async () => {
    const id = randomUUID();
    await saveCover(dir, 'topic', id, await png(40, 40));
    await rm(feedCoverFile(dir, 'topic', id)); // simula capa anterior à variante
    expect(await ensureFeedCover(dir, 'topic', id)).toBe(true);
    const file = feedCoverFile(dir, 'topic', id);
    const first = (await stat(file)).mtimeMs;
    expect((await sharp(file).metadata()).width).toBe(1400);
    await new Promise((r) => setTimeout(r, 15));
    expect(await ensureFeedCover(dir, 'topic', id)).toBe(true);
    expect((await stat(file)).mtimeMs).toBe(first);
    expect(await ensureFeedCover(dir, 'topic', randomUUID())).toBe(false);
    expect(await tmpLeft('topic')).toEqual([]);
  });

  it('pedidos simultâneos geram um arquivo só', async () => {
    const id = randomUUID();
    await saveCover(dir, 'topic', id, await png(40, 40));
    await rm(feedCoverFile(dir, 'topic', id));
    const r = await Promise.all(Array.from({ length: 8 }, () => ensureFeedCover(dir, 'topic', id)));
    expect(r.every(Boolean)).toBe(true);
    const files = (await readdir(coverDir(dir, 'topic'))).filter((f) => f.startsWith(id) && f.endsWith('.jpg'));
    expect(files).toHaveLength(1);
    expect(await tmpLeft('topic')).toEqual([]);
  });
});
