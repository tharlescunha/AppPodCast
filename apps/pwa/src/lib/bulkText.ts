import type { BulkAction, BulkResult } from '../sync/bulk';

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Texto do confirm: sempre com a contagem; "não ouvidos" avisa que a posição é zerada. */
export function confirmText(count: number, action: BulkAction): string {
  if (action === 'heard') {
    return `Marcar ${count} ${plural(count, 'episódio como ouvido', 'episódios como ouvidos')}?`;
  }
  return (
    `Marcar ${count} ${plural(count, 'episódio como não ouvido', 'episódios como não ouvidos')}? ` +
    'A posição em que você parou será zerada.'
  );
}

export const progressText = (processed: number, total: number) => `${processed} de ${total}`;

export function summaryText(r: BulkResult): string {
  const marked = r.cancelled
    ? `Cancelado: ${r.done} de ${r.total} marcados`
    : `${r.done} ${plural(r.done, 'marcado', 'marcados')}`;
  const fails = r.failed.length;
  return fails > 0 ? `${marked}, ${fails} ${plural(fails, 'falhou', 'falharam')}` : marked;
}

/** Leitor de tela: a cada 10 episódios e no último (a tela mostra todos os passos). */
export const shouldAnnounce = (processed: number, total: number) => processed === total || processed % 10 === 0;
