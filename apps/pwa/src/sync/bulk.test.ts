import { describe, expect, it, vi } from 'vitest';
import { markMany, pendingTargets, type BulkProgress, type BulkSync } from './bulk';

function fakeSync(opts: { failOn?: string[]; delayMs?: number } = {}) {
  const calls: string[] = [];
  let running = 0;
  let maxRunning = 0;
  const run = async (kind: string, id: string) => {
    running++;
    maxRunning = Math.max(maxRunning, running);
    await new Promise((r) => setTimeout(r, opts.delayMs ?? 0));
    running--;
    calls.push(`${kind}:${id}`);
    if (opts.failOn?.includes(id)) throw new Error('boom');
  };
  const sync: BulkSync = {
    markCompleted: (id) => run('c', id),
    markUnheard: (id) => run('u', id),
  };
  return { sync, calls, maxRunning: () => maxRunning };
}

const items = (...ids: string[]) => ids.map((id) => ({ id, durationSeconds: 100 }));

describe('markMany', () => {
  it('executa em sequência, na ordem, uma de cada vez', async () => {
    const f = fakeSync({ delayMs: 2 });
    const r = await markMany(items('a', 'b', 'c'), 'heard', { sync: f.sync });
    expect(f.calls).toEqual(['c:a', 'c:b', 'c:c']);
    expect(f.maxRunning()).toBe(1);
    expect(r).toMatchObject({ total: 3, done: 3, failed: [], cancelled: false });
  });

  it('usa markUnheard para "unheard" e passa a duração ao markCompleted', async () => {
    const sync = { markCompleted: vi.fn(async () => undefined), markUnheard: vi.fn(async () => undefined) };
    await markMany([{ id: 'a', durationSeconds: 42 }], 'heard', { sync });
    await markMany([{ id: 'b', durationSeconds: 42 }], 'unheard', { sync });
    expect(sync.markCompleted).toHaveBeenCalledWith('a', 42);
    expect(sync.markUnheard).toHaveBeenCalledWith('b');
  });

  it('a falha de um episódio não impede os outros e entra no resumo', async () => {
    const f = fakeSync({ failOn: ['b'] });
    const r = await markMany(items('a', 'b', 'c'), 'heard', { sync: f.sync });
    expect(f.calls).toEqual(['c:a', 'c:b', 'c:c']);
    expect(r.done).toBe(2);
    expect(r.failed).toEqual(['b']);
    expect(r.cancelled).toBe(false);
  });

  it('progresso monotônico: processados de 1 a N, incluindo falhas', async () => {
    const f = fakeSync({ failOn: ['b'] });
    const seen: BulkProgress[] = [];
    await markMany(items('a', 'b', 'c'), 'unheard', { sync: f.sync, onProgress: (p) => seen.push({ ...p }) });
    expect(seen.map((p) => p.processed)).toEqual([1, 2, 3]);
    expect(seen.every((p) => p.total === 3)).toBe(true);
    expect(seen[2]).toMatchObject({ done: 2, failed: 1 });
  });

  it('cancelar no meio termina o episódio atual e para; relata o que foi feito', async () => {
    const f = fakeSync({ delayMs: 2 });
    const ctl = new AbortController();
    const r = await markMany(items('a', 'b', 'c', 'd'), 'heard', {
      sync: f.sync,
      signal: ctl.signal,
      onProgress: (p) => {
        if (p.processed === 2) ctl.abort();
      },
    });
    expect(f.calls).toEqual(['c:a', 'c:b']);
    expect(r).toMatchObject({ total: 4, done: 2, cancelled: true });
  });

  it('sinal já cancelado não faz nada', async () => {
    const f = fakeSync();
    const ctl = new AbortController();
    ctl.abort();
    const r = await markMany(items('a'), 'heard', { sync: f.sync, signal: ctl.signal });
    expect(f.calls).toEqual([]);
    expect(r).toMatchObject({ done: 0, cancelled: true });
  });

  it('onItem avisa cada episódio concluído (para a tela reler o estado local)', async () => {
    const f = fakeSync({ failOn: ['b'] });
    const onItem = vi.fn();
    await markMany(items('a', 'b'), 'heard', { sync: f.sync, onItem });
    expect(onItem.mock.calls).toEqual([['a', true], ['b', false]]);
  });

  it('caminho offline: o sync (fila durável) aceita as intenções e o lote conclui sem erro', async () => {
    // o ProgressSync real nunca lança sem rede: grava local, enfileira e resolve
    const queued: string[] = [];
    const sync: BulkSync = {
      markCompleted: async (id) => void queued.push(`complete:${id}`),
      markUnheard: async (id) => void queued.push(`reset:${id}`),
    };
    const r = await markMany(items('a', 'b'), 'unheard', { sync });
    expect(queued).toEqual(['reset:a', 'reset:b']);
    expect(r.failed).toEqual([]);
  });

  it('lista vazia: resultado vazio, sem progresso', async () => {
    const onProgress = vi.fn();
    const r = await markMany([], 'heard', { sync: fakeSync().sync, onProgress });
    expect(r).toEqual({ total: 0, done: 0, failed: [], kept: [], cancelled: false });
    expect(onProgress).not.toHaveBeenCalled();
  });
});

describe('markMany: episódio em reprodução (skip)', () => {
  it('pula o episódio indicado (ouvidos e não ouvidos), sem escrever, e o conta como mantido', async () => {
    for (const action of ['heard', 'unheard'] as const) {
      const f = fakeSync();
      const r = await markMany(items('a', 'b', 'c'), action, { sync: f.sync, skip: (id) => id === 'b' });
      const k = action === 'heard' ? 'c' : 'u';
      expect(f.calls).toEqual([k + ':a', k + ':c']);
      expect(r).toMatchObject({ total: 3, done: 2, kept: ['b'], failed: [] });
    }
  });

  it('o skip é reavaliado ANTES de cada escrita (o usuário troca de episódio no meio do lote)', async () => {
    const f = fakeSync({ delayMs: 2 });
    let playing = 'x';
    const r = await markMany(items('a', 'b', 'c'), 'heard', {
      sync: f.sync,
      skip: (id) => id === playing,
      onItem: (id) => {
        if (id === 'a') playing = 'c'; // passou a tocar o c depois de marcar o a
      },
    });
    expect(f.calls).toEqual(['c:a', 'c:b']);
    expect(r.kept).toEqual(['c']);
    expect(r.done).toBe(2);
  });

  it('o progresso conta o episódio mantido (chega a total)', async () => {
    const f = fakeSync();
    const seen: number[] = [];
    await markMany(items('a', 'b'), 'heard', { sync: f.sync, skip: (id) => id === 'a', onProgress: (p) => seen.push(p.processed) });
    expect(seen).toEqual([1, 2]);
  });
});

describe('pendingTargets', () => {
  const eps = [
    { id: 'a', listenStatus: 'heard' as const, durationSeconds: 10 },
    { id: 'b', listenStatus: 'unheard' as const, durationSeconds: 20 },
    { id: 'c', listenStatus: 'inprogress' as const, durationSeconds: null },
  ];
  it('"heard" pula os já ouvidos', () => {
    expect(pendingTargets(eps, 'heard')).toEqual([
      { id: 'b', durationSeconds: 20 },
      { id: 'c', durationSeconds: null },
    ]);
  });
  it('"unheard" pula os não ouvidos mas inclui em andamento (zera a posição)', () => {
    expect(pendingTargets(eps, 'unheard').map((e) => e.id)).toEqual(['a', 'c']);
  });
});
