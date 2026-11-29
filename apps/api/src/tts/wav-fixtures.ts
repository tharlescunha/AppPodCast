/** Fixtures de WAV para os testes (PCM 16 bits). Não é usado em produção. */

export interface MakeWavOptions {
  channels?: number;
  bits?: number;
  /** Amplitude (0..32767) de uma senoide; 0 = silêncio. */
  amplitude?: number;
  /** Bytes extras de dados no fim (dados de comprimento ímpar). */
  extraDataBytes?: number;
  /** Insere um bloco LIST antes de `data` (ffmpeg faz isso). */
  listChunk?: boolean;
  /** audioFormat do bloco fmt (1 = PCM). */
  format?: number;
  /** Grava o tamanho de `data` como 0xFFFFFFFF (arquivo de streaming). */
  streamingSize?: boolean;
}

/** WAV PCM com `samples` amostras por canal. */
export function makeWav(rate: number, samples: number, opts: MakeWavOptions = {}): Buffer {
  const channels = opts.channels ?? 1;
  const bits = opts.bits ?? 16;
  const blockAlign = (channels * bits) / 8;
  const amp = opts.amplitude ?? 8000;
  const data = Buffer.alloc(samples * blockAlign + (opts.extraDataBytes ?? 0));
  if (bits === 16) {
    for (let i = 0; i < samples; i++) {
      const v = Math.round(amp * Math.sin((2 * Math.PI * 440 * i) / rate));
      for (let c = 0; c < channels; c++) data.writeInt16LE(v, (i * channels + c) * 2);
    }
  }
  const fmt = Buffer.alloc(16);
  fmt.writeUInt16LE(opts.format ?? 1, 0);
  fmt.writeUInt16LE(channels, 2);
  fmt.writeUInt32LE(rate, 4);
  fmt.writeUInt32LE(rate * blockAlign, 8);
  fmt.writeUInt16LE(blockAlign, 12);
  fmt.writeUInt16LE(bits, 14);
  const chunk = (id: string, body: Buffer, sizeOverride?: number) => {
    const h = Buffer.alloc(8);
    h.write(id, 0, 'ascii');
    h.writeUInt32LE(sizeOverride ?? body.length, 4);
    // blocos de tamanho ímpar levam 1 byte de preenchimento
    return Buffer.concat([h, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
  };
  const parts = [chunk('fmt ', fmt)];
  if (opts.listChunk) parts.push(chunk('LIST', Buffer.from('INFOISFT\u0005\u0000\u0000\u0000Lavf\u0000', 'latin1')));
  parts.push(chunk('data', data, opts.streamingSize ? 0xffffffff : undefined));
  const body = Buffer.concat(parts);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'ascii');
  riff.writeUInt32LE(opts.streamingSize ? 0xffffffff : 4 + body.length, 4);
  riff.write('WAVE', 8, 'ascii');
  return Buffer.concat([riff, body]);
}
