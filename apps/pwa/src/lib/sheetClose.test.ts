import { describe, expect, it, vi } from 'vitest';
import { createSheetCloser } from './sheetClose';

function setup(state: unknown = { sheet: true }) {
  const history = { state, back: vi.fn() };
  const setOpen = vi.fn();
  return { history, setOpen, closer: createSheetCloser(history, setOpen) };
}

describe('createSheetCloser', () => {
  it('com a entrada da folha no histórico, close() chama back() uma vez e só o popstate fecha', () => {
    const { history, setOpen, closer } = setup();
    closer.close();
    expect(history.back).toHaveBeenCalledTimes(1);
    expect(setOpen).not.toHaveBeenCalled();
    closer.popped();
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it('duplo fechamento rápido não chama back() duas vezes (não sai do player)', () => {
    const { history, closer } = setup();
    closer.close();
    closer.close();
    closer.close();
    expect(history.back).toHaveBeenCalledTimes(1);
  });

  it('depois do popstate, uma nova abertura e fechamento voltam a funcionar', () => {
    const { history, closer } = setup();
    closer.close();
    closer.popped();
    closer.reset();
    closer.close();
    expect(history.back).toHaveBeenCalledTimes(2);
  });

  it('reset() libera um back() que nunca gerou popstate', () => {
    const { history, closer } = setup();
    closer.close();
    closer.reset();
    closer.close();
    expect(history.back).toHaveBeenCalledTimes(2);
  });

  it('sem entrada de folha no histórico, fecha direto e nunca chama back()', () => {
    for (const state of [null, {}, { sheet: false }]) {
      const { history, setOpen, closer } = setup(state);
      closer.close();
      closer.close();
      expect(history.back).not.toHaveBeenCalled();
      expect(setOpen).toHaveBeenCalledTimes(2);
    }
  });
});
