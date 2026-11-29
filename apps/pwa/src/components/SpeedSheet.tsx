import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { FOCUSABLE, nextFocusIndex } from '../lib/focusTrap';
import { SPEEDS } from '../player/rates';
import { playerControls, usePlayback, usePlayerTopicName } from '../player/playerStore';

export const rateText = (r: number) => `${r.toLocaleString('pt-BR')}×`;

/**
 * Folha de velocidade. A escolha vale SÓ para o tema do episódio que está tocando; "Usar em todos
 * os temas" troca a velocidade padrão (e apaga a do tema), "Voltar ao padrão deste tema" apaga a
 * velocidade própria do tema. O texto de escopo diz sempre qual das duas está valendo.
 */
export function SpeedSheet({ onClose }: { onClose: () => void }) {
  const { rate, rateScope, episode } = usePlayback();
  const topicName = usePlayerTopicName(episode?.topicId);
  const themeLabel = episode?.topicId ? (topicName ?? 'este tema') : 'Sem tema';
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const current = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const el = root.current;
    const opener = document.activeElement as HTMLElement | null;
    (current.current ?? el)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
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

  const forTopic = rateScope === 'topic';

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
          Velocidade
        </h2>
        <p className="speed-scope" aria-live="polite">
          <b className={forTopic ? 'scope-pill topic' : 'scope-pill'}>{forTopic ? 'Só neste tema' : 'Todos os temas'}</b>
          <span className="muted small">
            {forTopic
              ? `${rateText(rate)} vale só para ${themeLabel}.`
              : `${rateText(rate)} é o padrão. Escolher outra velocidade vale só para ${themeLabel}.`}
          </span>
        </p>
        <div className="speed-grid" role="group" aria-label="Velocidades">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              ref={s === rate ? current : undefined}
              className={s === rate ? 'speed-opt active' : 'speed-opt'}
              aria-pressed={s === rate}
              onClick={() => playerControls.setRate(s)}
            >
              {rateText(s)}
            </button>
          ))}
        </div>
        <ul className="sheet-list">
          <li>
            <button
              type="button"
              className="sheet-option"
              disabled={!forTopic}
              onClick={() => playerControls.setRateForAll(rate)}
            >
              Usar em todos os temas
            </button>
          </li>
          <li>
            <button
              type="button"
              className="sheet-option"
              disabled={!forTopic}
              onClick={() => playerControls.clearTopicRate()}
            >
              Voltar ao padrão deste tema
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
