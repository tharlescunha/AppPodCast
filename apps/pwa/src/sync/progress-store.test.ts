import 'fake-indexeddb/auto';
import type { ProgressDTO } from '@appodcast/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DB_NAME, DB_VERSION, ProgressStore } from './progress-store';

let n = 0;
const dbName = () => `test-db-${++n}`;
const row = (id: string, pos: number, ts: number, extra: Partial<ProgressDTO> = {}): ProgressDTO => ({
  episodeId: id,
  positionSeconds: pos,
  completed: false,
  playCount: 0,
  clientUpdatedAt: ts,
  lastPlayedAt: '2026-01-01T00:00:00.000Z',
  ...extra,
});

it('exporta nome e versão do banco', () => {
  expect(DB_NAME).toBe('appodcast-progress');
  expect(DB_VERSION).toBe(1);
});

describe.each([
  ['indexeddb', false],
  ['memória', true],
])('ProgressStore (%s)', (_label, forceMemory) => {
  const make = () => new ProgressStore({ dbName: dbName(), forceMemory });

  it('get devolve null quando não existe; put/get/getAll fazem ida e volta', async () => {
    const s = make();
    expect(await s.get('a')).toBeNull();
    await s.put(row('a', 10, 1));
    await s.put(row('b', 20, 2));
    await s.put(row('a', 15, 3));
    expect(await s.get('a')).toEqual(row('a', 15, 3));
    const all = await s.getAll();
    expect(all.map((r) => r.episodeId).sort()).toEqual(['a', 'b']);
  });

  it('queue guarda só a escrita mais recente por episódio', async () => {
    const s = make();
    await s.queue(row('a', 10, 1));
    await s.queue(row('a', 30, 3));
    await s.queue(row('a', 20, 2)); // mais velha: ignorada
    const q = await s.listQueue();
    expect(q).toHaveLength(1);
    expect(q[0]!.position!.progress.positionSeconds).toBe(30);
  });

  it('drainQueue envia do mais antigo ao mais novo e esvazia a fila', async () => {
    const s = make();
    await s.queue(row('a', 1, 1));
    await s.queue(row('b', 2, 2));
    await s.queue(row('c', 3, 3));
    await s.queue(row('a', 4, 4)); // a volta a ser a mais nova
    const sent: string[] = [];
    await s.drainQueue(async (p) => {
      sent.push(`${p.episodeId}:${p.positionSeconds}`);
    });
    expect(sent).toEqual(['b:2', 'c:3', 'a:4']);
    expect(await s.listQueue()).toEqual([]);
  });

  it('falha em uma entrada a mantém e não perde as demais', async () => {
    const s = make();
    await s.queue(row('a', 1, 1));
    await s.queue(row('b', 2, 2));
    await s.queue(row('c', 3, 3));
    const sent: string[] = [];
    await s.drainQueue(async (p) => {
      if (p.episodeId === 'b') throw new Error('rede');
      sent.push(p.episodeId);
    });
    expect(sent).toEqual(['a', 'c']);
    const q = await s.listQueue();
    expect(q.map((e) => e.episodeId)).toEqual(['b']);
  });

  it('escrita nova enfileirada durante um envio não é apagada pela conclusão do antigo', async () => {
    const s = make();
    await s.queue(row('a', 1, 1));
    await s.drainQueue(async () => {
      await s.queue(row('a', 99, 5));
    });
    const q = await s.listQueue();
    expect(q).toHaveLength(1);
    expect(q[0]!.position!.progress.positionSeconds).toBe(99);
  });

  it('reset enfileirado substitui posições pendentes e uma posição mais velha não o sobrescreve', async () => {
    const s = make();
    await s.queue(row('a', 50, 1));
    await s.queueAction('reset', row('a', 0, 10));
    let q = await s.listQueue();
    expect(q[0]!.action?.kind).toBe('reset');
    expect(q[0]!.position).toBeNull();
    await s.queue(row('a', 70, 5)); // anterior ao reset
    q = await s.listQueue();
    expect(q[0]!.position).toBeNull();
    await s.queue(row('a', 3, 11)); // posterior ao reset: fica junto
    q = await s.listQueue();
    expect(q[0]!.action?.kind).toBe('reset');
    expect(q[0]!.position!.progress.positionSeconds).toBe(3);
  });

  it('drainQueue envia a ação antes da posição e informa a ação ao send', async () => {
    const s = make();
    await s.queueAction('reset', row('a', 0, 10));
    await s.queue(row('a', 3, 11));
    const calls: string[] = [];
    await s.drainQueue(async (p, action) => {
      calls.push(`${action ?? 'put'}:${p.positionSeconds}`);
    });
    expect(calls).toEqual(['reset:0', 'put:3']);
    expect(await s.listQueue()).toEqual([]);
  });

  it('se a ação falha, a posição que vem depois dela não é enviada', async () => {
    const s = make();
    await s.queueAction('complete', row('a', 0, 10));
    await s.queue(row('a', 3, 11));
    const calls: string[] = [];
    await s.drainQueue(async (_p, action) => {
      calls.push(action ?? 'put');
      throw new Error('rede');
    });
    expect(calls).toEqual(['complete']);
    const q = await s.listQueue();
    expect(q[0]!.action?.kind).toBe('complete');
    expect(q[0]!.position).not.toBeNull();
  });

  it('drainQueue com episodeId só processa aquele episódio', async () => {
    const s = make();
    await s.queue(row('a', 1, 1));
    await s.queue(row('b', 2, 2));
    const sent: string[] = [];
    await s.drainQueue(async (p) => void sent.push(p.episodeId), 'b');
    expect(sent).toEqual(['b']);
    expect((await s.listQueue()).map((e) => e.episodeId)).toEqual(['a']);
  });

  it('clearQueue remove tudo ou só o que é mais velho que o limite', async () => {
    const s = make();
    await s.queue(row('a', 1, 5));
    await s.clearQueue('a', 4); // a entrada é mais nova que o limite: fica
    expect(await s.listQueue()).toHaveLength(1);
    await s.clearQueue('a', 5);
    expect(await s.listQueue()).toEqual([]);
    await s.queue(row('b', 1, 5));
    await s.clearQueue('b');
    expect(await s.listQueue()).toEqual([]);
  });
});

describe('ProgressStore: persistência e fallback', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('os dados sobrevivem a uma nova instância (IndexedDB)', async () => {
    const name = dbName();
    const a = new ProgressStore({ dbName: name });
    await a.put(row('a', 10, 1));
    await a.queue(row('a', 10, 1));
    const b = new ProgressStore({ dbName: name });
    expect(await b.get('a')).toEqual(row('a', 10, 1));
    expect(await b.listQueue()).toHaveLength(1);
  });

  it('sem IndexedDB (modo privado) funciona em memória e nunca lança', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const s = new ProgressStore({ dbName: dbName() });
    await s.put(row('a', 10, 1));
    await s.queue(row('a', 12, 2));
    expect(await s.get('a')).toEqual(row('a', 10, 1));
    expect(await s.listQueue()).toHaveLength(1);
  });

  it('IndexedDB que lança ao abrir cai para memória', async () => {
    vi.stubGlobal('indexedDB', {
      open() {
        throw new Error('SecurityError');
      },
    });
    const s = new ProgressStore({ dbName: dbName() });
    await s.put(row('a', 10, 1));
    expect(await s.get('a')).toEqual(row('a', 10, 1));
    expect(await s.getAll()).toHaveLength(1);
  });
});
