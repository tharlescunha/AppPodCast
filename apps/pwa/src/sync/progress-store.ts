import type { ProgressDTO } from '@appodcast/shared';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export const DB_NAME = 'appodcast-progress';
export const DB_VERSION = 1;

/** Intenção de "ouvido"/"não ouvido" que precisa chegar ao servidor (endpoints próprios). */
export type QueueAction = 'complete' | 'reset';

/**
 * Entrada da fila durável (outbox), UMA por episódio:
 * - `action`: intenção pendente (complete/reset). Sempre vai ao servidor ANTES da posição;
 * - `position`: a escrita de posição mais recente ainda não enviada (só a última importa).
 * `seq` ordena as entradas (mais antiga primeiro) e identifica a versão de cada parte, para que a
 * conclusão de um envio antigo nunca apague algo enfileirado depois dele.
 */
export interface QueueEntry {
  episodeId: string;
  seq: number;
  action: { kind: QueueAction; progress: ProgressDTO; seq: number } | null;
  position: { progress: ProgressDTO; seq: number } | null;
}

interface ProgressSchema extends DBSchema {
  progress: { key: string; value: ProgressDTO };
  outbox: { key: string; value: QueueEntry };
}

/** Acesso de baixo nível (IndexedDB ou memória). `mutateOutbox` é atômico (uma transação). */
interface Backend {
  getProgress(id: string): Promise<ProgressDTO | null>;
  putProgress(p: ProgressDTO): Promise<void>;
  allProgress(): Promise<ProgressDTO[]>;
  getOutbox(id: string): Promise<QueueEntry | null>;
  allOutbox(): Promise<QueueEntry[]>;
  mutateOutbox(id: string, fn: (cur: QueueEntry | null) => QueueEntry | null): Promise<void>;
}

const clone = <T>(v: T): T => structuredClone(v);

function memoryBackend(): Backend {
  const progress = new Map<string, ProgressDTO>();
  const outbox = new Map<string, QueueEntry>();
  return {
    async getProgress(id) {
      const v = progress.get(id);
      return v ? clone(v) : null;
    },
    async putProgress(p) {
      progress.set(p.episodeId, clone(p));
    },
    async allProgress() {
      return [...progress.values()].map(clone);
    },
    async getOutbox(id) {
      const v = outbox.get(id);
      return v ? clone(v) : null;
    },
    async allOutbox() {
      return [...outbox.values()].map(clone);
    },
    async mutateOutbox(id, fn) {
      const cur = outbox.get(id);
      const next = fn(cur ? clone(cur) : null);
      if (next) outbox.set(id, clone(next));
      else outbox.delete(id);
    },
  };
}

function idbBackend(db: IDBPDatabase<ProgressSchema>): Backend {
  return {
    async getProgress(id) {
      return (await db.get('progress', id)) ?? null;
    },
    async putProgress(p) {
      await db.put('progress', p);
    },
    allProgress: () => db.getAll('progress'),
    async getOutbox(id) {
      return (await db.get('outbox', id)) ?? null;
    },
    allOutbox: () => db.getAll('outbox'),
    async mutateOutbox(id, fn) {
      const tx = db.transaction('outbox', 'readwrite');
      const next = fn((await tx.store.get(id)) ?? null);
      if (next) await tx.store.put(next);
      else await tx.store.delete(id);
      await tx.done;
    },
  };
}

async function openBackend(dbName: string): Promise<Backend> {
  if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error('indexedDB indisponível');
  const db = await openDB<ProgressSchema>(dbName, DB_VERSION, {
    upgrade(database, oldVersion) {
      // Caminho de upgrade: cada versão futura ganha um `if (oldVersion < N)` próprio, nunca
      // recriando/apagando stores anteriores (a fila durável não pode ser perdida num upgrade).
      if (oldVersion < 1) {
        database.createObjectStore('progress', { keyPath: 'episodeId' });
        database.createObjectStore('outbox', { keyPath: 'episodeId' });
      }
    },
  });
  return idbBackend(db);
}

export interface ProgressStoreOptions {
  dbName?: string;
  /** Pula o IndexedDB e usa só memória (testes). */
  forceMemory?: boolean;
}

/**
 * Armazém local do progresso + fila durável de envios. NUNCA lança para o chamador (o player não
 * pode quebrar por causa de armazenamento): se o IndexedDB não abre (modo privado, indisponível,
 * quota) ou falha durante o uso, passa a trabalhar em memória (sem durabilidade).
 */
export class ProgressStore {
  private backend: Promise<Backend>;
  private seqCounter = 0;

  constructor(opts: ProgressStoreOptions = {}) {
    this.backend = opts.forceMemory
      ? Promise.resolve(memoryBackend())
      : openBackend(opts.dbName ?? DB_NAME).catch(() => memoryBackend());
  }

  /** Executa `fn`; se o IndexedDB falhar no meio do uso, troca para memória e repete. */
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

  /** Monotônico por instância (e acompanha o relógio, para ordenar também entre sessões). */
  private nextSeq(): number {
    this.seqCounter = Math.max(this.seqCounter + 1, Date.now() * 1000);
    return this.seqCounter;
  }

  get(episodeId: string): Promise<ProgressDTO | null> {
    return this.run((b) => b.getProgress(episodeId));
  }
  put(p: ProgressDTO): Promise<void> {
    return this.run((b) => b.putProgress(p));
  }
  getAll(): Promise<ProgressDTO[]> {
    return this.run((b) => b.allProgress());
  }

  /** Entradas pendentes, da mais antiga para a mais nova. */
  async listQueue(): Promise<QueueEntry[]> {
    const all = await this.run((b) => b.allOutbox());
    return all.sort((a, b) => a.seq - b.seq);
  }
  peekQueue(episodeId: string): Promise<QueueEntry | null> {
    return this.run((b) => b.getOutbox(episodeId));
  }

  /**
   * Enfileira uma escrita de posição. Só a mais recente por episódio é guardada (pelo
   * `clientUpdatedAt`); uma posição não posterior a uma ação pendente (reset/complete) é ignorada.
   */
  queue(p: ProgressDTO): Promise<void> {
    const seq = this.nextSeq();
    return this.run((b) =>
      b.mutateOutbox(p.episodeId, (cur) => {
        if (cur?.action && p.clientUpdatedAt <= cur.action.progress.clientUpdatedAt) return cur;
        if (cur?.position && p.clientUpdatedAt <= cur.position.progress.clientUpdatedAt) return cur;
        return {
          episodeId: p.episodeId,
          action: cur?.action ?? null,
          position: { progress: p, seq },
          seq,
        };
      }),
    );
  }

  /**
   * Enfileira uma intenção (complete/reset). Substitui as posições pendentes mais velhas que ela
   * (a ação as supersede) e a ação anterior; uma ação mais velha que a já pendente é ignorada.
   */
  queueAction(kind: QueueAction, p: ProgressDTO): Promise<void> {
    const seq = this.nextSeq();
    return this.run((b) =>
      b.mutateOutbox(p.episodeId, (cur) => {
        if (cur?.action && cur.action.progress.clientUpdatedAt > p.clientUpdatedAt) return cur;
        const keepPosition =
          cur?.position && cur.position.progress.clientUpdatedAt > p.clientUpdatedAt ? cur.position : null;
        return {
          episodeId: p.episodeId,
          action: { kind, progress: p, seq },
          position: keepPosition,
          seq,
        };
      }),
    );
  }

  /**
   * Percorre as entradas da mais antiga para a mais nova (ou só `episodeId`). Por entrada envia
   * primeiro a ação e depois a posição. `send` que rejeita MANTÉM a parte pendente e passa para o
   * próximo episódio (a posição de um episódio nunca passa à frente da própria ação). Parte
   * enviada só é removida se continuar sendo a mesma versão (algo enfileirado durante o envio fica).
   */
  async drainQueue(
    send: (p: ProgressDTO, action: QueueAction | null) => Promise<void>,
    episodeId?: string,
  ): Promise<void> {
    const entries = (await this.listQueue()).filter((e) => !episodeId || e.episodeId === episodeId);
    for (const snap of entries) {
      const id = snap.episodeId;
      if (snap.action) {
        const sent = snap.action;
        try {
          await send(sent.progress, sent.kind);
        } catch {
          continue;
        }
        await this.run((b) =>
          b.mutateOutbox(id, (cur) => {
            if (!cur) return null;
            const next = cur.action?.seq === sent.seq ? { ...cur, action: null } : cur;
            return next.action || next.position ? next : null;
          }),
        );
      }
      const cur = await this.peekQueue(id);
      if (!cur?.position) continue;
      if (cur.action && cur.action.seq !== snap.action?.seq) continue; // ação nova: fica p/ próxima rodada
      const sent = cur.position;
      try {
        await send(sent.progress, null);
      } catch {
        continue;
      }
      await this.run((b) =>
        b.mutateOutbox(id, (c) => {
          if (!c) return null;
          const next = c.position?.seq === sent.seq ? { ...c, position: null } : c;
          return next.action || next.position ? next : null;
        }),
      );
    }
  }

  /** Remove só as POSIÇÕES pendentes não mais novas que o limite; ações pendentes nunca são tocadas. */
  clearQueuedPositions(episodeId: string, upToClientUpdatedAt: number): Promise<void> {
    return this.run((b) =>
      b.mutateOutbox(episodeId, (cur) => {
        if (!cur?.position) return cur;
        if (cur.position.progress.clientUpdatedAt > upToClientUpdatedAt) return cur;
        const next: QueueEntry = { ...cur, position: null };
        return next.action ? next : null;
      }),
    );
  }

  /**
   * Remove a fila do episódio. Com `upToClientUpdatedAt`, só o que não é mais novo que esse
   * limite (uma escrita posterior enfileirada em paralelo sobrevive).
   */
  clearQueue(episodeId: string, upToClientUpdatedAt?: number): Promise<void> {
    return this.run((b) =>
      b.mutateOutbox(episodeId, (cur) => {
        if (!cur) return null;
        if (upToClientUpdatedAt === undefined) return null;
        const old = (p: { progress: ProgressDTO } | null) =>
          p !== null && p.progress.clientUpdatedAt <= upToClientUpdatedAt;
        const next: QueueEntry = {
          ...cur,
          action: old(cur.action) ? null : cur.action,
          position: old(cur.position) ? null : cur.position,
        };
        return next.action || next.position ? next : null;
      }),
    );
  }
}
