import { describe, expect, it } from 'vitest';
import { nextFocusIndex } from './focusTrap';

describe('nextFocusIndex (armadilha de foco do diálogo)', () => {
  it('Tab no último volta ao primeiro; Shift+Tab no primeiro vai ao último', () => {
    expect(nextFocusIndex(4, 3, false)).toBe(0);
    expect(nextFocusIndex(4, 0, true)).toBe(3);
  });
  it('no meio, o navegador cuida', () => {
    expect(nextFocusIndex(4, 1, false)).toBeNull();
    expect(nextFocusIndex(4, 2, true)).toBeNull();
  });
  it('foco no diálogo/fora da lista entra pela ponta certa', () => {
    expect(nextFocusIndex(4, -1, false)).toBe(0);
    expect(nextFocusIndex(4, -1, true)).toBe(3);
  });
  it('um item só: Tab e Shift+Tab ficam nele; sem itens: prende no diálogo', () => {
    expect(nextFocusIndex(1, 0, false)).toBe(0);
    expect(nextFocusIndex(1, 0, true)).toBe(0);
    expect(nextFocusIndex(0, -1, false)).toBe(-1);
  });
});
