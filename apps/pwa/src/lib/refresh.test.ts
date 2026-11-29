import { describe, expect, it } from 'vitest';
import { ApiError } from '../api';
import { refreshMessage, settleRefresh } from './refresh';

describe('settleRefresh', () => {
  it('sem pedido pendente nunca anuncia nada (carregamentos normais ficam em silêncio)', () => {
    expect(settleRefresh({ pending: false, loading: false, error: null, online: true })).toEqual({
      pending: false,
      outcome: null,
    });
  });

  it('enquanto carrega continua pendente e sem resultado', () => {
    expect(settleRefresh({ pending: true, loading: true, error: null, online: true })).toEqual({
      pending: true,
      outcome: null,
    });
  });

  it('terminou sem erro: "ok" e encerra o pedido', () => {
    expect(settleRefresh({ pending: true, loading: false, error: null, online: true })).toEqual({
      pending: false,
      outcome: 'ok',
    });
  });

  it('terminou com erro de API: "error"', () => {
    const r = settleRefresh({ pending: true, loading: false, error: new ApiError(500, 'x', 'x'), online: true });
    expect(r).toEqual({ pending: false, outcome: 'error' });
  });

  it('sem rede (fetch rejeitou ou navigator offline): "offline", sem apagar dados', () => {
    expect(settleRefresh({ pending: true, loading: false, error: new TypeError('Failed to fetch'), online: true }).outcome).toBe(
      'offline',
    );
    expect(settleRefresh({ pending: true, loading: false, error: new ApiError(500, 'x', 'x'), online: false }).outcome).toBe(
      'offline',
    );
  });
});

describe('refreshMessage', () => {
  it('textos em pt-BR', () => {
    expect(refreshMessage('ok')).toBe('Atualizado');
    expect(refreshMessage('offline')).toMatch(/sem conexão/i);
    expect(refreshMessage('error')).toMatch(/não foi possível atualizar/i);
    expect(refreshMessage(null)).toBe('');
  });
});
