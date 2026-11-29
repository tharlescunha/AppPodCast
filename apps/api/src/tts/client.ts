import type { TtsVoiceDTO } from '@appodcast/shared';

/**
 * Cliente HTTP do serviço `tts` (Piper). Erros nunca carregam o texto enviado.
 *   unavailable: não deu para falar com o serviço (rede, tempo limite, 5xx persistente de conexão)
 *   rejected:    o serviço recusou o pedido (4xx; não adianta repetir)
 *   failed:      resposta inválida ou erro 5xx persistente do serviço
 *   aborted:     cancelado pelo chamador
 */
export type TtsErrorKind = 'unavailable' | 'rejected' | 'failed' | 'aborted';

export class TtsError extends Error {
  constructor(
    readonly kind: TtsErrorKind,
    message: string,
  ) {
    super(message);
    this.name = 'TtsError';
  }
}

export interface TtsClientOptions {
  /** Origem do serviço (ex.: http://tts:5002). Vazio/undefined = recurso desligado. */
  url: string | undefined;
  /** Tempo limite de cada pedido de síntese (um bloco). */
  timeoutMs: number;
  /** Tempo limite da consulta de status (curto: a tela do painel não espera). */
  statusTimeoutMs?: number;
  /** Espera entre as 2 tentativas de síntese (padrão 750 ms). */
  retryBackoffMs?: number;
}

export interface TtsServiceStatus {
  available: boolean;
  voices?: TtsVoiceDTO[];
}

export interface TtsClient {
  readonly enabled: boolean;
  status(): Promise<TtsServiceStatus>;
  synthesize(text: string, voice: string, signal?: AbortSignal): Promise<Buffer>;
}

const ATTEMPTS = 2;
const MAX_WAV_BYTES = 64 * 1024 * 1024;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });
}

export function createTtsClient(opts: TtsClientOptions): TtsClient {
  const base = opts.url?.trim().replace(/\/+$/, '') || undefined;
  const statusTimeout = opts.statusTimeoutMs ?? 3000;
  const backoff = opts.retryBackoffMs ?? 750;

  async function status(): Promise<TtsServiceStatus> {
    if (!base) return { available: false };
    try {
      const res = await fetch(`${base}/voices`, { signal: AbortSignal.timeout(statusTimeout) });
      if (!res.ok) return { available: false };
      const data = (await res.json()) as { voices?: unknown };
      if (!Array.isArray(data.voices)) return { available: false };
      const voices: TtsVoiceDTO[] = [];
      for (const v of data.voices as Record<string, unknown>[]) {
        if (v && typeof v.id === 'string' && typeof v.name === 'string' && v.id && v.name) {
          voices.push({ id: v.id, name: v.name });
        }
      }
      return voices.length ? { available: true, voices } : { available: false };
    } catch {
      return { available: false };
    }
  }

  async function synthesizeOnce(text: string, voice: string, signal?: AbortSignal): Promise<Buffer> {
    const timeout = AbortSignal.timeout(opts.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await fetch(`${base}/synthesize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, voice }),
        signal: combined,
      });
    } catch {
      if (signal?.aborted) throw new TtsError('aborted', 'Cancelado.');
      throw new TtsError('unavailable', 'O serviço de voz não respondeu.');
    }
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
      await res.body?.cancel().catch(() => {});
      throw new TtsError('rejected', `O serviço de voz recusou o texto (HTTP ${res.status}).`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new TtsError('failed', `O serviço de voz falhou (HTTP ${res.status}).`);
    }
    let buf: Buffer;
    try {
      buf = Buffer.from(await res.arrayBuffer());
    } catch {
      if (signal?.aborted) throw new TtsError('aborted', 'Cancelado.');
      throw new TtsError('unavailable', 'A resposta do serviço de voz foi interrompida.');
    }
    if (buf.length < 44 || buf.length > MAX_WAV_BYTES || buf.toString('ascii', 0, 4) !== 'RIFF') {
      throw new TtsError('failed', 'O serviço de voz devolveu um áudio inválido.');
    }
    return buf;
  }

  async function synthesize(text: string, voice: string, signal?: AbortSignal): Promise<Buffer> {
    if (!base) throw new TtsError('unavailable', 'O serviço de voz não está habilitado.');
    let last: TtsError | null = null;
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
      if (signal?.aborted) throw new TtsError('aborted', 'Cancelado.');
      try {
        return await synthesizeOnce(text, voice, signal);
      } catch (err) {
        if (!(err instanceof TtsError)) throw err;
        if (err.kind === 'aborted' || err.kind === 'rejected') throw err;
        last = err;
        if (attempt < ATTEMPTS) await sleep(backoff, signal);
      }
    }
    throw last!;
  }

  return { enabled: !!base, status, synthesize };
}
