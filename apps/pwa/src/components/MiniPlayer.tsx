import { useNavigate } from 'react-router-dom';
import { playerControls, usePlayback, usePlaybackTick } from '../player/playerStore';
import { CoverImage } from './CoverImage';
import { PauseIcon, PlayIcon } from './Icons';

/** Linha fina de progresso (só ela re-renderiza a cada tick). */
function MiniProgress() {
  const { position, duration } = usePlaybackTick();
  const pct = duration > 0 ? Math.min(100, Math.max(0, (position / duration) * 100)) : 0;
  return (
    <span className="mini-progress" aria-hidden="true">
      <span style={{ width: `${pct}%` }} />
    </span>
  );
}

/** Mini-player persistente acima da navegação; o toque no título/capa abre o player completo. */
export function MiniPlayer() {
  const { episode, paused, buffering, error, needsGesture } = usePlayback();
  const navigate = useNavigate();
  if (!episode) return null;
  const playing = !paused && !needsGesture && !error;
  return (
    <div className="mini-bar" role="region" aria-label="Player">
      <button
        type="button"
        className="mini-open"
        aria-label={`Abrir o player: ${episode.title}`}
        onClick={() => navigate('/player')}
      >
        <CoverImage url={episode.coverUrl} name={episode.title} size={44} />
        <span className="mini-text">
          <span className="mini-title truncate">{episode.title}</span>
          {error ? (
            <span className="mini-sub mini-error truncate">Toque para ver o erro</span>
          ) : buffering ? (
            <span className="mini-sub truncate">Carregando…</span>
          ) : null}
        </span>
      </button>
      <button
        type="button"
        className="icon-btn mini-play"
        aria-label={playing ? 'Pausar' : 'Reproduzir'}
        onClick={() => playerControls.toggle()}
      >
        {playing ? <PauseIcon /> : <PlayIcon />}
      </button>
      <MiniProgress />
    </div>
  );
}
