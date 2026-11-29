import { describe, expect, it } from 'vitest';
import { isBulkRunning, startBulk, type BulkSync } from './bulkRunner';

function slowSync(delayMs = 5) {
  const calls: string[] = [];
  const sync: BulkSync = {
    markCompleted: async (id) => {
      await new Promise((r) => setTimeout(r, delayMs));
      calls.push(id);
    },
    markUnheard: async (id) => {
      await new Promise((r) => setTimeout(r, delayMs));
      calls.push(id);
    },
  };
  return { sync, calls };
}
const items = (...ids: string[]) => ids.map((id) => ({ id }));

describe('startBulk (registro por tema, cancelamento)', () => {
  it('um segundo lote para o mesmo tema é recusado enquanto o primeiro roda; outro tema pode; libera ao fim', async () => {
    const f = slowSync();
    const a = startBulk('A', items('1', '2'), 'heard', { sync: f.sync });
    expect(a).not.toBeNull();
    expect(isBulkRunning('A')).toBe(true);
    expect(startBulk('A', items('1', '2'), 'heard', { sync: f.sync })).toBeNull();
    const b = startBulk('B', items('3'), 'heard', { sync: f.sync });
    expect(b).not.toBeNull();
    await Promise.all([a!.done, b!.done]);
    expect(isBulkRunning('A')).toBe(false);
    expect(f.calls.sort()).toEqual(['1', '2', '3']);
    expect(startBulk('A', items('9'), 'heard', { sync: f.sync })).not.toBeNull();
  });

  it('abort (desmontar / trocar de tema): o episódio em andamento termina, o resto não roda, e o registro é liberado', async () => {
    const f = slowSync(10);
    const run = startBulk('T', items('1', '2', '3'), 'heard', { sync: f.sync })!;
    await new Promise((r) => setTimeout(r, 3)); // 1 em andamento
    run.abort();
    const r = await run.done;
    expect(f.calls).toEqual(['1']);
    expect(r).toMatchObject({ done: 1, cancelled: true });
    expect(isBulkRunning('T')).toBe(false);
  });

  it('depois de abortar, os ouvintes de progresso não são mais chamados (nada de setState após desmontar)', async () => {
    const f = slowSync(10);
    const seen: number[] = [];
    const run = startBulk('U', items('1', '2'), 'heard', { sync: f.sync, onProgress: (p) => seen.push(p.processed) })!;
    await new Promise((r) => setTimeout(r, 3));
    run.abort();
    await run.done;
    expect(seen).toEqual([]);
  });

  it('queued: usa a leitura da fila do sync e cai para "estava offline" se ela falhar', async () => {
    const f = slowSync(0);
    const r1 = await startBulk('Q1', items('1', '2'), 'heard', { sync: f.sync, queued: async (ids) => ids.length })!.done;
    expect(r1.queued).toBe(2);
    const r2 = await startBulk('Q2', items('1', '2'), 'heard', {
      sync: f.sync,
      offlineAtStart: true,
      queued: async () => {
        throw new Error('x');
      },
    })!.done;
    expect(r2.queued).toBe(2);
    const r3 = await startBulk('Q3', items('1'), 'heard', { sync: f.sync })!.done;
    expect(r3.queued ?? 0).toBe(0);
  });
});
