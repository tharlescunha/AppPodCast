/** Velocidades oferecidas (ordem do botão que cicla). */
export const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

const RATES_KEY = 'appodcast.player.rates';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export const isAllowedRate = (r: unknown): r is number =>
  typeof r === 'number' && (SPEEDS as readonly number[]).includes(r);

/** Chave do tema: o id, ou `none` para os episódios sem tema. */
export const topicKey = (topicId: string | null | undefined): string => topicId || 'none';

export interface RateStore {
  /** Velocidade guardada para o tema (undefined = usa a global). */
  get(topicId: string | null | undefined): number | undefined;
  /** Ignora velocidades fora de SPEEDS. */
  set(topicId: string | null | undefined, rate: number): void;
  clear(topicId: string | null | undefined): void;
}

/** Lê o objeto guardado, descartando entrada por entrada o que não for uma velocidade permitida. */
function parse(raw: string | null): Map<string, number> {
  const out = new Map<string, number>();
  if (!raw) return out;
  try {
    const v: unknown = JSON.parse(raw);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return out;
    for (const [k, r] of Object.entries(v)) {
      if (k !== '__proto__' && isAllowedRate(r)) out.set(k, r);
    }
  } catch {
    /* conteúdo corrompido: começa vazio */
  }
  return out;
}

/**
 * Velocidade por tema, guardada como `{[topicKey]: rate}` em UMA chave do storage. Cada operação
 * relê o storage (duas abas não se atropelam) e, se ele não funcionar (modo privado, cota,
 * bloqueado), segue com a cópia em memória.
 */
export function createRateStore(storage: StorageLike | null): RateStore {
  let mem = new Map<string, number>();

  function read(): Map<string, number> {
    if (!storage) return mem;
    try {
      mem = parse(storage.getItem(RATES_KEY));
    } catch {
      /* usa a memória */
    }
    return mem;
  }
  function write(next: Map<string, number>): void {
    mem = next;
    try {
      storage?.setItem(RATES_KEY, JSON.stringify(Object.fromEntries(next)));
    } catch {
      /* só memória */
    }
  }

  return {
    get: (topicId) => read().get(topicKey(topicId)),
    set(topicId, rate) {
      if (!isAllowedRate(rate)) return;
      const next = new Map(read());
      next.set(topicKey(topicId), rate);
      write(next);
    },
    clear(topicId) {
      const next = new Map(read());
      if (next.delete(topicKey(topicId))) write(next);
    },
  };
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

let shared: RateStore | null = null;
const store = (): RateStore => (shared ??= createRateStore(defaultStorage()));

export const getRateFor = (topicId: string | null | undefined) => store().get(topicId);
export const setRateFor = (topicId: string | null | undefined, rate: number) => store().set(topicId, rate);
export const clearRateFor = (topicId: string | null | undefined) => store().clear(topicId);
