import 'fake-indexeddb/auto';
import type { ListeningBatch } from '@appodcast/shared';
import { describe, expect, it, vi } from 'vitest';
import { StatsOutbox } from './outbox';

let n = 0;
const dbName = () => `stats-test-${++n}`;
const T1 = '3f2a9c1e-5b7d-4c8e-9a10-0123456789ab';
const e = (day: string, seconds: number, topicId: string | null = null) => ({ day, topicId, seconds });

function make(opts: { forceMemory?: boolean; dbName?: string; statuses?: Array<number | 'net'> } = {}) {
  const sent: Array<{ batch: ListeningBatch; keepalive: boolean }> = [];
  const statuses = [...(opts.statuses ?? [])];
  const warn = vi.fn();
  let ids = 0;
  const box = new StatsOutbox({
    dbName: opts.dbName ?? dbName(),
    forceMemory: opts.forceMemory,
    warn,
    newId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    send: async (batch, o) => {
      sent.push({ batch, keepalive: o.keepalive });
      const s = statuses.length ? statuses.shift()! : 200;
      if (s === 'net') throw new TypeError('Failed to fetch');
      return s;
    },
  });
  return { box, sent, warn };
}

describe.each([
  ['indexeddb', false],
  ['memória', true],
])('StatsOutbox (%s)', (_l, forceMemory) => {
  it('agrega por (dia, tema) e cria um lote com batchId próprio', async () => {
    const { box } = make({ forceMemory });
    const ids = await box.enqueue([e('2026-11-29', 10, T1), e('2026-11-29', 5, T1), e('2026-11-29', 3), e('2026-11-28', 7, T1)]);
    expect(ids).toHaveLength(1);
    const [b] = await box.pending();
    expect(b!.batchId).toBe(ids[0]);
    expect(b!.entries).toEqual([e('2026-11-28', 7, T1), e('2026-11-29', 15, T1), e('2026-11-29', 3)]);
  });

  it('ignora segundos inválidos e não cria lote vazio', async () => {
    const { box } = make({ forceMemory });
    expect(await box.enqueue([e('2026-11-29', 0), e('2026-11-29', -4), e('2026-11-29', NaN), e('2026-11-29', 0.4)])).toEqual([]);
    expect(await box.pending()).toEqual([]);
  });

  it('mais de 100 entradas viram vários lotes (limite do servidor)', async () => {
    const { box } = make({ forceMemory });
    const many = Array.from({ length: 230 }, (_v, i) => e(`2026-01-${String((i % 28) + 1).padStart(2, '0')}`, 5, `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`));
    const ids = await box.enqueue(many);
    expect(ids).toHaveLength(3);
    const lens = (await box.pending()).map((b) => b.entries.length);
    expect(lens).toEqual([100, 100, 30]);
  });

  it('drena do mais antigo para o mais novo, um por vez, e esvazia a fila', async () => {
    const { box, sent } = make({ forceMemory });
    const a = (await box.enqueue([e('2026-11-27', 1)]))[0];
    const b = (await box.enqueue([e('2026-11-28', 2)]))[0];
    const c = (await box.enqueue([e('2026-11-29', 3)]))[0];
    await box.drain();
    expect(sent.map((s) => s.batch.batchId)).toEqual([a, b, c]);
    expect(await box.pending()).toEqual([]);
    expect(sent[0]!.batch).not.toHaveProperty('seq');
  });

  it('falha de rede mantém tudo, com o mesmo batchId, e não fica em laço', async () => {
    const { box, sent } = make({ forceMemory, statuses: ['net'] });
    const [id] = await box.enqueue([e('2026-11-29', 30)]);
    await box.drain();
    expect(sent).toHaveLength(1); // um único pedido: sem laço quente
    expect((await box.pending()).map((x) => x.batchId)).toEqual([id]);
    await box.drain(); // próxima ocasião
    expect(sent).toHaveLength(2);
    expect(sent[1]!.batch.batchId).toBe(id); // idempotência: mesmo id no reenvio
    expect(await box.pending()).toEqual([]);
  });

  it.each([500, 503, 408, 429, 401])('HTTP %i mantém o lote e interrompe a fila', async (status) => {
    const { box, sent, warn } = make({ forceMemory, statuses: [status] });
    await box.enqueue([e('2026-11-28', 1)]);
    await box.enqueue([e('2026-11-29', 2)]);
    await box.drain();
    expect(sent).toHaveLength(1);
    expect(await box.pending()).toHaveLength(2);
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([400, 403, 413, 415, 422])('HTTP %i descarta o lote, avisa uma vez e segue para o próximo', async (status) => {
    const { box, sent, warn } = make({ forceMemory, statuses: [status] });
    await box.enqueue([e('2026-11-28', 1)]);
    const [second] = await box.enqueue([e('2026-11-29', 2)]);
    await box.drain();
    expect(sent).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await box.pending()).toEqual([]);
    expect(sent[1]!.batch.batchId).toBe(second);
  });

  it('drain concorrente: um pedido por vez e nada se perde', async () => {
    let active = 0;
    let maxActive = 0;
    const box = new StatsOutbox({
      dbName: dbName(),
      forceMemory,
      send: async () => {
        active++;
        maxActive = Math.max(maxActive, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return 200;
      },
    });
    await box.enqueue([e('2026-11-28', 1)]);
    const p1 = box.drain();
    await box.enqueue([e('2026-11-29', 2)]); // chega durante o envio
    const p2 = box.drain();
    await Promise.all([p1, p2]);
    expect(maxActive).toBe(1);
    expect(await box.pending()).toEqual([]);
  });

  it('repassa keepalive e avisa os assinantes a cada lote aceito', async () => {
    const { box, sent } = make({ forceMemory });
    const seen = vi.fn();
    const off = box.subscribe(seen);
    await box.enqueue([e('2026-11-29', 4)]);
    await box.drain({ keepalive: true });
    expect(sent[0]!.keepalive).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
    off();
    await box.enqueue([e('2026-11-29', 4)]);
    await box.drain();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(sent[1]!.keepalive).toBe(false);
  });
});

describe('durabilidade', () => {
  it('lotes pendentes sobrevivem a "fechar e reabrir" (nova instância sobre o mesmo IndexedDB)', async () => {
    const name = dbName();
    const first = make({ dbName: name });
    const [id] = await first.box.enqueue([e('2026-11-29', 90, T1)]);
    const second = make({ dbName: name });
    const pending = await second.box.pending();
    expect(pending.map((b) => b.batchId)).toEqual([id]);
    await second.box.drain();
    expect(second.sent[0]!.batch.entries).toEqual([e('2026-11-29', 90, T1)]);
    expect(await make({ dbName: name }).box.pending()).toEqual([]);
  });

  it('sem IndexedDB (modo privado/indisponível) cai para memória sem lançar', async () => {
    const saved = (globalThis as { indexedDB?: unknown }).indexedDB;
    // @ts-expect-error simula navegador sem indexedDB
    delete globalThis.indexedDB;
    try {
      const { box, sent } = make({ dbName: dbName() });
      await box.enqueue([e('2026-11-29', 12)]);
      expect(await box.pending()).toHaveLength(1);
      await box.drain();
      expect(sent).toHaveLength(1);
      expect(await box.pending()).toEqual([]);
    } finally {
      (globalThis as { indexedDB?: unknown }).indexedDB = saved;
    }
  });
});
