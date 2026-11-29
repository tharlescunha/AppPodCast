import { useEffect, useRef, type ReactNode } from 'react';

export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  busy,
  busyLabel = 'Excluindo…',
  confirmDisabled,
  confirmClass = 'btn btn-danger',
  onConfirm,
  onCancel,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busy?: boolean;
  /** Texto do botão de confirmação enquanto `busy` (padrão: exclusão). */
  busyLabel?: string;
  /** Mantém o botão de confirmação desligado (ex.: falta escolher o arquivo). */
  confirmDisabled?: boolean;
  /** Classe do botão de confirmação (padrão: perigo, para exclusões). */
  confirmClass?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const cancelFn = useRef(onCancel);
  cancelFn.current = onCancel;
  // ocupado (excluindo, enviando): Esc e clique no fundo não fecham o diálogo
  const busyRef = useRef(busy);
  busyRef.current = busy;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    cancelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busyRef.current && cancelFn.current();
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && !busy && onCancel()}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title">
        <h2 id="dlg-title">{title}</h2>
        <div className="dialog-body">{children}</div>
        <div className="dialog-actions">
          <button ref={cancelRef} className="btn" onClick={onCancel} disabled={busy}>
            Cancelar
          </button>
          <button className={confirmClass} onClick={onConfirm} disabled={busy || confirmDisabled}>
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
