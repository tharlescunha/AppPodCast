export interface UpdateCheck {
  updateAvailable: boolean;
  isPlaying: boolean;
  visibility: 'visible' | 'hidden';
  /** abertura a frio ou reabertura do app (volta a ficar visível) */
  coldStart?: boolean;
}

/**
 * Quando ativar o service worker novo (o que recarrega a página).
 * Nunca com áudio tocando (cortaria a reprodução). Em segundo plano, sim. Com o app
 * visível só na abertura/reabertura, para não recarregar na mão de quem está usando.
 */
export function shouldApplyUpdate(c: UpdateCheck): boolean {
  if (!c.updateAvailable || c.isPlaying) return false;
  return c.visibility === 'hidden' || c.coldStart === true;
}
