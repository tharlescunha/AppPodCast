/**
 * Qual item recebe o foco quando Tab/Shift+Tab é pressionado dentro de um diálogo.
 * `current` = índice do elemento focado na lista (-1 se o foco está no próprio diálogo ou fora).
 * Devolve o índice a focar (o evento deve receber preventDefault) ou null para deixar o
 * navegador andar normalmente (ainda dentro do diálogo). count = 0 devolve -1 (nada a focar).
 */
export function nextFocusIndex(count: number, current: number, shift: boolean): number | null {
  if (count === 0) return -1;
  if (current < 0) return shift ? count - 1 : 0;
  if (!shift && current === count - 1) return 0;
  if (shift && current === 0) return count - 1;
  return null;
}

export const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';
