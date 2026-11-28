import type { EpisodeDTO } from '@appodcast/shared';

export type RepeatMode = 'off' | 'episode' | 'topic';

export interface NextOptions {
  /**
   * Toque do usuário no botão "próximo": ignora o repeat 'episode' (senão o botão pareceria quebrado)
   * e segue a lista. No fim da lista com 'episode', devolve null.
   */
  manual?: boolean;
}

/**
 * Fila de reprodução: a lista de onde o episódio foi aberto + um cursor.
 *
 * Fila vazia (depois de `remove` do último item): `current()` e `next()` devolvem null e `prev()` lança
 * um erro claro (não há para onde voltar). Quem consome checa `isEmpty()`.
 */
export class PlayQueue {
  private list: EpisodeDTO[];
  private index: number;
  private mode: RepeatMode;

  /** `startId` fora da lista: o cursor fica no primeiro item (use `PlayQueue.from` para prepender o episódio). */
  constructor(items: EpisodeDTO[], startId: string, repeat: RepeatMode) {
    this.list = [...items];
    const i = this.list.findIndex((e) => e.id === startId);
    this.index = this.list.length === 0 ? -1 : Math.max(0, i);
    this.mode = repeat;
  }

  /** Cria a fila para `ep` dentro de `list`; se `ep` não está na lista, ele entra no começo. */
  static from(ep: EpisodeDTO, list: EpisodeDTO[], repeat: RepeatMode): PlayQueue {
    const items = list.some((e) => e.id === ep.id) ? list : [ep, ...list];
    return new PlayQueue(items, ep.id, repeat);
  }

  get repeat(): RepeatMode {
    return this.mode;
  }

  setRepeat(m: RepeatMode): void {
    this.mode = m;
  }

  isEmpty(): boolean {
    return this.list.length === 0;
  }

  items(): EpisodeDTO[] {
    return [...this.list];
  }

  current(): EpisodeDTO | null {
    return this.list[this.index] ?? null;
  }

  /** Quem tocaria depois do atual (sem mover o cursor). */
  peekNext(opts: NextOptions = {}): EpisodeDTO | null {
    if (this.list.length === 0) return null;
    if (this.mode === 'episode' && !opts.manual) return this.current();
    const n = this.index + 1;
    if (n < this.list.length) return this.list[n] ?? null;
    return this.mode === 'topic' ? (this.list[0] ?? null) : null;
  }

  /** Avança o cursor e devolve o novo atual; null (cursor parado) quando não há próximo. */
  next(opts: NextOptions = {}): EpisodeDTO | null {
    const n = this.peekNext(opts);
    if (!n) return null;
    this.index = this.list.indexOf(n);
    return n;
  }

  /** Volta um item; no primeiro, devolve o primeiro. Lança se a fila está vazia. */
  prev(): EpisodeDTO {
    const cur = this.current();
    if (!cur) throw new Error('A fila de reprodução está vazia');
    this.index = Math.max(0, this.index - 1);
    return this.list[this.index]!;
  }

  jumpTo(episodeId: string): EpisodeDTO | null {
    const i = this.list.findIndex((e) => e.id === episodeId);
    if (i < 0) return null;
    this.index = i;
    return this.list[i]!;
  }

  /**
   * Tira um episódio da fila. Se era o atual, o cursor passa para o item que o seguia (ou para o
   * anterior, se era o último); se não era, o atual continua o mesmo.
   */
  remove(episodeId: string): void {
    const i = this.list.findIndex((e) => e.id === episodeId);
    if (i < 0) return;
    this.list.splice(i, 1);
    if (this.list.length === 0) this.index = -1;
    else if (i < this.index) this.index -= 1;
    else if (i === this.index) this.index = Math.min(i, this.list.length - 1);
  }

  /** Troca a lista mantendo o atual (a lista completa do tema chega depois do play). Sem o atual nela, ignora. */
  replaceItems(items: EpisodeDTO[]): void {
    const cur = this.current();
    if (!cur) return;
    const i = items.findIndex((e) => e.id === cur.id);
    if (i < 0) return;
    this.list = [...items];
    this.index = i;
  }
}
