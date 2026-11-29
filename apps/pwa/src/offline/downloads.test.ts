import 'fake-indexeddb/auto';
import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import { Downloads } from './downloads';
import { createDownloadsIndex } from './downloads-index';
import { asCaches, bytesOf, FakeCacheStorage, splitChunks, streamResponse } from './fakes.test-helper';

let n = 0;
const dbName = () => `dl-test-${++n}`;

function ep(id: string, version = 'v1', size = 1000, extra: Partial<EpisodeDTO> = {}): EpisodeDTO {
  return {
    id,
    title: `Episódio ${id}`,
    description: '',
    notes: '',
    topicId: 't1',
    order: 0,
    state: 'published',
    errorMessage: null,
    durationSeconds: 60,
    sizeBytes: size,
    mime: 'audio/mpeg',
    audioVersion: version,
    coverUrl: `/api/episodes/${id}/cover?size=512&v=c1`,
    createdAt: '2026-01-01T00:00:00.000Z',
    progress: null,
    listenStatus: 'unheard',
    favorite: false,
    ...extra,
  };
}
const audioPath = (id: string, v = 'v1') => `/api/episodes/${id}/audio?v=${v}`;

interface Setup {
  dl: Downloads;
  store: FakeCacheStorage;
  fetchFn: ReturnType<typeof vi.fn>;
  storage: { persist: ReturnType<typeof vi.fn>; estimate: ReturnType<typeof vi.fn> };
  index: ReturnType<typeof createDownloadsIndex>;
}

/** `serve` decide a resposta por URL; o padrão entrega o arquivo de `size` bytes em pedaços de 100 B. */
function setup(
  serve?: (url: string, init: RequestInit | undefined) => Response | Promise<Response>,
  opts: { forceMemory?: boolean } = {},
): Setup {
  const store = new FakeCacheStorage();
  const index = createDownloadsIndex({ dbName: dbName(), forceMemory: opts.forceMemory });
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (serve) return serve(url, init);
    if (url.includes('/cover')) return new Response(new Blob([bytesOf(50)]), { headers: { 'Content-Type': 'image/webp' } });
    return streamResponse(splitChunks(bytesOf(1000), 100), {
      headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '1000', ETag: '"v1"', 'Accept-Ranges': 'bytes' },
    });
  });
  const storage = {
    persist: vi.fn(async () => true),
    estimate: vi.fn(async () => ({ usage: 5000, quota: 1_000_000 })),
  };
  const dl = new Downloads({
    fetchFn: fetchFn as unknown as typeof fetch,
    store: index,
    caches: asCaches(store),
    storage: storage as unknown as StorageManager,
  });
  return { dl, store, fetchFn, storage, index };
}

const audioCache = (s: Setup) => s.store.cache('audio-v1');

describe.each([
  ['indexeddb', false],
  ['memória', true],
])('Downloads (%s)', (_label, forceMemory) => {
  const make = (serve?: Parameters<typeof setup>[0]) => setup(serve, { forceMemory });

  it('baixa o episódio: guarda no cache pela URL com ?v=, sem Range, e has() vira true', async () => {
    const s = make();
    const e = ep('ep-1');
    expect(await s.dl.has(e)).toBe(false);
    await s.dl.download(e);
    expect(await s.dl.has(e)).toBe(true);

    expect(audioCache(s).paths()).toEqual([audioPath('ep-1')]);
    const cached = await audioCache(s).match(audioPath('ep-1'));
    expect(cached?.status).toBe(200);
    expect(cached?.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(cached?.headers.get('Content-Length')).toBe('1000');
    expect(cached?.headers.get('Accept-Ranges')).toBe('bytes');
    expect(cached?.headers.get('ETag')).toBe('"v1"');
    expect(new Uint8Array(await cached!.arrayBuffer())).toEqual(bytesOf(1000));

    const call = s.fetchFn.mock.calls.find((c) => String(c[0]).includes('/audio'))!;
    expect(call[0]).toBe(audioPath('ep-1'));
    const init = call[1] as RequestInit;
    expect(init.credentials).toBe('same-origin');
    expect(new Headers(init.headers).has('Range')).toBe(false);

    const [row] = await s.dl.list();
    expect(row).toMatchObject({ id: 'ep-1', version: 'v1', bytes: 1000 });
    expect(row!.episode).toEqual(e);
    expect(typeof row!.downloadedAt).toBe('number');
  });

  it('progresso: monotônico, com o total do Content-Length, terminando em total/total', async () => {
    const s = make();
    const calls: [number, number][] = [];
    await s.dl.download(ep('ep-1'), (r, t) => calls.push([r, t]));
    expect(calls.length).toBeGreaterThanOrEqual(10);
    for (let i = 1; i < calls.length; i++) expect(calls[i]![0]).toBeGreaterThanOrEqual(calls[i - 1]![0]);
    expect(calls.every(([, t]) => t === 1000)).toBe(true);
    expect(calls[calls.length - 1]).toEqual([1000, 1000]);
  });

  it('sem Content-Length usa ep.sizeBytes como total', async () => {
    const s = make(() => streamResponse(splitChunks(bytesOf(500), 100), { headers: { 'Content-Type': 'audio/mpeg' } }));
    const calls: [number, number][] = [];
    await s.dl.download(ep('ep-1', 'v1', 500), (r, t) => calls.push([r, t]));
    expect(calls[calls.length - 1]).toEqual([500, 500]);
    expect(await s.dl.has(ep('ep-1', 'v1', 500))).toBe(true);
  });

  it('baixar de novo a mesma versão já baixada é um no-op (não gasta dados)', async () => {
    const s = make();
    await s.dl.download(ep('ep-1'));
    const before = s.fetchFn.mock.calls.length;
    const calls: [number, number][] = [];
    await s.dl.download(ep('ep-1'), (r, t) => calls.push([r, t]));
    expect(s.fetchFn.mock.calls.length).toBe(before);
    expect(calls[calls.length - 1]).toEqual([1000, 1000]);
  });

  it('audioVersion diferente: has() é false, reconcile aponta stale e o arquivo antigo continua tocável', async () => {
    const s = make();
    await s.dl.download(ep('ep-1', 'v1'));
    const newer = ep('ep-1', 'v2');
    expect(await s.dl.has(newer)).toBe(false);
    expect(await s.dl.has(ep('ep-1', 'v1'))).toBe(true);
    const r = await s.dl.reconcile([newer]);
    expect(r).toEqual({ stale: ['ep-1'], missing: [], removed: [] });
    expect(await audioCache(s).match(audioPath('ep-1', 'v1'))).toBeDefined();
    expect((await s.dl.list()).map((x) => x.version)).toEqual(['v1']);
  });

  it('versão nova substitui a antiga: a chave velha é apagada', async () => {
    const s = make();
    await s.dl.download(ep('ep-1', 'v1'));
    await s.dl.download(ep('ep-1', 'v2'));
    expect(audioCache(s).paths()).toEqual([audioPath('ep-1', 'v2')]);
    const rows = await s.dl.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.version).toBe('v2');
    expect(await s.dl.has(ep('ep-1', 'v2'))).toBe(true);
    expect(await s.dl.has(ep('ep-1', 'v1'))).toBe(false);
  });

  it('reconcile: episódio que sumiu da lista do servidor (apagado/despublicado) é removido, arquivo e capas junto', async () => {
    const s = make();
    await s.dl.download(ep('ep-1'));
    await s.dl.download(ep('ep-2'));
    const r = await s.dl.reconcile([ep('ep-2')]);
    expect(r).toEqual({ stale: [], missing: [], removed: ['ep-1'] });
    expect(audioCache(s).paths()).toEqual([audioPath('ep-2')]);
    expect((await s.dl.list()).map((x) => x.id)).toEqual(['ep-2']);
    expect(await s.dl.has(ep('ep-1'))).toBe(false);
    expect(s.store.cache('downloads-covers-v1').paths().some((p) => p.includes('ep-1'))).toBe(false);
  });

  it('reconcile: linha no índice sem o arquivo no cache (iOS limpou) vai para missing, sem rebaixar sozinho', async () => {
    const s = make();
    await s.dl.download(ep('ep-1'));
    await audioCache(s).delete(audioPath('ep-1'));
    expect(await s.dl.has(ep('ep-1'))).toBe(false);
    const calls = s.fetchFn.mock.calls.length;
    const r = await s.dl.reconcile([ep('ep-1')]);
    expect(r).toEqual({ stale: [], missing: ['ep-1'], removed: [] });
    expect(s.fetchFn.mock.calls.length).toBe(calls);
    // a linha continua: a tela mostra "Baixar de novo"
    expect((await s.dl.list()).map((x) => x.id)).toEqual(['ep-1']);
    // baixar de novo (ação do usuário) repõe o arquivo
    await s.dl.download(ep('ep-1'));
    expect(await s.dl.has(ep('ep-1'))).toBe(true);
  });

  it('reconcile sem mudanças devolve tudo vazio', async () => {
    const s = make();
    await s.dl.download(ep('ep-1'));
    expect(await s.dl.reconcile([ep('ep-1'), ep('ep-9')])).toEqual({ stale: [], missing: [], removed: [] });
  });

  it('usage soma os bytes do índice, conta episódios e traz a cota do navegador', async () => {
    const s = make((url) => {
      const size = url.includes('ep-2') ? 600 : 1000;
      return streamResponse(splitChunks(bytesOf(size), 200), {
        headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': String(size) },
      });
    });
    expect(await s.dl.usage()).toMatchObject({ count: 0, bytes: 0 });
    await s.dl.download(ep('ep-1'));
    await s.dl.download(ep('ep-2', 'v1', 600));
    expect(await s.dl.usage()).toEqual({ count: 2, bytes: 1600, quota: 1_000_000, originUsage: 5000 });
  });

  it('usage funciona sem navigator.storage', async () => {
    const store = new FakeCacheStorage();
    const dl = new Downloads({
      store: createDownloadsIndex({ forceMemory: true }),
      caches: asCaches(store),
      storage: null as unknown as StorageManager,
      fetchFn: (async () => streamResponse([bytesOf(10)], { headers: { 'Content-Length': '10' } })) as unknown as typeof fetch,
    });
    await dl.download(ep('ep-1', 'v1', 10));
    expect(await dl.usage()).toEqual({ count: 1, bytes: 10 });
  });

  it('abortar no meio: rejeita com AbortError e não deixa cache nem linha', async () => {
    let release!: () => void;
    const gated = new Promise<void>((r) => (release = r));
    const s = make(() =>
      streamResponse(splitChunks(bytesOf(1000), 100), {
        headers: { 'Content-Length': '1000' },
        gate: async (i) => {
          if (i === 3) await gated;
        },
      }),
    );
    const ac = new AbortController();
    const p = s.dl.download(ep('ep-1'), (r) => {
      if (r >= 300) ac.abort();
    }, ac.signal);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    release();
    expect(audioCache(s).paths()).toEqual([]);
    expect(await s.dl.list()).toEqual([]);
    expect(await s.dl.has(ep('ep-1'))).toBe(false);
  });

  it('já abortado antes de começar: rejeita sem chamar a rede', async () => {
    const s = make();
    const ac = new AbortController();
    ac.abort();
    await expect(s.dl.download(ep('ep-1'), undefined, ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(s.fetchFn).not.toHaveBeenCalled();
  });

  it('download curto (o stream termina antes do Content-Length): rejeita e não deixa nada', async () => {
    const s = make(() =>
      streamResponse(splitChunks(bytesOf(700), 100), { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '1000' } }),
    );
    await expect(s.dl.download(ep('ep-1'))).rejects.toThrow(/interrompido/);
    expect(audioCache(s).paths()).toEqual([]);
    expect(await s.dl.list()).toEqual([]);
  });

  it('streaming: o cache.put começa antes do corpo terminar (o arquivo não é juntado na memória do JS)', async () => {
    let release!: () => void;
    const gated = new Promise<void>((r) => (release = r));
    let delivered = 0;
    const s = make(() =>
      streamResponse(splitChunks(bytesOf(1000), 100), {
        headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '1000' },
        gate: async (i) => {
          delivered = i;
          if (i === 5) await gated;
        },
      }),
    );
    let putStartedAt = -1;
    audioCache(s).onPut = () => {
      putStartedAt = delivered;
    };
    const progress: number[] = [];
    const p = s.dl.download(ep('ep-1'), (r) => progress.push(r));
    for (let i = 0; i < 200 && delivered < 5; i++) await new Promise((r) => setTimeout(r, 1));
    expect(putStartedAt).toBeGreaterThanOrEqual(0);
    expect(putStartedAt).toBeLessThan(5); // o put já estava consumindo, faltando metade do arquivo
    expect(audioCache(s).paths()).toEqual([]); // nada visível até o fim
    release();
    await p;
    expect(audioCache(s).paths()).toEqual([audioPath('ep-1')]);
    expect((await audioCache(s).match(audioPath('ep-1')))!.headers.get('Content-Length')).toBe('1000');
    expect((await s.dl.list())[0]!.bytes).toBe(1000);
    expect(progress.at(-1)).toBe(1000);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
  });

  it('streaming: corpo maior que o Content-Length rejeita e não deixa nada', async () => {
    const s = make(() =>
      streamResponse(splitChunks(bytesOf(1200), 100), { headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '1000' } }),
    );
    await expect(s.dl.download(ep('ep-1'))).rejects.toThrow(/interrompido/);
    expect(audioCache(s).paths()).toEqual([]);
    expect(await s.dl.list()).toEqual([]);
  });

  it('streaming: abortar com o corpo parado rejeita com AbortError e não deixa rastro', async () => {
    const s = make(() =>
      streamResponse(splitChunks(bytesOf(1000), 100), {
        headers: { 'Content-Length': '1000' },
        gate: async (i) => {
          if (i === 3) await new Promise<void>(() => undefined); // rede travada
        },
      }),
    );
    const ac = new AbortController();
    const p = s.dl.download(ep('ep-1'), (r) => {
      if (r >= 200) setTimeout(() => ac.abort(), 5);
    }, ac.signal);
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(audioCache(s).paths()).toEqual([]);
    expect(await s.dl.list()).toEqual([]);
  });

  it('sem TransformStream cai no caminho do Blob e baixa normalmente', async () => {
    vi.stubGlobal('TransformStream', undefined);
    try {
      const s = make();
      await s.dl.download(ep('ep-1'));
      expect(audioCache(s).paths()).toEqual([audioPath('ep-1')]);
      expect((await s.dl.list())[0]!.bytes).toBe(1000);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('o stream quebra no meio: rejeita e não deixa nada', async () => {
    const s = make(() => {
      let i = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (i++ < 3) c.enqueue(bytesOf(100));
          else c.error(new TypeError('network error'));
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Length': '1000' } });
    });
    await expect(s.dl.download(ep('ep-1'))).rejects.toThrow();
    expect(audioCache(s).paths()).toEqual([]);
    expect(await s.dl.list()).toEqual([]);
  });

  it.each([401, 404, 500, 206])('resposta %i não é aceita como download', async (status) => {
    const s = make(() => new Response(status === 206 ? bytesOf(10) : 'x', { status }));
    const err = await s.dl.download(ep('ep-1')).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as { status?: number }).status).toBe(status);
    expect(audioCache(s).paths()).toEqual([]);
    expect(await s.dl.list()).toEqual([]);
  });

  it('falha de rede no fetch: rejeita e não deixa nada', async () => {
    const s = make(() => {
      throw new TypeError('Failed to fetch');
    });
    await expect(s.dl.download(ep('ep-1'))).rejects.toThrow('Failed to fetch');
    expect(await s.dl.list()).toEqual([]);
  });

  it('cota estourada no cache.put: rejeita, sem linha e sem entrada', async () => {
    const s = make();
    audioCache(s).putError = new Error('QuotaExceededError');
    await expect(s.dl.download(ep('ep-1'))).rejects.toThrow('QuotaExceededError');
    expect(audioCache(s).paths()).toEqual([]);
    expect(await s.dl.list()).toEqual([]);
  });

  it('downloads simultâneos são serializados (um por vez, na ordem pedida)', async () => {
    const events: string[] = [];
    let release1!: () => void;
    const gate1 = new Promise<void>((r) => (release1 = r));
    const s = make((url) => {
      const id = /episodes\/([^/]+)\/audio/.exec(url)?.[1] ?? 'cover';
      if (id === 'cover') return new Response(new Blob([bytesOf(5)]));
      events.push(`start ${id}`);
      return streamResponse(splitChunks(bytesOf(1000), 250), {
        headers: { 'Content-Length': '1000' },
        gate: async (i) => {
          if (id === 'ep-1' && i === 2) await gate1;
          if (i === 4) events.push(`end ${id}`);
        },
      });
    });
    const p1 = s.dl.download(ep('ep-1'));
    const p2 = s.dl.download(ep('ep-2'));
    await new Promise((r) => setTimeout(r, 30));
    expect(events).toEqual(['start ep-1']); // o segundo espera
    release1();
    await Promise.all([p1, p2]);
    expect(events).toEqual(['start ep-1', 'end ep-1', 'start ep-2', 'end ep-2']);
    expect((await s.dl.list()).map((x) => x.id).sort()).toEqual(['ep-1', 'ep-2']);
  });

  it('abortar um download que ainda está na fila rejeita na hora e ele nunca chega à rede', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const seen: string[] = [];
    const s = make((url) => {
      if (url.includes('/cover')) return new Response(new Blob([bytesOf(5)]));
      seen.push(url);
      return streamResponse(splitChunks(bytesOf(1000), 500), {
        headers: { 'Content-Length': '1000' },
        gate: async (i) => {
          if (i === 1) await gate;
        },
      });
    });
    const p1 = s.dl.download(ep('ep-1'));
    const ac = new AbortController();
    const p2 = s.dl.download(ep('ep-2'), undefined, ac.signal);
    ac.abort();
    await expect(p2).rejects.toMatchObject({ name: 'AbortError' });
    release();
    await p1;
    expect(seen).toEqual([audioPath('ep-1')]);
    expect((await s.dl.list()).map((x) => x.id)).toEqual(['ep-1']);
  });

  it('um download que falha não trava a fila', async () => {
    let first = true;
    const s = make((url) => {
      if (url.includes('/cover')) return new Response(new Blob([bytesOf(5)]));
      if (first) {
        first = false;
        return new Response('x', { status: 500 });
      }
      return streamResponse(splitChunks(bytesOf(1000), 500), { headers: { 'Content-Length': '1000' } });
    });
    const p1 = s.dl.download(ep('ep-1'));
    const p2 = s.dl.download(ep('ep-2'));
    await expect(p1).rejects.toThrow();
    await expect(p2).resolves.toBeUndefined();
    expect((await s.dl.list()).map((x) => x.id)).toEqual(['ep-2']);
  });

  it('capas: baixa 256 e 512 para a tela Downloads e remove() apaga tudo do episódio', async () => {
    const s = make();
    await s.dl.download(ep('ep-1'));
    const covers = s.store.cache('downloads-covers-v1').paths().sort();
    expect(covers).toEqual(['/api/episodes/ep-1/cover?size=256&v=c1', '/api/episodes/ep-1/cover?size=512&v=c1']);
    await s.dl.remove('ep-1');
    expect(audioCache(s).paths()).toEqual([]);
    expect(s.store.cache('downloads-covers-v1').paths()).toEqual([]);
    expect(await s.dl.list()).toEqual([]);
    expect(await s.dl.has(ep('ep-1'))).toBe(false);
  });

  it('falha ao buscar a capa NÃO falha o download', async () => {
    const s = make((url) => {
      if (url.includes('/cover')) throw new TypeError('offline');
      return streamResponse(splitChunks(bytesOf(1000), 500), { headers: { 'Content-Length': '1000' } });
    });
    await expect(s.dl.download(ep('ep-1'))).resolves.toBeUndefined();
    expect(await s.dl.has(ep('ep-1'))).toBe(true);
    const s2 = make((url) => {
      if (url.includes('/cover')) return new Response('nope', { status: 404 });
      return streamResponse(splitChunks(bytesOf(1000), 500), { headers: { 'Content-Length': '1000' } });
    });
    await expect(s2.dl.download(ep('ep-1'))).resolves.toBeUndefined();
    expect(s2.store.cache('downloads-covers-v1').paths()).toEqual([]);
  });

  it('episódio sem capa: baixa normalmente', async () => {
    const s = make();
    await s.dl.download(ep('ep-1', 'v1', 1000, { coverUrl: null }));
    expect(s.fetchFn.mock.calls.some((c) => String(c[0]).includes('/cover'))).toBe(false);
    expect(await s.dl.has(ep('ep-1'))).toBe(true);
  });

  it('pede armazenamento persistente só depois do primeiro download bem-sucedido (e uma vez)', async () => {
    const s = make((url) => {
      if (url.includes('ep-bad')) return new Response('x', { status: 500 });
      if (url.includes('/cover')) return new Response(new Blob([bytesOf(5)]));
      return streamResponse(splitChunks(bytesOf(1000), 500), { headers: { 'Content-Length': '1000' } });
    });
    await s.dl.download(ep('ep-bad')).catch(() => undefined);
    expect(s.storage.persist).not.toHaveBeenCalled();
    await s.dl.download(ep('ep-1'));
    await s.dl.download(ep('ep-2'));
    expect(s.storage.persist).toHaveBeenCalledTimes(1);
  });

  it('persist() que falha não quebra o download', async () => {
    const s = make();
    s.storage.persist.mockRejectedValue(new Error('negado'));
    await expect(s.dl.download(ep('ep-1'))).resolves.toBeUndefined();
  });

  it('list ordena por data do download', async () => {
    const s = make();
    await s.dl.download(ep('b'));
    await new Promise((r) => setTimeout(r, 5));
    await s.dl.download(ep('a'));
    expect((await s.dl.list()).map((x) => x.id)).toEqual(['b', 'a']);
  });

  it('remove de um episódio que não existe não lança', async () => {
    const s = make();
    await expect(s.dl.remove('nao-existe')).resolves.toBeUndefined();
  });

  it('remove apaga também entradas órfãs do mesmo episódio (índice perdido)', async () => {
    const s = make();
    await audioCache(s).put(audioPath('ep-1', 'velha'), new Response(new Blob([bytesOf(5)])));
    await s.dl.remove('ep-1');
    expect(audioCache(s).paths()).toEqual([]);
  });

  it('o índice persiste entre instâncias (IndexedDB)', async () => {
    if (forceMemory) return;
    const name = dbName();
    const store = new FakeCacheStorage();
    const common = { caches: asCaches(store), storage: null as unknown as StorageManager };
    const fetchFn = (async () =>
      streamResponse(splitChunks(bytesOf(1000), 500), { headers: { 'Content-Length': '1000' } })) as unknown as typeof fetch;
    const a = new Downloads({ ...common, fetchFn, store: createDownloadsIndex({ dbName: name }) });
    await a.download(ep('ep-1'));
    const b = new Downloads({ ...common, fetchFn, store: createDownloadsIndex({ dbName: name }) });
    expect((await b.list()).map((x) => x.id)).toEqual(['ep-1']);
    expect(await b.has(ep('ep-1'))).toBe(true);
  });
});

describe('Downloads.isSupported', () => {
  it('é falso sem Cache Storage', () => {
    expect(Downloads.isSupported({} as unknown as typeof globalThis)).toBe(false);
    expect(Downloads.isSupported({ caches: {} } as unknown as typeof globalThis)).toBe(true);
  });
});
