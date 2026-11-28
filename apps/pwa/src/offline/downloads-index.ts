import type { EpisodeDTO } from '@appodcast/shared';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export const DOWNLOADS_DB_NAME = 'appodcast-downloads';
export const DOWNLOADS_DB_VERSION = 1;

/** Uma linha por episódio baixado. O `episode` guardado é o DTO da versão baixada (a tela Downloads funciona sem rede). */
export interface DownloadedEpisode {
  id: string;
  /** audioVersion do arquivo guardado */
  version: string;
  bytes: number;
  episode: EpisodeDTO;
  downloadedAt: number;
}

export interface DownloadsIndex {
  get(id: string): Promise<DownloadedEpisode | null>;
  put(row: DownloadedEpisode): Promise<void>;
  delete(id: string): Promise<void>;
  all(): Promise<DownloadedEpisode[]>;
}

interface Schema extends DBSchema {
  downloads: { key: string; value: DownloadedEpisode };
}

const clone = <T>(v: T): T => structuredClone(v);

export function memoryDownloadsIndex(): DownloadsIndex {
  const rows = new Map<string, DownloadedEpisode>();
  return {
    async get(id) {
      const r = rows.get(id);
      return r ? clone(r) : null;
    },
    async put(row) {
      rows.set(row.id, clone(row));
    },
    async delete(id) {
      rows.delete(id);
    },
    async all() {
      return [...rows.values()].map(clone);
    },
  };
}

function idbDownloadsIndex(db: IDBPDatabase<Schema>): DownloadsIndex {
  return {
    async get(id) {
      return (await db.get('downloads', id)) ?? null;
    },
    async put(row) {
      await db.put('downloads', row);
    },
    async delete(id) {
      await db.delete('downloads', id);
    },
    all: () => db.getAll('downloads'),
  };
}

async function openBackend(dbName: string): Promise<DownloadsIndex> {
  if (typeof indexedDB === 'undefined' || !indexedDB) throw new Error('indexedDB indisponível');
  const db = await openDB<Schema>(dbName, DOWNLOADS_DB_VERSION, {
    upgrade(database, oldVersion) {
      // Upgrades futuros: um `if (oldVersion < N)` por versão, sem recriar stores anteriores.
      if (oldVersion < 1) database.createObjectStore('downloads', { keyPath: 'id' });
    },
  });
  return idbDownloadsIndex(db);
}

export interface DownloadsIndexOptions {
  dbName?: string;
  /** Pula o IndexedDB e usa só memória (testes). */
  forceMemory?: boolean;
}

/**
 * Índice dos downloads (IndexedDB). NUNCA lança: se o IndexedDB não abre ou falha no uso, passa a
 * trabalhar em memória (sem durabilidade) — o mesmo critério do armazém de progresso.
 */
export function createDownloadsIndex(opts: DownloadsIndexOptions = {}): DownloadsIndex {
  let backend: Promise<DownloadsIndex> = opts.forceMemory
    ? Promise.resolve(memoryDownloadsIndex())
    : openBackend(opts.dbName ?? DOWNLOADS_DB_NAME).catch(() => memoryDownloadsIndex());
  const run = async <T>(fn: (b: DownloadsIndex) => Promise<T>): Promise<T> => {
    const b = await backend;
    try {
      return await fn(b);
    } catch {
      const mem = memoryDownloadsIndex();
      backend = Promise.resolve(mem);
      return fn(mem);
    }
  };
  return {
    get: (id) => run((b) => b.get(id)),
    put: (row) => run((b) => b.put(row)),
    delete: (id) => run((b) => b.delete(id)),
    all: () => run((b) => b.all()),
  };
}
