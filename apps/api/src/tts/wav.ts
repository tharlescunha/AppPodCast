import { createReadStream } from 'node:fs';
import { open, rename, rm } from 'node:fs/promises';
import { guardedWriter } from '../uploads/store.js';

/**
 * WAV PCM 16 bits mono: leitura de cabeçalho e concatenação em streaming (um arquivo por vez,
 * nunca todo o áudio em memória). O resultado é um RIFF/WAVE canônico de 44 bytes de cabeçalho.
 */

export class WavError extends Error {}

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bits: number;
  /** Deslocamento do primeiro byte de dados. */
  dataOffset: number;
  /** Bytes de dados (já limitados ao que existe no arquivo). */
  dataBytes: number;
}

const BLOCK_ALIGN = 2; // 16 bits mono
const MAX_DATA_BYTES = 0xffffffff - 36; // limite do campo de tamanho RIFF

/** Lê e valida o cabeçalho: PCM (1), mono, 16 bits. Percorre blocos extras (LIST etc.) até `data`. */
export async function readWavInfo(path: string): Promise<WavInfo> {
  const fh = await open(path, 'r');
  try {
    const fileSize = (await fh.stat()).size;
    const head = Buffer.alloc(12);
    const { bytesRead } = await fh.read(head, 0, 12, 0);
    if (bytesRead < 12 || head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
      throw new WavError('Arquivo WAV inválido.');
    }
    let pos = 12;
    let fmt: { sampleRate: number; channels: number; bits: number } | null = null;
    const hdr = Buffer.alloc(8);
    for (let guard = 0; guard < 64; guard++) {
      const r = await fh.read(hdr, 0, 8, pos);
      if (r.bytesRead < 8) break;
      const id = hdr.toString('ascii', 0, 4);
      const size = hdr.readUInt32LE(4);
      const body = pos + 8;
      if (id === 'fmt ') {
        if (size < 16) throw new WavError('Bloco fmt inválido.');
        const f = Buffer.alloc(16);
        const fr = await fh.read(f, 0, 16, body);
        if (fr.bytesRead < 16) throw new WavError('Bloco fmt truncado.');
        const format = f.readUInt16LE(0);
        const channels = f.readUInt16LE(2);
        const bits = f.readUInt16LE(14);
        if (format !== 1) throw new WavError('O WAV não é PCM.');
        if (channels !== 1) throw new WavError('O WAV não é mono.');
        if (bits !== 16) throw new WavError('O WAV não é de 16 bits.');
        fmt = { sampleRate: f.readUInt32LE(4), channels, bits };
        if (fmt.sampleRate < 8000 || fmt.sampleRate > 192000) throw new WavError('Taxa de amostragem inválida.');
      } else if (id === 'data') {
        if (!fmt) throw new WavError('Bloco data antes de fmt.');
        const available = Math.max(0, fileSize - body);
        // 0xFFFFFFFF (streaming) ou maior que o arquivo (truncado): vale o que existe
        const dataBytes = Math.min(size === 0xffffffff ? available : size, available);
        return { ...fmt, dataOffset: body, dataBytes };
      }
      pos = body + size + (size % 2); // blocos de tamanho ímpar têm 1 byte de preenchimento
      if (pos >= fileSize) break;
    }
    throw new WavError(fmt ? 'WAV sem bloco data.' : 'WAV sem bloco fmt.');
  } finally {
    await fh.close();
  }
}

function header(sampleRate: number, dataBytes: number): Buffer {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVEfmt ', 8, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * BLOCK_ALIGN, 28);
  h.writeUInt16LE(BLOCK_ALIGN, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

export interface ConcatResult {
  sampleRate: number;
  /** Amostras no arquivo final (dados + silêncios). */
  samples: number;
  dataBytes: number;
  durationSeconds: number;
}

/**
 * Concatena os WAVs de `paths` em `out`, com `silenceMs` de silêncio entre blocos. Todos devem
 * ter a mesma taxa; blocos sem amostras são ignorados; byte de dados solto (comprimento ímpar) é
 * descartado. Escreve em `<out>.part` e renomeia no fim: em erro nada fica no destino.
 */
export async function concatWavs(
  paths: string[],
  out: string,
  opts: { silenceMs?: number } = {},
): Promise<ConcatResult> {
  if (paths.length === 0) throw new WavError('Nenhum áudio para juntar.');
  const infos: { path: string; info: WavInfo; bytes: number }[] = [];
  for (const path of paths) {
    const info = await readWavInfo(path);
    const bytes = info.dataBytes - (info.dataBytes % BLOCK_ALIGN);
    if (bytes > 0) infos.push({ path, info, bytes });
  }
  if (infos.length === 0) throw new WavError('Os áudios gerados estão vazios.');
  const sampleRate = infos[0]!.info.sampleRate;
  if (infos.some((i) => i.info.sampleRate !== sampleRate)) {
    throw new WavError('Os áudios têm taxas de amostragem diferentes.');
  }
  const silenceSamples = Math.max(0, Math.round((sampleRate * (opts.silenceMs ?? 0)) / 1000));
  const silenceBytes = silenceSamples * BLOCK_ALIGN;
  const dataBytes = infos.reduce((n, i) => n + i.bytes, 0) + silenceBytes * (infos.length - 1);
  if (dataBytes > MAX_DATA_BYTES) throw new WavError('O áudio passa do limite do formato WAV.');

  const tmp = `${out}.part`;
  const writer = guardedWriter(tmp);
  try {
    await writer.write(header(sampleRate, dataBytes));
    const zeros = silenceBytes > 0 ? Buffer.alloc(Math.min(silenceBytes, 1 << 20)) : null;
    for (const [i, f] of infos.entries()) {
      if (i > 0 && zeros) {
        for (let left = silenceBytes; left > 0; left -= zeros.length) {
          await writer.write(left >= zeros.length ? zeros : zeros.subarray(0, left));
        }
      }
      const stream = createReadStream(f.path, { start: f.info.dataOffset, end: f.info.dataOffset + f.bytes - 1 });
      for await (const chunk of stream) await writer.write(chunk as Buffer);
    }
    await writer.end();
    await rename(tmp, out);
  } catch (err) {
    writer.destroy();
    await rm(tmp, { force: true });
    throw err;
  }
  const samples = dataBytes / BLOCK_ALIGN;
  return { sampleRate, samples, dataBytes, durationSeconds: samples / sampleRate };
}
