import type { EpisodeDTO } from '@appodcast/shared';
import { audioUrl } from '../api';
import { coverSize } from '../cover';
import { createDownloadsIndex, type DownloadedEpisode, type DownloadsIndex } from './downloads-index';
import { AUDIO_CACHE } from './swAudio';
import { DOWNLOAD_COVERS_CACHE } from './swCovers';

export type { DownloadedEpisode, DownloadsIndex } from './downloads-index';

export { DOWNLOAD_COVERS_CACHE };
/** Tamanhos de capa que a UI pede para um episódio (miniatura 256, destaque 512). */
const COVER_SIZES = [256, 512] as const;

export interface DownloadsOptions {
  /** Cache do áudio (padrão `audio-v1`, o mesmo que o service worker lê). */
  cacheName?: string;
  coverCacheName?: string;
  fetchFn?: typeof fetch;
  store?: DownloadsIndex;
  caches?: CacheStorage;
  storage?: StorageManager;
}

/** Situação real de um episódio ausente da lista de publicados: apagado, desconhecida ou o DTO atual. */
export type AbsentStatus = 'gone' | 'unknown' | EpisodeDTO;
export type AbsentCheck = (id: string) => Promise<AbsentStatus>;
/** No máximo estas conferências por rodada; as demais ausências ficam mantidas até a próxima. */
export const MAX_ABSENT_CHECKS = 50;

export interface ReconcileResult {
  /** baixado numa versão antiga do áudio (o arquivo velho segue tocável; a UI oferece "Atualizar") */
  stale: string[];
  /** a linha existe mas o arquivo sumiu do cache (o sistema limpou); a UI pergunta antes de rebaixar */
  missing: string[];
  /** o episódio não existe mais no servidor: o download foi apagado */
  removed: string[];
  /**
   * ausente da lista de publicados mas ainda existente no servidor em conversão, enviando ou com erro
   * (ou com a situação desconhecida por falha de rede): o download foi MANTIDO, pode voltar a publicado
   */
  pending?: string[];
  /**
   * 'empty-list': o servidor devolveu uma lista vazia havendo downloads. Isso não prova que tudo foi
   * apagado (restauração de banco, falha), então nada foi removido.
   */
  skipped?: 'empty-list';
}

export interface DownloadsUsage {
  count: number;
  /** soma dos arquivos baixados (do índice) */
  bytes: number;
  /** cota do navegador para a origem, quando ele informa */
  quota?: number;
  /** uso total da origem segundo o navegador (inclui o app e as capas) */
  originUsage?: number;
}

/** Falha de download com o status HTTP (quando houve resposta). */
export class DownloadError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
    this.name = 'DownloadError';
  }
}

const abortError = (): Error => new DOMException('Download cancelado.', 'AbortError');

/** Caminho + query de uma URL (as chaves do cache são sempre da própria origem). */
function pathOf(url: string): string {
  const u = new URL(url, 'http://local.invalid');
  return u.pathname + u.search;
}
function pathnameOf(url: string): string {
  return new URL(url, 'http://local.invalid').pathname;
}

export class Downloads {
  private readonly cacheName: string;
  private readonly coverCacheName: string;
  private readonly fetchFn: typeof fetch;
  private readonly index: DownloadsIndex;
  private readonly cacheStorage: CacheStorage | undefined;
  private readonly storage: StorageManager | undefined;
  /** Fila de um por vez: baixar vários episódios em paralelo só disputaria a rede do celular. */
  private tail: Promise<unknown> = Promise.resolve();
  private persistAsked = false;
  /** Contador de remoções por episódio: um download iniciado ANTES de uma remoção não pode gravar nada depois dela. */
  private readonly removals = new Map<string, number>();

  constructor(opts: DownloadsOptions = {}) {
    this.cacheName = opts.cacheName ?? AUDIO_CACHE;
    this.coverCacheName = opts.coverCacheName ?? DOWNLOAD_COVERS_CACHE;
    this.fetchFn = opts.fetchFn ?? ((...a) => fetch(...a));
    this.index = opts.store ?? createDownloadsIndex();
    this.cacheStorage = opts.caches ?? (typeof caches === 'undefined' ? undefined : caches);
    this.storage =
      opts.storage !== undefined
        ? opts.storage
        : typeof navigator === 'undefined'
          ? undefined
          : navigator.storage;
  }

  /** O navegador tem Cache Storage (contexto seguro)? Sem ele não há downloads. */
  static isSupported(g: typeof globalThis = globalThis): boolean {
    return typeof (g as { caches?: unknown }).caches !== 'undefined';
  }

  // ------------------------------------------------------------------ fila

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.tail.then(job, job);
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async openCache(name: string): Promise<Cache> {
    if (!this.cacheStorage) throw new DownloadError('Este navegador não permite downloads offline.');
    return this.cacheStorage.open(name);
  }

  // ------------------------------------------------------------------ consulta

  /** O arquivo desta versão exata está guardado? */
  private async hasFile(id: string, version: string): Promise<boolean> {
    try {
      const cache = await this.openCache(this.cacheName);
      return (await cache.match(audioUrl({ id, audioVersion: version }))) !== undefined;
    } catch {
      return false;
    }
  }

  /** Baixado E na versão atual do áudio (`ep.audioVersion`). */
  async has(ep: EpisodeDTO): Promise<boolean> {
    const row = await this.index.get(ep.id);
    if (!row || row.version !== ep.audioVersion) return false;
    return this.hasFile(ep.id, ep.audioVersion);
  }

  async list(): Promise<DownloadedEpisode[]> {
    const rows = await this.index.all();
    return rows.sort((a, b) => a.downloadedAt - b.downloadedAt || a.id.localeCompare(b.id));
  }

  async usage(): Promise<DownloadsUsage> {
    const rows = await this.index.all();
    const out: DownloadsUsage = { count: rows.length, bytes: rows.reduce((s, r) => s + r.bytes, 0) };
    try {
      const est = await this.storage?.estimate?.();
      if (est?.quota !== undefined) out.quota = est.quota;
      if (est?.usage !== undefined) out.originUsage = est.usage;
    } catch {
      /* sem estimativa */
    }
    return out;
  }

  // ------------------------------------------------------------------ download

  /**
   * Baixa o áudio para o Cache Storage. Um GET simples, SEM Range (o Cache API recusa 206), com
   * cookies. Nada fica pela metade: só depois do corpo completo e conferido é que entram o cache e
   * o índice; erro, cancelamento ou download curto não deixam rastro.
   */
  download(
    ep: EpisodeDTO,
    onProgress?: (received: number, total: number) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortError());
    const epoch = this.removals.get(ep.id) ?? 0;
    const job = this.enqueue(() =>
      signal?.aborted ? Promise.reject(abortError()) : this.runDownload(ep, onProgress, signal, epoch),
    );
    if (!signal) return job;
    // cancelar enquanto ainda está na fila rejeita na hora (o job sai da fila sozinho ao chegar a vez)
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => reject(abortError());
      signal.addEventListener('abort', onAbort, { once: true });
      job.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
  }

  private async runDownload(
    ep: EpisodeDTO,
    onProgress: ((received: number, total: number) => void) | undefined,
    signal: AbortSignal | undefined,
    epoch: number,
  ): Promise<void> {
    const url = audioUrl(ep);
    /** cancelado, ou o episódio foi removido depois que este download começou */
    const cancelled = () => signal?.aborted === true || (this.removals.get(ep.id) ?? 0) !== epoch;
    if (await this.has(ep)) {
      onProgress?.(ep.sizeBytes, ep.sizeBytes);
      return;
    }
    const res = await this.fetchFn(url, { method: 'GET', credentials: 'same-origin', signal });
    if (res.status !== 200) {
      void res.body?.cancel().catch(() => undefined);
      throw new DownloadError(
        res.status === 404 ? 'Este episódio não está mais disponível.' : `Não foi possível baixar (erro ${res.status}).`,
        res.status,
      );
    }
    const type = res.headers.get('Content-Type') ?? (ep.mime || 'application/octet-stream');
    const lengthHeader = Number(res.headers.get('Content-Length'));
    const expected = Number.isFinite(lengthHeader) && lengthHeader > 0 ? lengthHeader : null;
    const total = expected ?? ep.sizeBytes;

    const interrupted = () => new DownloadError('O download foi interrompido antes de terminar.');
    // Com Content-Encoding o Content-Length é o do corpo codificado e não confere com os bytes lidos.
    const encoded = res.headers.has('Content-Encoding');
    const etag = res.headers.get('ETag');
    const headers: Record<string, string> = { 'Content-Type': type, 'Accept-Ranges': 'bytes' };
    if (etag) headers.ETag = etag;

    let bytes = 0;
    const canStream =
      res.body !== null &&
      expected !== null &&
      !encoded &&
      typeof TransformStream !== 'undefined' &&
      typeof res.body.pipeThrough === 'function';

    if (canStream) {
      // Corpo em streaming direto para o Cache Storage: o navegador grava em disco conforme chega,
      // sem juntar o arquivo na memória do JS (um áudio de 150-300 MB derrubaria o iOS).
      // O contador confere o tamanho e dá erro no fim se não bater: o put rejeita e nada é gravado.
      let received = 0;
      const counting = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          if (cancelled()) throw abortError();
          received += chunk.byteLength;
          if (received > expected) throw interrupted();
          onProgress?.(received, total);
          controller.enqueue(chunk);
        },
        flush() {
          if (received === 0 || received !== expected) throw interrupted();
        },
      });
      headers['Content-Length'] = String(expected);
      const cache = await this.openCache(this.cacheName);
      if (cancelled()) {
        void res.body!.cancel().catch(() => undefined);
        throw abortError();
      }
      try {
        const body = res.body!.pipeThrough(counting, signal ? { signal } : undefined);
        await cache.put(url, new Response(body, { headers }));
      } catch (e) {
        await cache.delete(url).catch(() => undefined); // nada pela metade
        throw signal?.aborted ? abortError() : e;
      }
      bytes = received;
      if (cancelled()) {
        // removido (ou cancelado) durante o put: não deixa arquivo nem linha
        await cache.delete(url).catch(() => undefined);
        throw abortError();
      }
    } else {
      // Sem streaming possível (sem Content-Length confiável, corpo codificado ou navegador sem
      // TransformStream): junta num Blob (o navegador o guarda em disco) e grava no fim.
      let blob: Blob;
      let received = 0;
      if (!res.body) {
        blob = await res.blob();
        received = blob.size;
        onProgress?.(received, total);
      } else {
        const reader = res.body.getReader();
        const onAbort = () => void reader.cancel().catch(() => undefined);
        signal?.addEventListener('abort', onAbort, { once: true });
        const chunks: Uint8Array[] = [];
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (signal?.aborted) throw abortError();
            if (done) break;
            chunks.push(value);
            received += value.byteLength;
            onProgress?.(received, total);
          }
        } catch (e) {
          throw signal?.aborted ? abortError() : e;
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
        // o Blob deixa o navegador guardar os pedaços em disco; `chunks` é solto logo em seguida
        blob = new Blob(chunks as BlobPart[], { type });
        chunks.length = 0;
      }
      if (received === 0 || (expected !== null && !encoded && received !== expected)) throw interrupted();
      if (cancelled()) throw abortError();
      headers['Content-Length'] = String(blob.size);
      const cache = await this.openCache(this.cacheName);
      if (cancelled()) throw abortError();
      try {
        await cache.put(url, new Response(blob, { headers }));
      } catch (e) {
        await cache.delete(url).catch(() => undefined); // cota estourada pode deixar meia entrada
        throw e;
      }
      bytes = blob.size;
      if (cancelled()) {
        await cache.delete(url).catch(() => undefined);
        throw abortError();
      }
    }
    const cache = await this.openCache(this.cacheName);
    const row: DownloadedEpisode = {
      id: ep.id,
      version: ep.audioVersion,
      bytes,
      episode: ep,
      downloadedAt: Date.now(),
    };
    await this.index.put(row);
    if (cancelled()) {
      await this.index.delete(ep.id);
      await cache.delete(url).catch(() => undefined);
      throw abortError();
    }
    await this.dropOtherVersions(cache, ep.id, pathOf(url));
    await this.fetchCovers(ep);
    this.askPersist();
  }

  /** Apaga do cache de áudio qualquer outra chave do mesmo episódio (versão antiga ou órfã). */
  private async dropOtherVersions(cache: Cache, id: string, keepPath: string | null): Promise<void> {
    const base = pathnameOf(audioUrl({ id, audioVersion: 'x' }));
    for (const req of await cache.keys()) {
      if (pathnameOf(req.url) === base && pathOf(req.url) !== keepPath) await cache.delete(req).catch(() => undefined);
    }
  }

  /** Capas: melhor esforço; falhar aqui nunca falha o download. */
  private async fetchCovers(ep: EpisodeDTO): Promise<void> {
    if (!ep.coverUrl) return;
    try {
      const cache = await this.openCache(this.coverCacheName);
      for (const size of COVER_SIZES) {
        const u = coverSize(ep.coverUrl, size);
        if (!u) continue;
        try {
          const res = await this.fetchFn(u, { credentials: 'same-origin' });
          if (res.status === 200) await cache.put(u, res);
          else void res.body?.cancel().catch(() => undefined);
        } catch {
          /* sem capa offline */
        }
      }
    } catch {
      /* idem */
    }
  }

  /** Pede ao navegador para não expulsar o armazenamento do app (reduz a limpeza no iOS/Chrome). */
  private askPersist(): void {
    if (this.persistAsked) return;
    this.persistAsked = true;
    try {
      void Promise.resolve(this.storage?.persist?.()).catch(() => undefined);
    } catch {
      /* melhor esforço */
    }
  }

  // ------------------------------------------------------------------ remoção

  /**
   * Remove arquivo, capas e linha. Entra na mesma fila dos downloads (roda depois de um download em
   * andamento do mesmo episódio) e invalida, na hora, qualquer download desse episódio já iniciado.
   */
  async remove(episodeId: string): Promise<void> {
    this.removals.set(episodeId, (this.removals.get(episodeId) ?? 0) + 1);
    await this.enqueue(() => this.removeNow(episodeId));
  }

  private async removeNow(id: string): Promise<void> {
    const row = await this.index.get(id);
    try {
      const cache = await this.openCache(this.cacheName);
      if (row) await cache.delete(audioUrl({ id, audioVersion: row.version })).catch(() => undefined);
      await this.dropOtherVersions(cache, id, null);
    } catch {
      /* sem cache: só o índice */
    }
    try {
      const covers = await this.openCache(this.coverCacheName);
      const base = `/api/episodes/${encodeURIComponent(id)}/cover`;
      for (const req of await covers.keys()) {
        if (pathnameOf(req.url) === base) await covers.delete(req).catch(() => undefined);
      }
    } catch {
      /* idem */
    }
    await this.index.delete(id);
  }

  // ------------------------------------------------------------------ reconciliação

  /**
   * Confere os downloads com a lista de episódios publicados no servidor. `current` TEM de ser a
   * lista completa (sem filtros): um episódio ausente dela é tratado como apagado/despublicado.
   */
  reconcile(current: EpisodeDTO[], checkAbsent?: AbsentCheck): Promise<ReconcileResult> {
    return this.enqueue(async () => {
      const byId = new Map(current.map((e) => [e.id, e]));
      const result: ReconcileResult = { stale: [], missing: [], removed: [] };
      const rows = await this.index.all();
      // Lista vazia com downloads no aparelho: não dá para distinguir "tudo apagado" de uma falha ou
      // de um banco restaurado. Falha segura: não remove nada.
      const emptyList = current.length === 0 && rows.length > 0;
      if (emptyList) result.skipped = 'empty-list';
      let checks = 0;
      for (const row of rows) {
        let now = byId.get(row.id);
        if (!emptyList && !now && checkAbsent) {
          // fora da lista de PUBLICADOS não quer dizer apagado: pode estar em conversão (troca de áudio),
          // enviando ou com erro e voltar. Confirma o estado real, um por vez e com teto por rodada;
          // só remove com 404 ou rascunho. Qualquer dúvida mantém o download.
          const verdict = checks < MAX_ABSENT_CHECKS ? (checks++, await checkAbsent(row.id)) : 'unknown';
          if (verdict === 'gone' || (verdict !== 'unknown' && verdict.state === 'draft')) {
            await this.removeNow(row.id);
            result.removed.push(row.id);
            continue;
          }
          if (verdict === 'unknown' || verdict.state !== 'published') {
            (result.pending ??= []).push(row.id);
            continue;
          }
          now = verdict; // voltou a publicado depois de a lista ser lida
        }
        if (emptyList) {
          if (!(await this.hasFile(row.id, row.version))) result.missing.push(row.id);
        } else if (!now) {
          await this.removeNow(row.id);
          result.removed.push(row.id);
        } else if (!(await this.hasFile(row.id, row.version))) {
          result.missing.push(row.id);
        } else if (now.audioVersion !== row.version) {
          result.stale.push(row.id);
        }
      }
      return result;
    });
  }
}
