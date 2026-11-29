import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CoverImage } from '../components/CoverImage';
import {
  Back15Icon,
  ChevronDownIcon,
  Fwd15Icon,
  MoonIcon,
  NextIcon,
  PauseIcon,
  PlayIcon,
  PrevIcon,
  RepeatIcon,
  TextIcon,
} from '../components/Icons';
import { FavoriteButton } from '../components/FavoriteButton';
import { RoteiroSheet, useHistorySheet } from '../components/RoteiroSheet';
import { SeekBar } from '../components/SeekBar';
import { SleepSheet } from '../components/SleepSheet';
import { SpeedSheet, rateText } from '../components/SpeedSheet';
import { EmptyState } from '../components/States';
import { formatClock } from '../format';
import { SEEK_SECONDS } from '../player/player';
import { playerControls, usePlayback, usePlayerTopicName, useSleepRemainingMs } from '../player/playerStore';
import type { RepeatMode } from '../player/queue';

const REPEAT_LABEL: Record<RepeatMode, string> = {
  off: 'Repetir: desligado',
  episode: 'Repetir episódio',
  topic: 'Repetir tema',
};
const REPEAT_SHORT: Record<RepeatMode, string> = { off: 'Repetir', episode: 'Episódio', topic: 'Tema' };

function SleepButton({ onOpen }: { onOpen: () => void }) {
  const { sleep } = usePlayback();
  const remaining = useSleepRemainingMs();
  const label = !sleep.active
    ? 'Timer'
    : sleep.endOfEpisode
      ? 'Fim do ep.'
      : formatClock(remaining / 1000);
  return (
    <button
      type="button"
      className={sleep.active ? 'tool-btn active' : 'tool-btn'}
      aria-label={
        sleep.active ? 'Timer de soneca ativo. Toque para alterar' : 'Timer de soneca'
      }
      onClick={onOpen}
    >
      <MoonIcon />
      <span>{label}</span>
    </button>
  );
}

/** Player em tela cheia (rota /player, dentro do Layout; o mini-player e a navegação somem). */
export function PlayerScreen() {
  const navigate = useNavigate();
  const st = usePlayback();
  const [sleepOpen, setSleepOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const roteiro = useHistorySheet();
  const { episode, paused, buffering, rate, rateScope, repeat, error, needsGesture, hasNext } = st;
  const topicName = usePlayerTopicName(episode?.topicId);
  const hasEpisode = episode !== null;

  // Espaço alterna tocar/pausar; setas buscam ±15 s (quando o foco não está num botão/link).
  useEffect(() => {
    if (!hasEpisode || sleepOpen || speedOpen || roteiro.open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const interactive = (e.target as HTMLElement | null)?.closest('button, a, summary') != null;
      if (e.key === ' ' && !interactive) {
        e.preventDefault();
        playerControls.toggle();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        playerControls.seekBy(e.key === 'ArrowLeft' ? -SEEK_SECONDS : SEEK_SECONDS);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [hasEpisode, sleepOpen, speedOpen, roteiro.open]);

  const close = () => {
    const canGoBack = (window.history.state as { idx?: number } | null)?.idx;
    if (canGoBack) navigate(-1);
    else navigate('/', { replace: true });
  };

  if (!episode) {
    return (
      <div className="player-screen">
        <header className="player-top">
          <button type="button" className="icon-btn" aria-label="Fechar o player" onClick={close}>
            <ChevronDownIcon />
          </button>
        </header>
        <EmptyState
          title="Nada tocando"
          action={
            <Link to="/" className="btn">
              Ir para o início
            </Link>
          }
        >
          Escolha um episódio para ouvir.
        </EmptyState>
      </div>
    );
  }

  const playing = !paused && !needsGesture && !error;

  return (
    <div className="player-screen">
      <header className="player-top">
        <button type="button" className="icon-btn" aria-label="Fechar o player" onClick={close}>
          <ChevronDownIcon />
        </button>
        <span className="player-top-title muted">Tocando agora</span>
        <span className="player-top-end">
          <FavoriteButton ep={episode} />
        </span>
      </header>

      <div className="player-body">
        <CoverImage url={episode.coverUrl} name={episode.title} className="player-cover" hint={320} />
        <div className="player-meta">
          <h1 className="player-title clamp-3">{episode.title}</h1>
          <p className="muted truncate">{topicName ?? 'AppPodCast'}</p>
          <Link to={`/episodio/${episode.id}`} className="topic-link">
            Ver episódio
          </Link>
        </div>

        {error && (
          <div className="player-banner" role="alert">
            <span>{error}</span>
            <button type="button" className="banner-btn" onClick={() => playerControls.retry()}>
              Tentar de novo
            </button>
          </div>
        )}
        {needsGesture && !error && (
          <button type="button" className="btn btn-primary btn-lg" onClick={() => playerControls.toggle()}>
            <PlayIcon /> Toque para reproduzir
          </button>
        )}

        <SeekBar />

        <div className="transport">
          <button
            type="button"
            className="icon-btn big"
            aria-label="Episódio anterior"
            onClick={() => playerControls.prev()}
          >
            <PrevIcon />
          </button>
          <button
            type="button"
            className="icon-btn big"
            aria-label={`Voltar ${SEEK_SECONDS} segundos`}
            onClick={() => playerControls.seekBy(-SEEK_SECONDS)}
          >
            <Back15Icon />
          </button>
          <button
            type="button"
            className={buffering && playing ? 'play-main buffering' : 'play-main'}
            aria-label={playing ? 'Pausar' : 'Reproduzir'}
            onClick={() => playerControls.toggle()}
          >
            {playing ? <PauseIcon /> : <PlayIcon />}
          </button>
          <button
            type="button"
            className="icon-btn big"
            aria-label={`Avançar ${SEEK_SECONDS} segundos`}
            onClick={() => playerControls.seekBy(SEEK_SECONDS)}
          >
            <Fwd15Icon />
          </button>
          <button
            type="button"
            className="icon-btn big"
            aria-label="Próximo episódio"
            disabled={!hasNext}
            onClick={() => playerControls.next()}
          >
            <NextIcon />
          </button>
        </div>

        <div className="tools">
          <button
            type="button"
            className={rate === 1 ? 'tool-btn' : 'tool-btn active'}
            aria-label={`Velocidade ${rateText(rate)}, ${rateScope === 'topic' ? 'só neste tema' : 'todos os temas'}. Toque para mudar`}
            aria-haspopup="dialog"
            onClick={() => setSpeedOpen(true)}
          >
            <b className="rate-text">{rateText(rate)}</b>
            <span>{rateScope === 'topic' ? 'Neste tema' : 'Velocidade'}</span>
          </button>
          <button
            type="button"
            className={repeat === 'off' ? 'tool-btn' : 'tool-btn active'}
            aria-label={`${REPEAT_LABEL[repeat]}. Toque para mudar`}
            onClick={() => playerControls.cycleRepeat()}
          >
            <RepeatIcon one={repeat === 'episode'} />
            <span>{REPEAT_SHORT[repeat]}</span>
          </button>
          <button type="button" className="tool-btn" aria-haspopup="dialog" onClick={roteiro.show}>
            <TextIcon />
            <span>Texto</span>
          </button>
          <SleepButton onOpen={() => setSleepOpen(true)} />
        </div>

        {/* anuncia só mudanças de estado (nunca a cada segundo) */}
        <p className="sr-only" aria-live="polite">
          {error ? error : `${buffering && playing ? 'Carregando' : playing ? 'Reproduzindo' : 'Pausado'}: ${episode.title}`}
        </p>
      </div>

      {sleepOpen && <SleepSheet onClose={() => setSleepOpen(false)} />}
      {speedOpen && <SpeedSheet onClose={() => setSpeedOpen(false)} />}
      {roteiro.open && <RoteiroSheet episode={episode} onClose={roteiro.hide} />}
    </div>
  );
}
