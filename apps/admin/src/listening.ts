import type { ListeningStatsDTO } from '@appodcast/shared';
import { formatHours } from './format';

/** Horas ouvidas (tempo de ÁUDIO): abaixo de 1 h mostra minutos para não virar "0,3 h". */
export function formatListenedHours(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 h';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))} min`;
  return formatHours(seconds);
}

export function streakValue(days: number): string {
  return `${days} ${days === 1 ? 'dia' : 'dias'}`;
}

/** Os dois cartões do painel; sem dados (ainda carregando ou erro) mostram "—". */
export function listeningCards(stats: ListeningStatsDTO | null): [string, string][] {
  return [
    ['Horas ouvidas na semana', stats ? formatListenedHours(stats.totalSeconds) : '—'],
    ['Sequência de dias', stats ? streakValue(stats.streakDays) : '—'],
  ];
}
