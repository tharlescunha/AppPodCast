import { postListening } from '../api';
import { StatsOutbox } from './outbox';

/** Fila única do app: o rastreador do player grava aqui e a tela "Sua escuta" ouve os envios. */
export const statsOutbox = new StatsOutbox({
  send: (batch, opts) => postListening(batch, opts),
});

let listening = false;

/** Com a sessão confirmada (e de novo ao voltar de offline): envia o que ficou pendente. */
export function startStatsSync(): void {
  if (!listening) {
    listening = true;
    // abrir o app e voltar a ficar visível/online também tentam enviar o que sobrou
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') void statsOutbox.drain().catch(() => undefined);
    });
    window.addEventListener('online', () => void statsOutbox.drain().catch(() => undefined));
  }
  void statsOutbox.drain().catch(() => undefined);
}
