import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FFPROBE_BIN } from '../test/helpers.js';
import { WavError, concatWavs, readWavInfo } from './wav.js';
import { makeWav } from './wav-fixtures.js';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'appodcast-wav-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

let counter = 0;
async function put(buf: Buffer): Promise<string> {
  const p = join(dir, `f${counter++}.wav`);
  await writeFile(p, buf);
  return p;
}
const out = () => join(dir, `out${counter++}.wav`);

async function probeDuration(path: string): Promise<number> {
  const { stdout } = await promisify(execFile)(FFPROBE_BIN, [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path,
  ]);
  return Number(stdout.trim());
}

describe('readWavInfo', () => {
  it('lê um WAV canônico', async () => {
    const info = await readWavInfo(await put(makeWav(22050, 1000)));
    expect(info).toMatchObject({ sampleRate: 22050, channels: 1, bits: 16, dataBytes: 2000, dataOffset: 44 });
  });

  it('pula blocos extras (LIST) antes de data', async () => {
    const info = await readWavInfo(await put(makeWav(16000, 500, { listChunk: true })));
    expect(info.dataBytes).toBe(1000);
    expect(info.dataOffset).toBeGreaterThan(44);
  });

  it('data com tamanho 0xFFFFFFFF usa o resto do arquivo', async () => {
    const info = await readWavInfo(await put(makeWav(22050, 300, { streamingSize: true })));
    expect(info.dataBytes).toBe(600);
  });

  it('data declarado maior que o arquivo (truncado) usa o que existe', async () => {
    const buf = makeWav(22050, 1000);
    const info = await readWavInfo(await put(buf.subarray(0, buf.length - 500)));
    expect(info.dataBytes).toBe(1500);
  });

  it('recusa o que não é PCM16 mono', async () => {
    await expect(readWavInfo(await put(makeWav(22050, 10, { channels: 2 })))).rejects.toBeInstanceOf(WavError);
    await expect(readWavInfo(await put(makeWav(22050, 10, { bits: 8 })))).rejects.toBeInstanceOf(WavError);
    await expect(readWavInfo(await put(makeWav(22050, 10, { format: 3 })))).rejects.toBeInstanceOf(WavError);
  });

  it('recusa lixo, arquivo vazio, cabeçalho curto e WAV sem data', async () => {
    await expect(readWavInfo(await put(Buffer.from('isto nao e um wav, de jeito nenhum')))).rejects.toBeInstanceOf(WavError);
    await expect(readWavInfo(await put(Buffer.alloc(0)))).rejects.toBeInstanceOf(WavError);
    await expect(readWavInfo(await put(makeWav(22050, 10).subarray(0, 30)))).rejects.toBeInstanceOf(WavError);
  });
});

describe('concatWavs', () => {
  it('cabeçalho e tamanhos exatos: dados + silêncio entre blocos', async () => {
    const a = await put(makeWav(22050, 2205)); // 0,1 s
    const b = await put(makeWav(22050, 4410)); // 0,2 s
    const c = await put(makeWav(22050, 1000));
    const o = out();
    const r = await concatWavs([a, b, c], o, { silenceMs: 350 });
    const silence = Math.round((22050 * 350) / 1000); // 7718 amostras
    const samples = 2205 + 4410 + 1000 + 2 * silence;
    expect(r).toMatchObject({ sampleRate: 22050, samples, dataBytes: samples * 2 });
    const buf = await readFile(o);
    expect(buf.length).toBe(44 + samples * 2);
    expect(buf.toString('ascii', 0, 4)).toBe('RIFF');
    expect(buf.readUInt32LE(4)).toBe(buf.length - 8);
    expect(buf.toString('ascii', 8, 16)).toBe('WAVEfmt ');
    expect(buf.readUInt32LE(16)).toBe(16);
    expect(buf.readUInt16LE(20)).toBe(1);
    expect(buf.readUInt16LE(22)).toBe(1);
    expect(buf.readUInt32LE(24)).toBe(22050);
    expect(buf.readUInt32LE(28)).toBe(44100);
    expect(buf.readUInt16LE(32)).toBe(2);
    expect(buf.readUInt16LE(34)).toBe(16);
    expect(buf.toString('ascii', 36, 40)).toBe('data');
    expect(buf.readUInt32LE(40)).toBe(samples * 2);
    // o silêncio está entre o primeiro e o segundo bloco e é zero
    const gap = buf.subarray(44 + 2205 * 2, 44 + (2205 + silence) * 2);
    expect(gap.length).toBe(silence * 2);
    expect(gap.every((x) => x === 0)).toBe(true);
    // conteúdo do primeiro bloco preservado byte a byte
    const aData = (await readFile(a)).subarray(44);
    expect(Buffer.compare(buf.subarray(44, 44 + 2205 * 2), aData)).toBe(0);
  });

  it('silêncio exato por taxa de amostragem (16 kHz e 22,05 kHz)', async () => {
    for (const rate of [16000, 22050]) {
      const a = await put(makeWav(rate, 100));
      const b = await put(makeWav(rate, 100));
      const r = await concatWavs([a, b], out(), { silenceMs: 350 });
      expect(r.samples).toBe(200 + Math.round((rate * 350) / 1000));
    }
  });

  it('um só bloco: sem silêncio; silenceMs 0 não insere nada', async () => {
    const a = await put(makeWav(22050, 321));
    expect((await concatWavs([a], out(), { silenceMs: 350 })).samples).toBe(321);
    expect((await concatWavs([a, a], out(), { silenceMs: 0 })).samples).toBe(642);
  });

  it('dados de comprimento ímpar: o byte solto é descartado', async () => {
    const a = await put(makeWav(22050, 100, { extraDataBytes: 1 }));
    const b = await put(makeWav(22050, 50));
    const r = await concatWavs([a, b], out(), { silenceMs: 0 });
    expect(r.samples).toBe(150);
    expect(r.dataBytes).toBe(300);
  });

  it('bloco com zero amostras é ignorado (sem silêncio extra)', async () => {
    const a = await put(makeWav(22050, 100));
    const empty = await put(makeWav(22050, 0));
    const b = await put(makeWav(22050, 100));
    const r = await concatWavs([a, empty, b], out(), { silenceMs: 350 });
    expect(r.samples).toBe(200 + Math.round((22050 * 350) / 1000));
    // todos vazios: erro
    await expect(concatWavs([empty, empty], out(), { silenceMs: 350 })).rejects.toBeInstanceOf(WavError);
  });

  it('formatos diferentes (taxa) são recusados e nada fica no destino', async () => {
    const a = await put(makeWav(22050, 100));
    const b = await put(makeWav(16000, 100));
    const o = out();
    await expect(concatWavs([a, b], o, { silenceMs: 350 })).rejects.toBeInstanceOf(WavError);
    await expect(stat(o)).rejects.toThrow();
  });

  it('lista vazia e arquivo inexistente falham sem deixar destino parcial', async () => {
    const o = out();
    await expect(concatWavs([], o, { silenceMs: 350 })).rejects.toBeInstanceOf(WavError);
    await expect(concatWavs([join(dir, 'nao-existe.wav')], o, { silenceMs: 350 })).rejects.toThrow();
    await expect(stat(o)).rejects.toThrow();
    expect((await readdir(dir)).filter((n) => n.endsWith('.part'))).toEqual([]);
  });

  it('o resultado é legível pelo ffprobe com a duração esperada', async () => {
    const rate = 22050;
    const files = [
      await put(makeWav(rate, rate * 1)), // 1 s
      await put(makeWav(rate, rate * 2)), // 2 s
      await put(makeWav(rate, Math.round(rate * 0.5))), // 0,5 s
    ];
    const o = out();
    await concatWavs(files, o, { silenceMs: 350 });
    const d = await probeDuration(o);
    expect(d).toBeGreaterThan(3.5 + 0.7 - 0.02);
    expect(d).toBeLessThan(3.5 + 0.7 + 0.02);
  });

  it('aceita blocos do ffmpeg (com LIST) e mistura com canônicos', async () => {
    const a = await put(makeWav(22050, 100, { listChunk: true }));
    const b = await put(makeWav(22050, 100));
    const r = await concatWavs([a, b], out(), { silenceMs: 0 });
    expect(r.samples).toBe(200);
  });
});
