import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServer } from './fake-server.test-helper';
import { ProgressStore } from './progress-store';
import { ProgressSync, type SyncEnv } from './progress-sync';

const T0 = 1_800_000_000_000;
let n = 0;

/** Espera (por macrotarefas reais, que o fake-indexeddb usa) até a condição valer. */
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setImmediate(r));
  expect(cond()).toBe(true);
}

function setup(opts: { clockBehindMs?: number; throttleMs?: number } = {}) {
  const server = createFakeServer(() => Date.now());
  const store = new ProgressStore({ dbName: `sync-db-${++n}` });
  const behind = opts.clockBehindMs ?? 0;
  const sync = new ProgressSync(store, server.api, () => Date.now() - behind, {
    throttleMs: opts.throttleMs,
  });
  return { server, store, sync };
}

describe('ProgressSync', () => {
  beforeEach(() => {
    // setImmediate fica real: o fake-indexeddb depende dele.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(T0);
  });
  afterEach(() => vi.useRealTimers());

  describe('record / throttle', () => {
    it('30 chamadas em 9 s geram 1 envio (a primeira); passada a janela sai 1 final com a última posição', async () => {
      const { server, sync } = setup();
      sync.record('e1', 0);
      await sync.whenIdle(); // 1.º envio sai na hora
      for (let i = 1; i < 30; i++) {
        vi.advanceTimersByTime(300);
        sync.record('e1', i);
      }
      await sync.whenIdle();
      expect(server.puts).toHaveLength(1);
      expect(server.puts[0]!.positionSeconds).toBe(0);

      vi.advanceTimersByTime(1500); // passou de 10 s desde o primeiro envio
      await sync.whenIdle();
      expect(server.puts).toHaveLength(2);
      expect(server.puts[1]!.positionSeconds).toBe(29);

      vi.advanceTimersByTime(60_000); // nada novo para enviar
      await sync.whenIdle();
      expect(server.puts).toHaveLength(2);
    });

    it('com chamadas contínuas envia a última posição ao fim de cada janela', async () => {
      const { server, sync } = setup();
      for (let i = 0; i < 60; i++) {
        sync.record('e1', i);
        vi.advanceTimersByTime(1000);
        await sync.whenIdle();
      }
      // t=0 (1.ª) e o fim de cada janela de 10 s, com a última posição gravada até então
      expect(server.puts.length).toBe(7);
      expect(server.puts.map((p) => p.positionSeconds)).toEqual([0, 9, 19, 29, 39, 49, 59]);
    });

    it('grava a cópia local imediatamente (sem esperar rede nem timer)', async () => {
      const { sync, store } = setup();
      sync.record('e1', 42);
      expect(await sync.resume('e1')).toBe(42);
      await sync.whenIdle();
      expect((await store.get('e1'))!.positionSeconds).toBe(42);
    });

    it('nunca lança, mesmo com valores inválidos', () => {
      const { sync } = setup();
      expect(() => sync.record('e1', Number.NaN)).not.toThrow();
      expect(() => sync.record('e1', -5)).not.toThrow();
    });

    it('episódios diferentes têm janelas independentes', async () => {
      const { server, sync } = setup();
      sync.record('a', 1);
      sync.record('b', 2);
      await sync.whenIdle();
      expect(server.puts.map((p) => p.id).sort()).toEqual(['a', 'b']);
    });

    it('record durante um envio em andamento não se perde', async () => {
      const { server, sync } = setup();
      let release!: () => void;
      const gated = new Promise<void>((r) => (release = r));
      server.control.gate = () => gated;

      sync.record('e1', 1); // envio imediato, preso no gate
      await until(() => server.control.gateHits === 1);
      sync.record('e1', 2);
      sync.record('e1', 3);
      vi.advanceTimersByTime(10_000); // timer final dispara; entra na fila do episódio
      server.control.gate = null;
      release();
      await sync.whenIdle();

      expect(server.puts.map((p) => p.positionSeconds)).toEqual([1, 3]);
      expect(await sync.resume('e1')).toBe(3);
      expect(server.rows.get('e1')!.positionSeconds).toBe(3);
    });
  });

  describe('flush', () => {
    it('envia imediatamente a última posição pendente, ignorando o throttle', async () => {
      const { server, sync } = setup();
      sync.record('e1', 5); // envio imediato
      await sync.whenIdle();
      sync.record('e1', 9); // pendente até 10 s
      expect(server.puts).toHaveLength(1);
      await sync.flush();
      expect(server.puts).toHaveLength(2);
      expect(server.puts[1]!.positionSeconds).toBe(9);
      await sync.flush(); // nada pendente
      expect(server.puts).toHaveLength(2);
      // e o timer cancelado não reenvia
      vi.advanceTimersByTime(20_000);
      await sync.whenIdle();
      expect(server.puts).toHaveLength(2);
    });

    it('envia todos os episódios pendentes', async () => {
      const { server, sync } = setup();
      sync.record('a', 1);
      sync.record('b', 1);
      sync.record('a', 2);
      sync.record('b', 3);
      await sync.flush();
      expect(server.rows.get('a')!.positionSeconds).toBe(2);
      expect(server.rows.get('b')!.positionSeconds).toBe(3);
    });

    it('na falha de rede grava na fila durável; no sucesso guarda a linha devolvida pelo servidor', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      sync.record('e1', 7);
      await sync.flush();
      const q = await store.listQueue();
      expect(q).toHaveLength(1);
      expect(q[0]!.position!.progress.positionSeconds).toBe(7);

      server.control.offline = false;
      sync.record('e1', 8);
      await sync.flush();
      const stored = await store.get('e1');
      expect(stored!.positionSeconds).toBe(8);
      expect(stored!.lastPlayedAt).toBe(server.rows.get('e1')!.lastPlayedAt);
    });

    it('erro 4xx permanente não entra na fila (não adianta reenviar)', async () => {
      const { server, sync, store } = setup();
      server.control.failWith = Object.assign(new Error('nf'), { status: 404 });
      sync.record('e1', 7);
      await sync.flush();
      expect(await store.listQueue()).toEqual([]);
    });

    it('erro 5xx entra na fila', async () => {
      const { server, sync, store } = setup();
      server.control.failWith = Object.assign(new Error('x'), { status: 503 });
      sync.record('e1', 7);
      await sync.flush();
      expect(await store.listQueue()).toHaveLength(1);
    });
  });

  describe('offline e fila', () => {
    it('envios falhos viram fila e saem do mais antigo ao mais novo, só o último por episódio', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      sync.record('a', 1);
      await sync.flush();
      vi.advanceTimersByTime(50);
      sync.record('b', 2);
      await sync.flush();
      vi.advanceTimersByTime(50);
      sync.record('a', 3);
      await sync.flush();
      expect((await store.listQueue()).map((e) => e.episodeId)).toEqual(['b', 'a']);

      server.control.offline = false;
      server.log.length = 0;
      await sync.drain();
      expect(server.log).toEqual(['put:b', 'put:a']);
      expect(server.rows.get('a')!.positionSeconds).toBe(3);
      expect(await store.listQueue()).toEqual([]);
    });

    it('drain com uma entrada falhando não perde as outras', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      sync.record('a', 1);
      await sync.flush();
      sync.record('b', 2);
      await sync.flush();
      server.control.offline = false;
      const original = server.api.putProgress;
      server.api.putProgress = async (id, body) => {
        if (id === 'a') throw new TypeError('Failed to fetch');
        return original(id, body);
      };
      await sync.drain();
      expect(server.rows.has('b')).toBe(true);
      expect((await store.listQueue()).map((e) => e.episodeId)).toEqual(['a']);
    });
  });

  describe('pull', () => {
    it('servidor mais novo: o local é atualizado', async () => {
      const { server, sync, store } = setup();
      sync.record('e1', 10);
      await sync.flush();
      vi.advanceTimersByTime(1000);
      server.seed({ episodeId: 'e1', positionSeconds: 300, clientUpdatedAt: Date.now() });
      await sync.pull();
      expect(await sync.resume('e1')).toBe(300);
      expect((await store.get('e1'))!.positionSeconds).toBe(300);
    });

    it('episódio só no servidor é adotado', async () => {
      const { server, sync } = setup();
      server.seed({ episodeId: 'x', positionSeconds: 55, clientUpdatedAt: T0 - 1000 });
      await sync.pull();
      expect(await sync.resume('x')).toBe(55);
    });

    it('local mais novo: o local é mantido e reenviado', async () => {
      const { server, sync, store } = setup();
      server.seed({ episodeId: 'e1', positionSeconds: 100, clientUpdatedAt: T0 - 5000 });
      server.control.offline = true;
      sync.record('e1', 400);
      await sync.flush(); // falha: fica na fila
      server.control.offline = false;
      server.puts.length = 0;
      await sync.pull();
      expect(await sync.resume('e1')).toBe(400);
      expect(server.puts.map((p) => p.positionSeconds)).toEqual([400]);
      expect(server.rows.get('e1')!.positionSeconds).toBe(400);
      expect((await store.get('e1'))!.positionSeconds).toBe(400);
    });

    it('resume devolve o mais recente entre local e servidor', async () => {
      const { server, sync } = setup();
      server.control.offline = true;
      sync.record('old', 20); // local
      await sync.flush();
      server.control.offline = false;
      vi.advanceTimersByTime(10);
      server.seed({ episodeId: 'old', positionSeconds: 90, clientUpdatedAt: Date.now() });
      await sync.pull();
      expect(await sync.resume('old')).toBe(90);

      server.control.offline = true;
      vi.advanceTimersByTime(10);
      sync.record('old', 120);
      expect(await sync.resume('old')).toBe(120);
    });

    it('local concluído + servidor com posição baixa continua concluído e é empurrado pelo endpoint complete', async () => {
      const { server, sync, store } = setup();
      server.seed({ episodeId: 'e1', positionSeconds: 10, clientUpdatedAt: T0 - 60_000 });
      server.control.offline = true;
      await sync.markCompleted('e1');
      expect(server.completes).toEqual([]);
      server.control.offline = false;
      await sync.pull();
      expect((await store.get('e1'))!.completed).toBe(true);
      expect(await sync.resume('e1')).toBe(0); // concluído recomeça do zero
      await sync.drain();
      expect(server.completes).toEqual(['e1']);
      expect(server.rows.get('e1')!.completed).toBe(true);
      expect(await store.listQueue()).toEqual([]);
    });

    it('concluído aqui, reset em outro aparelho (mais novo) → pull deixa o local como não ouvido', async () => {
      const { server, sync, store } = setup();
      server.seed({
        episodeId: 'e1',
        positionSeconds: 1000,
        completed: true,
        playCount: 1,
        clientUpdatedAt: T0 - 120_000,
      });
      await sync.pull();
      expect((await store.get('e1'))!.completed).toBe(true);

      vi.advanceTimersByTime(60_000);
      await server.api.reset('e1'); // outro aparelho
      await sync.pull();
      const local = (await store.get('e1'))!;
      expect(local.completed).toBe(false);
      expect(local.positionSeconds).toBe(0);
      expect(await sync.resume('e1')).toBe(0);
    });

    it('servidor mais novo limpa a fila velha do episódio', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      sync.record('e1', 5);
      await sync.flush();
      expect(await store.listQueue()).toHaveLength(1);
      server.control.offline = false;
      vi.advanceTimersByTime(1000);
      server.seed({ episodeId: 'e1', positionSeconds: 70, clientUpdatedAt: Date.now() });
      await sync.pull();
      expect(await store.listQueue()).toEqual([]);
    });

    it('falha de rede no GET não lança', async () => {
      const { server, sync } = setup();
      server.control.offline = true;
      await expect(sync.pull()).resolves.toBeUndefined();
    });
  });

  describe('relógio atrasado e respostas de PUT', () => {
    it('relógio 10 min atrás: escritas após reset carregam timestamp maior que o do servidor e são aceitas', async () => {
      const BEHIND = 10 * 60_000;
      const { server, sync } = setup({ clockBehindMs: BEHIND });
      sync.record('e1', 50);
      await sync.flush();
      expect(server.rows.get('e1')!.positionSeconds).toBe(50);

      vi.advanceTimersByTime(60_000);
      await sync.markUnheard('e1');
      const resetTs = server.rows.get('e1')!.clientUpdatedAt;
      expect(resetTs).toBeGreaterThan(Date.now() - 1000); // hora do SERVIDOR (cliente está 10 min atrás)

      vi.advanceTimersByTime(1000);
      server.puts.length = 0;
      sync.record('e1', 120);
      await sync.flush();
      vi.advanceTimersByTime(11_000);
      sync.record('e1', 130);
      await sync.flush();

      expect(server.puts.length).toBeGreaterThanOrEqual(2);
      for (const p of server.puts) expect(p.clientUpdatedAt).toBeGreaterThan(resetTs);
      expect(server.rows.get('e1')!.positionSeconds).toBe(130);
      expect(await sync.resume('e1')).toBe(130);
    });

    it('timestamps de um mesmo episódio são monotônicos mesmo com o relógio parado', async () => {
      const { server, sync } = setup();
      sync.record('e1', 1);
      sync.record('e1', 2);
      sync.record('e1', 3);
      await sync.flush();
      await sync.whenIdle();
      // 3 chamadas no mesmo ms, ainda assim estritamente crescentes (e o servidor aceitou a última)
      expect(server.rows.get('e1')!.positionSeconds).toBe(3);
      const ts = server.puts.map((p) => p.clientUpdatedAt);
      expect([...ts].sort((a, b) => a - b)).toEqual(ts);
      expect(new Set(ts).size).toBe(ts.length);
    });

    it('PUT velho (servidor devolve linha mais nova) é mesclado ao local', async () => {
      const { server, sync, store } = setup({ clockBehindMs: 10 * 60_000 });
      server.seed({ episodeId: 'e1', positionSeconds: 500, clientUpdatedAt: T0 - 1000 });
      sync.record('e1', 10); // carimbo T0-600000: o servidor ignora
      await sync.flush();
      expect(server.rows.get('e1')!.positionSeconds).toBe(500);
      expect(await sync.resume('e1')).toBe(500);
      expect((await store.get('e1'))!.positionSeconds).toBe(500);
    });

    it('resposta de PUT com completed=true torna o local concluído (pegajoso)', async () => {
      const { server, sync, store } = setup();
      server.seed({
        episodeId: 'e1',
        positionSeconds: 900,
        completed: true,
        playCount: 1,
        clientUpdatedAt: T0 - 1000,
      });
      sync.record('e1', 5); // aceito pelo servidor, que mantém completed=true
      await sync.flush();
      expect((await store.get('e1'))!.completed).toBe(true);
    });
  });

  describe('concluir / desmarcar', () => {
    it('online: chama a API e atualiza o local com a resposta', async () => {
      const { server, sync, store } = setup();
      sync.record('e1', 10);
      await sync.flush();
      vi.advanceTimersByTime(1000);
      await sync.markCompleted('e1');
      expect(server.completes).toEqual(['e1']);
      const local = (await store.get('e1'))!;
      expect(local.completed).toBe(true);
      expect(local.playCount).toBe(1);
      vi.advanceTimersByTime(1000);
      await sync.markUnheard('e1');
      expect(server.resets).toEqual(['e1']);
      expect((await store.get('e1'))!.completed).toBe(false);
      expect(await sync.resume('e1')).toBe(0);
    });

    it('offline: atualiza o local, enfileira a intenção e reenvia depois', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      await sync.markCompleted('e1');
      expect((await store.get('e1'))!.completed).toBe(true);
      const q = await store.listQueue();
      expect(q[0]!.action?.kind).toBe('complete');
      server.control.offline = false;
      await sync.drain();
      expect(server.completes).toEqual(['e1']);
      expect(await store.listQueue()).toEqual([]);
    });

    it('reset offline substitui posições pendentes; posição nova vem depois do reset', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      sync.record('e1', 50);
      await sync.flush();
      vi.advanceTimersByTime(10);
      await sync.markUnheard('e1');
      let q = await store.listQueue();
      expect(q[0]!.action?.kind).toBe('reset');
      expect(q[0]!.position).toBeNull();

      vi.advanceTimersByTime(10);
      sync.record('e1', 8);
      await sync.flush();
      q = await store.listQueue();
      expect(q[0]!.action?.kind).toBe('reset');
      expect(q[0]!.position!.progress.positionSeconds).toBe(8);

      server.control.offline = false;
      server.log.length = 0;
      await sync.drain();
      expect(server.log).toEqual(['reset:e1', 'put:e1']);
      expect(server.rows.get('e1')!.positionSeconds).toBe(8);
      expect(await store.listQueue()).toEqual([]);
    });

    it('com ação pendente, um flush não envia posição na frente da ação', async () => {
      const { server, sync } = setup();
      server.control.offline = true;
      await sync.markUnheard('e1');
      server.control.offline = false;
      vi.advanceTimersByTime(10);
      sync.record('e1', 4);
      server.log.length = 0;
      await sync.flush();
      expect(server.log).toEqual(['reset:e1', 'put:e1']);
    });
  });

  describe('rodada de correção 1', () => {
    it('posição velha da fila não sobrescreve uma mais nova enviada direto', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      sync.record('e1', 10);
      await sync.flush(); // P1 fica na fila
      expect(await store.listQueue()).toHaveLength(1);
      vi.advanceTimersByTime(100);
      server.control.offline = false;
      sync.record('e1', 50); // P2 vai direto e é aceita
      await sync.flush();
      expect(await store.listQueue()).toEqual([]); // envio direto limpou a posição velha
      await sync.drain();
      expect(server.rows.get('e1')!.positionSeconds).toBe(50);
      expect(await sync.resume('e1')).toBe(50);
      expect((await store.get('e1'))!.positionSeconds).toBe(50);
    });

    it('variante concorrente: drain já tinha P1 na mão quando record(P2) enviou', async () => {
      const { server, sync } = setup();
      server.control.offline = true;
      sync.record('e1', 10);
      await sync.flush();
      vi.advanceTimersByTime(100);
      server.control.offline = false;
      let release!: () => void;
      const gated = new Promise<void>((r) => (release = r));
      server.control.gate = () => gated;
      sync.record('e1', 50); // dentro da janela: o timer final envia P2
      vi.advanceTimersByTime(10_000);
      await until(() => server.control.gateHits === 1);
      const drained = sync.drain(); // fotografa P1 e entra atrás de P2
      server.control.gate = null;
      release();
      await drained;
      await sync.whenIdle();
      expect(server.rows.get('e1')!.positionSeconds).toBe(50);
      expect(await sync.resume('e1')).toBe(50);
      expect(server.puts.map((p) => p.positionSeconds)).toEqual([50]);
    });

    it('relógio 1 h ADIANTADO: o carimbo vira o do servidor e outro aparelho mais novo vence no pull', async () => {
      const HOUR = 3_600_000;
      const server = createFakeServer(() => Date.now());
      const mk = (offset: number) =>
        new ProgressSync(new ProgressStore({ dbName: `sync-db-${++n}` }), server.api, () => Date.now() - offset);
      const b = mk(-HOUR); // adiantado
      const a = mk(0);
      b.record('e1', 100);
      await b.flush();
      expect(server.rows.get('e1')!.positionSeconds).toBe(100);
      expect(server.rows.get('e1')!.clientUpdatedAt).toBeLessThan(Date.now() + HOUR / 2); // limitado pelo servidor

      vi.advanceTimersByTime(5000);
      a.record('e1', 500); // escrita genuína e mais nova do aparelho A
      await a.flush();
      server.puts.length = 0;
      await b.pull();
      expect(await b.resume('e1')).toBe(500);
      await b.whenIdle();
      expect(server.puts).toEqual([]); // B não reenviou a posição velha
      expect(server.rows.get('e1')!.positionSeconds).toBe(500);
    });

    it('relógio adiantado: concluído em B não vence o reset mais novo de A; carimbos novos ficam perto do servidor', async () => {
      const HOUR = 3_600_000;
      const server = createFakeServer(() => Date.now());
      const mk = (offset: number) =>
        new ProgressSync(new ProgressStore({ dbName: `sync-db-${++n}` }), server.api, () => Date.now() - offset);
      const b = mk(-HOUR);
      const a = mk(0);
      b.record('e1', 100);
      await b.flush();
      vi.advanceTimersByTime(1000);
      await b.markCompleted('e1');
      vi.advanceTimersByTime(5000);
      await a.markUnheard('e1');
      const resetTs = server.rows.get('e1')!.clientUpdatedAt;
      await b.pull();
      expect(await b.resume('e1')).toBe(0);
      server.puts.length = 0;
      vi.advanceTimersByTime(1000);
      b.record('e1', 7);
      await b.flush();
      expect(server.puts[0]!.clientUpdatedAt).toBeLessThanOrEqual(resetTs + 60_000);
      expect(server.rows.get('e1')!.completed).toBe(false);
    });

    it('pull nunca descarta reset pendente: o local continua não ouvido e o drain reinicia no servidor', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      await sync.markUnheard('e1');
      server.control.offline = false;
      vi.advanceTimersByTime(1000);
      server.seed({ episodeId: 'e1', positionSeconds: 800, completed: true, clientUpdatedAt: Date.now() });
      await sync.pull(); // servidor mais novo
      const q = await store.listQueue();
      expect(q[0]!.action?.kind).toBe('reset');
      expect((await store.get('e1'))!.completed).toBe(false);
      expect(await sync.resume('e1')).toBe(0);
      expect(server.resets).toEqual([]);
      await sync.drain();
      expect(server.resets).toEqual(['e1']);
      expect(server.rows.get('e1')!.completed).toBe(false);
      expect(server.rows.get('e1')!.positionSeconds).toBe(0);
      expect(await store.listQueue()).toEqual([]);
    });

    it('pull nunca descarta complete pendente', async () => {
      const { server, sync, store } = setup();
      server.control.offline = true;
      await sync.markCompleted('e1');
      server.control.offline = false;
      vi.advanceTimersByTime(1000);
      server.seed({ episodeId: 'e1', positionSeconds: 5, clientUpdatedAt: Date.now() });
      await sync.pull();
      expect((await store.listQueue())[0]!.action?.kind).toBe('complete');
      expect((await store.get('e1'))!.completed).toBe(true);
      await sync.drain();
      expect(server.completes).toEqual(['e1']);
      expect(server.rows.get('e1')!.completed).toBe(true);
      expect(await store.listQueue()).toEqual([]);
    });

    it('4xx não descartável (400) fica na fila, avisa via onError e não entra em laço', async () => {
      const server = createFakeServer(() => Date.now());
      const onError = vi.fn();
      const store = new ProgressStore({ dbName: `sync-db-${++n}` });
      const sync = new ProgressSync(store, server.api, Date.now, { onError });
      server.control.failWith = Object.assign(new Error('bad'), { status: 400 });
      sync.record('e1', 7);
      await sync.flush();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(await store.listQueue()).toHaveLength(1);
      vi.advanceTimersByTime(60_000);
      await sync.whenIdle();
      expect(onError).toHaveBeenCalledTimes(1); // só o próximo gatilho tenta de novo
    });

    it('422 é descartado', async () => {
      const { server, sync, store } = setup();
      server.control.failWith = Object.assign(new Error('x'), { status: 422 });
      sync.record('e1', 7);
      await sync.flush();
      expect(await store.listQueue()).toEqual([]);
    });
  });

  describe('start()', () => {
    function fakeEnv() {
      const handlers = new Map<string, Set<() => void>>();
      const target = (kind: string) => ({
        addEventListener: (t: string, fn: () => void) => {
          const k = `${kind}:${t}`;
          if (!handlers.has(k)) handlers.set(k, new Set());
          handlers.get(k)!.add(fn);
        },
        removeEventListener: (t: string, fn: () => void) => void handlers.get(`${kind}:${t}`)?.delete(fn),
      });
      const doc = { ...target('document'), visibilityState: 'visible' as 'visible' | 'hidden' };
      const env = { window: target('window'), document: doc } as unknown as SyncEnv;
      const fire = (k: string) => handlers.get(k)?.forEach((fn) => fn());
      return { env, doc, fire, handlers };
    }

    it('online: drena a fila e depois faz pull', async () => {
      const { server, sync, store } = setup();
      const { env, fire } = fakeEnv();
      server.control.offline = true;
      sync.record('e1', 7);
      await sync.flush();
      server.control.offline = false;
      const stop = sync.start(env);
      fire('window:online');
      await until(() => server.control.getAllCalls === 1);
      await sync.whenIdle();
      expect(await store.listQueue()).toEqual([]);
      expect(server.rows.get('e1')!.positionSeconds).toBe(7);
      expect(server.control.getAllCalls).toBe(1);
      expect(server.log.indexOf('put:e1')).toBeGreaterThanOrEqual(0);
      stop();
    });

    it('visibilitychange hidden e pagehide fazem flush; visible não', async () => {
      const { server, sync } = setup();
      const { env, doc, fire } = fakeEnv();
      sync.start(env);
      sync.record('e1', 1);
      await sync.whenIdle();
      sync.record('e1', 2); // pendente (throttle)
      expect(server.puts).toHaveLength(1);

      doc.visibilityState = 'visible';
      fire('document:visibilitychange');
      await sync.whenIdle();
      expect(server.puts).toHaveLength(1);

      doc.visibilityState = 'hidden';
      fire('document:visibilitychange');
      await sync.whenIdle();
      expect(server.puts).toHaveLength(2);

      sync.record('e1', 3);
      fire('window:pagehide');
      await sync.whenIdle();
      expect(server.puts).toHaveLength(3);
      expect(server.puts[2]!.positionSeconds).toBe(3);
    });

    it('a função devolvida remove os ouvintes', async () => {
      const { sync } = setup();
      const { env, fire, handlers } = fakeEnv();
      const stop = sync.start(env);
      expect([...handlers.values()].reduce((a, s) => a + s.size, 0)).toBe(3);
      stop();
      expect([...handlers.values()].reduce((a, s) => a + s.size, 0)).toBe(0);
      expect(() => fire('window:online')).not.toThrow();
    });

    it('em node (sem window/document) não lança e devolve função', () => {
      const { sync } = setup();
      const stop = sync.start();
      expect(typeof stop).toBe('function');
      expect(() => stop()).not.toThrow();
    });
  });
});
