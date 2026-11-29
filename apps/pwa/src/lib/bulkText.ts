import type { BulkAction, BulkResult } from '../sync/bulk';

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Texto do confirm: sempre com a contagem; "não ouvidos" avisa que a posição é zerada. */
export const OFFLINE_NOTE = 'Sem conexão: as marcações serão sincronizadas ao reconectar e episódios novos não entram.';
export const KEPT_NOTE = 'O episódio que está tocando não será alterado.';

/** Sem rede, ou lista antiga na tela (a última carga falhou). */
export const needsOfflineNote = (c: { online: boolean; stale: boolean }) => !c.online || c.stale;

export function confirmText(
  count: number,
  action: BulkAction,
  extra: { keptCurrent?: boolean; offline?: boolean } = {},
): string {
  const base =
    action === 'heard'
      ? `Marcar ${count} ${plural(count, 'episódio como ouvido', 'episódios como ouvidos')}?`
      : `Marcar ${count} ${plural(count, 'episódio como não ouvido', 'episódios como não ouvidos')}? ` +
        'A posição em que você parou será zerada.';
  return [base, extra.keptCurrent ? KEPT_NOTE : null, extra.offline ? OFFLINE_NOTE : null].filter(Boolean).join(' ');
}

export const progressText = (processed: number, total: number) => `${processed} de ${total}`;

export function summaryText(r: Omit<BulkResult, 'kept'> & { kept?: string[] }): string {
  const marked = r.cancelled
    ? `Cancelado: ${r.done} de ${r.total} marcados`
    : `${r.done} ${plural(r.done, 'marcado', 'marcados')}`;
  const withQueue = (r.queued ?? 0) > 0 ? `${marked} (na fila para sincronizar)` : marked;
  const fails = r.failed.length;
  const main = fails > 0 ? `${withQueue}, ${fails} ${plural(fails, 'falhou', 'falharam')}` : withQueue;
  const kept = r.kept?.length ?? 0;
  return kept > 0 ? `${main}. ${kept} ${plural(kept, 'episódio em reprodução foi mantido', 'episódios em reprodução foram mantidos')}` : main;
}

/** Leitor de tela: a cada 10 episódios e no último (a tela mostra todos os passos). */
export const shouldAnnounce = (processed: number, total: number) => processed === total || processed % 10 === 0;
