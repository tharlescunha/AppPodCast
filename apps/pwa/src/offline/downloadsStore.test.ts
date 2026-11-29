import type { EpisodeDTO } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import type { DownloadedEpisode } from './downloads';
import { createDownloadsActions, DownloadsStore, downloadStateOf, isQuotaError, type DownloadsLike } from './downloadsStore';

const ep = (id: string, v = 'v1'): EpisodeDTO =>
  ({ id, title: id, audioVersion: v, sizeBytes: 1000, topicId: null }) as unknown as EpisodeDTO;

function fakeDownloads() {
  const rows = new Map<string, DownloadedEpisode>();
  const gates = new Map<string, () => void>();
  const impl = {
    download: vi.fn(async (e: EpisodeDTO, onProgress?: (r: number, t: number) => void, signal?: AbortSignal) => {
      await new Promise<void>((resolve, reject) => {
        gates.set(e.id, resolve);
        signal?.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
      });
      onProgress?.(1000, 1000);
      rows.set(e.id, { id: e.id, version: e.audioVersion, bytes: 1000, episode: e, downloadedAt: rows.size });
    }),
    remove: vi.fn(async (id: string) => void rows.delete(id)),
    list: vi.fn(async () => [...rows.values()]),
    usage: vi.fn(async () => ({ count: rows.size, bytes: rows.size * 1000 })),
    reconcile: vi.fn(async () => ({ stale: [] as string[], missing: [] as string[], removed: [] as string[] })),
  };
  return { impl: impl as unknown as DownloadsLike & typeof impl, rows, finish: (id: string) => gates.get(id)?.() };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('DownloadsStore', () => {
  it('snapshots são estáveis entre mudanças e o progresso é limitado a ~4x por segundo', async () => {
    const f = fakeDownloads();
    let t = 0;
    const store = new DownloadsStore(f.impl, { supported: true, now: () => t });
    const a = store.getSnapshot();
    expect(store.getSnapshot()).toBe(a);
    const seen: number[] = [];
    store.subscribe(() => seen.push(store.getSnapshot().active.a?.received ?? -1));
    // captura o callback de progresso
    let progress!: (r: number, tot: number) => void;
    f.impl.download.mockImplementationOnce(async (_e, cb) => {
      progress = cb!;
      await new Promise(() => undefined);
    });
    void store.start(ep('a'));
    await tick();
    seen.length = 0;
    t = 1000;
    progress(100, 1000); // primeiro 'downloading': emite
    t = 1010;
    progress(200, 1000); // 10 ms depois: engolido
    t = 1100;
    progress(300, 1000); // ainda < 250 ms: engolido
    t = 1300;
    progress(400, 1000); // passou: emite
    expect(seen).toEqual([100, 400]);
  });

  it('download completo: sai de active, entra em items/usage e libera o erro', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const p = store.start(ep('a'));
    await tick();
    expect(store.getSnapshot().active.a?.status).toBe('queued');
    f.finish('a');
    await p;
    const s = store.getSnapshot();
    expect(s.active).toEqual({});
    expect(s.items.map((r) => r.id)).toEqual(['a']);
    expect(s.usage.bytes).toBe(1000);
    expect(downloadStateOf(s, ep('a')).kind).toBe('done');
    expect(downloadStateOf(s, ep('a', 'v2')).kind).toBe('stale');
    expect(downloadStateOf(s, ep('b')).kind).toBe('none');
  });

  it('cancelar não vira erro; falha vira mensagem em errors e some ao tentar de novo', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const p = store.start(ep('a'));
    await tick();
    store.cancel('a');
    await p;
    expect(store.getSnapshot().errors).toEqual({});
    expect(store.getSnapshot().active).toEqual({});

    f.impl.download.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await store.start(ep('b'));
    expect(store.getSnapshot().errors.b).toMatch(/Não foi possível baixar/);
    const p2 = store.start(ep('b'));
    await tick();
    expect(store.getSnapshot().errors.b).toBeUndefined();
    store.cancel('b');
    await p2;
  });

  it('startMany enfileira só quem ainda não está baixado nem em andamento', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const first = store.start(ep('a'));
    await tick();
    f.finish('a');
    await first;
    const many = store.startMany([ep('a'), ep('b'), ep('c')]);
    await tick();
    expect(Object.keys(store.getSnapshot().active).sort()).toEqual(['b', 'c']);
    f.finish('b');
    f.finish('c');
    await many;
    expect(f.impl.download).toHaveBeenCalledTimes(3);
  });

  it('reconcileNow: usa a lista completa do servidor, marca stale/missing e guarda a versão nova; offline não faz nada', async () => {
    const f = fakeDownloads();
    f.rows.set('a', { id: 'a', version: 'v1', bytes: 1, episode: ep('a'), downloadedAt: 1 });
    f.rows.set('b', { id: 'b', version: 'v1', bytes: 1, episode: ep('b'), downloadedAt: 2 });
    f.impl.reconcile.mockResolvedValueOnce({ stale: ['a'], missing: ['b'], removed: [] });
    const all = [ep('a', 'v2'), ep('b')];
    const listAll = vi.fn(async () => all);
    const store = new DownloadsStore(f.impl, { supported: true, listAll });
    await store.reconcileNow();
    expect(listAll).toHaveBeenCalledTimes(1);
    expect(f.impl.reconcile).toHaveBeenCalledWith(all, expect.any(Function));
    const s = store.getSnapshot();
    expect(s.stale).toEqual(['a']);
    expect(s.missing).toEqual(['b']);
    expect(s.fresh.a?.audioVersion).toBe('v2');
    expect(downloadStateOf(s, ep('a')).kind).toBe('stale');
    expect(downloadStateOf(s, ep('b')).kind).toBe('missing');

    const offline = new DownloadsStore(f.impl, { supported: true, listAll, isOnline: () => false });
    await offline.reconcileNow();
    expect(listAll).toHaveBeenCalledTimes(1);
  });

  it('reconcileNow não chama o servidor quando não há downloads, e engole erro de rede', async () => {
    const f = fakeDownloads();
    const listAll = vi.fn(async () => []);
    const store = new DownloadsStore(f.impl, { supported: true, listAll });
    await store.reconcileNow();
    expect(listAll).not.toHaveBeenCalled();
    f.rows.set('a', { id: 'a', version: 'v1', bytes: 1, episode: ep('a'), downloadedAt: 1 });
    listAll.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(store.reconcileNow()).resolves.toBeUndefined();
  });

  it('sem suporte a Cache Storage nada é feito', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: false });
    await store.start(ep('a'));
    expect(f.impl.download).not.toHaveBeenCalled();
    await store.refresh();
    expect(store.getSnapshot().ready).toBe(true);
  });
});

describe('DownloadsStore.start: resultado (usado pelos downloads automáticos)', () => {
  it('ok, falha com o erro, cancelado e cota', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const ok = store.start(ep('a'));
    await tick();
    f.finish('a');
    await expect(ok).resolves.toEqual({ ok: true });

    const boom = new Error('rede');
    f.impl.download.mockRejectedValueOnce(boom);
    await expect(store.start(ep('b'))).resolves.toEqual({ ok: false, error: boom });

    const cancelled = store.start(ep('c'));
    await tick();
    store.cancel('c');
    await expect(cancelled).resolves.toEqual({ ok: false, aborted: true });

    const quota = Object.assign(new Error('q'), { name: 'QuotaExceededError' });
    f.impl.download.mockRejectedValueOnce(quota);
    const r = await store.start(ep('d'));
    expect(r.ok).toBe(false);
    expect(isQuotaError(r.error)).toBe(true);
    expect(isQuotaError(new Error('x'))).toBe(false);
  });

  it('sem suporte: não faz nada; já em andamento: não duplica', async () => {
    const f = fakeDownloads();
    expect(await new DownloadsStore(f.impl, { supported: false }).start(ep('a'))).toEqual({ ok: false });
    const store = new DownloadsStore(f.impl, { supported: true });
    const first = store.start(ep('a'));
    await tick();
    await expect(store.start(ep('a'))).resolves.toEqual({ ok: false, busy: true });
    expect(f.impl.download).toHaveBeenCalledTimes(1);
    f.finish('a');
    await first;
  });
});

describe('createDownloadsActions: marca de "dispensado" só nas ações manuais', () => {
  it('remover marca, baixar à mão (um ou o tema todo) desmarca', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const prefs = { dismiss: vi.fn(), undismiss: vi.fn() };
    const actions = createDownloadsActions(() => store, () => prefs);
    await actions.remove('x');
    expect(prefs.dismiss).toHaveBeenCalledWith('x');
    expect(f.impl.remove).toHaveBeenCalledWith('x');
    const p = actions.start(ep('a'));
    expect(prefs.undismiss).toHaveBeenLastCalledWith(['a']);
    await tick();
    f.finish('a');
    await p;
    const many = actions.startMany([ep('b'), ep('c')]);
    expect(prefs.undismiss).toHaveBeenLastCalledWith(['b', 'c']);
    await tick();
    f.finish('b');
    f.finish('c');
    await many;
  });

  it('o remove interno do store (episódio apagado no servidor, reconcile) NÃO marca', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const prefs = { dismiss: vi.fn(), undismiss: vi.fn() };
    createDownloadsActions(() => store, () => prefs);
    await store.remove('gone');
    expect(prefs.dismiss).not.toHaveBeenCalled();
  });
});

describe('DownloadsStore.start: dono automático (I2)', () => {
  it('início duplicado devolve busy (não aborted)', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const first = store.start(ep('a'), { auto: true });
    await tick();
    await expect(store.start(ep('a'))).resolves.toEqual({ ok: false, busy: true });
    f.finish('a');
    await first;
  });

  it('cancelAuto só cancela o que a rotina automática iniciou', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const manual = store.start(ep('m'));
    const auto = store.start(ep('x'), { auto: true });
    await tick();
    store.cancelAuto('m');
    store.cancelAuto('x');
    await expect(auto).resolves.toMatchObject({ ok: false, aborted: true });
    expect(store.getSnapshot().active.m).toBeDefined(); // manual segue
    f.finish('m');
    await expect(manual).resolves.toEqual({ ok: true });
  });

  it('o usuário assumiu um download automático: cancelAuto não cancela e o resultado é takenOver', async () => {
    const f = fakeDownloads();
    const store = new DownloadsStore(f.impl, { supported: true });
    const auto = store.start(ep('x'), { auto: true });
    await tick();
    await expect(store.start(ep('x'))).resolves.toEqual({ ok: false, busy: true }); // manual: adota
    store.cancelAuto('x');
    expect(store.getSnapshot().active.x).toBeDefined();
    f.finish('x');
    await expect(auto).resolves.toMatchObject({ ok: true, takenOver: true });
  });
});
