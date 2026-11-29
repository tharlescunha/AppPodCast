import type { EpisodeDTO } from '@appodcast/shared';
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createSheetCloser } from '../lib/sheetClose';
import { FOCUSABLE, nextFocusIndex } from '../lib/focusTrap';
import { readFontSize, stepFontSize, FONT_SIZES, writeFontSize } from '../lib/fontSize';
import { Markdown } from './Markdown';

/**
 * Abre/fecha a folha empurrando uma entrada no histórico: o gesto/botão de voltar fecha a folha
 * em vez de sair do player. Fechar pela interface desfaz a entrada com history.back().
 * (O efeito só registra o ouvinte; pushState acontece no clique, então o StrictMode não duplica.)
 */
export function useHistorySheet() {
  const [open, setOpen] = useState(false);
  // um fechamento duplo e rápido não pode chamar history.back() duas vezes (sairia do player)
  const closer = useRef(createSheetCloser(window.history, setOpen));

  useEffect(() => {
    if (!open) return;
    const onPop = () => closer.current.popped();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [open]);

  const show = useCallback(() => {
    closer.current.reset();
    try {
      window.history.pushState({ ...(window.history.state as object | null), sheet: true }, '');
    } catch {
      /* sem histórico: a folha ainda abre e fecha pelos botões */
    }
    setOpen(true);
  }, []);

  const hide = useCallback(() => closer.current.close(), []);

  return { open, show, hide };
}

/** Roteiro do episódio (Markdown seguro) numa folha inferior rolável, com A−/A+. */
export function RoteiroSheet({ episode, onClose }: { episode: EpisodeDTO; onClose: () => void }) {
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(() => readFontSize());
  const notes = episode.notes ?? '';

  useEffect(() => {
    const el = root.current;
    const opener = document.activeElement as HTMLElement | null;
    el?.focus();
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

  const change = (dir: 1 | -1) => {
    const next = stepFontSize(size, dir);
    setSize(next);
    writeFontSize(next);
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={root}
        className="sheet sheet-tall"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="sheet-head">
          <div className="min0">
            <h2 id={titleId} className="sheet-title">
              Roteiro
            </h2>
            <p className="muted small truncate">{episode.title}</p>
          </div>
          <div className="font-ctl" role="group" aria-label="Tamanho do texto">
            <button
              type="button"
              className="icon-btn"
              aria-label="Diminuir o texto"
              disabled={size <= FONT_SIZES[0]}
              onClick={() => change(-1)}
            >
              <span className="font-a small-a" aria-hidden="true">
                A−
              </span>
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label="Aumentar o texto"
              disabled={size >= FONT_SIZES[FONT_SIZES.length - 1]!}
              onClick={() => change(1)}
            >
              <span className="font-a" aria-hidden="true">
                A+
              </span>
            </button>
          </div>
        </div>

        <div className="sheet-body" tabIndex={0} role="region" aria-labelledby={titleId} style={{ fontSize: size }}>
          {notes.trim() ? (
            <Markdown source={notes} />
          ) : (
            <p className="muted sheet-empty">Este episódio não tem roteiro</p>
          )}
        </div>

        <button type="button" className="btn btn-lg" onClick={onClose}>
          Fechar
        </button>
      </div>
    </div>
  );
}
