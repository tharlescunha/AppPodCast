import { useRef, useState } from 'react';
import { formatClock } from '../format';
import { playerControls, usePlaybackTick } from '../player/playerStore';

/**
 * Barra de tempo. Durante o arraste mostra a posição de prévia (as atualizações do player são
 * ignoradas) e só busca no áudio ao soltar. Sem ponteiro (teclado, leitor de tela) busca na hora.
 */
export function SeekBar() {
  const { position, duration } = usePlaybackTick();
  const [drag, setDrag] = useState<number | null>(null);
  const pointerActive = useRef(false);
  const dragValue = useRef<number | null>(null);
  const known = duration > 0;
  const shown = drag ?? Math.min(position, known ? duration : position);

  function startPointer() {
    pointerActive.current = true;
    // Solta em qualquer lugar da janela (o dedo pode sair da barra); confirma uma vez só.
    const commit = () => {
      window.removeEventListener('pointerup', commit);
      window.removeEventListener('pointercancel', commit);
      pointerActive.current = false;
      const v = dragValue.current;
      dragValue.current = null;
      setDrag(null);
      if (v !== null) playerControls.seekTo(v);
    };
    window.addEventListener('pointerup', commit);
    window.addEventListener('pointercancel', commit);
  }

  const pct = known ? Math.min(100, Math.max(0, (shown / duration) * 100)) : 0;
  return (
    <div className="seek">
      <input
        type="range"
        className="seek-input"
        min={0}
        max={known ? Math.floor(duration) : 1}
        step={1}
        value={Math.floor(shown)}
        disabled={!known}
        aria-label="Posição do episódio"
        aria-valuetext={`${formatClock(shown)} de ${formatClock(duration)}`}
        style={{ ['--pct' as string]: `${pct}%` }}
        onPointerDown={startPointer}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (pointerActive.current) {
            dragValue.current = v;
            setDrag(v);
          } else {
            playerControls.seekTo(v);
          }
        }}
      />
      <div className="seek-times" aria-hidden="true">
        <span>{formatClock(shown)}</span>
        <span>{known ? `-${formatClock(Math.max(0, duration - shown))}` : '—'}</span>
      </div>
    </div>
  );
}
