import { COMPLETE_RATIO } from '@appodcast/shared';

/** Estado de progresso que as regras manipulam (lastPlayedAt é hora do servidor, fora daqui). */
export interface ProgressRow {
  positionSeconds: number;
  completed: boolean;
  playCount: number;
  /** ms epoch informado pelo cliente (já limitado a "agora"). */
  clientUpdatedAt: number;
}

export interface ProgressWrite {
  positionSeconds: number;
  clientUpdatedAt: number;
}

/**
 * Regras puras de um PUT de progresso.
 * - `clientUpdatedAt` futuro é limitado a `nowMs`;
 * - escrita não mais nova que a gravada devolve `stored` (mesma referência: ignorada);
 * - posição limitada a [0, duração]; duração nula nunca conclui por proporção;
 * - posição >= 95% da duração conclui; `completed` nunca volta a false aqui;
 * - `playCount` só incrementa na transição para concluído.
 */
export function applyProgress(
  stored: ProgressRow | null,
  input: ProgressWrite,
  durationSeconds: number | null,
  nowMs: number,
): ProgressRow {
  const clientUpdatedAt = Math.min(input.clientUpdatedAt, nowMs);
  if (stored && clientUpdatedAt <= stored.clientUpdatedAt) return stored;

  const hasDuration = durationSeconds !== null && durationSeconds > 0;
  const raw = Math.max(0, input.positionSeconds);
  const positionSeconds = hasDuration ? Math.min(raw, durationSeconds) : raw;
  const reached = hasDuration && raw >= COMPLETE_RATIO * durationSeconds;
  const wasCompleted = stored?.completed ?? false;

  return {
    positionSeconds,
    completed: wasCompleted || reached,
    playCount: (stored?.playCount ?? 0) + (!wasCompleted && reached ? 1 : 0),
    clientUpdatedAt,
  };
}
