/**
 * Fechamento da folha apoiada no histórico. Fechar pela interface chama history.back() e o
 * popstate resultante é que fecha de fato; um duplo toque rápido não pode chamar back() duas vezes
 * (a segunda sairia do player). `pending` marca o back() em andamento.
 */
export interface SheetHistory {
  readonly state: unknown;
  back(): void;
}

export function createSheetCloser(history: SheetHistory, setOpen: (open: boolean) => void) {
  let pending = false;
  return {
    /** Fecha pela interface (botão, Esc, toque no fundo). */
    close() {
      if (pending) return;
      if ((history.state as { sheet?: boolean } | null)?.sheet) {
        pending = true;
        history.back();
      } else {
        setOpen(false);
      }
    },
    /** popstate: a entrada foi desfeita (pelo gesto de voltar ou pelo nosso back()). */
    popped() {
      pending = false;
      setOpen(false);
    },
    /** Abertura: começa limpa, mesmo que um back() anterior nunca tenha chegado. */
    reset() {
      pending = false;
    },
  };
}
