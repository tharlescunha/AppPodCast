import type { ListenStatus } from '@appodcast/shared';

export interface ProgressLike {
  positionSeconds: number;
  completed: boolean;
}

/** `heard` se concluído; `inprogress` se já passou do início; senão `unheard`. */
export function listenStatus(
  progress: ProgressLike | null | undefined,
  _durationSeconds?: number | null,
): ListenStatus {
  if (!progress) return 'unheard';
  if (progress.completed) return 'heard';
  if (progress.positionSeconds > 0) return 'inprogress';
  return 'unheard';
}
