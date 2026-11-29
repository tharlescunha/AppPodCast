// Servidor de upload falso (só para testes): implementa o contrato de /api/uploads em memória.
import type { EpisodeDTO } from '@appodcast/shared';

export interface Call {
  method: string;
  path: string;
  body?: Uint8Array;
  json?: unknown;
}

export interface FakeOptions {
  partSize?: number;
  /** Respostas forçadas por 'MÉTODO caminho' (cada chamada consome o primeiro item). */
  failures?: Record<
    string,
    Array<number | 'network' | 'lost-504' | 'lost-network' | { status: number; error: string; message?: string }>
  >;
  /** Partes já recebidas informadas pelo GET de status (sobrescreve o que foi enviado). */
  initialReceived?: number[];
  /** Segura as chamadas PUT até `release()`; útil para provar ordem/concorrência. */
  gate?: boolean;
  /** PATCH de episódio fica pendente até `releasePatches()` ou até o sinal abortar. */
  hangPatch?: boolean;
}

export function episodeFor(id: string, title: string, ext: string): EpisodeDTO {
  return {
    id,
    title,
    state: ext === 'wav' || ext === 'flac' ? 'processing' : 'draft',
  } as unknown as EpisodeDTO;
}

export function createFakeServer(opts: FakeOptions = {}) {
  const partSize = opts.partSize ?? 4;
  const calls: Call[] = [];
  const episodes = new Map<string, EpisodeDTO>();
  const uploads = new Map<string, { filename: string; size: number; parts: Map<number, Uint8Array> }>();
  const failures = Object.fromEntries(Object.entries(opts.failures ?? {}).map(([k, v]) => [k, [...v]]));
  let seq = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  let waiting: Array<() => void> = [];
  let gateOpen = !opts.gate;
  let hangPatch = !!opts.hangPatch;
  let patchWaiting: Array<() => void> = [];
  let lost: 'lost-504' | 'lost-network' | null = null;

  const json = (status: number, data?: unknown) =>
    new Response(data === undefined ? null : JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  async function handle(path: string, init: RequestInit = {}): Promise<Response> {
    const method = init.method ?? 'GET';
    const call: Call = { method, path };
    if (init.body instanceof Blob) call.body = new Uint8Array(await init.body.arrayBuffer());
    else if (typeof init.body === 'string') call.json = JSON.parse(init.body);
    calls.push(call);
    const signal = init.signal as AbortSignal | undefined;
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const key = `${method} ${path
      .replace(/\/api\/uploads\/[^/]+/, '/api/uploads/:id')
      .replace(/\/api\/episodes\/[^/]+/, '/api/episodes/:id')}`;
    const forced = failures[key]?.shift();
    if (forced === 'network') throw new TypeError('fetch failed');
    if (forced === 'lost-504' || forced === 'lost-network') lost = forced; // executa e perde a resposta
    else if (typeof forced === 'object') return json(forced.status, { error: forced.error, message: forced.message });
    else if (forced !== undefined) return json(forced, { error: 'forced', message: `forçado ${forced}` });

    const ep = path.match(/^\/api\/episodes\/([^/]+)$/);
    if (method === 'PATCH' && ep) {
      if (hangPatch) {
        await new Promise<void>((resolve, reject) => {
          patchWaiting.push(resolve);
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
      const cur = episodes.get(ep[1]!);
      if (!cur) return json(404, { error: 'not_found' });
      // como a API real: o tema pode mudar em qualquer estado (inclusive 'processing')
      const next = { ...cur, ...(call.json as object) } as EpisodeDTO;
      episodes.set(ep[1]!, next);
      return json(200, next);
    }

    if (method === 'POST' && path === '/api/uploads') {
      const { filename, size } = call.json as { filename: string; size: number };
      const id = `up${++seq}`;
      uploads.set(id, { filename, size, parts: new Map() });
      return json(200, { uploadId: id, partSize, partCount: Math.ceil(size / partSize) });
    }
    const m = path.match(/^\/api\/uploads\/([^/]+)(?:\/(parts\/(\d+)|complete))?$/);
    if (!m) return json(404, { error: 'not_found' });
    const up = uploads.get(m[1]!);
    if (!up) return json(404, { error: 'not_found' });
    const partCount = Math.ceil(up.size / partSize);
    if (method === 'GET' && !m[2]) {
      const received = opts.initialReceived ?? [...up.parts.keys()].sort((a, b) => a - b);
      return json(200, { receivedParts: received, partCount });
    }
    if (method === 'DELETE' && !m[2]) {
      uploads.delete(m[1]!);
      return new Response(null, { status: 204 });
    }
    if (method === 'PUT' && m[3] !== undefined) {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (!gateOpen) {
          // como o fetch real: a requisição pendente rejeita quando o sinal aborta
          await new Promise<void>((resolve, reject) => {
            waiting.push(resolve);
            signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          });
        }
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const n = Number(m[3]);
        const expected = n < partCount - 1 ? partSize : up.size - partSize * (partCount - 1);
        if (call.body!.length !== expected) return json(422, { error: 'invalid_part_size' });
        up.parts.set(n, call.body!);
        return json(200, { received: n });
      } finally {
        inFlight--;
      }
    }
    if (method === 'POST' && m[2] === 'complete') {
      for (let n = 0; n < partCount; n++) if (!up.parts.has(n)) return json(409, { error: 'incomplete' });
      uploads.delete(m[1]!);
      const ext = up.filename.split('.').pop()!.toLowerCase();
      const title =
        (call.json as { title?: string } | undefined)?.title ?? up.filename.replace(/\.[^.]+$/, '');
      if (lost === 'lost-network') {
        lost = null;
        throw new TypeError('fetch failed');
      }
      if (lost === 'lost-504') {
        lost = null;
        return json(504, { error: 'gateway_timeout' });
      }
      const dto = episodeFor(`ep-${m[1]}`, title, ext);
      episodes.set(dto.id, dto);
      return json(200, dto);
    }
    return json(404, { error: 'not_found' });
  }

  const fetchFake = ((input: RequestInfo | URL, init?: RequestInit) =>
    handle(String(input), init)) as typeof fetch;

  return {
    fetch: fetchFake,
    calls,
    uploads,
    episodes,
    hold() {
      hangPatch = true;
    },
    releasePatches() {
      hangPatch = false;
      const w = patchWaiting;
      patchWaiting = [];
      w.forEach((r) => r());
    },
    patches: () => calls.filter((c) => c.method === 'PATCH'),
    release() {
      gateOpen = true;
      const w = waiting;
      waiting = [];
      w.forEach((r) => r());
    },
    get maxInFlight() {
      return maxInFlight;
    },
    puts: (n?: number) =>
      calls.filter((c) => c.method === 'PUT' && (n === undefined || c.path.endsWith(`/parts/${n}`))),
    count: (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path).length,
  };
}

export const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + 3) % 256);
export const fileOf = (name: string, n: number) => new File([bytes(n)], name, { type: 'audio/mpeg' });
