import { useEffect, useRef } from 'react';
import { formatClock } from '../format';
import { playerControls, usePlayback, useSleepRemainingMs } from '../player/playerStore';

const OPTIONS = [15, 30, 45, 60] as const;

/** Folha inferior do timer de soneca (15/30/45/60 min, fim do episódio, desativar). */
export function SleepSheet({ onClose }: { onClose: () => void }) {
  const { sleep } = usePlayback();
  const remaining = useSleepRemainingMs();
  const first = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener?.focus?.();
    };
  }, [onClose]);

  const pick = (fn: () => void) => () => {
    fn();
    onClose();
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Timer de soneca"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="sheet-title">Desligar o áudio em</h2>
        {sleep.active && (
          <p className="muted sheet-status" role="status">
            {sleep.endOfEpisode ? 'Vai pausar ao fim do episódio' : `Faltam ${formatClock(remaining / 1000)}`}
          </p>
        )}
        <ul className="sheet-list">
          {OPTIONS.map((m, i) => (
            <li key={m}>
              <button
                type="button"
                ref={i === 0 ? first : undefined}
                className="sheet-option"
                onClick={pick(() => playerControls.startSleep(m))}
              >
                {m} minutos
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              className="sheet-option"
              onClick={pick(() => playerControls.startSleepAtEndOfEpisode())}
            >
              Fim do episódio
            </button>
          </li>
          {sleep.active && (
            <li>
              <button type="button" className="sheet-option danger" onClick={pick(() => playerControls.cancelSleep())}>
                Desativar timer
              </button>
            </li>
          )}
        </ul>
        <button type="button" className="btn btn-lg" onClick={onClose}>
          Fechar
        </button>
      </div>
    </div>
  );
}
