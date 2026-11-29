/** Tamanho do texto do roteiro (px), guardado em localStorage. Tudo com try/catch: o storage pode falhar. */
export const FONT_SIZES = [14, 16, 18, 20, 22, 26] as const;
export const DEFAULT_FONT_SIZE = 16;
export const FONT_SIZE_KEY = 'appodcast.roteiro.fontSize';

type Store = Pick<Storage, 'getItem' | 'setItem'>;

const defaultStore = (): Store | undefined => {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

/** Tamanho permitido mais próximo (valores inválidos viram o padrão). */
export function clampFontSize(v: unknown): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DEFAULT_FONT_SIZE;
  return FONT_SIZES.reduce((best, s) => (Math.abs(s - v) < Math.abs(best - v) ? s : best), DEFAULT_FONT_SIZE);
}

/** Próximo tamanho (dir = +1 aumenta, -1 diminui), parando nas pontas. */
export function stepFontSize(current: number, dir: 1 | -1): number {
  const i = (FONT_SIZES as readonly number[]).indexOf(clampFontSize(current));
  return FONT_SIZES[Math.min(FONT_SIZES.length - 1, Math.max(0, i + dir))]!;
}

export function readFontSize(store: Store | undefined = defaultStore()): number {
  try {
    const raw = store?.getItem(FONT_SIZE_KEY);
    return raw == null ? DEFAULT_FONT_SIZE : clampFontSize(Number(raw));
  } catch {
    return DEFAULT_FONT_SIZE;
  }
}

export function writeFontSize(size: number, store: Store | undefined = defaultStore()): void {
  try {
    store?.setItem(FONT_SIZE_KEY, String(clampFontSize(size)));
  } catch {
    /* sem persistência: vale só nesta sessão */
  }
}
