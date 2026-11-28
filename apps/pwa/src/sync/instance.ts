import { progressApi } from '../api';
import { ProgressStore } from './progress-store';
import { ProgressSync } from './progress-sync';

/** Instância única do app: o player grava aqui e as telas leem/alteram por aqui. */
export const progressSync = new ProgressSync(new ProgressStore(), progressApi);

let listening = false;

/**
 * Chamado depois que a sessão foi confirmada (e de novo quando ela volta de "offline").
 * Liga `online`/`visibilitychange`/`pagehide` uma única vez e envia o que ficou pendente
 * (drain) antes de buscar o progresso do servidor (pull): `resume()` depende desse pull.
 */
export function startProgressSync(): void {
  if (!listening) {
    listening = true;
    progressSync.start();
  }
  void progressSync.sync().catch(() => undefined);
}
