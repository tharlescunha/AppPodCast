import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { FOCUSABLE, nextFocusIndex } from '../lib/focusTrap';
import type { BulkAction } from '../sync/bulk';

const noun = (n: number) => `${n} ${n === 1 ? 'episódio' : 'episódios'}`;

/** Menu "Mais ações" do tema: marcar todos como ouvidos / não ouvidos (com a contagem do que muda). */
export function TopicActionsSheet({
  heardPending,
  unheardPending,
  onPick,
  onClose,
}: {
  /** Quantos episódios mudariam para "ouvido" / para "não ouvido". */
  heardPending: number;
  unheardPending: number;
  onPick: (action: BulkAction) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = root.current;
    const opener = document.activeElement as HTMLElement | null;
    (first.current && !first.current.disabled ? first.current : el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    // o foco nunca escapa da folha (teclado externo, leitor de tela)
    const onFocusIn = (e: FocusEvent) => {
      if (el && e.target instanceof Node && !el.contains(e.target)) el.focus();
    };
    window.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocusIn);
      opener?.focus?.();
    };
  }, [onClose]);

  function onKeyDown(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Tab' || !root.current) return;
    const items = Array.from(root.current.querySelectorAll<HTMLElement>(FOCUSABLE));
    const next = nextFocusIndex(items.length, items.indexOf(document.activeElement as HTMLElement), e.shiftKey);
    if (next === null) return;
    e.preventDefault();
    (items[next] ?? root.current).focus();
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={root}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <h2 id={titleId} className="sheet-title">
          Mais ações
        </h2>
        <ul className="sheet-list">
          <li>
            <button
              type="button"
              ref={first}
              className="sheet-option sheet-option-two"
              disabled={heardPending === 0}
              onClick={() => onPick('heard')}
            >
              <span>Marcar todos como ouvidos</span>
              <span className="muted small">
                {heardPending === 0 ? 'Todos já estão ouvidos' : `Vai mudar ${noun(heardPending)}`}
              </span>
            </button>
          </li>
          <li>
            <button
              type="button"
              className="sheet-option sheet-option-two"
              disabled={unheardPending === 0}
              onClick={() => onPick('unheard')}
            >
              <span>Marcar todos como não ouvidos</span>
              <span className="muted small">
                {unheardPending === 0 ? 'Nenhum foi ouvido' : `Vai mudar ${noun(unheardPending)}`}
              </span>
            </button>
          </li>
        </ul>
        <button type="button" className="btn btn-lg" onClick={onClose}>
          Fechar
        </button>
      </div>
    </div>
  );
}
