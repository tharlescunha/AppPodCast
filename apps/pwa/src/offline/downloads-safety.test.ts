import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import { Downloads, MAX_ABSENT_CHECKS, type AbsentStatus } from './downloads';
import { createDownloadsIndex } from './downloads-index';
import { ApiError } from '../api';
import { DownloadsStore, messageOf } from './downloadsStore';
import { asCaches, bytesOf, FakeCacheStorage, splitChunks, streamResponse } from './fakes.test-helper';

const ep = (id: string, v = 'v1'): EpisodeDTO =>
  ({
    id,
    title: id,
    audioVersion: v,
    sizeBytes: 1000,
    topicId: null,
    order: 0,
    coverUrl: null,
    durationSeconds: 1,
    mime: 'audio/mpeg',
  }) as unknown as EpisodeDTO;
const path = (id: string, v = 'v1') => `/api/episodes/${id}/audio?v=${v}`;

function make(gate?: (id: string, i: number) => Promise<void>) {
  const store = new FakeCacheStorage();
  const index = createDownloadsIndex({ forceMemory: true });
  const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
    const id = /episodes\/([^/]+)\/audio/.exec(String(input))?.[1] ?? '';
    return streamResponse(splitChunks(bytesOf(1000), 250), {
      headers: { 'Content-Type': 'audio/mpeg', 'Content-Length': '1000' },
      gate: gate ? (i) => gate(id, i) : undefined,
    });
  });
  const dl = new Downloads({
    fetchFn: fetchFn as unknown as typeof fetch,
    store: index,
    caches: asCaches(store),
    storage: null as unknown as StorageManager,
  });
  return { dl, store, index, audio: store.cache('audio-v1') };
}
const tick = (ms = 0) => new Promise<void>((r) => setTimeout(r, ms));

describe('remove x download em andamento (sem linha-fantasma)', () => {
  it('remove entre a última checagem e o cache.put: nada fica (arquivo nem linha)', async () => {
    const t = make();
    let release!: () => void;
    t.audio.putGate = new Promise<void>((r) => (release = r));
    let putStarted = false;
    t.audio.onPut = () => (putStarted = true);
    const p = t.dl.download(ep('a'));
    const settled = p.catch((e: unknown) => e);
    while (!putStarted) await tick();
    const rm = t.dl.remove('a'); // chega no meio do put
    release();
    expect(await settled).toMatchObject({ name: 'AbortError' });
    await rm;
    expect(t.audio.paths()).toEqual([]);
    expect(await t.dl.list()).toEqual([]);
    expect(await t.dl.has(ep('a'))).toBe(false);
  });

  it('remove enquanto o corpo ainda baixa: o download é descartado, a remoção roda depois dele e nada fica', async () => {
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    const t = make(async (_id, i) => {
      if (i === 2) await hold;
    });
    const p = t.dl.download(ep('a')).catch((e: unknown) => e);
    await tick(10);
    let removed = false;
    const rm = t.dl.remove('a').then(() => (removed = true));
    await tick(10);
    expect(removed).toBe(false); // fila: espera o download terminar
    release();
    expect(await p).toMatchObject({ name: 'AbortError' });
    await rm;
    expect(removed).toBe(true);
    expect(t.audio.paths()).toEqual([]);
    expect(await t.dl.list()).toEqual([]);
  });

  it('remove de outro episódio não atrapalha; baixar de novo DEPOIS de remover funciona', async () => {
    const t = make();
    await t.dl.download(ep('a'));
    const p = t.dl.download(ep('b'));
    await t.dl.remove('a');
    await p;
    expect((await t.dl.list()).map((r) => r.id)).toEqual(['b']);
    await t.dl.download(ep('a'));
    expect((await t.dl.list()).map((r) => r.id).sort()).toEqual(['a', 'b']);
    expect(t.audio.paths().sort()).toEqual([path('a'), path('b')]);
  });
});

describe('reconcile com lista vazia (falha segura)', () => {
  it('lista vazia com downloads: não remove nada, calcula missing e marca skipped', async () => {
    const t = make();
    await t.dl.download(ep('a'));
    await t.dl.download(ep('b'));
    await t.audio.delete(path('b'));
    const r = await t.dl.reconcile([]);
    expect(r).toEqual({ stale: [], missing: ['b'], removed: [], skipped: 'empty-list' });
    expect((await t.dl.list()).map((x) => x.id).sort()).toEqual(['a', 'b']);
    expect(t.audio.paths()).toEqual([path('a')]);
  });

  it('lista vazia sem downloads: sem skipped', async () => {
    const t = make();
    expect(await t.dl.reconcile([])).toEqual({ stale: [], missing: [], removed: [] });
  });

  it('lista não vazia que só não tem alguns ids remove apenas esses', async () => {
    const t = make();
    await t.dl.download(ep('a'));
    await t.dl.download(ep('b'));
    await t.dl.download(ep('c'));
    const r = await t.dl.reconcile([ep('b')]);
    expect(r).toEqual({ stale: [], missing: [], removed: ['a', 'c'] });
    expect((await t.dl.list()).map((x) => x.id)).toEqual(['b']);
  });

  it('o store guarda o aviso (listUnconfirmed) e o limpa quando a lista volta ao normal', async () => {
    const t = make();
    await t.dl.download(ep('a'));
    let all: EpisodeDTO[] = [];
    const store = new DownloadsStore(t.dl, { supported: true, listAll: async () => all });
    await store.reconcileNow();
    expect(store.getSnapshot().listUnconfirmed).toBe(true);
    expect(store.getSnapshot().items.map((r) => r.id)).toEqual(['a']);
    all = [ep('a')];
    await store.reconcileNow();
    expect(store.getSnapshot().listUnconfirmed).toBe(false);
  });
});

describe('reconcile de ausentes da lista de publicados (troca de áudio em conversão)', () => {
  const withState = (id: string, state: string): EpisodeDTO => ({ ...ep(id), state }) as unknown as EpisodeDTO;

  async function setup(ids: string[]) {
    const t = make();
    for (const id of ids) await t.dl.download(ep(id));
    return t;
  }
  const ids = async (t: ReturnType<typeof make>) => (await t.dl.list()).map((x) => x.id).sort();

  it('processing, uploading e error mantêm o download (pending); 404 e draft removem', async () => {
    const t = await setup(['proc', 'upl', 'err', 'gone', 'draft', 'pub']);
    const verdicts: Record<string, AbsentStatus> = {
      proc: withState('proc', 'processing'),
      upl: withState('upl', 'uploading'),
      err: withState('err', 'error'),
      gone: 'gone',
      draft: withState('draft', 'draft'),
    };
    const asked: string[] = [];
    const r = await t.dl.reconcile([ep('pub')], async (id) => {
      asked.push(id);
      return verdicts[id]!;
    });
    expect(r.removed.sort()).toEqual(['draft', 'gone']);
    expect(r.pending?.sort()).toEqual(['err', 'proc', 'upl']);
    expect(await ids(t)).toEqual(['err', 'proc', 'pub', 'upl']);
    expect(asked.sort()).toEqual(['draft', 'err', 'gone', 'proc', 'upl']); // 'pub' nem é consultado
    expect(t.audio.paths().sort()).toEqual(['err', 'proc', 'pub', 'upl'].map((i) => path(i)));
  });

  it('erro de rede/5xx/401 (desconhecido): mantém tudo', async () => {
    const t = await setup(['a', 'b']);
    const r = await t.dl.reconcile([ep('z')], async () => 'unknown');
    expect(r.removed).toEqual([]);
    expect(r.pending?.sort()).toEqual(['a', 'b']);
    expect(await ids(t)).toEqual(['a', 'b']);
  });

  it('lista vazia continua falhando seguro: nenhuma conferência, nada removido', async () => {
    const t = await setup(['a']);
    const check = vi.fn(async () => 'gone' as AbsentStatus);
    const r = await t.dl.reconcile([], check);
    expect(check).not.toHaveBeenCalled();
    expect(r).toEqual({ stale: [], missing: [], removed: [], skipped: 'empty-list' });
    expect(await ids(t)).toEqual(['a']);
  });

  it('ausente que já voltou a publicado segue as regras normais (stale por versão)', async () => {
    const t = await setup(['a']);
    const r = await t.dl.reconcile([ep('z')], async () => ({ ...ep('a', 'v2'), state: 'published' }) as unknown as EpisodeDTO);
    expect(r).toEqual({ stale: ['a'], missing: [], removed: [] });
  });

  it('teto por rodada: só MAX_ABSENT_CHECKS conferências, em sequência; o resto fica mantido', async () => {
    const t = await setup(Array.from({ length: MAX_ABSENT_CHECKS + 3 }, (_, i) => `e${String(i).padStart(2, '0')}`));
    let running = 0;
    let maxRunning = 0;
    let calls = 0;
    const r = await t.dl.reconcile([ep('z')], async () => {
      calls++;
      running++;
      maxRunning = Math.max(maxRunning, running);
      await tick();
      running--;
      return 'gone';
    });
    expect(calls).toBe(MAX_ABSENT_CHECKS);
    expect(maxRunning).toBe(1);
    expect(r.removed).toHaveLength(MAX_ABSENT_CHECKS);
    expect(r.pending).toHaveLength(3);
    expect(await ids(t)).toHaveLength(3);
  });

  it('sem verificador (uso antigo), o comportamento é o de sempre', async () => {
    const t = await setup(['a', 'b']);
    const r = await t.dl.reconcile([ep('b')]);
    expect(r).toEqual({ stale: [], missing: [], removed: ['a'] });
  });

  it('o store confere via getOne: 404 remove, 500/rede mantém, processing mantém', async () => {
    const t = await setup(['gone', 'boom', 'net', 'proc']);
    const getOne = vi.fn(async (id: string) => {
      if (id === 'gone') throw new ApiError(404, 'not_found', 'x');
      if (id === 'boom') throw new ApiError(500, 'error', 'x');
      if (id === 'net') throw new TypeError('fetch failed');
      return withState(id, 'processing');
    });
    const store = new DownloadsStore(t.dl, { supported: true, listAll: async () => [ep('z')], getOne });
    await store.reconcileNow();
    expect(await ids(t)).toEqual(['boom', 'net', 'proc']);
    expect(getOne).toHaveBeenCalledTimes(4);
  });
});

describe('cota estourada', () => {
  it('mensagem em pt-BR para QuotaExceededError (Chrome, código 22 e variante do Firefox/Safari)', () => {
    const msg = 'Sem espaço no aparelho. Apague downloads e tente de novo.';
    expect(messageOf(new DOMException('x', 'QuotaExceededError'))).toBe(msg);
    expect(messageOf({ name: 'Error', code: 22 })).toBe(msg);
    expect(messageOf({ name: 'NS_ERROR_DOM_QUOTA_REACHED' })).toBe(msg);
    expect(messageOf({ code: 1014 })).toBe(msg);
    expect(messageOf(new TypeError('x'))).toMatch(/Não foi possível baixar/);
  });

  it('cache.put com QuotaExceededError: mensagem no store e nenhum arquivo/linha', async () => {
    const t = make();
    t.audio.putError = new DOMException('cheio', 'QuotaExceededError');
    const store = new DownloadsStore(t.dl, { supported: true });
    await store.start(ep('a'));
    expect(store.getSnapshot().errors.a).toBe('Sem espaço no aparelho. Apague downloads e tente de novo.');
    expect(t.audio.paths()).toEqual([]);
    expect(await t.dl.list()).toEqual([]);
    expect(store.getSnapshot().active).toEqual({});
  });
});
