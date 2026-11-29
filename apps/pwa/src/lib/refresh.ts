import { ApiError } from '../api';

export type RefreshOutcome = 'ok' | 'offline' | 'error';

/**
 * Fecha um pedido de "Atualizar": só fala depois que o recarregamento TERMINA e só se foi o
 * usuário que pediu (carregamentos normais ficam em silêncio). Erro de rede ou navegador sem
 * conexão vira "offline" (os dados antigos continuam na tela: o useLoad não os apaga).
 */
export function settleRefresh(i: {
  pending: boolean;
  loading: boolean;
  error: unknown;
  online: boolean;
}): { pending: boolean; outcome: RefreshOutcome | null } {
  if (!i.pending || i.loading) return { pending: i.pending, outcome: null };
  if (!i.error) return { pending: false, outcome: 'ok' };
  const network = !i.online || !(i.error instanceof ApiError);
  return { pending: false, outcome: network ? 'offline' : 'error' };
}

export function refreshMessage(o: RefreshOutcome | null): string {
  if (o === 'ok') return 'Atualizado';
  if (o === 'offline') return 'Sem conexão. Mostrando o que já está salvo.';
  if (o === 'error') return 'Não foi possível atualizar.';
  return '';
}
