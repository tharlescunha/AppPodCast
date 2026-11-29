import { LISTEN_MAX_ENTRIES, LISTEN_MAX_SECONDS_PER_ENTRY, type ListeningBatch, type ListeningEntry } from '@appodcast/shared';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export const STATS_DB_NAME = 'appodcast-stats';
export const STATS_DB_VERSION = 1;

/** Um envio pendente: o `batchId` nasce na fila e acompanha o lote até o servidor aceitar (idempotência). */
export interface StoredBatch extends ListeningBatch {
  /** Ordena do mais antigo para o mais novo (monotônico, também entre sessões). */
  seq: number;
}

interface StatsSchema extends DBSchema {
  batches: { key: string; value: StoredBatch };
}

interface Backend {
  put(b: StoredBatch): Promise<void>;
  delete(batchId: string): Promise<void>;
  all(): Promise<StoredBatch[]>;
}

const clone = <T>(v: T): T => structuredClone(v);

function memoryBackend(): Backend {
  const m = new Map<string, StoredBatch>();
  return {
    async put(b) {
      m.set(b.batchId, clone(b));
    },
    async delete(id) {
      m.delete(id);
    },
    async all() {
      return [...m.values()].map(clone);
    },
  };
}

async function openBackend(dbName: string): Promise<Backend> {
  if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error('indexedDB indisponível');
  const db: IDBPDatabase<StatsSchema> = await openDB<StatsSchema>(dbName, STATS_DB_VERSION, {
    upgrade(database, oldVersion) {
      // cada versão futura ganha um `if (oldVersion < N)` próprio; a fila durável nunca é recriada
      if (oldVersion < 1) database.createObjectStore('batches', { keyPath: 'batchId' });
    },
  });
  return {
    async put(b) {
      await db.put('batches', b);
    },
    async delete(id) {
      await db.delete('batches', id);
    },
    all: () => db.getAll('batches'),
  };
}

/** Envia um lote; devolve o status HTTP. Rejeita em falha de rede. */
export type SendBatch = (batch: ListeningBatch, opts: { keepalive: boolean }) => Promise<number>;

export interface StatsOutboxOptions {
  send: SendBatch;
  dbName?: string;
  /** Pula o IndexedDB e usa só memória (testes / sem suporte). */
  forceMemory?: boolean;
  newId?: () => string;
  warn?: (msg: string) => void;
}

/** 4xx que valem nova tentativa: o lote é válido, o problema é o momento (ou a sessão). */
const RETRYABLE_4XX = new Set([401, 408, 429]);

function defaultId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // navegador sem randomUUID: UUID v4 por getRandomValues/Math.random (basta ser único)
  const b = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * Fila durável (IndexedDB, com memória como reserva) dos lotes de escuta ainda não aceitos.
 * Nunca lança para quem chama (o player não pode quebrar por causa de estatística).
 * Reenvio: do mais antigo para o mais novo, um pedido por vez, sem laço quente: falha de rede/5xx
 * mantém tudo e só uma nova ocasião (flush, volta da rede, abrir o app) tenta de novo.
 */
export class StatsOutbox {
  private backend: Promise<Backend>;
  private seqCounter = 0;
  private running: Promise<void> | null = null;
  private again = false;
  private readonly listeners = new Set<() => void>();
  private readonly sendFn: SendBatch;
  private readonly newId: () => string;
  private readonly warn: (msg: string) => void;

  constructor(opts: StatsOutboxOptions) {
    this.sendFn = opts.send;
    this.newId = opts.newId ?? defaultId;
    this.warn = opts.warn ?? ((m) => console.warn(m));
    this.backend = opts.forceMemory
      ? Promise.resolve(memoryBackend())
      : openBackend(opts.dbName ?? STATS_DB_NAME).catch(() => memoryBackend());
  }

  private async run<T>(fn: (b: Backend) => Promise<T>): Promise<T> {
    const b = await this.backend;
    try {
      return await fn(b);
    } catch {
      const mem = memoryBackend();
      this.backend = Promise.resolve(mem);
      return fn(mem);
    }
  }

  private nextSeq(): number {
    this.seqCounter = Math.max(this.seqCounter + 1, Date.now() * 1000);
    return this.seqCounter;
  }

  /** Avisa quando um lote foi aceito pelo servidor (a tela "Sua escuta" recarrega). */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Agrega por (dia, tema) e guarda como lote(s) novo(s) (até 100 entradas por lote).
   * Devolve os batchIds criados (vazio se não havia o que guardar).
   */
  async enqueue(entries: ListeningEntry[]): Promise<string[]> {
    const agg = new Map<string, ListeningEntry>();
    for (const e of entries) {
      const seconds = Math.floor(e.seconds);
      if (!Number.isFinite(seconds) || seconds < 1) continue;
      const key = `${e.day}|${e.topicId ?? ''}`;
      const cur = agg.get(key);
      if (cur) cur.seconds += seconds;
      else agg.set(key, { day: e.day, topicId: e.topicId, seconds });
    }
    const list = [...agg.values()].map((e) => ({ ...e, seconds: Math.min(e.seconds, LISTEN_MAX_SECONDS_PER_ENTRY) }));
    list.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
    const ids: string[] = [];
    for (let i = 0; i < list.length; i += LISTEN_MAX_ENTRIES) {
      const batch: StoredBatch = {
        batchId: this.newId(),
        seq: this.nextSeq(),
        entries: list.slice(i, i + LISTEN_MAX_ENTRIES),
      };
      ids.push(batch.batchId);
      try {
        await this.run((b) => b.put(batch));
      } catch {
        /* sem armazenamento algum: perde só este lote */
      }
    }
    return ids;
  }

  /** Lotes pendentes, do mais antigo para o mais novo. */
  async pending(): Promise<StoredBatch[]> {
    try {
      const all = await this.run((b) => b.all());
      return all.sort((a, b) => a.seq - b.seq);
    } catch {
      return [];
    }
  }

  /**
   * Envia os lotes pendentes. Uma execução por vez: chamadas durante um envio pedem uma nova volta
   * ao terminar (nada fica esquecido, e dois pedidos nunca correm juntos). `keepalive` é para o
   * pagehide: lotes pequenos sobrevivem ao fechamento da página.
   */
  drain(opts: { keepalive?: boolean } = {}): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    const keepalive = opts.keepalive === true;
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.pass(keepalive);
        } while (this.again);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async pass(keepalive: boolean): Promise<void> {
    const batches = await this.pending();
    for (const batch of batches) {
      const { seq: _seq, ...body } = batch;
      let status: number;
      try {
        status = await this.sendFn(body, { keepalive });
      } catch {
        return; // sem rede: tudo fica, tenta na próxima ocasião
      }
      if (status >= 200 && status < 300) {
        await this.run((b) => b.delete(batch.batchId)).catch(() => undefined);
        this.listeners.forEach((l) => l());
        continue;
      }
      if (status >= 400 && status < 500 && !RETRYABLE_4XX.has(status)) {
        // o servidor recusou este lote de vez (ex.: 422): reenviar não adianta
        this.warn(`estatísticas de escuta: lote descartado (HTTP ${status})`);
        await this.run((b) => b.delete(batch.batchId)).catch(() => undefined);
        continue;
      }
      return; // 5xx, 408, 429, 401: mantém e para (a ordem importa pouco, mas não há laço quente)
    }
  }
}
