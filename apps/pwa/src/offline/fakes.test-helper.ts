/** Fakes em memória de Cache Storage e de fetch com corpo em stream (só para os testes). */

const BASE = 'https://app.test';
const abs = (u: string | Request | URL): string =>
  new URL(typeof u === 'string' ? u : u instanceof URL ? u.href : u.url, BASE).href;

interface Stored {
  blob: Blob;
  status: number;
  statusText: string;
  headers: [string, string][];
}

export class FakeCache {
  readonly entries = new Map<string, Stored>();
  /** Se definido, o próximo `put` rejeita com este erro (cota estourada, por exemplo). */
  putError: Error | null = null;
  /** Se definido, `put` espera por esta promessa antes de gravar (simula um put lento). */
  putGate: Promise<void> | null = null;
  /** Chamado quando um `put` começa. */
  onPut: (() => void) | null = null;

  async put(req: string | Request, res: Response): Promise<void> {
    this.onPut?.();
    if (this.putGate) await this.putGate;
    if (this.putError) {
      const e = this.putError;
      this.putError = null;
      throw e;
    }
    if (res.status === 206) throw new TypeError('Cache.put: 206 não é aceito');
    const blob = await res.blob();
    this.entries.set(abs(req), {
      blob,
      status: res.status,
      statusText: res.statusText,
      headers: [...res.headers.entries()],
    });
  }
  async match(req: string | Request, options?: { ignoreSearch?: boolean }): Promise<Response | undefined> {
    let s = this.entries.get(abs(req));
    if (!s && options?.ignoreSearch) {
      const path = (k: string) => k.split('?')[0];
      const want = path(abs(req));
      s = [...this.entries].find(([k]) => path(k) === want)?.[1];
    }
    if (!s) return undefined;
    return new Response(s.blob, { status: s.status, statusText: s.statusText, headers: s.headers });
  }
  async delete(req: string | Request): Promise<boolean> {
    return this.entries.delete(abs(req));
  }
  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((k) => new Request(k));
  }
  /** Atalho de teste: URLs (path+search) guardadas. */
  paths(): string[] {
    return [...this.entries.keys()].map((k) => {
      const u = new URL(k);
      return u.pathname + u.search;
    });
  }
}

export class FakeCacheStorage {
  readonly caches = new Map<string, FakeCache>();
  async open(name: string): Promise<FakeCache> {
    return this.cache(name);
  }
  async has(name: string): Promise<boolean> {
    return this.caches.has(name);
  }
  async delete(name: string): Promise<boolean> {
    return this.caches.delete(name);
  }
  async keys(): Promise<string[]> {
    return [...this.caches.keys()];
  }
  /** Cache existente ou vazio (atalho de teste). */
  cache(name: string): FakeCache {
    let c = this.caches.get(name);
    if (!c) {
      c = new FakeCache();
      this.caches.set(name, c);
    }
    return c;
  }
}

export const asCaches = (f: FakeCacheStorage): CacheStorage => f as unknown as CacheStorage;

/** Resposta cujo corpo sai em pedaços (um por item), como um download de verdade. */
export function streamResponse(
  chunks: Uint8Array<ArrayBuffer>[],
  init: {
    status?: number;
    headers?: Record<string, string>;
    onCancel?: () => void;
    /** Chamado antes de entregar o pedaço `i` (permite pausar o download no meio). */
    gate?: (i: number) => Promise<void>;
  } = {},
): Response {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (init.gate) await init.gate(i);
      const c = chunks[i++];
      if (c) controller.enqueue(c);
      else controller.close();
    },
    cancel() {
      init.onCancel?.();
    },
  });
  return new Response(body, { status: init.status ?? 200, headers: init.headers });
}

export function bytesOf(n: number, seed = 0): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(n));
  for (let i = 0; i < n; i++) out[i] = (i + seed) % 251;
  return out;
}

export function splitChunks(data: Uint8Array<ArrayBuffer>, size: number): Uint8Array<ArrayBuffer>[] {
  const out: Uint8Array<ArrayBuffer>[] = [];
  for (let o = 0; o < data.length; o += size) out.push(data.slice(o, o + size));
  return out;
}
