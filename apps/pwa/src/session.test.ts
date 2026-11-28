import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { logoutOutcome, resolveSession } from './session';

describe('resolveSession', () => {
  it('200: autenticado', () => {
    expect(resolveSession({ ok: true, username: 'ana' })).toEqual({
      kind: 'authenticated',
      username: 'ana',
    });
  });
  it('ApiError 401: vai para o login', () => {
    const err = new ApiError(401, 'unauthorized', 'x');
    expect(resolveSession({ ok: false, error: err })).toEqual({ kind: 'login' });
  });
  it('erro de rede (TypeError): fica no app, usuário desconhecido', () => {
    expect(resolveSession({ ok: false, error: new TypeError('Failed to fetch') })).toEqual({
      kind: 'offline',
    });
  });
  it('500 e 503: fica no app', () => {
    expect(resolveSession({ ok: false, error: new ApiError(500, 'error', 'x') })).toEqual({
      kind: 'offline',
    });
    expect(resolveSession({ ok: false, error: new ApiError(503, 'error', 'x') })).toEqual({
      kind: 'offline',
    });
  });
});

describe('logoutOutcome', () => {
  it('sucesso: sai', () => {
    expect(logoutOutcome(null)).toBe('done');
  });
  it('401 (sessão já inválida): sai', () => {
    expect(logoutOutcome(new ApiError(401, 'unauthorized', 'x'))).toBe('done');
  });
  it('rede: não finge que saiu', () => {
    expect(logoutOutcome(new TypeError('Failed to fetch'))).toBe('offline');
  });
  it('500: falha', () => {
    expect(logoutOutcome(new ApiError(500, 'error', 'x'))).toBe('failed');
  });
});
