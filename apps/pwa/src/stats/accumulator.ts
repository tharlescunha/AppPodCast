import type { ListeningEntry } from '@appodcast/shared';

/**
 * Acumulador de "tempo ouvido". Conta segundos de ÁUDIO (não de relógio): ouvir 10 min a 1,5x
 * rende 15 min de áudio. Só soma quando o áudio realmente avançou enquanto tocava; seeks, saltos,
 * laços e relógio estranho não inflam o total. Puro e injetável: nenhuma API do navegador aqui.
 *
 * Regra de cada `timeupdate`: delta = currentTime - último currentTime visto. Só vale se
 * 0 < delta <= 1,5 x (relógio monotônico decorrido desde o evento anterior) x velocidade + folga.
 * O que passar disso (salto) é descartado; o que passar de MAX_EVENT_SECONDS é limitado.
 * Nunca lança: entradas inválidas são ignoradas.
 */
/** Teto base (s de áudio) por evento; vale 5 x max(1, velocidade), ainda limitado pela regra do relógio. */
export const MAX_EVENT_SECONDS = 5;
/** Folga (s de áudio) para o arredondamento de currentTime e a granularidade do relógio. */
export const EPSILON_SECONDS = 0.25;
export const WALL_FACTOR = 1.5;

export interface AccumulatorOptions {
  /** Relógio monotônico em ms (performance.now). */
  now: () => number;
  /** Dia local do aparelho, `YYYY-MM-DD`, no momento da chamada. */
  today: () => string;
}

export class ListenAccumulator {
  private readonly now: () => number;
  private readonly today: () => string;
  private playing = false;
  private lastTime: number | null = null;
  private lastWall = 0;
  /** Segundos fracionários por (dia, tema); só a parte inteira sai em `take()`. */
  private readonly buckets = new Map<string, { day: string; topicId: string | null; seconds: number }>();

  constructor(opts: AccumulatorOptions) {
    this.now = opts.now;
    this.today = opts.today;
  }

  /** Há áudio tocando agora (play/playing). Zera a referência: o próximo delta recomeça do zero. */
  setPlaying(playing: boolean): void {
    this.playing = playing;
    this.lastTime = null;
  }

  /** Seek, troca de episódio, metadados novos: o próximo `timeupdate` só estabelece a referência. */
  reset(): void {
    this.lastTime = null;
  }

  /** `timeupdate`: devolve os segundos creditados neste evento (0 se ignorado). */
  tick(currentTime: number, rate: number, topicId: string | null): number {
    try {
      if (!this.playing || !Number.isFinite(currentTime)) return 0;
      const wall = this.now();
      const prevT = this.lastTime;
      const prevWall = this.lastWall;
      this.lastTime = currentTime;
      this.lastWall = wall;
      if (prevT === null) return 0;
      const delta = currentTime - prevT;
      const elapsed = (wall - prevWall) / 1000;
      const speed = Number.isFinite(rate) && rate > 0 ? rate : 1;
      if (!(delta > 0) || !(elapsed > 0)) return 0; // volta, parado ou relógio que não andou
      if (delta > WALL_FACTOR * elapsed * speed + EPSILON_SECONDS) return 0; // salto
      const credited = Math.min(delta, MAX_EVENT_SECONDS * Math.max(1, speed));
      this.add(this.today(), topicId, credited);
      return credited;
    } catch {
      return 0;
    }
  }

  private add(day: string, topicId: string | null, seconds: number): void {
    const key = `${day}|${topicId ?? ''}`;
    const cur = this.buckets.get(key);
    if (cur) cur.seconds += seconds;
    else this.buckets.set(key, { day, topicId, seconds });
  }

  /** Segundos inteiros prontos para enviar (soma das partes inteiras de cada balde). */
  get pendingSeconds(): number {
    let n = 0;
    for (const b of this.buckets.values()) n += Math.floor(b.seconds);
    return n;
  }

  /**
   * Retira o que já passou de 1 s inteiro por (dia, tema); a fração fica para o próximo envio
   * (nada se perde nem é arredondado para cima).
   */
  take(): ListeningEntry[] {
    const out: ListeningEntry[] = [];
    for (const [key, b] of this.buckets) {
      const whole = Math.floor(b.seconds);
      if (whole >= 1) {
        out.push({ day: b.day, topicId: b.topicId, seconds: whole });
        b.seconds -= whole;
      }
      if (b.seconds <= 0) this.buckets.delete(key);
    }
    return out;
  }

  /** Devolve entradas que não puderam ser entregues ao armazém (para o próximo flush). */
  restore(entries: ListeningEntry[]): void {
    for (const e of entries) this.add(e.day, e.topicId, e.seconds);
  }
}
