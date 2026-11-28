import type { EpisodeDTO } from '@appodcast/shared';
import {
  isAbortError,
  uploadFile,
  type UploadDeps,
  type UploadSession,
} from './uploader';

export type QueueStatus = 'waiting' | 'uploading' | 'done' | 'error' | 'canceled';

export interface QueueItem {
  id: string;
  name: string;
  size: number;
  status: QueueStatus;
  sentBytes: number;
  episode?: EpisodeDTO;
  error?: string;
  /** O envio pode ter sido concluído no servidor: oferecer 'Ver episódios' / 'Reenviar mesmo assim'. */
  unconfirmed?: boolean;
}

interface Entry {
  file: File;
  item: QueueItem;
  session?: UploadSession;
  controller?: AbortController;
}

/** Erros que invalidam o upload no servidor: a próxima tentativa começa do zero. */
const DEAD_STATUS = new Set([404, 410, 415, 422]);

/** Fila de envio: um arquivo por vez, na ordem de inserção. */
export class UploadQueue {
  private entries: Entry[] = [];
  private listeners = new Set<(items: QueueItem[]) => void>();
  private snapshot: QueueItem[] = [];
  private running = false;
  private seq = 0;

  constructor(private deps: UploadDeps) {}

  getItems = (): QueueItem[] => this.snapshot;

  onChange = (cb: (items: QueueItem[]) => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  add(files: File[]): void {
    for (const file of files) {
      const id = `u${++this.seq}`;
      this.entries.push({
        file,
        item: { id, name: file.name, size: file.size, status: 'waiting', sentBytes: 0 },
      });
    }
    this.emit();
    void this.pump();
  }

  /** Reenvia do zero (descarta a sessão), mesmo quando a conclusão anterior é incerta. */
  restart(id: string): void {
    const e = this.find(id);
    if (!e || (e.item.status !== 'error' && e.item.status !== 'canceled')) return;
    e.session = undefined;
    this.requeue(e);
  }

  retry(id: string): void {
    const e = this.find(id);
    if (!e || (e.item.status !== 'error' && e.item.status !== 'canceled')) return;
    this.requeue(e);
  }

  private requeue(e: Entry): void {
    e.item = { id: e.item.id, name: e.item.name, size: e.item.size, status: 'waiting', sentBytes: 0 };
    this.emit();
    void this.pump();
  }

  cancel(id: string): void {
    const e = this.find(id);
    if (!e) return;
    if (e.item.status === 'waiting') {
      e.item = { ...e.item, status: 'canceled' };
      e.session = undefined;
      this.emit();
    } else if (e.item.status === 'uploading') {
      e.controller?.abort(); // run() marca 'canceled' ao ver o AbortError
    }
  }

  /** Remove da lista; se estiver enviando, cancela antes. */
  remove(id: string): void {
    const e = this.find(id);
    if (!e) return;
    if (e.item.status === 'uploading') e.controller?.abort();
    this.entries = this.entries.filter((x) => x !== e);
    this.emit();
  }

  /** Remove concluídos e cancelados; erros ficam para "tentar de novo". */
  clearFinished(): void {
    this.entries = this.entries.filter((e) => e.item.status !== 'done' && e.item.status !== 'canceled');
    this.emit();
  }

  private find(id: string): Entry | undefined {
    return this.entries.find((e) => e.item.id === id);
  }

  private emit(): void {
    this.snapshot = this.entries.map((e) => e.item);
    for (const cb of [...this.listeners]) cb(this.snapshot);
  }

  private patch(e: Entry, p: Partial<QueueItem>): void {
    e.item = { ...e.item, ...p };
    if (this.entries.includes(e)) this.emit();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (;;) {
        const e = this.entries.find((x) => x.item.status === 'waiting');
        if (!e) break;
        await this.run(e);
      }
    } finally {
      this.running = false;
    }
  }

  private async run(e: Entry): Promise<void> {
    const controller = new AbortController();
    e.controller = controller;
    this.patch(e, { status: 'uploading', sentBytes: 0, error: undefined, unconfirmed: undefined });
    try {
      const episode = await uploadFile(e.file, this.deps, {
        signal: controller.signal,
        resume: e.session,
        onSession: (s) => {
          e.session = s;
        },
        onProgress: (sent) => this.patch(e, { sentBytes: sent }),
      });
      e.session = undefined;
      this.patch(e, { status: 'done', sentBytes: e.item.size, episode });
    } catch (err) {
      if (isAbortError(err)) {
        e.session = undefined; // o upload foi apagado no servidor
        this.patch(e, { status: 'canceled' });
      } else {
        const status = (err as { status?: number }).status;
        const unconfirmed = (err as { unconfirmed?: boolean }).unconfirmed === true;
        if (!unconfirmed && status !== undefined && DEAD_STATUS.has(status)) e.session = undefined;
        const message = err instanceof Error && err.message ? err.message : 'Falha no envio.';
        this.patch(e, { status: 'error', error: message, unconfirmed: unconfirmed || undefined });
      }
    } finally {
      e.controller = undefined;
    }
  }
}
