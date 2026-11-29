import { useEffect, useRef, useState } from 'react';
import { refreshMessage, settleRefresh, type RefreshOutcome } from '../lib/refresh';
import { RefreshIcon } from './Icons';

interface LoadLike {
  loading: boolean;
  error: unknown;
  reload: () => void;
}

/** Quanto tempo o aviso visível ("Atualizado", erro) fica na tela. */
const NOTE_MS = 3000;

/**
 * Botão "Atualizar" (o puxar para atualizar está desligado de propósito). Chama o `reload()` da
 * página, mostra que está ocupado e avisa o resultado: texto para leitor de tela (aria-live
 * educado, só depois de um pedido do usuário) e um aviso visual flutuante que não empurra o layout.
 * Fica `aria-disabled` (não `disabled`) enquanto carrega, para o foco do teclado não se perder.
 */
export function RefreshButton({ load }: { load: LoadLike }) {
  const pending = useRef(false);
  const [outcome, setOutcome] = useState<RefreshOutcome | null>(null);

  useEffect(() => {
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    const r = settleRefresh({ pending: pending.current, loading: load.loading, error: load.error, online });
    pending.current = r.pending;
    if (r.outcome) setOutcome(r.outcome);
  }, [load.loading, load.error]);

  useEffect(() => {
    if (!outcome) return;
    const t = setTimeout(() => setOutcome(null), NOTE_MS);
    return () => clearTimeout(t);
  }, [outcome]);

  function onClick() {
    if (load.loading) return;
    pending.current = true;
    setOutcome(null);
    load.reload();
  }

  const message = refreshMessage(outcome);
  return (
    <span className="refresh-wrap">
      <button
        type="button"
        className={load.loading ? 'icon-btn refresh-btn busy' : 'icon-btn refresh-btn'}
        aria-label="Atualizar"
        aria-busy={load.loading}
        aria-disabled={load.loading}
        onClick={onClick}
      >
        <RefreshIcon />
      </button>
      <span className="sr-only" role="status">
        {message}
      </span>
      {message && (
        <span className={outcome === 'ok' ? 'refresh-note' : 'refresh-note bad'} aria-hidden="true">
          {message}
        </span>
      )}
    </span>
  );
}
